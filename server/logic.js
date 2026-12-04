// Deterministic logic around the AI calls: validation, comparison, risk rules,
// guardrails and fallbacks. Pure functions — covered by test/logic.test.js.

// ---------------------------------------------------------------------------
// Generic helpers
// ---------------------------------------------------------------------------
const isStr = (v) => typeof v === "string";
const isStrOrNull = (v) => v === null || typeof v === "string";
const oneOf = (v, xs) => xs.includes(v);

export function haversineKm(a, b) {
  const R = 6371, rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function levenshtein(a, b) {
  const m = a.length, n = b.length;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 1; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++)
    for (let j = 1; j <= n; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[m][n];
}

export const normId = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const OCR_DIGITS = { 0: "O", 1: "I", 5: "S", 8: "B" };
const normName = (s) => String(s || "").toUpperCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
  .replace(/[0158]/g, (d) => OCR_DIGITS[d]).replace(/[-,.]/g, " ").replace(/[^A-Z ]/g, "").split(/\s+/).filter(Boolean);

export function maskId(id) {
  const n = normId(id);
  return n.length <= 4 ? "••••" : `${n.slice(0, 2)}••••${n.slice(-3)}`;
}

// ---------------------------------------------------------------------------
// 1. ID document: validate extraction, compare with record (code decides)
// ---------------------------------------------------------------------------
export function validateIdExtract(o) {
  const e = [];
  if (!oneOf(o.document_type, ["national_id", "passport", "drivers_licence", "other", "none"])) e.push("document_type invalid");
  for (const k of ["id_number", "surname", "first_names", "date_of_birth"]) if (!isStrOrNull(o[k])) e.push(`${k} must be string or null`);
  if (o.date_of_birth && !/^\d{4}-\d{2}-\d{2}$/.test(o.date_of_birth)) e.push("date_of_birth must be YYYY-MM-DD or null");
  if (!oneOf(o.legibility, ["good", "partial", "poor"])) e.push("legibility invalid");
  if (typeof o.screen_or_photocopy_suspected !== "boolean") e.push("screen_or_photocopy_suspected must be boolean");
  if (!Array.isArray(o.quality_issues) || !o.quality_issues.every(isStr)) e.push("quality_issues must be string[]");
  return e;
}

/** Each record name token must match some extracted token (edit distance ≤ 1 for tokens ≥ 5 chars). */
export function namesMatch(recordName, extractedFull) {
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
export function compareIdToRecord(ex, record, opts = {}) {
  const checks = [];
  const fullName = [ex.first_names, ex.surname].filter(Boolean).join(" ");
  const idOk = ex.id_number ? normId(ex.id_number) === normId(record.id) : null;
  const nameOk = fullName ? namesMatch(record.name, fullName) : null;
  const dobOk = ex.date_of_birth ? ex.date_of_birth === record.dob : null;

  checks.push({ field: "ID number", found: ex.id_number ? maskId(ex.id_number) : null, ok: idOk });
  checks.push({ field: "Name", found: fullName || null, ok: nameOk });
  checks.push({ field: "Date of birth", found: ex.date_of_birth, ok: dobOk });

  const warnings = [];
  const demo = !!opts.demo;
  const screen = ex.screen_or_photocopy_suspected && !demo;
  if (screen) warnings.push("Looks like a photo of a screen or a photocopy. Ask for the original card.");
  if (ex.document_type !== "national_id" && !(demo && ex.document_type === "other")) warnings.push(ex.document_type === "none" ? "No identity document detected." : `Document looks like: ${ex.document_type.replace("_", " ")}.`);
  for (const q of ex.quality_issues || []) if (!(demo && /specimen|demo|watermark|not a (real|photograph)/i.test(q))) warnings.push(`Image quality: ${q}`);
  if (demo) warnings.push("Demo specimen card: specimen/original-document warnings relaxed for this demo only.");

  let verdict;
  if (idOk === false || nameOk === false || dobOk === false) verdict = "mismatch";
  else if (idOk === true && nameOk === true) verdict = screen ? "needs_original" : "match";
  else verdict = "unreadable";

  return { verdict, checks, warnings };
}

// ---------------------------------------------------------------------------
// 2. Risk: signals, rules, validation, guardrail merge
// ---------------------------------------------------------------------------
const clampInt = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v) || 0)));

