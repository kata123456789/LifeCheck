// Tiny persistence layer with a synchronous API (the views read it directly).
//
// - Supabase mode: initStore() loads everything from GET /api/state, reads are
//   served from memory, and every write is also sent to POST /api/db (in order,
//   in the background). The server holds the Supabase key.
// - Local mode (no Supabase configured, or server unreachable): localStorage,
//   so self-service and agent modes share one "backend" in the same browser.
import type { AgentLoginResponse, DbOp, StateResponse, StatusCode, UssdBooking, UssdReport, UssdSms } from "../../shared/types.ts";
import { AGENTS, PENSIONERS, pensionerById, statusFrom } from "../../shared/registry.ts";
import type { AgentSession, Pensioner, SmsLog, VerificationRecord } from "./types.ts";

const KEY = "lifecheck.v1";

export type StoreMode = "supabase" | "local";
let mode: StoreMode = "local";
let lastError = "";
export const storeMode = (): StoreMode => mode;
/** Last write or sync error in Supabase mode ("" when fine). */
export const storeError = (): string => lastError;

const listeners = new Set<() => void>();
/** Called after a background write fails or succeeds again, to refresh the status badge. */
export const onStoreStatus = (fn: () => void): void => void listeners.add(fn);
const setError = (msg: string) => { if (msg !== lastError) { lastError = msg; listeners.forEach((fn) => fn()); } };

interface State {
  verifications: VerificationRecord[];
  faces: Record<string, number[]>;
  voices?: Record<string, number[]>;
  voiceSamples?: Record<string, string>;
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
  if (mode === "supabase") return; // memory is a cache of the database
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* ignore */ }
}

async function post<T>(path: string, body: object, timeoutMs = 15000): Promise<T> {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  const data = await res.json().catch(() => ({})) as T & { error?: string };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// Writes go out one at a time so the database sees them in the order they happened.
let queue: Promise<unknown> = Promise.resolve();
function write(op: DbOp): Promise<unknown> {
  if (mode !== "supabase") return Promise.resolve();
  queue = queue.then(() => post("/api/db", op)).then(
    () => setError(""),
    (e: unknown) => { console.error("Supabase write failed", op.op, e); setError(e instanceof Error ? e.message : String(e)); },
  );
  return queue;
}

function apply(s: Extract<StateResponse, { db: "supabase" }>): void {
  // Same arrays the rest of the app imports, refreshed in place.
  PENSIONERS.splice(0, PENSIONERS.length, ...s.pensioners);
  AGENTS.splice(0, AGENTS.length, ...s.agents.map((a) => ({ ...a, pin: "" })));
  state = {
    verifications: s.verifications as unknown as VerificationRecord[],
    faces: s.faces,
    voices: s.voices ?? {},
    voiceSamples: state.voiceSamples,
    sms: s.sms,
    faceFailures: s.faceFailures,
    ussd: s.ussd,
  };
}

let lastSnapshot = "";
/** Loads shared data from Supabase (through the server). Falls back to localStorage. */
export async function initStore(timeoutMs = 6000): Promise<StoreMode> {
  try {
    const res = await fetch("/api/state", { signal: AbortSignal.timeout(timeoutMs) });
    const s = await res.json() as StateResponse & { error?: string };
    if (!res.ok) throw new Error(s.error || `HTTP ${res.status}`);
    if (s.db === "supabase") {
      mode = "supabase";
      lastSnapshot = JSON.stringify(s);
      apply(s);
      setError("");
    }
  } catch (e) {
    console.warn("Shared storage unavailable, using this browser's storage", e);
    setError(e instanceof Error ? e.message : String(e));
  }
  return mode;
}

/** Re-fetches shared data (after this browser's pending writes). True if anything changed. */
export async function sync(): Promise<boolean> {
  if (mode !== "supabase") return false;
  await queue;
  try {
    const res = await fetch("/api/state", { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return false;
    const text = await res.text();
    if (text === lastSnapshot) return false;
    const s = JSON.parse(text) as StateResponse;
    if (s.db !== "supabase") return false;
    lastSnapshot = text;
    apply(s);
    return true;
  } catch { return false; }
}

/** Local mode: clears this browser. Supabase mode: reloads the demo seed for everyone. */
export async function resetDemo(): Promise<void> {
  if (mode === "supabase") {
    await queue;
    await post("/api/db", { op: "reset" } satisfies DbOp, 30000);
    await initStore();
    return;
  }
  state = fresh();
  save();
}

/** Agent login is checked on the server, so PINs from the database never reach the browser. */
export async function agentLogin(id: string, pin: string): Promise<AgentSession | null> {
  const r = await post<AgentLoginResponse>("/api/agent-login", { id, pin });
  return r.agent;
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
  write({ op: "enrollFace", pensionerId, descriptor: state.faces[pensionerId] });
}

export function getVoice(pensionerId: string): number[] | null {
  return state.voices?.[pensionerId] || null;
}

export function getVoiceSample(pensionerId: string): string | null {
  return state.voiceSamples?.[pensionerId] || null;
}

export function enrollVoice(pensionerId: string, embedding: ArrayLike<number>, audioUrl?: string, enrolledBy?: string): void {
  const vec = Array.from(embedding);
  state.voices ||= {};
  state.voices[pensionerId] = vec;
  if (audioUrl) {
    state.voiceSamples ||= {};
    state.voiceSamples[pensionerId] = audioUrl;
  }
  save();
  write({ op: "enrollVoice", pensionerId, embedding: vec, ...(enrolledBy ? { enrolledBy } : {}) });
}

export function clearVoice(pensionerId: string): void {
  if (state.voices && pensionerId in state.voices) delete state.voices[pensionerId];
  if (state.voiceSamples && pensionerId in state.voiceSamples) delete state.voiceSamples[pensionerId];
  save();
  write({ op: "clearVoice", pensionerId });
}

export function addVerification(rec: VerificationRecord): VerificationRecord {
  state.verifications.push(rec);
  save();
  write({ op: "addVerification", record: rec as unknown as Record<string, unknown> });
  return rec;
}

export function allVerifications(): VerificationRecord[] {
  return [...state.verifications].reverse();
}

export function addSms(msg: SmsLog): void {
  state.sms.push(msg);
  save();
  write({ op: "addSms", channel: "web", ...msg });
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
  write({ op: "faceFailure", pensionerId });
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
  if (v) {
    Object.assign(v, patch);
    save();
    const rv = patch.review;
    if (rv && (rv.status === "approved" || rv.status === "rejected") && rv.by && rv.at) {
      write({ op: "updateVerification", ref, review: { status: rv.status, by: rv.by, at: rv.at } });
    }
  }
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
  if (u.bookings.some((x) => x.ref === b.ref)) return;
  u.bookings.push(b);
  save();
  write({ op: "ussdBooking", booking: b });
}
export function addUssdReport(r: UssdReport): void {
  const u = ussdState();
  if (u.reports.some((x) => x.ref === r.ref)) return;
  u.reports.push(r);
  save();
  write({ op: "ussdReport", report: r });
}
export function addUssdSms(m: UssdSms): void {
  const at = new Date().toISOString();
  ussdState().sms.push({ ...m, at });
  save();
  write({ op: "addSms", channel: "ussd", to: m.to, text: m.text, at, ai: m.ai });
}
export const ussdSmsFor = (phone: string) => ussdState().sms.filter((m) => m.to === phone).reverse();
export const ussdBookings = () => [...ussdState().bookings].reverse();
export const ussdReports = () => [...ussdState().reports].reverse();
