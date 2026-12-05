// Thin, defensive client for the CAIMEx OpenAI-compatible gateway.
//
// Reliability features:
//  - per-call timeout, one retry with backoff on 429/5xx/network errors
//  - model fallback chain (primary -> secondary) per task
//  - JSON mode with graceful downgrade if a model rejects response_format
//  - tolerant JSON extraction + schema validation + one "repair" round-trip
//  - every call recorded in an in-memory audit log (no images, no PII payloads)
import type { AuditEvent } from "../shared/types.ts";

const list = (v: string) => v.split(",").map((s) => s.trim()).filter(Boolean);

export const config = {
  baseUrl: (process.env.CAIMEX_API_BASE_URL || "https://caimex.econetai.co.zw:2052/v1").replace(/\/$/, ""),
  apiKey: process.env.CAIMEX_API_KEY || "",
  textModels: list(process.env.CAIMEX_TEXT_MODELS || "deepseek-v4-flash,caimex/auto"),
  visionModels: list(process.env.CAIMEX_VISION_MODELS || "deepseek-v4-flash,qwen-qwen3.5-122b-a10b-gptq-int4,caimex/auto"),
  timeoutMs: Number(process.env.CAIMEX_TIMEOUT_MS || 30000),
  // Reasoning models (e.g. deepseek-v4-flash) spend completion tokens "thinking"
  // before answering; this budget is added on top of each task's answer budget.
  reasoningBudget: Number(process.env.CAIMEX_REASONING_BUDGET || 1500),
};

export const enabled = (): boolean => Boolean(config.apiKey);

// ---------------------------------------------------------------------------
// Message types (OpenAI-compatible)
// ---------------------------------------------------------------------------
export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export interface Message {
  role: "system" | "user" | "assistant";
  content: string | ContentPart[];
}

/** Returns a list of schema errors; empty means valid. */
export type Validator = (o: Record<string, unknown>) => string[];

interface ChatCompletion {
  model?: string;
  choices?: { message?: { content?: string | { text?: string }[] | null }; finish_reason?: string }[];
  usage?: unknown;
}

interface RequestBody {
  model: string;
  messages: Message[];
  temperature: number;
  max_tokens: number;
  response_format?: { type: "json_object" };
}

// ---------------------------------------------------------------------------
// Audit log (shown in the app's "AI activity" panel for transparency)
// ---------------------------------------------------------------------------
const LOG_MAX = 100;
const auditLog: AuditEvent[] = [];
export function logEvent(e: Omit<AuditEvent, "at">): void {
  auditLog.unshift({ at: new Date().toISOString(), ...e });
  if (auditLog.length > LOG_MAX) auditLog.length = LOG_MAX;
  const tag = e.outcome === "ok" ? "✓" : e.outcome === "fallback" ? "↺" : "✗";
  console.log(`[ai] ${tag} ${e.task} model=${e.model ?? "-"} ${e.latencyMs ?? "-"}ms ${e.note ?? ""}`);
}
export const getAuditLog = (): AuditEvent[] => auditLog;

// ---------------------------------------------------------------------------
// Low-level call
// ---------------------------------------------------------------------------
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class CaimexError extends Error {
  status: number | undefined;
  retryable: boolean;
  constructor(message: string, { status, retryable }: { status?: number; retryable?: boolean } = {}) {
    super(message);
    this.status = status;
    this.retryable = !!retryable;
  }
}

/** Message of any thrown value. */
export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

