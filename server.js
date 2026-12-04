// LifeCheck server: serves the web app and proxies AI tasks to CAIMEx.
// The CAIMEx API key stays on the server and never reaches the browser.
//
//   node server.js            -> http://localhost:3000
//
import "./server/env.js";
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as caimex from "./server/caimex.js";
import * as P from "./server/prompts.js";
import * as L from "./server/logic.js";

const PORT = Number(process.env.PORT || 3000);
const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), "public");
const MAX_BODY = 3 * 1024 * 1024; // ID photo as data URL

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".ico": "image/x-icon",
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

function send(res, status, obj) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(obj));
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw new HttpError(413, "Request too large");
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); }
  catch (_) { throw new HttpError(400, "Invalid JSON"); }
}

// Simple per-IP rate limit for AI endpoints (protects the CAIMEx budget).
const buckets = new Map();
function rateLimit(ip, limit = 30, windowMs = 60000) {
  const now = Date.now();
  const b = buckets.get(ip) || { n: 0, reset: now + windowMs };
  if (now > b.reset) { b.n = 0; b.reset = now + windowMs; }
  b.n++;
  buckets.set(ip, b);
  if (b.n > limit) throw new HttpError(429, "Too many requests, slow down");
}

const aiMeta = (source, extra = {}) => ({ source, promptVersion: P.PROMPT_VERSION, ...extra });

// ---------------------------------------------------------------------------
// API handlers
// ---------------------------------------------------------------------------
const api = {
  async "GET /api/health"() {
    const ping = await caimex.ping();
    return {
      caimex: { configured: caimex.enabled(), reachable: ping.ok, reason: ping.reason, baseUrl: caimex.config.baseUrl },
      models: { text: caimex.config.textModels, vision: caimex.config.visionModels },
      promptVersion: P.PROMPT_VERSION,
    };
  },

  async "GET /api/ai-log"() {
    return { events: caimex.getAuditLog() };
  },

  // 1. ID card: vision model extracts, code compares.
  async "POST /api/id-check"(body) {
    const { image, record, demo } = body;
    if (typeof image !== "string" || !/^data:image\/(jpeg|png|webp);base64,/.test(image)) throw new HttpError(400, "image must be a JPEG/PNG data URL");
    if (!record?.id || !record?.name) throw new HttpError(400, "record {id, name, dob} required");
    try {
      const r = await caimex.chatJson({
        task: "id-check",
        models: caimex.config.visionModels,
        messages: [
          { role: "system", content: P.ID_EXTRACT_SYSTEM },
          { role: "user", content: P.idExtractUser(image) },
        ],
        validate: L.validateIdExtract,
        maxTokens: 400,
      });
      const cmp = L.compareIdToRecord(r.data, record, { demo: demo === true });
      // Return masked values only; the image itself is never stored.
      return { ...cmp, extracted: { document_type: r.data.document_type, legibility: r.data.legibility }, ai: aiMeta("caimex", { model: r.model, latencyMs: r.latencyMs }) };
    } catch (e) {
      caimex.logEvent({ task: "id-check", outcome: "fallback", note: e.message });
      return { verdict: "ai_unavailable", checks: [], warnings: ["Automatic ID reading is unavailable. Check the card by hand."], ai: aiMeta("fallback", { error: e.message }) };
    }
  },

  // 2. Risk review: signals computed in code; AI explains; rules set a floor.
  async "POST /api/risk"(body) {
    const signals = L.computeSignals(body);
    const rules = L.rulesRisk(signals);
    try {
      const r = await caimex.chatJson({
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
      caimex.logEvent({ task: "risk-review", outcome: "fallback", note: e.message });
      return {
        risk_level: rules.risk_level, risk_score: rules.risk_score, reasons: rules.reasons,
        recommended_action: rules.risk_level === "low" ? "approve" : "human_review",
        reviewer_summary: "Rules-based assessment (AI review unavailable).",
        guardrail: null, signals, rules, ai: aiMeta("fallback", { error: e.message }),
      };
    }
  },

  // 3. Pensioner help chat.
  async "POST /api/assist"(body) {
    const lang = ["en", "sn", "nd"].includes(body.lang) ? body.lang : "en";
    const messages = L.sanitizeChat(body.messages);
    if (!messages.length || messages.at(-1).role !== "user") throw new HttpError(400, "last message must be from user");
    const ctx = {
      first_name: String(body.context?.firstName || "").slice(0, 40) || undefined,
      proof_of_life_status: String(body.context?.status || "unknown").slice(0, 30),
      due_date: body.context?.due || undefined,
      payments_pause_on: body.context?.suspendOn || undefined,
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
      caimex.logEvent({ task: "assist", outcome: "fallback", note: e.message });
      return { reply: L.faqAnswer(messages.at(-1).content), ai: aiMeta("fallback", { error: e.message }) };
    }
  },

  // 4. Localised SMS, validated to contain the exact facts.
  async "POST /api/sms"(body) {
    const lang = ["en", "sn", "nd"].includes(body.lang) ? body.lang : "en";
    const kind = body.kind === "pending" ? "pending" : "confirmed";
    const f = body.facts || {};
    const facts = {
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
      const r = await caimex.chatJson({
        task: `sms-${kind}-${lang}`,
        models: caimex.config.textModels,
        messages: [{ role: "system", content: P.smsSystem(lang, kind) }, { role: "user", content: P.smsUser(kind === "pending" ? { ...facts, next_due: undefined } : facts) }],
        validate: L.validateSms(facts, kind),
        maxTokens: 300,
      });
      return { sms: r.data.sms, english: fallback, ai: aiMeta("caimex", { model: r.model, latencyMs: r.latencyMs }) };
    } catch (e) {
      caimex.logEvent({ task: `sms-${kind}-${lang}`, outcome: "fallback", note: e.message });
      return { sms: fallback, ai: aiMeta("fallback", { error: e.message }) };
    }
  },
};

// ---------------------------------------------------------------------------
// Static files
// ---------------------------------------------------------------------------
async function serveStatic(req, res) {
  let path = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (path.endsWith("/")) path += "index.html";
  const file = normalize(join(PUBLIC, path));
  if (!file.startsWith(PUBLIC)) throw new HttpError(403, "Forbidden");
  try {
    const st = await stat(file);
    if (!st.isFile()) throw new Error();
  } catch (_) { throw new HttpError(404, "Not found"); }
  res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream", "cache-control": "no-cache" });
  res.end(await readFile(file));
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  try {
    if (url.pathname.startsWith("/api/")) {
      const handler = api[`${req.method} ${url.pathname}`];
      if (!handler) throw new HttpError(404, "Unknown endpoint");
      if (req.method === "POST") rateLimit(req.socket.remoteAddress);
      const body = req.method === "POST" ? await readJson(req) : null;
      return send(res, 200, await handler(body));
    }
    if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "Method not allowed");
    await serveStatic(req, res);
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    if (!res.headersSent) send(res, status, { error: status === 500 ? "Internal error" : e.message });
  }
});

server.listen(PORT, () => {
  console.log(`LifeCheck running on http://localhost:${PORT}`);
  console.log(caimex.enabled()
    ? `CAIMEx: ${caimex.config.baseUrl} · text=${caimex.config.textModels.join(">")} · vision=${caimex.config.visionModels.join(">")}`
    : "CAIMEx: no CAIMEX_API_KEY set — AI features use rules-based fallbacks. Copy .env.example to .env to enable.");
});
