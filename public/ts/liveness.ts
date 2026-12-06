// Liveness engine. Runs fully in the browser — no frames leave the device.
//  - MediaPipe Face Landmarker (478-point mesh + blendshapes) runs the
//    challenges: blink, head turns, smile, centre.
//  - face-api.js provides the 128-d identity descriptor, and runs the
//    challenges itself (68-point landmarks) if MediaPipe can't load.
// Falls back to a simulated run if neither loads (e.g. offline venue Wi-Fi),
// so the demo never dead-ends. Blink/turn signal processing is in facesignals.ts.

import type { Lang } from "../../shared/types.ts";
import type { FaceApi, FaceWithExpressions, MpFaceLandmarker, MpVision } from "./globals.d.ts";
import { BlinkDetector, Hold, eyeAspectRatio, yawRatio, type Pt } from "./facesignals.ts";
import type { Challenge, LivenessMetrics, LivenessResult } from "./types.ts";

const MODEL_URL = "https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.14/model/";

// Prompts in English, Shona and Ndebele. NOTE: have a native speaker check the
// Shona/Ndebele strings before a public demo.
export type PromptKey = Challenge | "open" | "hold" | "noface" | "multi" | "closer" | "loading" | "done";
/** What a prompt is showing: a challenge, or a status (warning, hold still, done). */
export type PromptKind = Challenge | "warn" | "hold" | "done";

export const PROMPTS: Record<Lang, Record<PromptKey, string>> = {
  en: {
    center: "Look straight at the camera",
    blink: "Close your eyes, then open them",
    open: "Now open your eyes",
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
    open: "Zvino svinura maziso",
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
    open: "Manje vula amehlo",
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

// MediaPipe Face Landmarker: 478-point mesh + 52 blendshapes (incl. eyeBlink,
// mouthSmile) at video frame rate. Much more accurate for eyelids than
// face-api's 68-point model, which barely moves the eye points on closure.
const MP_VERSION = "0.10.14";
const MP_BUNDLE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}/vision_bundle.mjs`;
const MP_WASM = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}/wasm`;
const MP_MODEL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

let landmarker: MpFaceLandmarker | null = null;
let faceApiReady = false;
let modelsReady: Promise<boolean> | null = null;

const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`timed out after ${ms} ms`)), ms))]);

async function createLandmarker(): Promise<MpFaceLandmarker> {
  const url: string = MP_BUNDLE; // a plain string, so tsc leaves the remote import untyped
  const mp = (await import(url)) as MpVision;
  const fileset = await mp.FilesetResolver.forVisionTasks(MP_WASM);
  const create = (delegate: "GPU" | "CPU") => mp.FaceLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: MP_MODEL, delegate },
    runningMode: "VIDEO",
    numFaces: 2, // so we can still reject a second person in frame
    outputFaceBlendshapes: true,
    minFaceDetectionConfidence: 0.5,
    minFacePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
  // GPU is much faster on phones; fall back to CPU only if it errors.
  try { return await create("GPU"); }
  catch (e) { console.warn("MediaPipe GPU delegate unavailable, using CPU", e); return await create("CPU"); }
}

async function loadMediaPipe(): Promise<MpFaceLandmarker | null> {
  try {
    // One overall limit (≈13 MB of WASM + model on a cold cache) so a stalled
    // download falls back to face-api instead of hanging the start button.
    return await withTimeout(createLandmarker(), 60000);
  } catch (e) {
    console.warn("MediaPipe Face Landmarker failed to load, falling back to face-api.js", e);
    return null;
  }
}

async function loadFaceApi(): Promise<boolean> {
  const f = window.faceapi;
  if (!f) return false;
  try {
    await Promise.all([
      f.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
      f.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
      f.nets.faceExpressionNet.loadFromUri(MODEL_URL),
      f.nets.faceRecognitionNet.loadFromUri(MODEL_URL),
    ]);
    // Warm-up: the first TF.js inference compiles shaders and can stall for
    // ~1 s. Do it now, not during the first challenge.
    try {
      const c = document.createElement("canvas");
      c.width = c.height = 160;
      await f.detectFaceLandmarks(c);
      await f.computeFaceDescriptor(c);
    } catch (e) { console.warn("face-api warm-up failed", e); }
    return true;
  } catch (e) {
    console.warn("face-api models failed to load", e);
    return false;
  }
}

