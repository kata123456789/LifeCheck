// Thin client for Hugging Face Inference API (Whisper STT).
// The HF_TOKEN stays on the server and never reaches the browser.
import type { VoiceTranscribeResponse } from "../shared/types.ts";
import { errorMessage, logEvent } from "./caimex.ts";

const HF_BASE = "https://router.huggingface.co/hf-inference/models";

export const hfConfig = {
  token: process.env.HF_TOKEN || "",
  sttModel: process.env.HF_STT_MODEL || "openai/whisper-large-v3-turbo",
  timeoutMs: Number(process.env.HF_TIMEOUT_MS || 25000),
};

export const hfEnabled = (): boolean => Boolean(hfConfig.token);

export function decodeAudioDataUrl(dataUrl: string): { bytes: Buffer; contentType: string } {
  const m = /^data:([^;,]+)(?:;[^;,]+)*;base64,(.+)$/s.exec(dataUrl.trim());
  if (!m) throw new Error("Invalid audio data URL");
  const contentType = m[1] || "audio/webm";
  const bytes = Buffer.from(m[2], "base64");
  if (!bytes.length) throw new Error("Empty audio payload");
  return { bytes, contentType };
}

async function postAudio(model: string, bytes: Buffer, contentType: string): Promise<unknown> {
  const url = `${HF_BASE}/${model}`;
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${hfConfig.token}`,
        "content-type": contentType,
        "x-wait-for-model": "true",
      },
      body: new Uint8Array(bytes),
      signal: AbortSignal.timeout(hfConfig.timeoutMs),
    });
    if (res.ok) return await res.json();
    const text = (await res.text()).slice(0, 200);
    lastErr = new Error(`HTTP ${res.status}: ${text}`);
    if ((res.status === 503 || res.status === 429) && attempt === 0) {
      await new Promise((r) => setTimeout(r, 1500));
      continue;
    }
    throw lastErr;
  }
  throw lastErr || new Error("Hugging Face request failed");
}

export async function transcribeAudio(audioDataUrl: string): Promise<VoiceTranscribeResponse> {
  if (!hfEnabled()) {
    return {
      transcript: "",
      sttEngine: "unavailable",
      error: "HF_TOKEN is not configured in .env",
    };
  }

  const { bytes, contentType } = decodeAudioDataUrl(audioDataUrl);
  const t0 = Date.now();
  try {
    const d = (await postAudio(hfConfig.sttModel, bytes, contentType)) as { text?: string };
    const transcript = typeof d?.text === "string" ? d.text.trim() : "";
    logEvent({
      task: "hf-voice-stt",
      model: hfConfig.sttModel,
      outcome: "ok",
      latencyMs: Date.now() - t0,
    });
    return { transcript, sttEngine: "hf_whisper" };
  } catch (e) {
    const msg = errorMessage(e);
    logEvent({
      task: "hf-voice-stt",
      model: hfConfig.sttModel,
      outcome: "error",
      latencyMs: Date.now() - t0,
      note: msg,
    });
    return { transcript: "", sttEngine: "unavailable", error: msg };
  }
}
