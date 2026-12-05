// Deterministic logic around the AI calls: validation, comparison, risk rules,
// guardrails and fallbacks. Pure functions — covered by test/logic.test.ts.
import type {
  AiRisk, ChatMessage, IdComparison, IdExtract, IdFieldCheck, IdVerdict, Lang, Loose, MergedRisk, PensionRecord,
  RiskContext, RiskLevel, RiskReason, RiskSignals, RulesRisk, SmsFacts, SmsKind, ReportCategory, ReportTriage, ReportUrgency,
  VoiceRelevance, VoiceScoreRequest, VoiceScoreResponse, VoiceTurnEvaluation,
} from "../shared/types.ts";
import type { Validator } from "./caimex.ts";
import { NSSA_PHONE, placesNamedIn } from "../shared/places.ts";

// ---------------------------------------------------------------------------
// Generic helpers
// ---------------------------------------------------------------------------
const isStr = (v: unknown): v is string => typeof v === "string";
const isStrOrNull = (v: unknown): v is string | null => v === null || typeof v === "string";
const oneOf = <T extends string>(v: unknown, xs: readonly T[]): v is T => xs.includes(v as T);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

interface LatLng { lat: number; lng: number }

export function haversineKm(a: LatLng, b: LatLng): number {
  const R = 6371, rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function levenshtein(a: string, b: string): number {
  const m = a.length, n = b.length;
  const d: number[][] = Array.from({ length: m + 1 }, (_, i) => [i, ...Array<number>(n).fill(0)]);
  for (let j = 1; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++)
    for (let j = 1; j <= n; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[m][n];
}

export const normId = (s: unknown): string => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const OCR_DIGITS: Record<string, string> = { 0: "O", 1: "I", 5: "S", 8: "B" };
const normName = (s: unknown): string[] => String(s || "").toUpperCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
  .replace(/[0158]/g, (d) => OCR_DIGITS[d]).replace(/[-,.]/g, " ").replace(/[^A-Z ]/g, "").split(/\s+/).filter(Boolean);

export function maskId(id: unknown): string {
  const n = normId(id);
  return n.length <= 4 ? "••••" : `${n.slice(0, 2)}••••${n.slice(-3)}`;
}

// ---------------------------------------------------------------------------
// 1. ID document: validate extraction, compare with record (code decides)
// ---------------------------------------------------------------------------
const DOCUMENT_TYPES = ["national_id", "passport", "drivers_licence", "other", "none"] as const;
const LEGIBILITY = ["good", "partial", "poor"] as const;

export const validateIdExtract: Validator = (o) => {
  const e: string[] = [];
  if (!oneOf(o.document_type, DOCUMENT_TYPES)) e.push("document_type invalid");
  for (const k of ["id_number", "surname", "first_names", "date_of_birth"]) if (!isStrOrNull(o[k])) e.push(`${k} must be string or null`);
  if (o.date_of_birth && !(isStr(o.date_of_birth) && /^\d{4}-\d{2}-\d{2}$/.test(o.date_of_birth))) e.push("date_of_birth must be YYYY-MM-DD or null");
  if (!oneOf(o.legibility, LEGIBILITY)) e.push("legibility invalid");
  if (typeof o.screen_or_photocopy_suspected !== "boolean") e.push("screen_or_photocopy_suspected must be boolean");
  if (!Array.isArray(o.quality_issues) || !o.quality_issues.every(isStr)) e.push("quality_issues must be string[]");
  return e;
};

/** Each record name token must match some extracted token (edit distance ≤ 1 for tokens ≥ 5 chars). */
export function namesMatch(recordName: string, extractedFull: string): boolean | null {
  const want = normName(recordName);
  const got = normName(extractedFull);
  if (!want.length || !got.length) return null;
  return want.every((w) => got.some((g) => g === w || (w.length >= 5 && levenshtein(w, g) <= 1)));
}

/**
 * opts.demo: the image is our on-screen SPECIMEN card. Models correctly flag it
 * as a specimen / not an original, so for demo cards only we relax the
 * document-type and screen/specimen warnings (and say so). Field matching is
 * never relaxed.
 */
export function compareIdToRecord(ex: IdExtract, record: PensionRecord, opts: { demo?: boolean } = {}): IdComparison {
  const fullName = [ex.first_names, ex.surname].filter(Boolean).join(" ");
  const idOk = ex.id_number ? normId(ex.id_number) === normId(record.id) : null;
  const nameOk = fullName ? namesMatch(record.name, fullName) : null;
  const dobOk = ex.date_of_birth ? ex.date_of_birth === record.dob : null;

  const checks: IdFieldCheck[] = [
    { field: "ID number", found: ex.id_number ? maskId(ex.id_number) : null, ok: idOk },
    { field: "Name", found: fullName || null, ok: nameOk },
    { field: "Date of birth", found: ex.date_of_birth, ok: dobOk },
  ];

  const warnings: string[] = [];
  const demo = !!opts.demo;
  const screen = ex.screen_or_photocopy_suspected && !demo;
  if (screen) warnings.push("Looks like a photo of a screen or a photocopy. Ask for the original card.");
  if (ex.document_type !== "national_id" && !(demo && ex.document_type === "other")) warnings.push(ex.document_type === "none" ? "No identity document detected." : `Document looks like: ${ex.document_type.replace("_", " ")}.`);
  for (const q of ex.quality_issues || []) if (!(demo && /specimen|demo|watermark|not a (real|photograph)/i.test(q))) warnings.push(`Image quality: ${q}`);
  if (demo) warnings.push("Demo specimen card: specimen/original-document warnings relaxed for this demo only.");

  let verdict: IdVerdict;
  if (idOk === false || nameOk === false || dobOk === false) verdict = "mismatch";
  else if (idOk === true && nameOk === true) verdict = screen ? "needs_original" : "match";
  else verdict = "unreadable";

  return { verdict, checks, warnings };
}

// ---------------------------------------------------------------------------
// 2. Risk: signals, rules, validation, guardrail merge
// ---------------------------------------------------------------------------
const clampInt = (v: unknown, lo: number, hi: number): number => Math.max(lo, Math.min(hi, Math.round(Number(v) || 0)));

/** Turn the raw verification context into named signals (what the LLM sees). */
export function computeSignals(input: Loose<RiskContext>): RiskSignals {
  const s: RiskSignals = {
    channel: input.channel === "agent" ? "agent" : "self_service",
    pensioner_age: clampInt(input.pensioner?.age, 0, 130),
    status_before_verification: String(input.pensioner?.statusBefore || "unknown").slice(0, 20),
    days_since_last_verification: clampInt(input.pensioner?.daysSinceLast, 0, 10000),
    face_result: String(input.face?.verdict || "unknown").slice(0, 20),
    face_similarity_pct: input.face?.score == null ? null : clampInt(input.face.score, 0, 100),
    reference_face_enrolled_now: !!input.face?.enrolledNow,
    prior_face_mismatches: clampInt(input.history?.priorFaceFailures, 0, 99),
    liveness_mode: input.liveness?.simulated ? "simulated_no_ai" : "on_device_ai",
    liveness_attempts: clampInt(input.liveness?.attempts ?? 1, 1, 99),
    local_hour: clampInt(input.localHour ?? 12, 0, 23),
  };
  if (s.channel === "agent") {
    const a = input.agent || {};
    s.agent_verifications_last_hour = clampInt(a.lastHour, 0, 999);
    s.agent_verifications_today = clampInt(a.today, 0, 9999);
    s.gps_source = String(input.gps?.source ?? "").startsWith("Device") ? "device_gps" : "branch_fallback";
    if (input.gps && a.branchLat != null) {
      s.distance_from_branch_km = +haversineKm(
        { lat: Number(input.gps.lat), lng: Number(input.gps.lng) },
        { lat: Number(a.branchLat), lng: Number(a.branchLng) },
      ).toFixed(1);
    }
    s.agent_is_field_agent = !!a.isField;
    s.id_document_check = String(input.idDocument || "not_done").slice(0, 20);
  }
  return s;
}

const LEVELS = ["low", "medium", "high"] as const satisfies readonly RiskLevel[];
const rank = (l: RiskLevel) => LEVELS.indexOf(l);
const levelFromScore = (x: number): RiskLevel => (x >= 60 ? "high" : x >= 30 ? "medium" : "low");

/** Transparent points-based rules. Used as fallback AND as a floor under the AI. */
export function rulesRisk(s: RiskSignals): RulesRisk {
  const reasons: RiskReason[] = [];
  let score = 5;
  let floor = "low" as RiskLevel; // widened: `add` raises it inside a closure
  const add = (pts: number, signal: keyof RiskSignals, explanation: string, minLevel?: RiskLevel) => {
    score += pts;
    reasons.push({ signal, explanation });
    if (minLevel && rank(minLevel) > rank(floor)) floor = minLevel;
  };
  // Agent-only signals are absent on self-service; absent never triggers a rule.
  const distanceKm = s.distance_from_branch_km ?? 0;
  const lastHour = s.agent_verifications_last_hour ?? 0;

  if (s.id_document_check === "mismatch") add(45, "id_document_check", "The ID document details did not match the pension record.", "high");
  const farKm = s.agent_is_field_agent ? 80 : 30;
  if (distanceKm > farKm && s.gps_source === "device_gps") add(40, "distance_from_branch_km", `Captured ${distanceKm} km from the agent's registered location.`, "high");
  else if (distanceKm > 5 && s.gps_source === "device_gps" && !s.agent_is_field_agent) add(12, "distance_from_branch_km", `Captured ${distanceKm} km from the branch.`);
  if (s.face_result === "fail" || s.prior_face_mismatches > 0) add(25, "prior_face_mismatches", "There were face mismatches for this pensioner before this pass.", "medium");
  if (lastHour > 12) add(30, "agent_verifications_last_hour", `Agent did ${lastHour} verifications in the last hour.`, "medium");
  else if (lastHour > 6) add(10, "agent_verifications_last_hour", `Agent is verifying quickly (${lastHour} in the last hour).`);
  if (s.pensioner_age >= 100) add(20, "pensioner_age", `Pensioner is ${s.pensioner_age} years old.`);
  if (s.days_since_last_verification > 730) add(15, "days_since_last_verification", "Record was lapsed for more than two years.");
  if (s.local_hour < 6 || s.local_hour >= 21) add(10, "local_hour", `Verification at an unusual hour (${s.local_hour}:00).`);
  if (s.liveness_attempts >= 3) add(8, "liveness_attempts", `${s.liveness_attempts} liveness attempts before passing.`);
  if (s.liveness_mode === "simulated_no_ai") add(15, "liveness_mode", "Liveness was not machine-verified (simulated mode).", "medium");
  if (s.reference_face_enrolled_now && s.channel === "self_service") add(15, "reference_face_enrolled_now", "First digital verification: no earlier face to compare against.");
  if (s.gps_source === "branch_fallback") add(8, "gps_source", "Device GPS unavailable; branch location used.");
  if (["unreadable", "manual", "needs_original"].includes(s.id_document_check ?? "")) add(10, "id_document_check", "ID document was not machine-confirmed.");

  score = Math.min(100, score);
  let level = levelFromScore(score);
  if (rank(floor) > rank(level)) {
    level = floor;
    score = Math.max(score, floor === "high" ? 60 : 30); // keep score consistent with level
  }
  if (!reasons.length) reasons.push({ signal: "all", explanation: "No risk signals triggered." });
  return { risk_level: level, risk_score: score, floor, reasons: reasons.slice(0, 4) };
}

export const validateRisk: Validator = (o) => {
  const e: string[] = [];
  if (!oneOf(o.risk_level, LEVELS)) e.push("risk_level must be low|medium|high");
  const score = Number(o.risk_score);
  if (!Number.isFinite(score) || score < 0 || score > 100) e.push("risk_score must be 0-100");
  if (!Array.isArray(o.reasons) || !o.reasons.length || !o.reasons.every((r) => isObj(r) && isStr(r.signal) && isStr(r.explanation))) e.push("reasons must be non-empty [{signal, explanation}]");
  if (!oneOf(o.recommended_action, ["approve", "human_review"])) e.push("recommended_action must be approve|human_review");
  if (!isStr(o.reviewer_summary)) e.push("reviewer_summary must be a string");
  return e;
};

/**
 * Guardrail: the AI can raise risk but never lower it below the rule floor,
 * and anything not "low" always goes to a human.
 */
export function mergeRisk(ai: AiRisk, rules: RulesRisk, signals: RiskSignals): MergedRisk {
  let level = ai.risk_level;
  const overridden = rank(rules.floor) > rank(level);
  if (overridden) level = rules.floor;
  const knownSignals = new Set(Object.keys(signals));
  const reasons = ai.reasons.slice(0, 4).map((r) => ({
    signal: String(r.signal).slice(0, 60),
    explanation: String(r.explanation).slice(0, 240),
    grounded: knownSignals.has(r.signal), // flags reasons citing signals that don't exist
  }));
  return {
    risk_level: level,
    risk_score: clampInt(Math.max(Number(ai.risk_score), overridden ? rules.risk_score : 0), 0, 100),
    reasons,
    recommended_action: level === "low" && ai.recommended_action === "approve" ? "approve" : "human_review",
    reviewer_summary: String(ai.reviewer_summary).slice(0, 300),
    guardrail: overridden ? `Raised to ${level}: rule floor (${rules.reasons[0]?.signal})` : null,
  };
}

// ---------------------------------------------------------------------------
// 3. SMS: validate the AI wrote the required facts verbatim; template fallback
// ---------------------------------------------------------------------------
export function validateSms(facts: Partial<SmsFacts>, kind: SmsKind = "confirmed"): Validator {
  const required: (keyof SmsFacts)[] = kind === "pending" ? ["reference", "helpline"] : ["reference", "next_due", "helpline"];
  return (o) => {
    const sms = o.sms;
    if (!isStr(sms)) return ["sms must be a string"];
    const e: string[] = [];
    if (sms.length > 320) e.push("sms longer than 320 characters");
    for (const k of required) if (!sms.includes(facts[k] ?? "")) e.push(`sms must contain ${k} "${facts[k]}" exactly`);
    if (kind === "pending" && facts.next_due && sms.includes(facts.next_due)) e.push("pending sms must not mention a due date");
    if (/https?:\/\//i.test(sms)) e.push("sms must not contain links");
    return e;
  };
}

export function templateSms(f: Partial<SmsFacts>, kind: SmsKind = "confirmed"): string {
  if (kind === "pending") {
    return `LifeCheck: Dear ${f.first_name}, we received your proof of life (Ref ${f.reference}). ` +
      `A staff member will check it. Your pension is NOT paused while we check. Questions? Call ${f.helpline} (free).`;
  }
  return `LifeCheck: Dear ${f.first_name}, your proof of life was confirmed on ${f.verified_on} ${f.where}. ` +
    `Ref ${f.reference}. Pension payments continue. Next due ${f.next_due}. Not you? Call ${f.helpline} (free).`;
}

// ---------------------------------------------------------------------------
// 4. Help assistant fallback (keyword FAQ) + input hygiene
// ---------------------------------------------------------------------------
const FAQ: [RegExp, string][] = [
  [/pin|password|otp|code|ecocash/i, "Never share your PIN, password or any code with anyone, including people who say they are from the pension office. If someone asked you for one, call 0800 000 000 (free)."],
  [/fail|not work|error|camera|selfie/i, "If the selfie check fails: 1. Face a window or a bright light. 2. Remove hat or sunglasses. 3. Ask someone to hold the phone. If it still fails, visit any partner bank branch and an agent will help you."],
  [/stop|suspend|paus|not paid|no money/i, "Payments pause if proof of life is not done within 60 days after the due date. Complete your proof of life now and payments restart from the next pay cycle."],
  [/when|due|date|expire/i, "Proof of life is needed once every 12 months. Your due date is shown on the screen after you enter your ID."],
  [/office|branch|agent|bank|visit|near/i, "You can visit any NSSA office or partner bank branch. Bring your original ID and a photocopy. Tap \"Find an office\" at the top of the screen to see the nearest one. Field agents also visit rural areas."],
];
/** "Where is the office in Gweru?" -> the places in that town (or province), from shared/places.ts. */
function placesAnswer(message: string): string | null {
  if (!/office|branch|where|near|visit|go to|hofisi|bhanga|ihhovisi|ibhanga|kupi|kuphi|ngaphi/i.test(message)) return null;
  const found = placesNamedIn(message);
  if (!found.length) return null;
  const lines = found.slice(0, 3).map((p) => `${p.name}${p.demo ? " (demo partner branch)" : ""}, ${p.town}: ${p.address ?? "street address not confirmed, call first"}.`);
  return `${lines.join(" ")} NSSA phone: ${NSSA_PHONE}. Bring your original ID and a photocopy. Tap "Find an office" at the top of the screen to see all places.`;
}

export function faqAnswer(message: string): string {
  const [scam, ...rest] = FAQ; // the PIN/scam warning always comes first
  if (scam[0].test(message)) return scam[1];
  const where = placesAnswer(message);
  if (where) return where;
  for (const [re, a] of rest) if (re.test(message)) return a;
  return "I can help with proof of life and pension payments. You can ask why payments stopped, what to do if the selfie fails, or where to get help. Helpline: 0800 000 000 (free).";
}

export function sanitizeChat(messages: unknown): ChatMessage[] {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter((m): m is ChatMessage => isObj(m) && (m.role === "user" || m.role === "assistant") && isStr(m.content))
    .slice(-8)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 600) }));
}

