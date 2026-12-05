// Tiny persistence layer. Uses localStorage so both modes (self-service and
// agent) share one "backend" in the same browser during a demo.
import type { StatusCode } from "../../shared/types.ts";
import { PENSIONERS, VALID_DAYS, GRACE_DAYS } from "./data.ts";
import type { Pensioner, SmsLog, VerificationRecord } from "./types.ts";

const KEY = "lifecheck.v1";

interface State {
  verifications: VerificationRecord[];
  faces: Record<string, number[]>;
  sms: SmsLog[];
  faceFailures?: Record<string, number>;
}

const fresh = (): State => ({ verifications: [], faces: {}, sms: [] });

function load(): State {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw) as State;
  } catch { /* storage blocked: fall through to fresh state */ }
  return fresh();
}

let state = load();

function save(): void {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* ignore */ }
}

export function resetDemo(): void {
  state = fresh();
  save();
}

const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

export function findPensioner(query: string): Pensioner | null {
  const q = norm(query);
  if (!q) return null;
  return PENSIONERS.find((p) => norm(p.id) === q || norm(p.pensionNo) === q) || null;
}

export function searchPensioners(query: string): Pensioner[] {
  const q = query.trim().toLowerCase();
  if (!q) return PENSIONERS;
  const nq = norm(query);
  return PENSIONERS.filter(
    (p) => p.name.toLowerCase().includes(q) || norm(p.id).includes(nq) || norm(p.pensionNo).includes(nq)
  );
}

export function lastVerification(p: Pensioner): VerificationRecord | null {
  const v = state.verifications.filter((x) => x.pensionerId === p.id && x.review?.status !== "rejected");
  return v.length ? v[v.length - 1] : null;
}

const DAY = 86400000;

export interface PensionStatus {
  code: StatusCode;
  last: Date;
  due: Date;
  suspendOn: Date;
  lastRecord: VerificationRecord | null;
}

export function statusOf(p: Pensioner, now = new Date()): PensionStatus {
  const lv = lastVerification(p);
  const last = lv ? new Date(lv.timestamp) : new Date(p.lastVerified);
  const due = new Date(last.getTime() + VALID_DAYS * DAY);
  const suspendOn = new Date(due.getTime() + GRACE_DAYS * DAY);
  let code: StatusCode = "valid";
  if (now > suspendOn) code = "suspended";
  else if (now > due) code = "overdue";
  else if (due.getTime() - now.getTime() < 30 * DAY) code = "due";
  return { code, last, due, suspendOn, lastRecord: lv };
}

export function getFace(pensionerId: string): number[] | null {
  return state.faces[pensionerId] || null;
}

export function enrollFace(pensionerId: string, descriptor: ArrayLike<number>): void {
  state.faces[pensionerId] = Array.from(descriptor);
  save();
}

export function addVerification(rec: VerificationRecord): VerificationRecord {
  state.verifications.push(rec);
  save();
  return rec;
}

export function allVerifications(): VerificationRecord[] {
  return [...state.verifications].reverse();
}

export function addSms(msg: SmsLog): void {
  state.sms.push(msg);
  save();
}

export function newRef(): string {
  const n = Math.floor(Math.random() * 1e6).toString().padStart(6, "0");
  return `PL-${new Date().getFullYear()}-${n}`;
}

// ---- added for AI features ------------------------------------------------
export function recordFaceFailure(pensionerId: string): void {
  state.faceFailures ||= {};
  state.faceFailures[pensionerId] = (state.faceFailures[pensionerId] || 0) + 1;
  save();
}
export function faceFailures(pensionerId: string): number {
  return state.faceFailures?.[pensionerId] || 0;
}

export function agentCounts(agentId: string, now = Date.now()): { lastHour: number; today: number } {
  const mine = state.verifications.filter((v) => v.agent?.id === agentId);
  const startOfDay = new Date(now); startOfDay.setHours(0, 0, 0, 0);
  return {
    lastHour: mine.filter((v) => now - new Date(v.timestamp).getTime() < 3600000).length,
    today: mine.filter((v) => new Date(v.timestamp) >= startOfDay).length,
  };
}

export function updateVerification(ref: string, patch: Partial<VerificationRecord>): VerificationRecord | undefined {
  const v = state.verifications.find((x) => x.ref === ref);
  if (v) { Object.assign(v, patch); save(); }
  return v;
}

export function pendingReviews(): VerificationRecord[] {
  return state.verifications.filter((v) => v.review?.status === "pending").reverse();
}
