// Supabase storage, server side only. Talks to Supabase's REST API (PostgREST)
// with plain fetch, so there is still no runtime dependency. The secret key
// stays on the server: the browser only ever talks to /api/state and /api/db.
//
// Without SUPABASE_URL + SUPABASE_SECRET_KEY the app keeps working: the
// browser falls back to localStorage, as before.
import { AGENTS, DEMO_AGENTS, DEMO_PENSIONERS, PENSIONERS } from "../shared/registry.ts";
import type { Agent, DbOp, Pensioner, StateResponse, UssdBooking, UssdReport } from "../shared/types.ts";
import { buildSeed } from "./seed.ts";

export const dbConfig = {
  url: (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, ""),
  // New-style secret key (sb_secret_...) or the legacy service_role JWT.
  key: (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim(),
  timeoutMs: Number(process.env.SUPABASE_TIMEOUT_MS || 10000),
};

export const dbEnabled = (): boolean => !!(dbConfig.url && dbConfig.key);
if (dbConfig.key.startsWith("sb_publishable_")) console.warn("SUPABASE_SECRET_KEY holds the publishable key: use a secret key (sb_secret_...), or every database call will be refused.");

export class DbError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, msg: string) { super(msg); this.status = status; this.code = code; }
}

function headers(prefer?: string): Record<string, string> {
  const h: Record<string, string> = { apikey: dbConfig.key, "content-type": "application/json" };
  // sb_secret_ keys are not JWTs: they go in `apikey` only. Legacy keys also need the Bearer header.
  if (!dbConfig.key.startsWith("sb_")) h.authorization = `Bearer ${dbConfig.key}`;
  if (prefer) h.prefer = prefer;
  return h;
}

/** One PostgREST call. `path` is e.g. "verifications?select=record&order=verified_at.desc". */
export async function rest<T = unknown>(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown, prefer?: string): Promise<T> {
  if (!dbEnabled()) throw new DbError(503, "not_configured", "Supabase is not configured");
  let res: Response;
  try {
    res = await fetch(`${dbConfig.url}/rest/v1/${path}`, {
      method,
      headers: headers(prefer),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(dbConfig.timeoutMs),
    });
  } catch (e) {
    throw new DbError(502, "unreachable", `Supabase unreachable: ${e instanceof Error ? e.message : String(e)}`);
  }
  const text = await res.text();
  if (!res.ok) {
    let code = String(res.status), msg = text.slice(0, 300);
    try { const j = JSON.parse(text) as { code?: string; message?: string }; code = j.code || code; msg = j.message || msg; } catch { /* not JSON */ }
    // PGRST205 / 42P01: table missing -> schema.sql has not been run yet.
    if (code === "PGRST205" || code === "42P01") msg = "Supabase tables missing: run supabase/schema.sql in the SQL editor, then npm run db:seed";
    // 42501: tables exist but the role has no grants (newer projects): the grants are at the end of schema.sql.
    if (code === "42501") msg = `${msg}. Re-run supabase/schema.sql (it grants the server's role access), then npm run db:seed`;
    throw new DbError(502, code, msg);
  }
  return (text ? JSON.parse(text) : null) as T;
}

const UPSERT = "resolution=merge-duplicates,return=minimal";

// ---------------------------------------------------------------------------
// Row mapping (snake_case columns <-> app types)
// ---------------------------------------------------------------------------
interface PensionerRow { id: string; pension_no: string; name: string; dob: string; district: string; phone: string; pay_point: string; last_verified: string }
interface AgentRow { id: string; pin: string; name: string; branch: string; lat: number; lng: number }

const pensionerToRow = (p: Pensioner): PensionerRow => ({
  id: p.id, pension_no: p.pensionNo, name: p.name, dob: p.dob, district: p.district, phone: p.phone, pay_point: p.payPoint, last_verified: p.lastVerified,
});
const rowToPensioner = (r: PensionerRow): Pensioner => ({
  id: r.id, pensionNo: r.pension_no, name: r.name, dob: r.dob, district: r.district, phone: r.phone, payPoint: r.pay_point, lastVerified: r.last_verified,
});
const rowToAgent = (r: AgentRow): Agent => ({ id: r.id, pin: r.pin, name: r.name, branch: r.branch, lat: r.lat, lng: r.lng });

const bookingToRow = (b: UssdBooking) => ({
  ref: b.ref, kind: b.kind, pensioner_id: b.pensionerId, pensioner_name: b.pensionerName, phone: b.phone, district: b.district, place: b.place ?? null, booked_at: b.at,
});
const reportToRow = (r: UssdReport) => ({
  ref: r.ref, pensioner_id: r.pensionerId, pensioner_name: r.pensionerName, phone: r.phone, text: r.text, category: r.category,
  urgency: r.urgency, summary: r.summary, reported_at: r.at, ai: r.ai,
});