/**
 * Loads the face engines. MediaPipe runs the liveness challenges; face-api.js
 * provides the identity descriptor (and runs the challenges itself if
 * MediaPipe can't load). Resolves false only if neither works → simulated mode.
 */
export function loadModels(): Promise<boolean> {
  modelsReady ??= (async () => {
    const [mp, fa] = await Promise.all([loadMediaPipe(), loadFaceApi()]);
    landmarker = mp;
    faceApiReady = fa;
    return !!mp || fa;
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

/**
 * Copies the current video frame (raw, unmirrored) into `c`. face-api's chained
 * detect → landmarks → descriptor re-reads its input at every stage, so given
 * the live <video> it can crop the face box found in one frame out of a later
 * frame. On a slow device, with the person mid head-turn, that yields a wrong
 * descriptor (false "different face" / "does not match"). A frozen frame
 * keeps every stage on the same pixels.
 */
function grabFrame(video: HTMLVideoElement, c: HTMLCanvasElement): HTMLCanvasElement {
  const w = video.videoWidth || 640, h = video.videoHeight || 480;
  if (c.width !== w) c.width = w;
  if (c.height !== h) c.height = h;
  c.getContext("2d")!.drawImage(video, 0, 0, w, h);
  return c;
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
const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

// ---- per-frame face measurements -------------------------------------------

/** What one video frame tells us, whichever engine produced it. */
interface Frame {
  faces: number;
  /** Pixel landmarks for the overlay; `eyes` are drawn highlighted. */
  points: Pt[];
  eyes: Pt[];
  widthFrac: number;   // face width / video width
  yaw: number;         // 0.5 = facing camera (see yawRatio)
  ear: number;         // mean eye aspect ratio
  eyeBlink: number | null; // MediaPipe eyeBlink blendshape, 0 open … 1 closed
  smile: number;       // 0…1
  smileThreshold: number;
}

// MediaPipe mesh indices, ordered for eyeAspectRatio().
const MP_EYE_R = [33, 160, 158, 133, 153, 144];
const MP_EYE_L = [362, 385, 387, 263, 373, 380];
const MP_NOSE_TIP = 1, MP_CHEEK_A = 234, MP_CHEEK_B = 454;

function mpFrame(lm: MpFaceLandmarker, video: HTMLVideoElement, ts: number): Frame | null {
  const r = lm.detectForVideo(video, ts);
  const n = r.faceLandmarks.length;
  if (n !== 1) return { faces: n, points: [], eyes: [], widthFrac: 0, yaw: 0.5, ear: 0, eyeBlink: null, smile: 0, smileThreshold: 1 };
  const W = video.videoWidth, H = video.videoHeight;
  const pts = r.faceLandmarks[0].map((p) => ({ x: p.x * W, y: p.y * H }));
  const eyeR = MP_EYE_R.map((i) => pts[i]), eyeL = MP_EYE_L.map((i) => pts[i]);
  const bs: Record<string, number> = {};
  for (const c of r.faceBlendshapes?.[0]?.categories ?? []) bs[c.categoryName] = c.score;
  const [a, b] = [pts[MP_CHEEK_A], pts[MP_CHEEK_B]].sort((p, q) => p.x - q.x);
  let minX = Infinity, maxX = -Infinity;
  for (const p of pts) { if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x; }
  const hasBlink = "eyeBlinkLeft" in bs && "eyeBlinkRight" in bs;
  return {
    faces: 1, points: pts, eyes: [...eyeR, ...eyeL],
    widthFrac: (maxX - minX) / W,
    yaw: yawRatio(pts[MP_NOSE_TIP], a, b),
    ear: (eyeAspectRatio(eyeR) + eyeAspectRatio(eyeL)) / 2,
    eyeBlink: hasBlink ? (bs.eyeBlinkLeft + bs.eyeBlinkRight) / 2 : null,
    smile: ((bs.mouthSmileLeft ?? 0) + (bs.mouthSmileRight ?? 0)) / 2,
    smileThreshold: 0.5,
  };
}

async function faceApiFrame(f: FaceApi, video: HTMLVideoElement, optsDet: object, buf: HTMLCanvasElement): Promise<Frame> {
  const dets: FaceWithExpressions[] = await f.detectAllFaces(grabFrame(video, buf), optsDet).withFaceLandmarks().withFaceExpressions();
  if (dets.length !== 1) return { faces: dets.length, points: [], eyes: [], widthFrac: 0, yaw: 0.5, ear: 0, eyeBlink: null, smile: 0, smileThreshold: 1 };
  const det = dets[0];
  const p = det.landmarks.positions;
  return {
    faces: 1, points: p, eyes: p.slice(36, 48),
    widthFrac: det.detection.box.width / video.videoWidth,
    yaw: yawRatio(p[30], p[0], p[16]),
    ear: (eyeAspectRatio(p.slice(36, 42)) + eyeAspectRatio(p.slice(42, 48))) / 2,
    eyeBlink: null,
    smile: det.expressions?.happy ?? 0,
    smileThreshold: 0.75,
  };
}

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
  if (opts.simulate || (!landmarker && !faceApiReady)) {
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
  const f = faceApiReady ? window.faceapi! : null;
  const optsDet = f ? new f.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 }) : null;
  const lm = landmarker;
  const ctx = canvas?.getContext("2d");
  const metrics: LivenessMetrics & { frames: number; maxYawLeft: number; maxYawRight: number; maxHappy: number } = {
    engine: lm ? "mediapipe" : "faceapi", frames: 0, blinkDepth: null, blinkMinEar: null, maxYawLeft: 0.5, maxYawRight: 0.5, maxHappy: 0,
  };

  // Identity descriptor at the start (in the background, so it doesn't stall
  // the challenge loop) to catch a face swap mid-check.
  // Separate frame buffers: describe() runs alongside the challenge loop.
  const describeBuf = document.createElement("canvas"), frameBuf = document.createElement("canvas");
  const describe = async () => (f && optsDet ? (await f.detectSingleFace(grabFrame(video, describeBuf), optsDet).withFaceLandmarks().withFaceDescriptor())?.descriptor ?? null : null);
  let firstDescriptor: Float32Array | null = null;
  let describing: Promise<void> | null = null;

  const draw = (fr: Frame | null, eyesClosed = false) => {
    if (!ctx || !canvas) return;
    if (canvas.width !== video.videoWidth) canvas.width = video.videoWidth;
    if (canvas.height !== video.videoHeight) canvas.height = video.videoHeight;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!fr || fr.faces !== 1) return;
    const r = fr.points.length > 100 ? 1.1 : 1.8;
    ctx.fillStyle = "rgba(80, 220, 160, 0.7)";
    for (const pt of fr.points) { ctx.beginPath(); ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2); ctx.fill(); }
    ctx.fillStyle = eyesClosed ? "rgba(255, 190, 60, 0.95)" : "rgba(120, 200, 255, 0.95)";
    for (const pt of fr.eyes) { ctx.beginPath(); ctx.arc(pt.x, pt.y, 2.2, 0, Math.PI * 2); ctx.fill(); }
  };

  let lastTs = 0, lastVideoTime = -1;
  const readFrame = async (): Promise<Frame | null> => {
    if (lm) {
      await nextFrame();
      if (video.currentTime === lastVideoTime) return null; // same frame as last time
      lastVideoTime = video.currentTime;
      const ts = Math.max(performance.now(), lastTs + 1); // must strictly increase
      lastTs = ts;
      try { return mpFrame(lm, video, ts); } catch (e) { console.warn("Face Landmarker frame failed", e); return null; }
    }
    return faceApiFrame(f!, video, optsDet!, frameBuf);
  };

  // Two independent blink signals when MediaPipe runs: the eyeBlink blendshape
  // and the mesh EAR; either completing counts. Both adapt to the person's own
  // open-eye level, learned during every step so it's ready when blink starts.
  const blinkBs = new BlinkDetector({ absClosed: 0.4 }); // openness = 1 − eyeBlink
  const blinkEar = new BlinkDetector();

  for (let i = 0; i < challenges.length; i++) {
    const ch = challenges[i];
    onStep(i, challenges);
    onPrompt(t[ch], ch);
    const started = performance.now();
    const hold = new Hold(ch === "center" ? 700 : ch === "smile" ? 300 : 250);
    // Keep the learned open-eye baseline, but forget any closure seen in an
    // earlier step so only a blink made now completes this one.
    if (ch === "blink") { blinkBs.rearm(); blinkEar.rearm(); }
    let done = false;

    while (!done) {
      if (aborted()) { draw(null); return { ok: false, reason: "Cancelled" }; }
      if (performance.now() - started > timeoutMs) {
        draw(null);
        return { ok: false, reason: `Timed out on “${PROMPTS.en[ch]}”. Please try again in good light.`, challenges };
      }
      const fr = await readFrame();
      if (!fr) continue;
      metrics.frames++;
      if (fr.faces === 0) { draw(null); onPrompt(t.noface, "warn"); hold.reset(); if (!lm) await sleep(60); continue; }
      if (fr.faces > 1) { draw(null); onPrompt(t.multi, "warn"); hold.reset(); if (!lm) await sleep(60); continue; }
      if (fr.widthFrac < 0.2) { draw(fr); onPrompt(t.closer, "warn"); hold.reset(); continue; }

      const now = performance.now();
      const frontal = fr.yaw > 0.38 && fr.yaw < 0.62;
      // Start-of-check identity, from a frontal frame so it compares fairly
      // with the frontal final capture.
      if (f && frontal && !firstDescriptor && !describing) {
        describing = describe().then((d) => { firstDescriptor = d; }).catch(() => {}).finally(() => { describing = null; });
      }
      metrics.maxYawLeft = Math.max(metrics.maxYawLeft, fr.yaw);
      metrics.maxYawRight = Math.min(metrics.maxYawRight, fr.yaw);
      metrics.maxHappy = Math.max(metrics.maxHappy, fr.smile);
      metrics.blinkMinEar = Math.min(metrics.blinkMinEar ?? Infinity, fr.ear);

      const sBs = fr.eyeBlink != null ? blinkBs.feed(1 - fr.eyeBlink, now, frontal) : "warming";
      const sEar = blinkEar.feed(fr.ear, now, frontal);
      const eyesClosed = sBs === "closed" || sEar === "closed";
      draw(fr, ch === "blink" && eyesClosed);

      switch (ch) {
        case "blink": {
          if (sBs === "done" || sEar === "done") {
            done = true;
            metrics.blinkDepth = +Math.min(blinkBs.minRatio, blinkEar.minRatio).toFixed(3);
          } else onPrompt(eyesClosed ? t.open : t.blink, "blink"); // spoken, so people with eyes shut know to open them
          break;
        }
        case "left": onPrompt(t[ch], ch); done = hold.update(fr.yaw > 0.66, now); break;
        case "right": onPrompt(t[ch], ch); done = hold.update(fr.yaw < 0.34, now); break;
        case "smile": onPrompt(t[ch], ch); done = hold.update(fr.smile > fr.smileThreshold, now); break;
        case "center": {
          const ok = frontal && fr.yaw > 0.4 && fr.yaw < 0.6;
          onPrompt(ok ? t.hold : t.center, ok ? "hold" : "center");
          done = hold.update(ok, now);
          break;
        }
      }
    }
  }

  // Final still: descriptor + snapshot
  draw(null);
  const shot = snapshot(video);
  let finalDescriptor: Float32Array | null = null;
  if (f) {
    if (describing) await describing;
    finalDescriptor = await describe().catch(() => null);
    if (!finalDescriptor) return { ok: false, reason: "Lost the face at the final capture. Please try again.", challenges };
    if (firstDescriptor) {
      const swap = euclidean(firstDescriptor, finalDescriptor);
      metrics.continuity = +swap.toFixed(3);
      if (swap > 0.6) return { ok: false, reason: "A different face appeared during the check.", challenges };
    }
  }
  onStep(challenges.length, challenges);
  onPrompt(t.done, "done");
  return { ok: true, simulated: false, challenges, descriptor: finalDescriptor ? Array.from(finalDescriptor) : null, snapshot: shot, metrics };
}

// Map descriptor distance to a friendly 0–100 similarity. 0.5 is our match threshold.
export function matchScore(d: number): number {
  return Math.max(0, Math.min(100, Math.round((1 - d / 1.0) * 100)));
}
export const MATCH_THRESHOLD = 0.5;
