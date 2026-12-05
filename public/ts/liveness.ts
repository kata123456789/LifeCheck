// Liveness engine: camera + face-api.js (TinyFaceDetector, 68-point landmarks,
// expressions, 128-d face descriptor). Runs fully in the browser — no frames
// leave the device. Falls back to a simulated run if the models can't load
// (e.g. offline venue Wi-Fi), so the demo never dead-ends.

import type { Lang } from "../../shared/types.ts";
import type { FaceWithExpressions } from "./globals.d.ts";
import type { Challenge, LivenessMetrics, LivenessResult } from "./types.ts";

const MODEL_URL = "https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.14/model/";

// Prompts in English, Shona and Ndebele. NOTE: have a native speaker check the
// Shona/Ndebele strings before a public demo.
export type PromptKey = Challenge | "hold" | "noface" | "multi" | "closer" | "loading" | "done";
/** What a prompt is showing: a challenge, or a status (warning, hold still, done). */
export type PromptKind = Challenge | "warn" | "hold" | "done";

export const PROMPTS: Record<Lang, Record<PromptKey, string>> = {
  en: {
    center: "Look straight at the camera",
    blink: "Close your eyes, then open them",
    left: "Slowly turn your head to your LEFT",
    right: "Slowly turn your head to your RIGHT",
    smile: "Give us a smile",
    hold: "Hold still…",
    noface: "Move your face into the oval",
    multi: "Only one person should be in the frame",
    closer: "Move a little closer",
    loading: "Loading face check…",
    done: "Done!",
  },
  sn: {
    center: "Tarisa kukamera wakananga",
    blink: "Vhara maziso, wosvinura",
    left: "Cheukira kuruboshwe zvishoma nezvishoma",
    right: "Cheukira kurudyi zvishoma nezvishoma",
    smile: "Nyemwerera",
    hold: "Garai makadaro…",
    noface: "Isa chiso chako mukati medenderedzwa",
    multi: "Munhu mumwe chete ngaave mumufananidzo",
    closer: "Swedera pedyo zvishoma",
    loading: "Kugadzirira…",
    done: "Zvaitika!",
  },
  nd: {
    center: "Khangela ekhamera ngqo",
    blink: "Vala amehlo, uphinde uwavule",
    left: "Phendulela ikhanda ngakwesokhohlo kancane",
    right: "Phendulela ikhanda ngakwesokunene kancane",
    smile: "Moyizela",
    hold: "Ma unjalo…",
    noface: "Faka ubuso bakho phakathi kwesiyingi",
    multi: "Kumele kube lomuntu oyedwa kuphela",
    closer: "Sondela kancane",
    loading: "Kuyalungiswa…",
    done: "Kuphelile!",
  },
};

// Lucide icon names (rendered via icons.ts).
export const CHALLENGE_ICONS: Record<Challenge, string> = { blink: "eye", left: "arrow-left", right: "arrow-right", smile: "smile", center: "scan-face" };

let modelsReady: Promise<boolean> | null = null;

export function loadModels(): Promise<boolean> {
  if (modelsReady) return modelsReady;
  modelsReady = (async () => {
    const f = window.faceapi;
    if (!f) return false;
    try {
      await Promise.all([
        f.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
        f.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
        f.nets.faceExpressionNet.loadFromUri(MODEL_URL),
        f.nets.faceRecognitionNet.loadFromUri(MODEL_URL),
      ]);
      return true;
    } catch (e) {
      console.warn("face-api models failed to load, using simulated liveness", e);
      return false;
    }
  })();
  return modelsReady;
}

export async function startCamera(video: HTMLVideoElement, facingMode: "user" | "environment" = "user"): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera not supported in this browser (needs HTTPS or localhost).");
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode, width: { ideal: 640 }, height: { ideal: 480 } },
    audio: false,
  });
  video.srcObject = stream;
  video.classList.toggle("mirrored", facingMode === "user");
  await video.play();
  await new Promise<void>((r) => (video.readyState >= 2 ? r() : (video.onloadeddata = () => r())));
  return stream;
}