/** A verification record as a row: searchable columns plus the full record as JSON. */
export function verificationToRow(rec: Record<string, unknown>) {
  const review = rec.review as { status?: string } | undefined;
  const agent = rec.agent as { id?: string } | undefined;
  const risk = rec.risk as { risk_level?: string } | null | undefined;
  return {
    ref: String(rec.ref),
    pensioner_id: String(rec.pensionerId),
    pensioner_name: String(rec.pensionerName ?? ""),
    verified_at: String(rec.timestamp),
    valid_until: String(rec.validUntil),
    channel: String(rec.channel ?? "self"),
    agent_id: agent?.id ?? null,
    review_status: review?.status ?? "pending",
    risk_level: risk?.risk_level ?? null,
    record: rec,
  };
}

// ---------------------------------------------------------------------------
// Registry: pensioners and agents live in Supabase when it is configured.
// The shared arrays are refreshed in place so the sync lookups the USSD menu
// uses (pensionerByPhone, agentById, ...) see the database rows.
// ---------------------------------------------------------------------------
let registryAt = 0;
const REGISTRY_TTL = 30000;

export async function loadRegistry(force = false): Promise<void> {
  if (!dbEnabled() || (!force && Date.now() - registryAt < REGISTRY_TTL)) return;
  const [ps, as] = await Promise.all([
    rest<PensionerRow[]>("GET", "pensioners?select=*&order=name"),
    rest<AgentRow[]>("GET", "agents?select=*&order=id"),
  ]);
  // An empty table (not seeded yet) keeps the built-in demo registry.
  PENSIONERS.splice(0, PENSIONERS.length, ...(ps.length ? ps.map(rowToPensioner) : DEMO_PENSIONERS));
  AGENTS.splice(0, AGENTS.length, ...(as.length ? as.map(rowToAgent) : DEMO_AGENTS));
  registryAt = Date.now();
}

// ---------------------------------------------------------------------------
// Whole demo state for the browser (agent PINs are never sent)
// ---------------------------------------------------------------------------
type SharedState = Extract<StateResponse, { db: "supabase" }>;

export async function getState(): Promise<SharedState> {
  await loadRegistry(true);
  const [vs, faces, voices, fails, sms, bookings, reports] = await Promise.all([
    rest<{ record: Record<string, unknown> }[]>("GET", "verifications?select=record&order=verified_at.asc&limit=500"),
    rest<{ pensioner_id: string; descriptor: number[] }[]>("GET", "face_templates?select=pensioner_id,descriptor"),
    rest<{ pensioner_id: string; embedding: number[] }[]>("GET", "voice_templates?select=pensioner_id,embedding").catch(() => []),
    rest<{ pensioner_id: string; count: number }[]>("GET", "face_failures?select=pensioner_id,count"),
    rest<{ channel: string; phone: string; body: string; sent_at: string; ai: unknown }[]>("GET", "sms_log?select=channel,phone,body,sent_at,ai&order=sent_at.asc&limit=500"),
    rest<(ReturnType<typeof bookingToRow>)[]>("GET", "ussd_bookings?select=*&order=booked_at.asc"),
    rest<(ReturnType<typeof reportToRow>)[]>("GET", "ussd_reports?select=*&order=reported_at.asc"),
  ]);
  return {
    db: "supabase",
    pensioners: [...PENSIONERS],
    agents: AGENTS.map(({ pin: _pin, ...a }) => a),
    verifications: vs.map((v) => v.record),
    faces: Object.fromEntries(faces.map((f) => [f.pensioner_id, f.descriptor])),
    voices: Object.fromEntries(voices.map((v) => [v.pensioner_id, v.embedding])),
    faceFailures: Object.fromEntries(fails.map((f) => [f.pensioner_id, f.count])),
    sms: sms.filter((m) => m.channel === "web").map((m) => ({ to: m.phone, text: m.body, at: m.sent_at })),
    ussd: {
      bookings: bookings.map((b) => ({
        ref: b.ref, kind: b.kind, pensionerId: b.pensioner_id, pensionerName: b.pensioner_name, phone: b.phone, district: b.district,
        ...(b.place ? { place: b.place } : {}), at: b.booked_at,
      })),
      reports: reports.map((r) => ({
        ref: r.ref, pensionerId: r.pensioner_id, pensionerName: r.pensioner_name, phone: r.phone, text: r.text, category: r.category,
        urgency: r.urgency, summary: r.summary, at: r.reported_at, ai: r.ai,
      })),
      sms: sms.filter((m) => m.channel === "ussd").map((m) => ({ to: m.phone, text: m.body, at: m.sent_at, ai: (m.ai ?? { source: "template" }) as SharedState["ussd"]["sms"][number]["ai"] })),
    },
  };
}

