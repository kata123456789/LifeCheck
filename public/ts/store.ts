// Tiny persistence layer. Uses localStorage so both modes (self-service and
// agent) share one "backend" in the same browser during a demo.
import type { StatusCode, UssdBooking, UssdReport, UssdSms } from "../../shared/types.ts";
import { PENSIONERS, pensionerById, statusFrom } from "../../shared/registry.ts";
import type { Pensioner, SmsLog, VerificationRecord } from "./types.ts";

const KEY = "lifecheck.v1";

interface State {
  verifications: VerificationRecord[];
  faces: Record<string, number[]>;
  sms: SmsLog[];
  faceFailures?: Record<string, number>;
  ussd?: { bookings: UssdBooking[]; reports: UssdReport[]; sms: (UssdSms & { at: string })[] };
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

export const findPensioner = (query: string): Pensioner | null => pensionerById(query);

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
  return { ...statusFrom(last, now), last, lastRecord: lv };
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

// ---- USSD channel (basic phones) -------------------------------------------
const ussdState = () => (state.ussd ||= { bookings: [], reports: [], sms: [] });

/** Last verification per pensioner, sent with USSD requests so both channels show the same status. */
export function lastVerifiedMap(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of PENSIONERS) { const v = lastVerification(p); if (v) out[p.id] = v.timestamp; }
  return out;
}

export function addUssdBooking(b: UssdBooking): void {
  const u = ussdState();
  if (!u.bookings.some((x) => x.ref === b.ref)) u.bookings.push(b);
  save();
}
export function addUssdReport(r: UssdReport): void {
  const u = ussdState();
  if (!u.reports.some((x) => x.ref === r.ref)) u.reports.push(r);
  save();
}
export function addUssdSms(m: UssdSms): void {
  ussdState().sms.push({ ...m, at: new Date().toISOString() });
  save();
}
export const ussdSmsFor = (phone: string) => ussdState().sms.filter((m) => m.to === phone).reverse();
export const ussdBookings = () => [...ussdState().bookings].reverse();
export const ussdReports = () => [...ussdState().reports].reverse();