export function stopCamera(video: HTMLVideoElement | null | undefined): void {
  const s = video?.srcObject as MediaStream | null | undefined;
  if (s) s.getTracks().forEach((t) => t.stop());
  if (video) video.srcObject = null;
}

export function snapshot(video: HTMLVideoElement, width = 320): string {
  const c = document.createElement("canvas");
  const vw = video.videoWidth || 640, vh = video.videoHeight || 480;
  c.width = width;
  c.height = Math.round((vh / vw) * width);
  const ctx = c.getContext("2d")!;
  if (video.classList.contains("mirrored")) { ctx.translate(c.width, 0); ctx.scale(-1, 1); }
  ctx.drawImage(video, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.75);
}

// ---- geometry helpers -------------------------------------------------------
type Pt = { x: number; y: number };
const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
function eyeAR(pts: Pt[]): number {
  return (dist(pts[1], pts[5]) + dist(pts[2], pts[4])) / (2 * dist(pts[0], pts[3]));
}
function features(det: FaceWithExpressions) {
  const p = det.landmarks.positions;
  const ear = (eyeAR(p.slice(36, 42)) + eyeAR(p.slice(42, 48))) / 2;
  // Yaw proxy in raw (unmirrored) image coords: 0.5 = facing camera.
  // Subject turning to THEIR left moves the nose toward image-right (> 0.5).
  const yaw = (p[30].x - p[0].x) / (p[16].x - p[0].x);
  const happy = det.expressions?.happy ?? 0;
  return { ear, yaw, happy, box: det.detection.box, score: det.detection.score };
}

export function euclidean(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2;
  return Math.sqrt(s);
}