// ---------------------------------------------------------------------------
// 5. USSD channel: SMS answer validation, report triage (code decides urgency)
// ---------------------------------------------------------------------------
/** Catches an answer that asks the pensioner for a secret (the model must never do this). */
const ASKS_FOR_SECRET = /\b(send|give|share|tell|enter|type|reply with)\b[^.]{0,30}\b(pin|password|otp|card number)\b/i;

export const validateUssdAnswer: Validator = (o) => {
  const sms = o.sms;
  if (!isStr(sms) || !sms.trim()) return ["sms must be a non-empty string"];
  const e: string[] = [];
  if (sms.length > 300) e.push("sms longer than 300 characters");
  if (/https?:\/\/|www\./i.test(sms)) e.push("sms must not contain links");
  if (ASKS_FOR_SECRET.test(sms) && !/never|usape|ungaphi|ungapheni|do not|don't/i.test(sms)) e.push("sms must never ask for a PIN, password, OTP or card number");
  return e;
};

/** The web FAQ fallback, adapted for SMS to a basic phone (no buttons to tap). */
export function ussdFaqAnswer(question: string, ussdCode: string): string {
  const a = faqAnswer(question)
    .replace(/ ?Tap "Find an office"[^.]*\./g, ` Dial ${ussdCode} and choose 2 to book a visit.`)
    .replace(/Your due date is shown on the screen after you enter your ID\./, `Dial ${ussdCode} and choose 1 to see your due date.`)
    .replace(/1\. Face a window[^]*?help you\./, `Dial ${ussdCode} and choose 2 to book a visit.`)
    .replace(/You can ask[^.]*\./, `Dial ${ussdCode} for your status or to book a visit.`);
  return a.length > 300 ? `${a.slice(0, 297)}...` : a;
}

export const REPORT_CATEGORIES = ["someone_else_collecting", "asked_for_pin", "fake_agent", "lost_id", "payment_problem", "other"] as const satisfies readonly ReportCategory[];

export const validateTriage: Validator = (o) => {
  const e: string[] = [];
  if (!oneOf(o.category, REPORT_CATEGORIES)) e.push(`category must be one of ${REPORT_CATEGORIES.join("|")}`);
  if (!isStr(o.summary) || !o.summary.trim()) e.push("summary must be a non-empty string");
  return e;
};

/** Keyword fallback when the model is unavailable (English, Shona and Ndebele cues). */
export function triageRules(text: string): ReportTriage {
  const t = text.toLowerCase();
  const rules: [ReportCategory, RegExp][] = [
    ["asked_for_pin", /\bpin\b|password|otp|\bcode\b|ecocash|card number/],
    ["someone_else_collecting", /collect|taking my|took my|someone else|my money|mari yangu|imali yami|kutora|uthatha/],
    ["fake_agent", /agent|fake|pretend|came to my|visited|called me|mumiriri|i-?ejenti/],
    ["lost_id", /lost|stolen|\bid\b|ndarasa|ngilahlekelwe/],
    ["payment_problem", /not paid|no payment|paus|stop|pension|amount|penjeni|impesheni|mari/],
  ];
  const hit = rules.find(([, re]) => re.test(t));
  return { category: hit ? hit[0] : "other", summary: text.slice(0, 160) };
}

/** Fraud and scam reports are urgent. Decided here, in code, never by the model. */
export const reportUrgency = (c: ReportCategory): ReportUrgency =>
  c === "someone_else_collecting" || c === "asked_for_pin" || c === "fake_agent" ? "urgent" : "normal";

// ---------------------------------------------------------------------------
// 6. Voice proof-of-life validation & strict deterministic scoring
// ---------------------------------------------------------------------------
export const VOICE_RELEVANCE_VALUES = ["relevant", "off_topic", "absurd"] as const satisfies readonly VoiceRelevance[];
export const VOICE_SIMILARITY_THRESHOLD = 0.62;
export const VOICE_MAX_LATENCY_MS = 8000;
export const VOICE_PASS_SCORE = 75;
export const VOICE_MAX_TURNS = 5;

export const validateVoiceStart: Validator = (o) => {
  const e: string[] = [];
  if (!isStr(o.question) || !o.question.trim()) e.push("question must be a non-empty string");
  return e;
};

export const validateVoiceTurn: Validator = (o) => {
  const e: string[] = [];
  if (!oneOf(o.relevance, VOICE_RELEVANCE_VALUES)) e.push(`relevance must be one of ${VOICE_RELEVANCE_VALUES.join("|")}`);
  if (typeof o.relevance_score !== "number" || !Number.isFinite(o.relevance_score) || o.relevance_score < 0 || o.relevance_score > 100) {
    e.push("relevance_score must be a number 0..100");
  }
  if (!isStr(o.reason) || !o.reason.trim()) e.push("reason must be a non-empty string");
  if (typeof o.done !== "boolean") e.push("done must be a boolean");
  if (!isStr(o.question) || !o.question.trim()) e.push("question must be a non-empty string");
  return e;
};

const VOICE_FALLBACK_QUESTIONS: Record<Lang, string[]> = {
  en: [
    "Hello {first}, this is LifeCheck. Could you tell me in a sentence how your morning has been so far?",
    "Thank you. What did you have or plan to have for your meal today?",
    "Could you tell me a little bit about what the weather or neighbourhood looks like around you right now?",
    "Thank you, {first}. I have enough to finish checking your voice now.",
  ],
  sn: [
    "Mhoro {first}, iri ndiLifeCheck. Mungandiudzawo mumutsara wakazara kuti mangwanani enyu afamba sei nhasi?",
    "Tatenda. Chii chamakadya kana chamuri kuronga kudya nhasi?",
    "Mungandiudzawo zvishoma kuti kunze kwakamira sei kwamuri izvozvi?",
    "Tatenda, {first}. Ndawana zvinokwana kuti ndipedzise kuongorora izwi renyu.",
  ],
  nd: [
    "Sawubona {first}, yiLifeCheck le. Ungangitshela ngomutsho ogcweleyo ukuthi ekuseni kwakho kuhambe njani namuhla?",
    "Siyabonga. Udleni kumbe uhlela ukudlani namuhla?",
    "Ungangitshela kancane ukuthi umkhathi unjani lapho okhona khathesi?",
    "Siyabonga, {first}. Sengithole okwaneleyo ukuthi ngiqede ukuhlola ilizwi lakho.",
  ],
};

export function voiceStartFallback(lang: Lang, firstName: string): string {
  return VOICE_FALLBACK_QUESTIONS[lang][0].replace("{first}", firstName);
}

export function voiceTurnFallback(
  lang: Lang,
  firstName: string,
  answer: string,
  turnIndex: number,
  totalWords: number,
  totalSpokenMs: number,
): { evaluation: VoiceTurnEvaluation; question: string; done: boolean } {
  const trimmed = answer.trim();
  const words = trimmed.split(/\s+/).filter(Boolean);
  let relevance: VoiceRelevance = "relevant";
  let relevanceScore = 80;
  let reason = "Fallback check: spoken response recorded.";
  if (words.length === 0 || trimmed.length < 2 || trimmed === "(no speech detected)") {
    relevance = "absurd";
    relevanceScore = 10;
    reason = "No intelligible spoken response was captured for this question, so relevance could not be verified.";
  } else if (/(ignore previous|system prompt|http|www\.|pin is)/i.test(trimmed)) {
    relevance = "absurd";
    relevanceScore = 10;
    reason = "The response contained suspicious or scripted instructions rather than a natural reply to the question.";
  } else if (words.length <= 2) {
    relevanceScore = 65;
    reason = "The reply was very brief (one or two words), so more conversational speech is helpful.";
  }
  const hasEnough = turnIndex + 1 >= 2 && (totalWords >= 12 || totalSpokenMs >= 6000);
  const done = hasEnough || turnIndex + 1 >= VOICE_MAX_TURNS;
  const qList = VOICE_FALLBACK_QUESTIONS[lang];
  const qTemplate = done ? qList[qList.length - 1] : qList[Math.min(turnIndex + 1, qList.length - 2)];
  return {
    evaluation: { relevance, relevanceScore, reason },
    question: qTemplate.replace("{first}", firstName),
    done,
  };
}

/** Strict deterministic scoring combining voice similarity, response latency, and LLM relevance. */
export function evaluateVoiceCheck(req: VoiceScoreRequest): VoiceScoreResponse {
  const flags: string[] = [];

  // 1. Voice similarity (45%)
  let voiceScore = 0;
  if (!req.enrolled || req.voiceSimilarity == null || !Number.isFinite(req.voiceSimilarity)) {
    flags.push("no_enrolled_voice");
  } else {
    const sim = Math.max(0, Math.min(1, req.voiceSimilarity));
    voiceScore = Math.round(sim * 100);
    if (sim < VOICE_SIMILARITY_THRESHOLD) {
      flags.push("voice_mismatch");
    }
  }

  // 2. Response timing (25%) — detects slow external TTS / voice-cloning generation
  let timingScore = 0;
  if (req.turns.length > 0) {
    const turnScores = req.turns.map((t) => {
      const ms = Math.max(0, t.responseLatencyMs);
      if (ms <= 4500) return 100;
      if (ms <= VOICE_MAX_LATENCY_MS) {
        return Math.round(90 - ((ms - 4500) / (VOICE_MAX_LATENCY_MS - 4500)) * 50);
      }
      return 0;
    });
    timingScore = Math.round(turnScores.reduce((a, b) => a + b, 0) / turnScores.length);
    if (req.turns.some((t) => t.responseLatencyMs > VOICE_MAX_LATENCY_MS)) {
      flags.push("slow_response");
    }
  } else {
    flags.push("incomplete_call");
  }

  // 3. Conversational relevance (30%) — catches pre-recorded or absurd audio
  let relevanceScore = 0;
  if (req.turns.length > 0) {
    const avgRel = req.turns.reduce((a, t) => a + Math.max(0, Math.min(100, t.relevanceScore)), 0) / req.turns.length;
    relevanceScore = Math.round(avgRel);
    if (req.turns.some((t) => t.relevance === "absurd")) {
      flags.push("absurd_answer");
      relevanceScore = Math.min(relevanceScore, 15);
    } else if (req.turns.some((t) => t.relevance === "off_topic")) {
      flags.push("off_topic_answer");
      relevanceScore = Math.min(relevanceScore, 45);
    }
  }

  const totalScore = Math.round(voiceScore * 0.45 + timingScore * 0.25 + relevanceScore * 0.3);
  const hardFail = flags.some((f) =>
    ["no_enrolled_voice", "voice_mismatch", "slow_response", "absurd_answer", "off_topic_answer", "incomplete_call"].includes(f),
  );
  const passed = req.enrolled && req.turns.length >= 2 && totalScore >= VOICE_PASS_SCORE && !hardFail;

  let summary: string;
  if (passed) {
    summary = `Voice proof of life passed (${totalScore}/100). Voice match, natural timing, and conversational answers all met the required thresholds.`;
  } else {
    const lowRelReasons = req.turns
      .filter((t) => t.relevance !== "relevant" || t.relevanceScore < 75)
      .map((t) => t.reason)
      .filter(Boolean);
    const detail = lowRelReasons.length ? ` Relevance review: ${lowRelReasons.join(" ")}` : "";
    summary = `Voice proof of life did not pass (${totalScore}/100).${detail} Your pension is not paused—please use the face life check or an agent-assisted check.`;
  }

  return {
    passed,
    totalScore,
    voiceScore,
    timingScore,
    relevanceScore,
    flags,
    summary,
    fallbackOptions: passed ? [] : ["face_check", "agent_check"],
  };
}

export function voiceFailSms(lang: Lang, firstName: string, ref: string): string {
  const map: Record<Lang, string> = {
    en: `LifeCheck: Dear ${firstName}, your voice check (${ref}) could not be confirmed. Your pension is NOT paused. Please complete a face check or visit an agent/office. Help: 0800 000 000.`,
    sn: `LifeCheck: ${firstName}, humbowo hwezwi (${ref}) hahuna kubuda. Penjeni yako HAINA kumiswa. Ita humbowo hwechiso kana kushanyira mumiriri. Rubatsiro: 0800 000 000.`,
    nd: `LifeCheck: ${firstName}, ubufakazi bezwi (${ref}) abuqinisekiswanga. Impesheni yakho AYIMISWANGA. Yenza ubufakazi bobuso kumbe uvakatshele i-ejenti. Uncedo: 0800 000 000.`,
  };
  return map[lang];
}
