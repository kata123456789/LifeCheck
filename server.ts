// LifeCheck server: serves the web app and proxies AI tasks to CAIMEx.
// The CAIMEx API key stays on the server and never reaches the browser.
//
//   node server.ts            -> http://localhost:3000
//
// On Vercel the same `handle` function runs as a serverless function
// (see scripts/vercel-build.ts), so nothing listens on a port there.
//
import "./server/env.ts";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as caimex from "./server/caimex.ts";
import * as hf from "./server/hf.ts";
import * as P from "./server/prompts.ts";
import * as L from "./server/logic.ts";
import * as U from "./server/ussd.ts";
import * as DB from "./server/db.ts";
import { validateDbOp } from "./server/dbops.ts";
import { toJavaScript } from "./server/transpile.ts";
import type {
  AgentLoginResponse, AiLogResponse, AiMeta, AiRisk, AssistRequest, AssistResponse, HealthResponse, IdCheckRequest, IdCheckResponse,
  IdExtract, Lang, Loose, RiskContext, RiskResponse, SmsFacts, SmsRequest, SmsResponse, StateResponse, UssdRequest, UssdResponse,
  VoiceRelevance, VoiceScoreRequest, VoiceScoreResponse, VoiceTranscribeRequest, VoiceTranscribeResponse, VoiceTurnRequest, VoiceTurnResponse,
} from "./shared/types.ts";

const PORT = Number(process.env.PORT || 3000);
const ROOT = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(ROOT, "public");
// Browser-safe shared modules (no Node APIs, no secrets) served beside public/.
const SHARED_FOR_BROWSER = new Set(["/shared/places.ts", "/shared/registry.ts"]);
const MAX_BODY = 3 * 1024 * 1024; // ID photo as data URL

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".ts": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg",
  ".svg": "image/svg+xml", ".ico": "image/x-icon",
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
class HttpError extends Error {
  status: number;
  constructor(status: number, msg: string) { super(msg); this.status = status; }
}

function send(res: ServerResponse, status: number, obj: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(obj));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req as AsyncIterable<Buffer>) {
    size += c.length;
    if (size > MAX_BODY) throw new HttpError(413, "Request too large");
    chunks.push(c);
  }
  let body: unknown;
  try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); }
  catch { throw new HttpError(400, "Invalid JSON"); }
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new HttpError(400, "JSON body must be an object");
  return body as Record<string, unknown>;
}

// Simple per-IP rate limit: 30/min for AI endpoints (protects the CAIMEx
// budget), a looser one for storage writes.
const buckets = new Map<string, { n: number; reset: number }>();
const STORAGE_PATHS = new Set(["/api/db", "/api/agent-login"]);
function rateLimit(ip: string, limit = 30, windowMs = 60000): void {
  const now = Date.now();
  const b = buckets.get(ip) || { n: 0, reset: now + windowMs };
  if (now > b.reset) { b.n = 0; b.reset = now + windowMs; }
  b.n++;
  buckets.set(ip, b);
  if (b.n > limit) throw new HttpError(429, "Too many requests, slow down");
}

const aiMeta = (source: AiMeta["source"], extra: Partial<AiMeta> = {}): AiMeta => ({ source, promptVersion: P.PROMPT_VERSION, ...extra });
const LANGS: Lang[] = ["en", "sn", "nd"];
const pickLang = (v: unknown): Lang => (LANGS.includes(v as Lang) ? (v as Lang) : "en");

// ---------------------------------------------------------------------------
// API handlers. Bodies are untrusted, hence Loose<...>.
// ---------------------------------------------------------------------------
type Handler = (body: Record<string, unknown>) => Promise<object>;