/** Turn the raw verification context into named signals (what the LLM sees). */
export function computeSignals(input) {
  const s = {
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
    s.gps_source = input.gps?.source?.startsWith("Device") ? "device_gps" : "branch_fallback";
    if (input.gps && a.branchLat != null) {
      s.distance_from_branch_km = +haversineKm({ lat: input.gps.lat, lng: input.gps.lng }, { lat: a.branchLat, lng: a.branchLng }).toFixed(1);
    }
    s.agent_is_field_agent = !!a.isField;
    s.id_document_check = String(input.idDocument || "not_done").slice(0, 20);
  }
  return s;
}

const LEVELS = ["low", "medium", "high"];
const levelFromScore = (x) => (x >= 60 ? "high" : x >= 30 ? "medium" : "low");

/** Transparent points-based rules. Used as fallback AND as a floor under the AI. */
export function rulesRisk(s) {
  const reasons = [];
  let score = 5;
  let floor = "low";
  const add = (pts, signal, explanation, minLevel) => {
    score += pts;
    reasons.push({ signal, explanation });
    if (minLevel && LEVELS.indexOf(minLevel) > LEVELS.indexOf(floor)) floor = minLevel;
  };

  if (s.id_document_check === "mismatch") add(45, "id_document_check", "The ID document details did not match the pension record.", "high");
  const farKm = s.agent_is_field_agent ? 80 : 30;
  if (s.distance_from_branch_km > farKm && s.gps_source === "device_gps") add(40, "distance_from_branch_km", `Captured ${s.distance_from_branch_km} km from the agent's registered location.`, "high");
  else if (s.distance_from_branch_km > 5 && s.gps_source === "device_gps" && !s.agent_is_field_agent) add(12, "distance_from_branch_km", `Captured ${s.distance_from_branch_km} km from the branch.`);
  if (s.face_result === "fail" || s.prior_face_mismatches > 0) add(25, "prior_face_mismatches", "There were face mismatches for this pensioner before this pass.", "medium");
  if (s.agent_verifications_last_hour > 12) add(30, "agent_verifications_last_hour", `Agent did ${s.agent_verifications_last_hour} verifications in the last hour.`, "medium");
  else if (s.agent_verifications_last_hour > 6) add(10, "agent_verifications_last_hour", `Agent is verifying quickly (${s.agent_verifications_last_hour} in the last hour).`);
  if (s.pensioner_age >= 100) add(20, "pensioner_age", `Pensioner is ${s.pensioner_age} years old.`);
  if (s.days_since_last_verification > 730) add(15, "days_since_last_verification", "Record was lapsed for more than two years.");
  if (s.local_hour < 6 || s.local_hour >= 21) add(10, "local_hour", `Verification at an unusual hour (${s.local_hour}:00).`);
  if (s.liveness_attempts >= 3) add(8, "liveness_attempts", `${s.liveness_attempts} liveness attempts before passing.`);
  if (s.liveness_mode === "simulated_no_ai") add(15, "liveness_mode", "Liveness was not machine-verified (simulated mode).", "medium");
  if (s.reference_face_enrolled_now && s.channel === "self_service") add(15, "reference_face_enrolled_now", "First digital verification: no earlier face to compare against.");
  if (s.gps_source === "branch_fallback") add(8, "gps_source", "Device GPS unavailable; branch location used.");
  if (["unreadable", "manual", "needs_original"].includes(s.id_document_check)) add(10, "id_document_check", "ID document was not machine-confirmed.");

  score = Math.min(100, score);
  let level = levelFromScore(score);
  if (LEVELS.indexOf(floor) > LEVELS.indexOf(level)) {
    level = floor;
    score = Math.max(score, floor === "high" ? 60 : 30); // keep score consistent with level
  }
  if (!reasons.length) reasons.push({ signal: "all", explanation: "No risk signals triggered." });
  return { risk_level: level, risk_score: score, floor, reasons: reasons.slice(0, 4) };
}

