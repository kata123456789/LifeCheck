// Browser audio capture, hands-free Voice Activity Detection (VAD), and TTS
// for the live voice proof-of-life call.
import type { Lang } from "../../shared/types.ts";

export interface RecordedClip {
  audioUrl: string;
  durationMs: number;
}

export interface VadTurnResult {
  audioUrl: string;
  firstSpeechMs: number | null;
  spokenMs: number;
  durationMs: number;
  spoke: boolean;
}

type SpeakerEmbedder = (samples: Float32Array) => Promise<number[]>;
let embedderPromise: Promise<SpeakerEmbedder> | null = null;

function l2Normalize(vec: number[]): number[] {
  let sum = 0;
  for (const v of vec) sum += v * v;
  const norm = Math.sqrt(sum) || 1;
  return vec.map((v) => v / norm);
}

async function getSpeakerEmbedder(): Promise<SpeakerEmbedder> {
  if (embedderPromise) return embedderPromise;
  embedderPromise = (async () => {
    const mod = await import("https://cdn.jsdelivr.net/npm/@huggingface/transformers@3/+esm" as string) as {
      AutoProcessor: { from_pretrained: (id: string) => Promise<(audio: Float32Array) => Promise<Record<string, unknown>>> };
      AutoModelForXVector: { from_pretrained: (id: string) => Promise<(inputs: Record<string, unknown>) => Promise<{ embeddings: { data: ArrayLike<number> } }>> };
    };
    const [processor, model] = await Promise.all([
      mod.AutoProcessor.from_pretrained("Xenova/wavlm-base-plus-sv"),
      mod.AutoModelForXVector.from_pretrained("Xenova/wavlm-base-plus-sv"),
    ]);
    return async (samples: Float32Array) => {
      const inputs = await processor(samples);
      const { embeddings } = await model(inputs);
      return l2Normalize(Array.from(embeddings.data, Number));
    };
  })().catch((e) => {
    embedderPromise = null;
    throw e;
  });
  return embedderPromise;
}

async function dataUrlTo16kMono(audioUrl: string): Promise<Float32Array> {
  const res = await fetch(audioUrl);
  const buf = await res.arrayBuffer();
  const ctx = new AudioContext();
  try {
    const decoded = await ctx.decodeAudioData(buf);
    const length = Math.max(1, Math.ceil(decoded.duration * 16000));
    const offline = new OfflineAudioContext(1, length, 16000);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    return rendered.getChannelData(0);
  } finally {
    await ctx.close();
  }
}

/** Extract a 512-d WavLM speaker x-vector embedding from an audio data URL. */
export async function extractSpeakerEmbedding(audioUrl: string): Promise<number[]> {
  const [samples, embed] = await Promise.all([dataUrlTo16kMono(audioUrl), getSpeakerEmbedder()]);
  return await embed(samples);
}

export function cosineSimilarity(a: number[], b: number[]): number | null {
  if (!a.length || a.length !== b.length) return null;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  if (!denom) return null;
  return Math.max(0, Math.min(1, dot / denom));
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(typeof r.result === "string" ? r.result : "");
    r.onerror = () => reject(r.error || new Error("Could not read audio"));
    r.readAsDataURL(blob);
  });
}

export async function openMicStream(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("Microphone access is not available in this browser.");
  }
  return await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
}

/** Record a fixed-length voice sample for prototype enrollment. */
export async function recordEnrollmentClip(durationMs = 4500): Promise<RecordedClip> {
  const stream = await openMicStream();
  const chunks: BlobPart[] = [];
  const recorder = new MediaRecorder(stream);
  const startedAt = Date.now();
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };
  recorder.start(250);
  await new Promise((r) => setTimeout(r, durationMs));
  return await new Promise<RecordedClip>((resolve, reject) => {
    recorder.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      try {
        const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
        const audioUrl = await blobToDataUrl(blob);
        resolve({ audioUrl, durationMs: Date.now() - startedAt });
      } catch (e) {
        reject(e);
      }
    };
    if (recorder.state !== "inactive") recorder.stop();
  });
}