const api: Record<string, Handler> = {
  async "GET /api/health"(): Promise<HealthResponse> {
    const ping = await caimex.ping();
    return {
      caimex: { configured: caimex.enabled(), reachable: ping.ok, reason: ping.reason, baseUrl: caimex.config.baseUrl },
      models: { text: caimex.config.textModels, vision: caimex.config.visionModels },
      promptVersion: P.PROMPT_VERSION,
    };
  },

  async "GET /api/ai-log"(): Promise<AiLogResponse> {
    return { events: caimex.getAuditLog() };
  },

  // 1. ID card: vision model extracts, code compares.
  async "POST /api/id-check"(raw): Promise<IdCheckResponse> {
    const { image, record, demo } = raw as Loose<IdCheckRequest>;
    if (typeof image !== "string" || !/^data:image\/(jpeg|png|webp);base64,/.test(image)) throw new HttpError(400, "image must be a JPEG/PNG data URL");
    if (!record?.id || !record?.name) throw new HttpError(400, "record {id, name, dob} required");
    const rec = { id: String(record.id), name: String(record.name), dob: String(record.dob ?? "") };
    try {
      const r = await caimex.chatJson<IdExtract>({
        task: "id-check",
        models: caimex.config.visionModels,
        messages: [
          { role: "system", content: P.ID_EXTRACT_SYSTEM },
          { role: "user", content: P.idExtractUser(image) },
        ],
        validate: L.validateIdExtract,
        maxTokens: 400,
      });
      const cmp = L.compareIdToRecord(r.data, rec, { demo: demo === true });
      // Return masked values only; the image itself is never stored.
      return { ...cmp, extracted: { document_type: r.data.document_type, legibility: r.data.legibility }, ai: aiMeta("caimex", { model: r.model, latencyMs: r.latencyMs }) };
    } catch (e) {
      caimex.logEvent({ task: "id-check", outcome: "fallback", note: caimex.errorMessage(e) });
      return { verdict: "ai_unavailable", checks: [], warnings: ["Automatic ID reading is unavailable. Check the card by hand."], ai: aiMeta("fallback", { error: caimex.errorMessage(e) }) };
    }
  },

  // 2. Risk review: signals computed in code; AI explains; rules set a floor.
  async "POST /api/risk"(raw): Promise<RiskResponse> {
    const signals = L.computeSignals(raw as Loose<RiskContext>);
    const rules = L.rulesRisk(signals);
    try {
      const r = await caimex.chatJson<AiRisk>({
        task: "risk-review",
        models: caimex.config.textModels,
        messages: [
          { role: "system", content: P.RISK_SYSTEM },
          { role: "user", content: P.riskUser(signals) },
        ],
        validate: L.validateRisk,
        maxTokens: 500,
      });
      return { ...L.mergeRisk(r.data, rules, signals), signals, rules, ai: aiMeta("caimex", { model: r.model, latencyMs: r.latencyMs }) };
    } catch (e) {
      caimex.logEvent({ task: "risk-review", outcome: "fallback", note: caimex.errorMessage(e) });
      return {
        risk_level: rules.risk_level, risk_score: rules.risk_score, reasons: rules.reasons,
        recommended_action: rules.risk_level === "low" ? "approve" : "human_review",
        reviewer_summary: "Rules-based assessment (AI review unavailable).",
        guardrail: null, signals, rules, ai: aiMeta("fallback", { error: caimex.errorMessage(e) }),
      };
    }
  },

  // 3. Pensioner help chat.
  async "POST /api/assist"(raw): Promise<AssistResponse> {
    const body = raw as Loose<AssistRequest>;
    const lang = pickLang(body.lang);
    const messages = L.sanitizeChat(body.messages);
    const last = messages.at(-1);
    if (!last || last.role !== "user") throw new HttpError(400, "last message must be from user");
    const ctx = {
      first_name: String(body.context?.firstName || "").slice(0, 40) || undefined,
      proof_of_life_status: String(body.context?.status || "unknown").slice(0, 30),
      due_date: body.context?.due ? String(body.context.due) : undefined,
      payments_pause_on: body.context?.suspendOn ? String(body.context.suspendOn).slice(0, 30) : undefined,
      home_district: body.context?.district ? String(body.context.district).slice(0, 40) : undefined,
    };
    try {
      const r = await caimex.chatText({
        task: "assist",
        models: caimex.config.textModels,
        messages: [{ role: "system", content: P.assistSystem(lang, ctx) }, ...messages],
        maxTokens: 350,
      });
      return { reply: r.text, ai: aiMeta("caimex", { model: r.model, latencyMs: r.latencyMs }) };
    } catch (e) {
      caimex.logEvent({ task: "assist", outcome: "fallback", note: caimex.errorMessage(e) });
      return { reply: L.faqAnswer(last.content), ai: aiMeta("fallback", { error: caimex.errorMessage(e) }) };
    }
  },

  // 4. Localised SMS, validated to contain the exact facts.
  async "POST /api/sms"(raw): Promise<SmsResponse> {
    const body = raw as Loose<SmsRequest>;
    const lang = pickLang(body.lang);
    const kind = body.kind === "pending" ? "pending" : "confirmed";
    const f = body.facts || {};
    const facts: SmsFacts = {
      first_name: String(f.first_name || "").slice(0, 30),
      verified_on: String(f.verified_on || "").slice(0, 40),
      where: String(f.where || "").slice(0, 120),
      reference: String(f.reference || "").slice(0, 20),
      next_due: String(f.next_due || "").slice(0, 20),
      helpline: "0800 000 000",
    };
    const fallback = L.templateSms(facts, kind);
    if (lang === "en") return { sms: fallback, ai: aiMeta("template") }; // English needs no model call
    try {
      const r = await caimex.chatJson<{ sms: string }>({
        task: `sms-${kind}-${lang}`,
        models: caimex.config.textModels,
        messages: [{ role: "system", content: P.smsSystem(lang, kind) }, { role: "user", content: P.smsUser(kind === "pending" ? { ...facts, next_due: undefined } : facts) }],
        validate: L.validateSms(facts, kind),
        maxTokens: 300,
      });
      return { sms: r.data.sms, english: fallback, ai: aiMeta("caimex", { model: r.model, latencyMs: r.latencyMs }) };
    } catch (e) {
      caimex.logEvent({ task: `sms-${kind}-${lang}`, outcome: "fallback", note: caimex.errorMessage(e) });
      return { sms: fallback, ai: aiMeta("fallback", { error: caimex.errorMessage(e) }) };
    }
  },

  // Storage. With Supabase configured the browser loads everything from here and
  // sends each write to /api/db; otherwise it keeps data in localStorage.
  async "GET /api/state"(): Promise<StateResponse> {
    if (!DB.dbEnabled()) return { db: "off" };
    try { return await DB.getState(); }
    catch (e) { throw new HttpError(502, caimex.errorMessage(e)); }
  },

  async "POST /api/db"(raw): Promise<{ ok: true }> {
    if (!DB.dbEnabled()) throw new HttpError(503, "Supabase is not configured");
    let op;
    try { op = validateDbOp(raw); } catch (e) { throw new HttpError(400, caimex.errorMessage(e)); }
    try { await DB.applyOp(op); } catch (e) { throw new HttpError(502, caimex.errorMessage(e)); }
    return { ok: true };
  },

  // Checked on the server so agent PINs never reach the browser from the database.
  async "POST /api/agent-login"(raw): Promise<AgentLoginResponse> {
    const id = typeof raw.id === "string" ? raw.id.slice(0, 20) : "";
    const pin = typeof raw.pin === "string" ? raw.pin.slice(0, 12) : "";
    try { return { agent: await DB.agentLogin(id, pin) }; }
    catch (e) { throw new HttpError(502, caimex.errorMessage(e)); }
  },

  // 5. USSD channel for basic phones. Same input as a USSD gateway callback
  //    (all keys so far in `text`); the menu is deterministic (server/ussd.ts).
  //    Follow-up SMS work is awaited, never left running in the background
  //    (a serverless function could cut it off). The simulator first asks with
  //    wait=false to show the END screen at once, then repeats the request
  //    (same refs: they come from the session and keys) to get the SMS.
  async "POST /api/ussd"(raw): Promise<UssdResponse> {
    const body = raw as Loose<UssdRequest>;
    await DB.loadRegistry().catch((e) => console.error("Supabase registry:", caimex.errorMessage(e)));
    const phone = String(body.phoneNumber ?? "").replace(/[^\d+ ]/g, "").slice(0, 20);
    const known: Record<string, string> = {};
    if (body.known && typeof body.known === "object") {
      for (const [id, d] of Object.entries(body.known).slice(0, 50)) if (typeof d === "string") known[id.slice(0, 20)] = d.slice(0, 30);
    }
    // With Supabase, the database is the source of truth (a real gateway sends no `known`).
    if (DB.dbEnabled()) {
      try { Object.assign(known, await DB.lastVerifiedMap()); }
      catch (e) { console.error("Supabase verifications:", caimex.errorMessage(e)); }
    }
    const voiceEnrolled = Array.isArray(body.voiceEnrolled)
      ? body.voiceEnrolled.filter((x): x is string => typeof x === "string").slice(0, 200)
      : [];
    const r = U.handleUssd({
      sessionId: String(body.sessionId ?? "").slice(0, 64),
      phoneNumber: phone,
      text: String(body.text ?? "").slice(0, 500),
      known,
      voiceEnrolled,
    });
    const out: UssdResponse = { reply: r.reply, sms: [] };
    if (r.sms) out.sms.push({ to: phone, text: r.sms, ai: aiMeta("template") });
    if (r.booking) out.booking = r.booking;
    if (r.voiceCall) out.voiceCall = r.voiceCall;
    if ((r.ask || r.report) && body.wait === false) return { ...out, pending: true };
    if (r.ask && r.pensioner) out.sms.push(await U.answerByUssd(r.ask.question, r.lang, r.pensioner, phone, known));
    if (r.report && r.pensioner) {
      const t = await U.triageUssdReport(r.report, r.lang, r.pensioner, phone);
      out.report = t.report;
      out.sms.push(t.sms);
    }
    return out;
  },

  // 6. Live voice proof-of-life call (CAIMEx conversation + relevance check).
  async "POST /api/voice-check"(raw): Promise<VoiceTurnResponse> {
    const body = raw as Loose<VoiceTurnRequest>;
    const lang = pickLang(body.lang);
    const firstName = String(body.pensionerName || "Pensioner").trim().split(/\s+/)[0].slice(0, 30) || "Pensioner";
    const district = String(body.district || "Harare").slice(0, 40);
    const mode = body.mode === "turn" ? "turn" : "start";

    if (mode === "start") {
      const topic = P.pickVoiceTopic();
      try {
        const r = await caimex.chatJson<{ question: string }>({
          task: `voice-start-${lang}`,
          models: caimex.config.textModels,
          messages: [{ role: "system", content: P.voiceStartSystem(lang, { firstName, district, topic }) }, { role: "user", content: "Start the voice call." }],
          validate: L.validateVoiceStart,
          maxTokens: 200,
        });
        return { question: r.data.question.trim(), done: false, ai: aiMeta("caimex", { model: r.model, latencyMs: r.latencyMs }) };
      } catch (e) {
        caimex.logEvent({ task: `voice-start-${lang}`, outcome: "fallback", note: caimex.errorMessage(e) });
        return { question: L.voiceStartFallback(lang, firstName), done: false, ai: aiMeta("fallback", { error: caimex.errorMessage(e) }) };
      }
    }

    const history = Array.isArray(body.history) ? body.history : [];
    const lastQuestion = [...history].reverse().find((m) => m && m.role === "assistant")?.text || L.voiceStartFallback(lang, firstName);
    const answer = String(body.answer || "").slice(0, 400);
    const latencyMs = Number.isFinite(Number(body.responseLatencyMs)) ? Number(body.responseLatencyMs) : 0;
    const turnIndex = Number.isFinite(Number(body.turnIndex)) ? Math.max(0, Number(body.turnIndex)) : 0;
    const totalWords = Number.isFinite(Number(body.totalWords)) ? Math.max(0, Number(body.totalWords)) : answer.trim().split(/\s+/).filter(Boolean).length;
    const totalSpokenMs = Number.isFinite(Number(body.totalSpokenMs)) ? Math.max(0, Number(body.totalSpokenMs)) : 0;
    const nextTopic = P.pickVoiceTopic();

    try {
      const r = await caimex.chatJson<{ relevance: "relevant" | "off_topic" | "absurd"; relevance_score: number; reason: string; done: boolean; question: string }>({
        task: `voice-turn-${lang}`,
        models: caimex.config.textModels,
        messages: [
          {
            role: "system",
            content: P.voiceTurnSystem(lang, {
              firstName,
              district,
              turnIndex,
              maxTurns: L.VOICE_MAX_TURNS,
              totalWords,
              totalSpokenMs,
              nextTopic,
            }),
          },
          { role: "user", content: P.voiceTurnUser(String(lastQuestion).slice(0, 300), answer, latencyMs) },
        ],
        validate: L.validateVoiceTurn,
        maxTokens: 340,
      });
      const done = turnIndex + 1 >= L.VOICE_MAX_TURNS ? true : turnIndex === 0 ? false : Boolean(r.data.done);
      return {
        question: r.data.question.trim(),
        done,
        evaluation: {
          relevance: r.data.relevance,
          relevanceScore: Math.round(r.data.relevance_score),
          reason: r.data.reason.trim(),
        },
        ai: aiMeta("caimex", { model: r.model, latencyMs: r.latencyMs }),
      };
    } catch (e) {
      caimex.logEvent({ task: `voice-turn-${lang}`, outcome: "fallback", note: caimex.errorMessage(e) });
      const fb = L.voiceTurnFallback(lang, firstName, answer, turnIndex, totalWords, totalSpokenMs);
      return { ...fb, ai: aiMeta("fallback", { error: caimex.errorMessage(e) }) };
    }
  },

  // 7. Strict deterministic voice proof-of-life scoring.
  async "POST /api/voice-score"(raw): Promise<VoiceScoreResponse> {
    const body = raw as Loose<VoiceScoreRequest>;
    const turns = Array.isArray(body.turns)
      ? body.turns.slice(0, 10).map((t) => ({
          question: String(t?.question || "").slice(0, 300),
          answer: String(t?.answer || "").slice(0, 400),
          responseLatencyMs: Number.isFinite(Number(t?.responseLatencyMs)) ? Number(t.responseLatencyMs) : 0,
          relevance: ((L.VOICE_RELEVANCE_VALUES as readonly string[]).includes(String(t?.relevance)) ? t?.relevance : "off_topic") as VoiceRelevance,
          relevanceScore: Number.isFinite(Number(t?.relevanceScore)) ? Number(t.relevanceScore) : 0,
          reason: String(t?.reason || "").slice(0, 450),
        }))
      : [];
    return L.evaluateVoiceCheck({
      voiceSimilarity: typeof body.voiceSimilarity === "number" && Number.isFinite(body.voiceSimilarity) ? body.voiceSimilarity : null,
      enrolled: Boolean(body.enrolled),
      turns,
    });
  },

  // 8. Hugging Face Whisper STT for voice proof-of-life.
  async "POST /api/voice-transcribe"(raw): Promise<VoiceTranscribeResponse> {
    const body = raw as Loose<VoiceTranscribeRequest>;
    const audio = String(body.audio || "");
    if (!audio.startsWith("data:audio/")) {
      throw new HttpError(400, "audio must be a base64 audio data URL");
    }
    return await hf.transcribeAudio(audio);
  },
};

