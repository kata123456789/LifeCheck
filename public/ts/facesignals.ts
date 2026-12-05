// Pure, DOM-free signal processing for the liveness checks, so it can be unit
// tested in Node. liveness.ts feeds it per-frame measurements from whichever
// face engine is running (MediaPipe Face Landmarker, or face-api.js fallback).

export type Pt = { x: number; y: number };

const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * Eye aspect ratio (Soukupová & Čech) from six eye points ordered
 * [outer corner, upper 1, upper 2, inner corner, lower 2, lower 1].
 * About 0.25–0.35 open, below ~0.15 closed — but it varies a lot per person.
 */
export function eyeAspectRatio(p: Pt[]): number {
  const w = dist(p[0], p[3]);
  return w > 0 ? (dist(p[1], p[5]) + dist(p[2], p[4])) / (2 * w) : 0;
}

/**
 * Horizontal head-turn proxy in raw (unmirrored) image coordinates: where the
 * nose tip sits between the two sides of the face. 0.5 = facing the camera;
 * the subject turning to THEIR left moves the nose toward image-right (> 0.5).
 */
export function yawRatio(nose: Pt, imageLeftEdge: Pt, imageRightEdge: Pt): number {
  const w = imageRightEdge.x - imageLeftEdge.x;
  return w !== 0 ? (nose.x - imageLeftEdge.x) / w : 0.5;
}

export interface BlinkOptions {
  /** Eyes count as closed when openness drops below baseline × this. */
  closeRatio?: number;
  /** …and count as reopened once openness climbs back above baseline × this. */
  reopenRatio?: number;
  /** Also count as closed below this absolute openness (null = relative only). */
  absClosed?: number | null;
  /** A closure shorter than this (first closed sample → reopen) is treated as noise. */
  minClosedMs?: number;
  /** Open-eye samples needed before the baseline is trusted. */
  warmupSamples?: number;
}

export type BlinkState = "warming" | "open" | "closed" | "done";

/**
 * Detects a deliberate close-then-open of the eyes from a per-frame
 * "openness" signal (bigger = more open; any scale).
 *
 * Why adaptive: a fixed EAR threshold fails for hooded or narrow eyes, glasses
 * and older faces, which is exactly our users. Instead we learn each person's
 * open-eye level (a high percentile of recent frontal frames, so the closure
 * itself never drags the baseline down) and look for a relative drop with
 * hysteresis, then a reopen.
 */
export class BlinkDetector {
  private readonly o: Required<BlinkOptions>;
  private window: number[] = [];
  private closedAt: number | null = null;
  state: BlinkState = "warming";
  /** Lowest openness seen relative to baseline (1 = fully open). For metrics. */
  minRatio = 1;
  baseline: number | null = null;

  constructor(opts: BlinkOptions = {}) {
    this.o = { closeRatio: 0.6, reopenRatio: 0.8, absClosed: null, minClosedMs: 60, warmupSamples: 4, ...opts };
  }

  /** Forget any closure in progress (keeps the learned baseline). */
  rearm(): void {
    this.state = this.baseline != null ? "open" : "warming";
    this.closedAt = null;
    this.minRatio = 1;
  }

  /**
   * Feed one frame. `frontal` = head roughly facing the camera; only frontal,
   * open-looking frames update the baseline (a turned or tilted head changes
   * the eye shape). Returns the state after this sample.
   */
  feed(openness: number, t: number, frontal = true): BlinkState {
    if (this.state === "done" || !Number.isFinite(openness)) return this.state;
    const base = this.baseline;

    if (base != null && base > 0) {
      const ratio = openness / base;
      this.minRatio = Math.min(this.minRatio, ratio);
      const closed = ratio < this.o.closeRatio || (this.o.absClosed != null && openness < this.o.absClosed);
      if (this.state === "open" && closed) {
        this.state = "closed";
        this.closedAt = t;
        return this.state;
      }
      if (this.state === "closed") {
        if (ratio > this.o.reopenRatio) {
          if (t - (this.closedAt ?? t) >= this.o.minClosedMs) this.state = "done";
          else { this.state = "open"; this.closedAt = null; } // one-frame glitch, ignore
        }
        return this.state;
      }
    }

    // Learn the open-eye level. Skip samples that already look like a closure.
    if (frontal && (base == null || openness > base * this.o.reopenRatio)) {
      this.window.push(openness);
      if (this.window.length > 30) this.window.shift();
      if (this.window.length >= this.o.warmupSamples) {
        const sorted = [...this.window].sort((a, b) => a - b);
        this.baseline = sorted[Math.floor((sorted.length - 1) * 0.75)];
        if (this.state === "warming") this.state = "open";
      }
    }
    return this.state;
  }
}

/** Requires a condition to stay true for `ms` before it counts. */
export class Hold {
  private since: number | null = null;
  private readonly ms: number;
  constructor(ms: number) { this.ms = ms; }
  update(cond: boolean, t: number): boolean {
    if (!cond) { this.since = null; return false; }
    this.since ??= t;
    return t - this.since >= this.ms;
  }
  reset(): void { this.since = null; }
}
