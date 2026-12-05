// Browser-side domain types. Type-only: erased when served, never fetched.
import type { Agent, Channel, Gps, IdDocumentStatus, Offline, RiskResponse } from "../../shared/types.ts";

// Registry types live in shared/types.ts (the server uses them for USSD).
export type { Agent, Pensioner } from "../../shared/types.ts";

/** The logged-in agent kept in sessionStorage (no PIN). */
export type AgentSession = Omit<Agent, "pin">;

export type Challenge = "blink" | "left" | "right" | "smile" | "center";

export interface LivenessMetrics {
  /** Which on-device face engine ran the challenges. */
  engine?: "mediapipe" | "faceapi";
  frames?: number;
  /** Deepest eye closure during the blink, as a fraction of the open-eye level (lower = more closed). */
  blinkDepth?: number | null;
  blinkMinEar?: number | null;
  maxYawLeft?: number;
  maxYawRight?: number;
  maxHappy?: number;
  continuity?: number;
  note?: string;
}

export type LivenessResult =
  | { ok: false; reason: string; challenges?: Challenge[] }
  | LivenessPass;

export interface LivenessPass {
  ok: true;
  simulated: boolean;
  challenges: Challenge[];
  descriptor: number[] | null;
  snapshot: string | null;
  metrics: LivenessMetrics;
  attempts?: number;
}

export interface FaceDecision {
  verdict: "pass" | "fail";
  label: string;
  score: number | null;
  enrolled?: boolean;
  distance?: number;
}

export type ReviewStatus = "pending" | "auto_approved" | "approved" | "rejected";

export interface Review {
  status: ReviewStatus;
  by?: string;
  at?: string;
}

export interface VerificationRecord {
  ref: string;
  pensionerId: string;
  pensionerName: string;
  timestamp: string;
  validUntil: string;
  challenges: Challenge[];
  simulated: boolean;
  attempts: number;
  face: FaceDecision;
  snapshot: string | null;
  device: string;
  channel: Channel;
  agent?: { id: string; name: string; branch: string };
  gps?: Gps;
  idCheck?: IdDocumentStatus;
  risk: RiskResponse | Offline | null;
  review: Review;
}

export interface SmsLog {
  to: string;
  text: string;
  at: string;
}