/**
 * Hands-free turn listener using Web Audio RMS Voice Activity Detection (VAD).
 * Automatically detects when the user starts speaking (for exact response latency)
 * and stops after ~1.4s of silence once they finish speaking.
 */
export function listenWithVad(
  stream: MediaStream,
  opts: {
    silenceMs?: number;
    noSpeechTimeoutMs?: number;
    maxTurnMs?: number;
    onSpeechStart?: (latencyMs: number) => void;
    onLevel?: (level: number) => void;
  } = {},
): { result: Promise<VadTurnResult>; cancel: () => void } {
  const silenceMs = opts.silenceMs ?? 1400;
  const noSpeechTimeoutMs = opts.noSpeechTimeoutMs ?? 10500;
  const maxTurnMs = opts.maxTurnMs ?? 15000;

  const ctx = new AudioContext();
  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(analyser);

  const chunks: BlobPart[] = [];
  const recorder = new MediaRecorder(stream);
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };
  recorder.start(200);

  const startedAt = Date.now();
  const buf = new Float32Array(analyser.fftSize);
  let firstSpeechAt: number | null = null;
  let lastSpeechAt: number | null = null;
  let noiseFloor = 0.008;
  let cancelled = false;
  let done = false;

  let resolveFn!: (v: VadTurnResult) => void;
  let rejectFn!: (e: unknown) => void;
  const result = new Promise<VadTurnResult>((res, rej) => {
    resolveFn = res;
    rejectFn = rej;
  });

  const cleanup = () => {
    clearInterval(pollTimer);
    try { source.disconnect(); } catch { /* ignore */ }
    void ctx.close().catch(() => {});
  };

  const finish = () => {
    if (done) return;
    done = true;
    cleanup();
    if (recorder.state === "inactive") {
      resolveFn({ audioUrl: "", firstSpeechMs: null, spokenMs: 0, durationMs: Date.now() - startedAt, spoke: false });
      return;
    }
    recorder.onstop = async () => {
      if (cancelled) {
        resolveFn({ audioUrl: "", firstSpeechMs: null, spokenMs: 0, durationMs: Date.now() - startedAt, spoke: false });
        return;
      }
      try {
        const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
        const audioUrl = await blobToDataUrl(blob);
        const spokenMs = firstSpeechAt !== null && lastSpeechAt !== null ? Math.max(0, lastSpeechAt - firstSpeechAt) : 0;
        resolveFn({
          audioUrl,
          firstSpeechMs: firstSpeechAt !== null ? firstSpeechAt - startedAt : null,
          spokenMs,
          durationMs: Date.now() - startedAt,
          spoke: firstSpeechAt !== null,
        });
      } catch (e) {
        rejectFn(e);
      }
    };
    recorder.stop();
  };

  const pollTimer = setInterval(() => {
    if (done || cancelled) return;
    analyser.getFloatTimeDomainData(buf);
    let sumSq = 0;
    for (let i = 0; i < buf.length; i++) sumSq += buf[i] * buf[i];
    const rms = Math.sqrt(sumSq / buf.length);
    opts.onLevel?.(Math.min(1, rms * 10));

    const now = Date.now();
    const elapsed = now - startedAt;

    // Calibrate ambient noise during the first 350ms before speech starts
    if (firstSpeechAt === null && elapsed < 350) {
      noiseFloor = Math.max(0.006, noiseFloor * 0.8 + rms * 0.2);
    }
    const threshold = Math.max(0.018, noiseFloor * 2.4);

    if (rms >= threshold) {
      if (firstSpeechAt === null) {
        firstSpeechAt = now;
        opts.onSpeechStart?.(now - startedAt);
      }
      lastSpeechAt = now;
    }

    if (firstSpeechAt !== null && lastSpeechAt !== null && now - lastSpeechAt >= silenceMs) {
      finish();
    } else if (firstSpeechAt === null && elapsed >= noSpeechTimeoutMs) {
      finish();
    } else if (elapsed >= maxTurnMs) {
      finish();
    }
  }, 60);

  return {
    result,
    cancel: () => {
      cancelled = true;
      finish();
    },
  };
}

const SPEECH_LANG: Record<Lang, string> = { en: "en-ZW", sn: "en-ZW", nd: "en-ZW" };