function pickChallenges(): Challenge[] {
  const pool: Challenge[] = ["blink", "left", "right", "smile"];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return [...pool.slice(0, 2), "center"]; // 2 random actions + final still capture
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface LivenessOptions {
  video: HTMLVideoElement;
  canvas?: HTMLCanvasElement | null;
  lang: Lang;
  simulate?: boolean;
  timeoutMs?: number;
  signal?: { aborted: boolean };
  onPrompt?: (text: string, kind: PromptKind) => void;
  onStep?: (index: number, list: Challenge[]) => void;
}

/** Runs a randomized challenge–response liveness check. */
export async function runLiveness(opts: LivenessOptions): Promise<LivenessResult> {
  const { video, canvas, onPrompt = () => {}, onStep = () => {}, timeoutMs = 15000 } = opts;
  const t = PROMPTS[opts.lang] || PROMPTS.en;
  const challenges = pickChallenges();
  const aborted = () => opts.signal?.aborted;

  // -------- Simulated path (no models) --------
  if (opts.simulate) {
    for (let i = 0; i < challenges.length; i++) {
      onStep(i, challenges);
      onPrompt(t[challenges[i]], challenges[i]);
      await sleep(2200);
      if (aborted()) return { ok: false, reason: "Cancelled" };
    }
    onStep(challenges.length, challenges);
    onPrompt(t.done, "done");
    return {
      ok: true, simulated: true, challenges, descriptor: null,
      snapshot: video?.srcObject ? snapshot(video) : null,
      metrics: { note: "Simulated liveness (AI models unavailable)" },
    };
  }

  // -------- Real path --------
  const f = window.faceapi!; // loadModels() succeeded, so the library is present
  const optsDet = new f.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 });
  const ctx = canvas?.getContext("2d");
  let firstDescriptor: Float32Array | null = null;
  let openEar: number | null = null; // running baseline of open-eye EAR
  const metrics: Required<Pick<LivenessMetrics, "frames" | "blinkMinEar" | "maxYawLeft" | "maxYawRight" | "maxHappy">> & LivenessMetrics = { frames: 0, blinkMinEar: null, maxYawLeft: 0.5, maxYawRight: 0.5, maxHappy: 0 };

  const draw = (det: FaceWithExpressions | null) => {
    if (!ctx || !canvas) return;
    canvas.width = video.videoWidth; canvas.height = video.videoHeight;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!det) return;
    ctx.fillStyle = "rgba(80, 220, 160, 0.85)";
    for (const pt of det.landmarks.positions) {
      ctx.beginPath(); ctx.arc(pt.x, pt.y, 1.8, 0, Math.PI * 2); ctx.fill();
    }
  };

  for (let i = 0; i < challenges.length; i++) {
    const ch = challenges[i];
    onStep(i, challenges);
    onPrompt(t[ch], ch);
    const started = performance.now();
    let phase = 0;       // blink: 0 = waiting for close, 1 = waiting for reopen
    let holdSince: number | null = null; // for center / smile / turns: must hold briefly
    let done = false;

    while (!done) {
      if (aborted()) { draw(null); return { ok: false, reason: "Cancelled" }; }
      if (performance.now() - started > timeoutMs) {
        draw(null);
        return { ok: false, reason: `Timed out on “${PROMPTS.en[ch]}”. Please try again in good light.`, challenges };
      }
      const dets = await f.detectAllFaces(video, optsDet).withFaceLandmarks().withFaceExpressions();
      metrics.frames++;
      if (dets.length === 0) { draw(null); onPrompt(t.noface, "warn"); holdSince = null; await sleep(60); continue; }
      if (dets.length > 1) { draw(null); onPrompt(t.multi, "warn"); holdSince = null; await sleep(60); continue; }
      const det = dets[0];
      draw(det);
      const ft = features(det);
      if (ft.box.width < video.videoWidth * 0.2) { onPrompt(t.closer, "warn"); holdSince = null; continue; }
      if (ch !== "center") onPrompt(t[ch], ch);

      // Grab an identity descriptor once at the start to detect face swaps mid-check.
      if (!firstDescriptor) {
        const d = await f.detectSingleFace(video, optsDet).withFaceLandmarks().withFaceDescriptor();
        if (d) firstDescriptor = d.descriptor;
      }

      if (ft.yaw > 0.4 && ft.yaw < 0.6) openEar = openEar == null ? ft.ear : openEar * 0.9 + ft.ear * 0.1;
      metrics.maxYawLeft = Math.max(metrics.maxYawLeft, ft.yaw);
      metrics.maxYawRight = Math.min(metrics.maxYawRight, ft.yaw);
      metrics.maxHappy = Math.max(metrics.maxHappy, ft.happy);

      const now = performance.now();
      const held = (cond: boolean, ms: number) => {
        if (!cond) { holdSince = null; return false; }
        holdSince ??= now;
        return now - holdSince >= ms;
      };

      switch (ch) {
        case "blink": {
          if (openEar == null) break; // no open-eye baseline yet
          if (phase === 0 && ft.ear < Math.min(0.2, openEar * 0.72)) { phase = 1; metrics.blinkMinEar = ft.ear; }
          else if (phase === 1 && ft.ear > openEar * 0.85) done = true;
          break;
        }
        case "left": done = held(ft.yaw > 0.68, 250); break;
        case "right": done = held(ft.yaw < 0.32, 250); break;
        case "smile": done = held(ft.happy > 0.75, 300); break;
        case "center": {
          const ok = ft.yaw > 0.4 && ft.yaw < 0.6 && ft.score > 0.6;
          onPrompt(ok ? t.hold : t.center, ok ? "hold" : "center");
          done = held(ok, 700);
          break;
        }
      }
    }
  }

  // Final still: descriptor + snapshot
  const final = await f.detectSingleFace(video, optsDet).withFaceLandmarks().withFaceDescriptor();
  draw(null);
  if (!final) return { ok: false, reason: "Lost the face at the final capture. Please try again.", challenges };
  const shot = snapshot(video);
  if (firstDescriptor) {
    const swap = euclidean(firstDescriptor, final.descriptor);
    metrics.continuity = +swap.toFixed(3);
    if (swap > 0.6) return { ok: false, reason: "A different face appeared during the check.", challenges };
  }
  onStep(challenges.length, challenges);
  onPrompt(t.done, "done");
  return { ok: true, simulated: false, challenges, descriptor: Array.from(final.descriptor), snapshot: shot, metrics };
}

// Map descriptor distance to a friendly 0–100 similarity. 0.5 is our match threshold.
export function matchScore(d: number): number {
  return Math.max(0, Math.min(100, Math.round((1 - d / 1.0) * 100)));
}
export const MATCH_THRESHOLD = 0.5;