// ---------------------------------------------------------------------------
// Static files (browser .ts is served as JavaScript with types stripped)
// ---------------------------------------------------------------------------
async function serveStatic(req: IncomingMessage, res: ServerResponse): Promise<void> {
  let path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
  if (path.endsWith("/")) path += "index.html";
  const shared = SHARED_FOR_BROWSER.has(path);
  const file = shared ? join(ROOT, path) : normalize(join(PUBLIC, path));
  if (!shared && !file.startsWith(PUBLIC)) throw new HttpError(403, "Forbidden");
  if (file.endsWith(".d.ts")) throw new HttpError(404, "Not found");
  let mtimeMs: number;
  try {
    const st = await stat(file);
    if (!st.isFile()) throw new Error();
    mtimeMs = st.mtimeMs;
  } catch { throw new HttpError(404, "Not found"); }
  const ext = extname(file);
  const body = ext === ".ts" ? toJavaScript(file, await readFile(file, "utf8"), mtimeMs) : await readFile(file);
  res.writeHead(200, { "content-type": MIME[ext] || "application/octet-stream", "cache-control": "no-cache" });
  res.end(req.method === "HEAD" ? undefined : body);
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------
// Behind Vercel's proxy every request comes from the proxy, so use the client
// IP it forwards. Locally that header is spoofable, so only trust it there.
const clientIp = (req: IncomingMessage): string =>
  (process.env.VERCEL && String(req.headers["x-forwarded-for"] ?? "").split(",")[0]?.trim()) || req.socket.remoteAddress || "unknown";

export async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://x");
  try {
    if (url.pathname.startsWith("/api/")) {
      const handler = api[`${req.method} ${url.pathname}`];
      if (!handler) throw new HttpError(404, "Unknown endpoint");
      if (req.method === "POST") {
        const storage = STORAGE_PATHS.has(url.pathname);
        rateLimit(`${storage ? "db" : "ai"}:${clientIp(req)}`, storage ? 120 : 30);
      }
      const body = req.method === "POST" ? await readJson(req) : {};
      return send(res, 200, await handler(body));
    }
    if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "Method not allowed");
    await serveStatic(req, res);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status === 500) console.error(e);
    if (!res.headersSent) send(res, status, { error: status === 500 ? "Internal error" : caimex.errorMessage(e) });
  }
}

if (!process.env.VERCEL) createServer(handle).listen(PORT, () => {
  console.log(`LifeCheck running on http://localhost:${PORT}`);
  console.log(caimex.enabled()
    ? `CAIMEx: ${caimex.config.baseUrl} · text=${caimex.config.textModels.join(">")} · vision=${caimex.config.visionModels.join(">")}`
    : "CAIMEx: no CAIMEX_API_KEY set — AI features use rules-based fallbacks. Copy .env.example to .env to enable.");
  console.log(DB.dbEnabled()
    ? `Storage: Supabase at ${DB.dbConfig.url}`
    : "Storage: browser localStorage (set SUPABASE_URL and SUPABASE_SECRET_KEY to use Supabase).");
});