export function validateRisk(o) {
  const e = [];
  if (!oneOf(o.risk_level, LEVELS)) e.push("risk_level must be low|medium|high");
  if (!Number.isFinite(Number(o.risk_score)) || o.risk_score < 0 || o.risk_score > 100) e.push("risk_score must be 0-100");
  if (!Array.isArray(o.reasons) || !o.reasons.length || !o.reasons.every((r) => isStr(r?.signal) && isStr(r?.explanation))) e.push("reasons must be non-empty [{signal, explanation}]");
  if (!oneOf(o.recommended_action, ["approve", "human_review"])) e.push("recommended_action must be approve|human_review");
  if (!isStr(o.reviewer_summary)) e.push("reviewer_summary must be a string");
  return e;
}

/**
 * Guardrail: the AI can raise risk but never lower it below the rule floor,
 * and anything not "low" always goes to a human.
 */
export function mergeRisk(ai, rules, signals) {
  let level = ai.risk_level;
  const overridden = LEVELS.indexOf(rules.floor) > LEVELS.indexOf(level);
  if (overridden) level = rules.floor;
  const knownSignals = new Set(Object.keys(signals));
  const reasons = ai.reasons.slice(0, 4).map((r) => ({
    signal: String(r.signal).slice(0, 60),
    explanation: String(r.explanation).slice(0, 240),
    grounded: knownSignals.has(r.signal), // flags reasons citing signals that don't exist
  }));
  return {
    risk_level: level,
    risk_score: clampInt(Math.max(ai.risk_score, overridden ? rules.risk_score : 0), 0, 100),
    reasons,
    recommended_action: level === "low" && ai.recommended_action === "approve" ? "approve" : "human_review",
    reviewer_summary: String(ai.reviewer_summary).slice(0, 300),
    guardrail: overridden ? `Raised to ${level}: rule floor (${rules.reasons[0]?.signal})` : null,
  };
}

// ---------------------------------------------------------------------------
// 3. SMS: validate the AI wrote the required facts verbatim; template fallback
// ---------------------------------------------------------------------------
export function validateSms(facts, kind = "confirmed") {
  const required = kind === "pending" ? ["reference", "helpline"] : ["reference", "next_due", "helpline"];
  return (o) => {
    const e = [];
    if (!isStr(o.sms)) return ["sms must be a string"];
    if (o.sms.length > 320) e.push("sms longer than 320 characters");
    for (const k of required) if (!o.sms.includes(facts[k])) e.push(`sms must contain ${k} "${facts[k]}" exactly`);
    if (kind === "pending" && facts.next_due && o.sms.includes(facts.next_due)) e.push("pending sms must not mention a due date");
    if (/https?:\/\//i.test(o.sms)) e.push("sms must not contain links");
    return e;
  };
}

export function templateSms(f, kind = "confirmed") {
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
const FAQ = {
  en: [
    [/pin|password|otp|code|ecocash/i, "Never share your PIN, password or any code with anyone, including people who say they are from the pension office. If someone asked you for one, call 0800 000 000 (free)."],
    [/fail|not work|error|camera|selfie/i, "If the selfie check fails: 1. Face a window or a bright light. 2. Remove hat or sunglasses. 3. Ask someone to hold the phone. If it still fails, visit any partner bank branch and an agent will help you."],
    [/stop|suspend|paus|not paid|no money/i, "Payments pause if proof of life is not done within 60 days after the due date. Complete your proof of life now and payments restart from the next pay cycle."],
    [/when|due|date|expire/i, "Proof of life is needed once every 12 months. Your due date is shown on the screen after you enter your ID."],
    [/branch|agent|bank|visit/i, "You can visit any partner bank branch. An agent will check your ID card and take a live photo. Field agents also visit rural areas."],
  ],
};
export function faqAnswer(message) {
  for (const [re, a] of FAQ.en) if (re.test(message)) return a;
  return "I can help with proof of life and pension payments. You can ask why payments stopped, what to do if the selfie fails, or where to get help. Helpline: 0800 000 000 (free).";
}

export function sanitizeChat(messages) {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && isStr(m.content))
    .slice(-8)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 600) }));
}