function loadVoices(): Promise<SpeechSynthesisVoice[]> {
  if (!("speechSynthesis" in window)) return Promise.resolve([]);
  const existing = window.speechSynthesis.getVoices();
  if (existing.length > 0) return Promise.resolve(existing);
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(t);
      window.speechSynthesis.removeEventListener("voiceschanged", done);
      resolve(window.speechSynthesis.getVoices());
    };
    const t = setTimeout(done, 600);
    window.speechSynthesis.addEventListener("voiceschanged", done);
  });
}

function pickNaturalVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  const en = voices.filter((v) => /^en[-_]/i.test(v.lang));
  const pool = en.length ? en : voices;
  const rank = (v: SpeechSynthesisVoice): number => {
    const n = v.name.toLowerCase();
    let s = 0;
    if (n.includes("natural") || n.includes("neural") || n.includes("online")) s += 50;
    if (n.includes("google")) s += 35;
    if (n.includes("aria") || n.includes("jenny") || n.includes("libby") || n.includes("sonia") || n.includes("guy") || n.includes("ryan")) s += 20;
    if (n.includes("en-gb") || n.includes("en-za") || n.includes("en-us") || v.lang.toLowerCase().includes("za")) s += 10;
    if (!v.localService) s += 8;
    return s;
  };
  return [...pool].sort((a, b) => rank(b) - rank(a))[0] ?? null;
}

/** Speak a prompt via Web Speech API using the most natural available voice. */
export async function speakPrompt(text: string, lang: Lang): Promise<void> {
  if (!("speechSynthesis" in window)) return;
  const voices = await loadVoices();
  const preferred = pickNaturalVoice(voices);
  await new Promise<void>((resolve) => {
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      if (preferred) {
        u.voice = preferred;
        u.lang = preferred.lang;
      } else {
        u.lang = SPEECH_LANG[lang];
      }
      u.rate = 0.98;
      u.pitch = 1.02;
      const done = () => { clearTimeout(timer); resolve(); };
      const timer = setTimeout(done, Math.max(2500, text.length * 85));
      u.onend = done;
      u.onerror = done;
      window.speechSynthesis.speak(u);
    } catch {
      resolve();
    }
  });
}

export interface SpeechCaptureHandle {
  supported: boolean;
  stop: () => void;
  result: Promise<{ transcript: string }>;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

/** Run browser SpeechRecognition alongside VAD so no external STT credits are needed. */
export function startSpeechRecognition(lang: Lang): SpeechCaptureHandle {
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
  if (!Ctor) {
    return { supported: false, stop: () => {}, result: Promise.resolve({ transcript: "" }) };
  }
  const rec = new Ctor();
  rec.lang = SPEECH_LANG[lang];
  rec.interimResults = false;
  rec.continuous = true;

  let transcript = "";
  let settled = false;
  let resolveFn!: (v: { transcript: string }) => void;
  const result = new Promise<{ transcript: string }>((r) => { resolveFn = r; });
  const finish = () => {
    if (settled) return;
    settled = true;
    resolveFn({ transcript: transcript.trim() });
  };

  rec.onresult = (e) => {
    const parts: string[] = [];
    for (let i = 0; i < e.results.length; i++) parts.push(e.results[i][0]?.transcript || "");
    transcript = parts.join(" ").trim();
  };
  rec.onerror = finish;
  rec.onend = finish;
  try { rec.start(); } catch { finish(); }

  return {
    supported: true,
    stop: () => { try { rec.stop(); } catch { finish(); } },
    result,
  };
}

/** Soft two-tone chime so the caller hears when the mic opens. */
export async function playListeningChime(): Promise<void> {
  try {
    const ctx = new AudioContext();
    const now = ctx.currentTime;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.05, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    gain.connect(ctx.destination);

    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.setValueAtTime(880, now + 0.06);
    osc.connect(gain);
    osc.start(now);
    osc.stop(now + 0.16);
    await new Promise((r) => setTimeout(r, 170));
    await ctx.close();
  } catch {
    // ignore audio context failures
  }
}

export const echoGuardPause = (ms = 300): Promise<void> => new Promise((r) => setTimeout(r, ms));