/** Latest accepted verification per pensioner, so the USSD menu shows the same status as the web app. */
export async function lastVerifiedMap(): Promise<Record<string, string>> {
  const rows = await rest<{ pensioner_id: string; verified_at: string }[]>(
    "GET", "verifications?select=pensioner_id,verified_at&review_status=neq.rejected&order=verified_at.asc&limit=1000");
  return Object.fromEntries(rows.map((r) => [r.pensioner_id, r.verified_at]));
}

export async function agentLogin(id: string, pin: string): Promise<Omit<Agent, "pin"> | null> {
  await loadRegistry();
  const a = AGENTS.find((x) => x.id === id.trim().toUpperCase() && x.pin === pin);
  if (!a) return null;
  const { pin: _pin, ...rest } = a;
  return rest;
}

// ---------------------------------------------------------------------------
// Writes from the browser (already validated by validateDbOp in logic.ts)
// ---------------------------------------------------------------------------
export async function applyOp(op: DbOp): Promise<void> {
  const enc = encodeURIComponent;
  switch (op.op) {
    case "addVerification":
      return void await rest("POST", "verifications", verificationToRow(op.record), UPSERT);
    case "updateVerification": {
      const rows = await rest<{ record: Record<string, unknown> }[]>("GET", `verifications?select=record&ref=eq.${enc(op.ref)}`);
      if (!rows[0]) return;
      const rec = { ...rows[0].record, review: op.review };
      return void await rest("PATCH", `verifications?ref=eq.${enc(op.ref)}`, { review_status: op.review.status, record: rec }, "return=minimal");
    }
    case "enrollFace":
      return void await rest("POST", "face_templates", { pensioner_id: op.pensionerId, descriptor: op.descriptor, enrolled_at: new Date().toISOString() }, UPSERT);
    case "enrollVoice":
      return void await rest("POST", "voice_templates", {
        pensioner_id: op.pensionerId,
        embedding: op.embedding,
        enrolled_by: op.enrolledBy ?? null,
        enrolled_at: new Date().toISOString(),
      }, UPSERT);
    case "clearVoice":
      return void await rest("DELETE", `voice_templates?pensioner_id=eq.${enc(op.pensionerId)}`);
    case "faceFailure": {
      const rows = await rest<{ count: number }[]>("GET", `face_failures?select=count&pensioner_id=eq.${enc(op.pensionerId)}`);
      return void await rest("POST", "face_failures", { pensioner_id: op.pensionerId, count: (rows[0]?.count ?? 0) + 1, updated_at: new Date().toISOString() }, UPSERT);
    }
    case "addSms":
      return void await rest("POST", "sms_log", { channel: op.channel, phone: op.to, body: op.text, sent_at: op.at, ai: op.ai ?? null }, "return=minimal");
    case "ussdBooking":
      return void await rest("POST", "ussd_bookings", bookingToRow(op.booking), UPSERT);
    case "ussdReport":
      return void await rest("POST", "ussd_reports", reportToRow(op.report), UPSERT);
    case "reset":
      return seedDemo();
  }
}

// ---------------------------------------------------------------------------
// Demo seed: wipes every table and loads the demo data (dates relative to now)
// ---------------------------------------------------------------------------
export async function seedDemo(now = new Date()): Promise<void> {
  const seed = buildSeed(now);
  // Children first (they reference pensioners). PostgREST needs a filter on DELETE.
  await Promise.all([
    rest("DELETE", "verifications?ref=not.is.null"),
    rest("DELETE", "face_templates?pensioner_id=not.is.null"),
    rest("DELETE", "voice_templates?pensioner_id=not.is.null").catch(() => {}),
    rest("DELETE", "face_failures?pensioner_id=not.is.null"),
    rest("DELETE", "sms_log?id=not.is.null"),
    rest("DELETE", "ussd_bookings?ref=not.is.null"),
    rest("DELETE", "ussd_reports?ref=not.is.null"),
  ]);
  await Promise.all([rest("DELETE", "pensioners?id=not.is.null"), rest("DELETE", "agents?id=not.is.null")]);
  await Promise.all([
    rest("POST", "pensioners", seed.pensioners.map(pensionerToRow), UPSERT),
    rest("POST", "agents", seed.agents, UPSERT),
  ]);
  await Promise.all([
    rest("POST", "verifications", seed.verifications.map((v) => verificationToRow(v as unknown as Record<string, unknown>)), UPSERT),
    rest("POST", "face_failures", Object.entries(seed.faceFailures).map(([pensioner_id, count]) => ({ pensioner_id, count, updated_at: now.toISOString() })), UPSERT),
    rest("POST", "sms_log", seed.sms.map((m) => ({ channel: m.channel, phone: m.to, body: m.text, sent_at: m.at, ai: m.ai ?? null })), "return=minimal"),
    rest("POST", "ussd_bookings", seed.bookings.map(bookingToRow), UPSERT),
    rest("POST", "ussd_reports", seed.reports.map(reportToRow), UPSERT),
  ]);
  registryAt = 0;
}