async function post(path: string, body: RequestBody, deadline = Infinity): Promise<ChatCompletion> {
  const budget = Math.min(config.timeoutMs, deadline - Date.now());
  if (budget < 1500) throw new CaimexError("task deadline reached");
  let res: Response;
  try {
    res = await fetch(`${config.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(budget),
    });
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } };
    const timeout = err.name === "TimeoutError" || err.name === "AbortError";
    throw new CaimexError(timeout ? `timeout after ${budget}ms` : `network: ${err.cause?.code || err.message}`, { retryable: true });
  }
  const text = await res.text();
  if (!res.ok) {
    let msg = text.slice(0, 300);
    try { msg = (JSON.parse(text) as { error?: { message?: string } }).error?.message || msg; } catch { /* not JSON */ }
    throw new CaimexError(`HTTP ${res.status}: ${msg}`, { status: res.status, retryable: res.status === 429 || res.status >= 500 });
  }
  try { return JSON.parse(text) as ChatCompletion; } catch { throw new CaimexError("gateway returned non-JSON", { retryable: true }); }
}

interface ChatOptions {
  json?: boolean;
  maxTokens?: number;
  temperature?: number;
  deadline?: number;
}

interface ChatResult {
  content: string;
  model: string;
  usage: unknown;
}

/** Chat completion against one model, with a single retry. */
async function chatOnce(model: string, messages: Message[], { json = false, maxTokens = 700, temperature = 0.2, deadline = Infinity }: ChatOptions = {}): Promise<ChatResult> {
  const body: RequestBody = { model, messages, temperature, max_tokens: maxTokens + config.reasoningBudget };
  if (json) body.response_format = { type: "json_object" };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const data = await post("/chat/completions", body, deadline);
      const choice = data.choices?.[0];
      const content = choice?.message?.content;
      const text = Array.isArray(content) ? content.map((c) => c.text || "").join("") : content;
      if (!text) {
        // Ran out of tokens while reasoning: retry once with double the budget.
        if (choice?.finish_reason === "length") body.max_tokens *= 2;
        throw new CaimexError(`empty completion (finish=${choice?.finish_reason})`, { retryable: true });
      }
      return { content: text, model: data.model || model, usage: data.usage };
    } catch (e) {
      if (!(e instanceof CaimexError)) throw e;
      // Some models reject response_format: drop it and rely on the prompt.
      if (e.status === 400 && body.response_format && /response_format|json/i.test(e.message)) {
        delete body.response_format;
        attempt--; // doesn't count as a retry
        continue;
      }
      if (attempt === 0 && e.retryable && !/deadline/.test(e.message)) { await sleep(e.status === 429 ? 1500 : 600); continue; }
      throw e;
    }
  }
  throw new CaimexError("unreachable");
}

// ---------------------------------------------------------------------------
// JSON helpers
// ---------------------------------------------------------------------------
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Pull the first JSON object out of a model reply (handles ``` fences / prose). */
export function extractJson(text: unknown): unknown {
  if (typeof text !== "string") return null;
  const cleaned = text.replace(/```(?:json)?/gi, "").trim();
  try { return JSON.parse(cleaned); } catch { /* fall through to scanning */ }
  const start = cleaned.indexOf("{");
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) {
      try { return JSON.parse(cleaned.slice(start, i + 1)); } catch { return null; }
    }
  }
  return null;
}

interface TaskOptions {
  task: string;
  models: string[];
  messages: Message[];
  maxTokens?: number;
  deadlineMs?: number;
}

/**
 * Run a task that must return JSON matching `validate`. Tries each model in
 * the chain; for each model allows one repair round-trip if the JSON is
 * malformed or invalid. `T` is the shape `validate` guarantees.
 */
export async function chatJson<T>({ task, models, messages, validate, maxTokens, deadlineMs = 35000 }: TaskOptions & { validate: Validator }): Promise<{ data: T; model: string; latencyMs: number }> {
  if (!enabled()) throw new CaimexError("CAIMEX_API_KEY not set");
  const deadline = Date.now() + deadlineMs; // hard cap across retries, repairs and model fallbacks
  let lastErr: unknown;
  for (const model of models) {
    const started = Date.now();
    try {
      let convo = messages;
      for (let round = 0; round < 2; round++) {
        const r = await chatOnce(model, convo, { json: true, maxTokens, deadline });
        const obj = extractJson(r.content);
        const errors = isRecord(obj) ? validate(obj) : ["reply was not a JSON object"];
        if (!errors.length) {
          logEvent({ task, model: r.model, latencyMs: Date.now() - started, outcome: "ok", note: round ? "after repair" : "", usage: r.usage });
          return { data: obj as T, model: r.model, latencyMs: Date.now() - started };
        }
        lastErr = new CaimexError(`schema: ${errors.join("; ")}`);
        console.log(`[ai] ${task} round ${round + 1} invalid: ${errors.join("; ")}`);
        convo = [...messages,
          { role: "assistant", content: r.content },
          { role: "user", content: `Your reply did not match the required schema: ${errors.join("; ")}. Reply again with ONLY the corrected JSON object.` }];
      }
      logEvent({ task, model, latencyMs: Date.now() - started, outcome: "error", note: errorMessage(lastErr) });
    } catch (e) {
      lastErr = e;
      logEvent({ task, model, latencyMs: Date.now() - started, outcome: "error", note: errorMessage(e) });
    }
  }
  throw lastErr || new CaimexError("all models failed");
}

/** Plain-text chat with model fallback. */
export async function chatText({ task, models, messages, maxTokens = 400, temperature = 0.4, deadlineMs = 30000 }: TaskOptions & { temperature?: number }): Promise<{ text: string; model: string; latencyMs: number }> {
  if (!enabled()) throw new CaimexError("CAIMEX_API_KEY not set");
  const deadline = Date.now() + deadlineMs;
  let lastErr: unknown;
  for (const model of models) {
    const started = Date.now();
    try {
      const r = await chatOnce(model, messages, { maxTokens, temperature, deadline });
      logEvent({ task, model: r.model, latencyMs: Date.now() - started, outcome: "ok", usage: r.usage });
      return { text: r.content.trim(), model: r.model, latencyMs: Date.now() - started };
    } catch (e) {
      lastErr = e;
      logEvent({ task, model, latencyMs: Date.now() - started, outcome: "error", note: errorMessage(e) });
    }
  }
  throw lastErr || new CaimexError("all models failed");
}

/** Cheap connectivity probe for the health badge. */
export async function ping(): Promise<{ ok: boolean; reason: string }> {
  if (!enabled()) return { ok: false, reason: "no API key configured" };
  try {
    const r = await fetch(`${config.baseUrl}/models`, {
      headers: { authorization: `Bearer ${config.apiKey}` },
      signal: AbortSignal.timeout(8000),
    });
    return { ok: r.ok, reason: r.ok ? "" : `HTTP ${r.status}` };
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } };
    return { ok: false, reason: err.cause?.code || err.message };
  }
}
