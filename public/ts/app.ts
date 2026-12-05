import type {
  AiMeta, AssistContext, ReportCategory, UssdResponse, Gps, IdCheckResponse, IdDocumentStatus, IdVerdict, Lang, Offline, RiskContext, RiskLevel, RiskResponse,
  VoiceTurnMessage, VoiceTurnRecord,
} from "../../shared/types.ts";
import { AGENTS, PENSIONERS } from "./data.ts";
import * as store from "./store.ts";
import * as ai from "./ai.ts";
import { isOffline } from "./ai.ts";
import * as voice from "./voice.ts";
import {
  loadModels, startCamera, stopCamera, runLiveness, euclidean, matchScore,
  MATCH_THRESHOLD, PROMPTS, CHALLENGE_ICONS, type PromptKind,
} from "./liveness.ts";
import { icon, hydrateIcons } from "./icons.ts";
import { translate, type StringKey } from "./i18n.ts";
import type { AgentSession, FaceDecision, LivenessPass, Pensioner, Review, VerificationRecord } from "./types.ts";
import type { Place, PlaceKind } from "../../shared/types.ts";
import { PLACES, NSSA_PHONE, nearest, matchesQuery } from "../../shared/places.ts";

type Risk = RiskResponse | Offline | null;

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------
/** Required element: throws if missing (a template bug, not a runtime state). */
function $<T extends Element = HTMLElement>(sel: string, root: ParentNode = document): T {
  const el = root.querySelector<T>(sel);
  if (!el) throw new Error(`LifeCheck: missing element ${sel}`);
  return el;
}
/** Optional element: null if the view has changed (e.g. after an await). */
const $opt = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document): T | null => root.querySelector<T>(sel);
const $all = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document): T[] => [...root.querySelectorAll<T>(sel)];

const app = $("#app");
const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: unknown): string => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
const fmtDate = (d: string | number | Date) => new Date(d).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
const fmtTime = (d: string | number | Date) => new Date(d).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const age = (dob: string) => Math.floor((Date.now() - new Date(dob).getTime()) / (365.25 * 86400000));
const maskName = (n: string) => n.split(" ").map((w) => w[0] + "•".repeat(Math.max(2, w.length - 1))).join(" ");
const maskPhone = (p: string) => p.slice(0, 8) + p.slice(8, -4).replace(/\d/g, "•") + p.slice(-4);
const initials = (n: string) => n.split(" ").map((w) => w[0]).join("").slice(0, 2);
const firstName = (n: string) => n.split(" ")[0];
const DAY = 86400000;

const LANGS: Lang[] = ["en", "sn", "nd"];
const asLang = (v: unknown): Lang => (LANGS.includes(v as Lang) ? (v as Lang) : "en");

let lang: Lang = "en";
try { lang = asLang(localStorage.getItem("lifecheck.lang")); } catch { /* storage blocked */ }
/** Pensioner-facing text in the selected language. Vars are inserted raw: escape them first. */
const t = <K extends StringKey>(key: K, vars?: Record<string, string | number>) => translate(lang, key, vars);
let cleanup: (() => void) | null = null; // stops camera / aborts liveness when leaving a view
let rerender: (() => void) | null = null; // redraws the current pensioner screen when the language changes
const session: { agent: AgentSession | null } = { agent: null };
try { session.agent = JSON.parse(sessionStorage.getItem("lifecheck.agent") ?? "null") as AgentSession | null; } catch { /* storage blocked */ }

/** `again`: how to redraw this screen in a new language (omit for agent and camera screens). */
function setView(html: string, again: (() => void) | null = null): void {
  if (cleanup) { cleanup(); cleanup = null; }
  hideSms();
  rerender = again;
  app.innerHTML = html;
  app.focus({ preventScroll: true });
  window.scrollTo(0, 0);
  animateIn();
}

// ---------------------------------------------------------------------------
// Motion: each view's blocks rise in, one after another; blocks marked
// .reveal fade up when they scroll into view. Off when the user prefers
// reduced motion (styles.css also stops all animation then).
// ---------------------------------------------------------------------------
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const revealer = "IntersectionObserver" in window
  ? new IntersectionObserver((entries) => entries.forEach((e) => {
      if (e.isIntersecting) { e.target.classList.add("in"); revealer?.unobserve(e.target); }
    }), { rootMargin: "0px 0px -8% 0px", threshold: 0.12 })
  : null;

function animateIn(): void {
  [...app.children].forEach((el, i) => (el as HTMLElement).style.setProperty("--i", String(Math.min(i, 6))));
  app.classList.remove("entering");
  void app.offsetWidth; // restart the animation
  app.classList.add("entering");
  $all(".reveal", app).forEach((el) => (revealer && !reducedMotion.matches ? revealer.observe(el) : el.classList.add("in")));
}

// Verification-flow chrome: step header with progress bar, result icon, privacy note.
function stepHeader(n: number, total: number, back?: string): string {
  const pct = Math.round((n / total) * 100);
  return `<div class="flow-head">
    ${back ? `<a class="flow-back" href="${back}" aria-label="Back">${icon("arrow-left", { size: 22 })}</a>` : `<span class="flow-back" aria-hidden="true"></span>`}
    <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${n}" aria-label="Step ${n} of ${total}"><span style="width:${pct}%"></span></div>
    <span class="step-count">${n}/${total}</span>
  </div>`;
}

type ResultKind = "ok" | "pending" | "warn";
const RESULT_ICONS: Record<ResultKind, string> = { ok: "check", pending: "clock", warn: "triangle-alert" };
function resultIcon(kind: ResultKind): string {
  return `<div class="result-icon result-${kind}" aria-hidden="true">${icon(RESULT_ICONS[kind], { size: 36 })}</div>`;
}

function secureNote(text: string = t("secureFace")): string {
  return `<p class="secure-note">${icon("lock", { size: 14 })}<span>${esc(text)}</span></p>`;
}

/** l: "en" on agent screens, the pensioner's language elsewhere. */
function statusPill(p: Pensioner, l: Lang = "en"): string {
  const s = store.statusOf(p);
  return `<span class="pill pill-${s.code}">${esc(translate(l, "status")[s.code])}</span>`;
}

/** Record value masked the same way the server masks the ID number it read from the card. */
const maskId = (id: string): string => {
  const n = String(id || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return n.length <= 4 ? "••••" : `${n.slice(0, 2)}••••${n.slice(-3)}`;
};

function aiTag(meta: AiMeta | undefined): string {
  if (!meta) return "";
  if (meta.source === "caimex") return `<span class="ai-tag" title="Prompt ${esc(meta.promptVersion)}">${icon("sparkles", { size: 13 })} CAIMEx · ${esc(meta.model)} · ${((meta.latencyMs ?? 0) / 1000).toFixed(1)}s</span>`;
  if (meta.source === "template") return `<span class="ai-tag muted-tag">Template</span>`;
  if (meta.source === "offline") return `<span class="ai-tag warn-tag">Server unreachable</span>`;
  return `<span class="ai-tag warn-tag" title="${esc(meta.error || "")}">${icon("rotate-ccw", { size: 13 })} Rules fallback (AI unavailable)</span>`;
}

const RISK_LABEL: Record<RiskLevel, string> = { low: "Low risk", medium: "Medium risk", high: "High risk" };
const riskPill = (lvl: RiskLevel | "") => `<span class="pill pill-risk-${esc(lvl)}">${(lvl && RISK_LABEL[lvl]) || "Unscored"}</span>`;
/** The scored risk, or null when the review was unavailable. */
const scored = (r: Risk): RiskResponse | null => (r && !isOffline(r) ? r : null);

// ---------------------------------------------------------------------------
// Simulated SMS (text written by CAIMEx in the pensioner's language)
// ---------------------------------------------------------------------------
let smsTimer: ReturnType<typeof setTimeout> | undefined;
function hideSms(): void {
  clearTimeout(smsTimer);
  const el = document.getElementById("sms");
  if (el) el.hidden = true;
}

function showSms(to: string, text: string, meta?: AiMeta): void {
  store.addSms({ to, text, at: new Date().toISOString() });
  $("#sms-to").textContent = `to ${to}`;
  $("#sms-text").textContent = text;
  $("#sms-meta").innerHTML = meta ? aiTag(meta) : "";
  const el = $("#sms");
  el.hidden = false;
  el.classList.remove("show");
  void el.offsetWidth; // restart animation
  el.classList.add("show");
  clearTimeout(smsTimer);
  smsTimer = setTimeout(hideSms, 15000);
}
$("#sms .sms-close").addEventListener("click", hideSms);

async function sendConfirmationSms(p: Pensioner, rec: VerificationRecord): Promise<void> {
  const pending = rec.review?.status === "pending";
  const facts = {
    first_name: firstName(p.name),
    verified_on: fmtTime(rec.timestamp),
    where: rec.channel === "agent" && rec.agent ? `at ${rec.agent.branch} (agent ${rec.agent.id})` : "via self-service",
    reference: rec.ref,
    next_due: fmtDate(rec.validUntil),
  };
  const r = await ai.sms(facts, lang, pending ? "pending" : "confirmed");
  const text = (!isOffline(r) && r.sms) || (pending
    ? `LifeCheck: Dear ${facts.first_name}, we received your proof of life (Ref ${rec.ref}). A staff member will check it. Your pension is NOT paused while we check. Questions? Call 0800 000 000 (free).`
    : `LifeCheck: Dear ${facts.first_name}, your proof of life was confirmed on ${facts.verified_on} ${facts.where}. Ref ${facts.reference}. Pension payments continue. Next due ${facts.next_due}. Not you? Call 0800 000 000 (free).`);
  showSms(p.phone, text, r.ai);
}

// ---------------------------------------------------------------------------
// Help assistant (CAIMEx, multilingual)
// ---------------------------------------------------------------------------
interface HelpMessage { role: "user" | "assistant"; content: string; ai?: AiMeta }
const help: { open: boolean; msgs: HelpMessage[]; ctx: AssistContext; busy: boolean } = { open: false, msgs: [], ctx: {}, busy: false };
const HELP_CHIPS: Record<Lang, string[]> = {
  en: ["Why were my payments stopped?", "The selfie isn't working", "Someone asked for my PIN"],
  sn: ["Nei mari yangu yakamiswa?", "Selfie hairikushanda", "Mumwe munhu andikumbira PIN yangu"],
  nd: ["Kungani imali yami imisiwe?", "I-selfie ayisebenzi", "Omunye ungicela i-PIN yami"],
  // + translate(lang, "chipWhere"), added in renderHelp
};

function setHelpContext(p: Pensioner | null): void {
  if (!p) { help.ctx = {}; return; }
  const s = store.statusOf(p);
  help.ctx = { firstName: firstName(p.name), status: s.code, due: fmtDate(s.due), suspendOn: fmtDate(s.suspendOn), district: p.district };
  placesState.homeTown = p.district;
}

function renderHelp(): void {
  const panel = $("#help-panel");
  $("#help-fab").setAttribute("aria-expanded", String(help.open));
  panel.hidden = !help.open;
  if (!help.open) return;
  const log = $("#help-log");
  const shown: HelpMessage[] = help.msgs.length ? help.msgs : [{ role: "assistant", content: t("helpGreeting") }];
  log.innerHTML = shown
    .map((m) => `<div class="msg msg-${m.role}">${esc(m.content)}${m.ai ? `<div class="msg-meta">${aiTag(m.ai)}</div>` : ""}</div>`).join("")
    + (help.busy ? `<div class="msg msg-assistant typing">…</div>` : "");
  log.scrollTop = log.scrollHeight;
  const chips = $("#help-chips");
  chips.innerHTML = [...HELP_CHIPS[lang], t("chipWhere")].map((c) => `<button type="button" class="chip">${esc(c)}</button>`).join("");
  $all(".chip", chips).forEach((b) => b.addEventListener("click", () => askHelp(b.textContent ?? "")));
}

async function askHelp(text: string): Promise<void> {
  text = text.trim();
  if (!text || help.busy) return;
  help.msgs.push({ role: "user", content: text });
  help.busy = true; renderHelp();
  const r = await ai.assist(help.msgs.map(({ role, content }) => ({ role, content })), lang, help.ctx);
  help.busy = false;
  help.msgs.push({ role: "assistant", content: (!isOffline(r) && r.reply) || t("helpSorry"), ai: r.ai });
  renderHelp();
}

$("#help-fab").addEventListener("click", () => { help.open = !help.open; renderHelp(); if (help.open) $("#help-input").focus(); });
$("#help-close").addEventListener("click", () => { help.open = false; renderHelp(); });
$("#help-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>("#help-input");
  const v = input.value; input.value = "";
  askHelp(v);
});

// ---------------------------------------------------------------------------
// Capture component (shared by both modes)
// ---------------------------------------------------------------------------
function captureMarkup({ allowSwitch, l = "en" }: { allowSwitch: boolean; l?: Lang }): string {
  return `
  <div class="capture">
    <div class="cam-wrap">
      <video playsinline muted autoplay></video>
      <canvas class="landmarks"></canvas>
      <div class="oval" aria-hidden="true"></div>
      <div class="prompt" role="status" aria-live="assertive">
        <span class="prompt-icon" aria-hidden="true">${icon("loader-circle", { size: 24, cls: "spin" })}</span>
        <span class="prompt-text">${esc(PROMPTS[lang].loading)}</span>
      </div>
    </div>
    <ol class="steps" aria-label="Liveness steps"></ol>
    <p class="cap-note muted"></p>
    <div class="row">
      <button type="button" class="btn btn-primary btn-lg" data-act="start" data-retry="${esc(translate(l, "tryAgain"))}" disabled>${esc(translate(l, "ready"))}</button>
      ${allowSwitch ? `<button type="button" class="btn" data-act="switch">Switch camera</button>` : ""}
      <button type="button" class="btn btn-ghost" data-act="cancel">${esc(translate(l, "cancel"))}</button>
    </div>
  </div>`;
}

interface CaptureOptions {
  facing?: "user" | "environment";
  onDone: (res: LivenessPass) => void;
  onCancel?: () => void;
}

/** Mounts the camera + liveness flow inside `root`. Calls onDone(result). Returns a cleanup function. */
function mountCapture(root: ParentNode, { facing = "user", onDone, onCancel }: CaptureOptions): () => void {
  const video = $<HTMLVideoElement>("video", root);
  const canvas = $<HTMLCanvasElement>("canvas", root);
  const promptText = $(".prompt-text", root);
  const promptIcon = $(".prompt-icon", root);
  const promptBox = $(".prompt", root);
  const steps = $(".steps", root);
  const note = $(".cap-note", root);
  const startBtn = $<HTMLButtonElement>('[data-act="start"]', root);
  const abort = { aborted: false };
  let simulate = false;
  let running = false;
  let attempts = 0;
  let lastSpoken = "";

  const setPrompt = (text: string, key: PromptKind) => {
    promptText.textContent = text;
    const name = key === "warn" ? "triangle-alert" : key === "done" ? "circle-check" : key === "hold" ? "camera" : CHALLENGE_ICONS[key] || "scan-face";
    promptIcon.innerHTML = icon(name, { size: 24 });
    promptBox.dataset.kind = key;
    // Spoken prompts help elderly users who can't read the screen well.
    if (key !== "warn" && text !== lastSpoken && "speechSynthesis" in window && running) {
      lastSpoken = text;
      try {
        speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.rate = 0.9;
        speechSynthesis.speak(u);
      } catch { /* speech unavailable */ }
    }
  };
  const setSteps = (i: number, list: LivenessPass["challenges"]) => {
    steps.innerHTML = list.map((c, k) =>
      `<li class="${k < i ? "done" : k === i ? "active" : ""}">${icon(k < i ? "check" : CHALLENGE_ICONS[c], { size: 16 })}<span>${esc(PROMPTS[lang][c].replace(/…$/, ""))}</span></li>`
    ).join("");
  };

  async function boot(): Promise<void> {
    try {
      await startCamera(video, facing);
      canvas.classList.toggle("mirrored", facing === "user");
    } catch (e) {
      note.textContent = `Camera unavailable (${e instanceof Error ? e.message : e}). Running in simulated mode.`;
      simulate = true;
    }
    const ok = await loadModels();
    if (abort.aborted) return;
    if (!ok) {
      simulate = true;
      note.textContent ||= "Face models couldn’t load (offline?). Liveness will be simulated for this demo.";
    } else if (!simulate) {
      note.textContent = "Face analysis runs on this device. No video is uploaded.";
    }
    setPrompt(PROMPTS[lang].center, "center");
    startBtn.disabled = false;
  }

  startBtn.addEventListener("click", async () => {
    startBtn.disabled = true;
    running = true;
    attempts++;
    const res = await runLiveness({ video, canvas, lang, simulate, signal: abort, onPrompt: setPrompt, onStep: setSteps });
    running = false;
    if (abort.aborted) return;
    if (!res.ok) {
      setPrompt(res.reason, "warn");
      startBtn.textContent = startBtn.dataset.retry ?? "";
      startBtn.disabled = false;
      return;
    }
    res.attempts = attempts;
    stopCamera(video);
    onDone(res);
  });

  $('[data-act="cancel"]', root).addEventListener("click", () => onCancel?.());
  $opt('[data-act="switch"]', root)?.addEventListener("click", async () => {
    if (running) return;
    stopCamera(video);
    facing = facing === "user" ? "environment" : "user";
    try {
      await startCamera(video, facing);
      canvas.classList.toggle("mirrored", facing === "user");
    } catch (e) { note.textContent = `Couldn’t switch camera: ${e instanceof Error ? e.message : e}`; }
  });

  boot();
  return () => {
    abort.aborted = true;
    stopCamera(video);
    try { speechSynthesis.cancel(); } catch { /* speech unavailable */ }
  };
}

/** Compare against the enrolled reference face, or enroll on first use. */
function faceDecision(pensionerId: string, res: LivenessPass): FaceDecision {
  if (res.simulated || !res.descriptor) {
    const why = res.simulated ? "simulated mode" : "face-matching model unavailable";
    return { verdict: "pass", label: `Face match not evaluated (${why})`, score: null, enrolled: false };
  }
  const ref = store.getFace(pensionerId);
  if (!ref) {
    store.enrollFace(pensionerId, res.descriptor);
    return { verdict: "pass", label: "Reference face enrolled (first digital proof of life)", score: null, enrolled: true };
  }
  const d = euclidean(ref, res.descriptor);
  const score = matchScore(d);
  return d < MATCH_THRESHOLD
    ? { verdict: "pass", label: `Matches registered face (${score}% similarity)`, score, distance: d }
    : { verdict: "fail", label: `Does not match registered face (${score}% similarity)`, score, distance: d };
}

type RiskExtra = { channel: "self" } | { channel: "agent"; gps: Gps; idDocument: IdDocumentStatus };

/** Build the context the server turns into risk signals (no images, no ID numbers). */
function riskContext(p: Pensioner, res: LivenessPass, face: FaceDecision, extra: RiskExtra): RiskContext {
  const s = store.statusOf(p);
  const ctx: RiskContext = {
    channel: extra.channel,
    pensioner: { age: age(p.dob), statusBefore: s.code, daysSinceLast: Math.round((Date.now() - s.last.getTime()) / DAY) },
    face: { verdict: face.verdict, score: face.score, enrolledNow: !!face.enrolled },
    history: { priorFaceFailures: store.faceFailures(p.id) },
    liveness: { simulated: !!res.simulated, attempts: res.attempts || 1 },
    localHour: new Date().getHours(),
  };
  if (extra.channel === "agent" && session.agent) {
    const a = session.agent;
    const counts = store.agentCounts(a.id);
    ctx.agent = { lastHour: counts.lastHour, today: counts.today, branchLat: a.lat, branchLng: a.lng, isField: a.id.startsWith("FA-") };
    ctx.gps = extra.gps;
    ctx.idDocument = extra.idDocument;
  }
  return ctx;
}

function riskCardMarkup(r: Risk): string {
  if (!r) return `<div class="risk-card loading"><span class="spinner" aria-hidden="true"></span> CAIMEx is reviewing this verification for fraud signals…</div>`;
  if (isOffline(r)) return `<div class="risk-card">${aiTag(r.ai)} Risk review unavailable. This verification will go to human review.</div>`;
  return `
  <div class="risk-card risk-${esc(r.risk_level)}">
    <div class="risk-head">
      ${riskPill(r.risk_level)} <span class="risk-score">${r.risk_score}/100</span>
      <span class="risk-action">${r.recommended_action === "approve" ? "Auto-approve" : "Human review"}</span>
    </div>
    <p class="risk-summary">${esc(r.reviewer_summary)}</p>
    <ul class="risk-reasons">${r.reasons.map((x) => `<li><code>${esc(x.signal)}</code> ${esc(x.explanation)}${x.grounded === false ? ` <span class="warn-tag ai-tag">ungrounded</span>` : ""}</li>`).join("")}</ul>
    ${r.guardrail ? `<p class="guardrail">${icon("shield-alert", { size: 16 })}<span>${esc(r.guardrail)}</span></p>` : ""}
    <div class="risk-foot">${aiTag(r.ai)}</div>
  </div>`;
}

type RecordExtra = Pick<VerificationRecord, "channel" | "risk" | "review"> & Partial<Pick<VerificationRecord, "agent" | "gps" | "idCheck">>;

function buildRecord(p: Pensioner, res: LivenessPass, face: FaceDecision, extra: RecordExtra): VerificationRecord {
  const ts = new Date();
  return {
    ref: store.newRef(),
    pensionerId: p.id,
    pensionerName: p.name,
    timestamp: ts.toISOString(),
    validUntil: new Date(ts.getTime() + 365 * DAY).toISOString(),
    challenges: res.challenges,
    simulated: !!res.simulated,
    attempts: res.attempts || 1,
    face,
    snapshot: res.snapshot,
    device: navigator.userAgent.slice(0, 120),
    ...extra,
  };
}

function reviewFromRisk(r: Risk): Review {
  const s = scored(r);
  const needsHuman = !s || s.recommended_action !== "approve";
  return { status: needsHuman ? "pending" : "auto_approved" };
}

/** Face result for the pensioner: no similarity percentage (confusing, and a hint to fraudsters). */
function faceText(face: FaceDecision, l: Lang): string {
  if (l === "en" && face.verdict !== "pass") return face.label;
  return translate(l, face.enrolled ? "faceEnrolled" : face.score == null ? "faceNotChecked" : "faceMatch");
}

const livenessIcons = (rec: Pick<VerificationRecord, "challenges">) =>
  rec.challenges.filter((c) => c !== "center").map((c) => icon(CHALLENGE_ICONS[c], { size: 16, cls: "muted" })).join("");

/** l: "en" with full detail for agents; the pensioner's language for their own badge. */
function badgeMarkup(p: Pensioner, rec: VerificationRecord, l: Lang = "en", { agentView = true } = {}): string {
  const tr = (k: StringKey) => esc(translate(l, k));
  const who = rec.channel === "agent" && rec.agent ? `Agent ${esc(rec.agent.id)} · ${esc(rec.agent.branch)}` : tr("selfChannel");
  const pending = rec.review?.status === "pending";
  const rejected = rec.review?.status === "rejected";
  const risk = scored(rec.risk);
  return `
  <article class="badge ${pending ? "badge-pending" : ""} ${rejected ? "badge-rejected" : ""}" aria-label="Proof of life record">
    <div class="badge-top">
      <span class="badge-seal" aria-hidden="true">${icon(pending ? "clock" : rejected ? "x" : "check", { size: 22 })}</span>
      <div>
        <div class="badge-kicker">${tr(pending ? "kPending" : rejected ? "kRejected" : "kOk")}</div>
        <div class="badge-name">${esc(p.name)}</div>
      </div>
    </div>
    <div class="badge-body">
      ${rec.snapshot ? `<img class="badge-photo" src="${rec.snapshot}" alt="Live capture of ${esc(p.name)}" />` : `<div class="badge-photo placeholder">${esc(initials(p.name))}</div>`}
      <dl class="kv">
        <dt>${tr("ref")}</dt><dd class="mono">${esc(rec.ref)}</dd>
        <dt>${tr("verified")}</dt><dd>${fmtTime(rec.timestamp)}</dd>
        <dt>${tr("validUntil")}</dt><dd>${pending ? tr("afterReview") : rejected ? "—" : fmtDate(rec.validUntil)}</dd>
        <dt>${tr("channel")}</dt><dd>${who}</dd>
        <dt>${tr("liveness")}</dt><dd class="with-icon">${livenessIcons(rec)} ${rec.simulated ? "(simulated)" : tr("passed")}</dd>
        <dt>${tr("face")}</dt><dd>${esc(agentView ? rec.face.label : faceText(rec.face, l))}</dd>
        ${agentView && rec.idCheck ? `<dt>ID card</dt><dd class="with-icon">${idVerdict(rec.idCheck)}</dd>` : ""}
        ${agentView && risk ? `<dt>Risk</dt><dd>${riskPill(risk.risk_level)}</dd>` : ""}
      </dl>
      <div class="qr" aria-label="QR code for verification reference"></div>
    </div>
  </article>`;
}

function renderQr(root: ParentNode, rec: VerificationRecord): void {
  const el = $opt(".qr", root);
  if (!el) return;
  const url = `${location.origin}${location.pathname}#/verify/${rec.ref}`;
  if (window.QRCode) new window.QRCode(el, { text: url, width: 112, height: 112, correctLevel: window.QRCode.CorrectLevel.M });
  else el.textContent = rec.ref;
}

// ---------------------------------------------------------------------------
// Home
// ---------------------------------------------------------------------------
function viewHome(): void {
  setHelpContext(null);
  // Two lines of about equal length, like a display headline (second line indented)
  const words = t("heroTitle").split(" ");
  const total = words.join(" ").length;
  let cut = 1;
  for (let i = 1, len = words[0].length; i < words.length; len += words[i].length + 1, i++) {
    if (Math.abs(total - 2 * len) < Math.abs(total - 2 * words.slice(0, cut).join(" ").length)) cut = i;
  }
  const arrow = icon("arrow-right", { size: 20 });
  const photoCard = (href: string, img: string, alt: string, ico: string, title: string, text: string, cta: string) => `
    <a class="card card-link photo-card reveal" href="${href}">
      <span class="card-photo"><img src="img/${img}" alt="${esc(alt)}" loading="lazy" decoding="async" /></span>
      <span class="card-body">
        <span class="card-icon" aria-hidden="true">${icon(ico, { size: 22 })}</span>
        <h2>${esc(title)}</h2>
        <p>${esc(text)}</p>
        <span class="card-cta">${esc(cta)} ${arrow}</span>
      </span>
    </a>`;
  setView(`
  <section class="hero">
    <h1 class="hero-title"><span>${esc(words.slice(0, cut).join(" "))}</span> <span class="indent">${esc(words.slice(cut).join(" "))}</span></h1>
    <div class="hero-side">
      <p>${esc(t("heroLead"))}</p>
      <a class="btn btn-outline btn-pill" href="#/self">${esc(t("getStarted"))} ${arrow}</a>
    </div>
  </section>
  <figure class="hero-img">
    <img src="img/hero.jpg" alt="An older woman smiling outdoors among trees" fetchpriority="high" />
    <figcaption class="hero-chip">${icon("circle-check", { size: 20 })}<span>${esc(t("heroChip"))}</span></figcaption>
  </figure>
  <section class="cards">
    ${photoCard("#/self", "smartphone.jpg", "An older man smiling at his phone", "smartphone", t("selfTitle"), t("selfText"), t("selfCta"))}
    ${photoCard("#/agent", "branch.jpg", "A smiling older woman in a local shop", "landmark", t("agentTitle"), t("agentText"), t("agentCta"))}
    ${photoCard("#/ussd", "keypad.jpg", "A hand holding a basic keypad phone", "phone", t("ussdTitle"), t("ussdText"), t("ussdCta"))}
  </section>
  <a class="office-banner reveal" href="#/places">
    <img src="img/community.jpg" alt="Older people gathered at a community meeting, smiling" loading="lazy" decoding="async" />
    <span class="office-text"><span class="office-title">${esc(t("findOffice"))}</span><span class="office-go" aria-hidden="true">${arrow}</span></span>
  </a>
  <section class="how reveal">
    <div class="how-photo"><img src="img/reading.jpg" alt="A grandmother reading at home" loading="lazy" decoding="async" /></div>
    <div class="how-body">
      <h2>${esc(t("howTitle"))}</h2>
      <ol>${t("how").map(([b, rest]) => `<li><strong>${esc(b)}</strong> ${esc(rest)}</li>`).join("")}</ol>
    </div>
  </section>`, viewHome);
}

// ---------------------------------------------------------------------------
// Mode 1: Pensioner self-service
// ---------------------------------------------------------------------------
function viewSelf(): void {
  setHelpContext(null);
  setView(`
  <section class="panel narrow">
    ${stepHeader(1, 3, "#/")}
    <h1>${esc(t("enterId"))}</h1>
    <p class="muted">${esc(t("enterIdLead"))}</p>
    <form id="idform" class="stack" autocomplete="off">
      <label class="field">
        <span>${esc(t("idLabel"))}</span>
        <input id="pid" name="pid" inputmode="text" placeholder="e.g. 63-123456 A 42" required autofocus />
      </label>
      <p id="iderr" class="error" role="alert" hidden></p>
      <button class="btn btn-primary btn-lg" type="submit">${esc(t("continue"))}</button>
    </form>
    <details class="demo-hint">
      <summary>${esc(t("demoIds"))}</summary>
      <ul>${PENSIONERS.map((p) => `<li><button type="button" class="linklike mono" data-fill="${esc(p.id)}">${esc(p.id)}</button> · ${esc(p.district)}</li>`).join("")}</ul>
    </details>
    ${secureNote(t("secureId"))}
  </section>`, () => { const typed = $opt<HTMLInputElement>("#pid")?.value; viewSelf(); if (typed) $<HTMLInputElement>("#pid").value = typed; });

  const pid = $<HTMLInputElement>("#pid");
  $all("[data-fill]", app).forEach((b) => b.addEventListener("click", () => { pid.value = b.dataset.fill ?? ""; }));
  $("#idform").addEventListener("submit", (e) => {
    e.preventDefault();
    const p = store.findPensioner(pid.value);
    if (!p) {
      const err = $("#iderr");
      err.innerHTML = `${esc(t("idNotFound"))} <a href="#/places">${esc(t("findOffice"))}</a>`;
      err.hidden = false;
      return;
    }
    viewSelfConfirm(p);
  });
}

function viewSelfConfirm(p: Pensioner): void {
  setHelpContext(p);
  const s = store.statusOf(p);
  setView(`
  <section class="panel narrow">
    ${stepHeader(2, 3, "#/self")}
    <h1>${esc(t("isThisYou"))}</h1>
    <div class="who">
      <div class="avatar">${esc(initials(p.name))}</div>
      <div>
        <div class="who-name">${esc(maskName(p.name))}</div>
        <div class="muted">${t("ageLine", { age: age(p.dob), district: esc(p.district), phone: esc(maskPhone(p.phone)) })}</div>
      </div>
    </div>
    <div class="status-box status-${s.code}">
      ${statusPill(p, lang)}
      <p>${s.code === "suspended"
        ? esc(t("suspendedMsg", { date: fmtDate(s.suspendOn) }))
        : s.code === "overdue"
          ? esc(t("overdueMsg", { due: fmtDate(s.due), suspendOn: fmtDate(s.suspendOn) }))
          : esc(t("dueMsg", { due: fmtDate(s.due) }))}</p>
    </div>
    <h2 class="h3">${esc(t("beforeStart"))}</h2>
    <ul class="tips">
      <li>${icon("sun", { size: 20 })}<span>${esc(t("tipLight"))}</span></li>
      <li>${icon("glasses", { size: 20 })}<span>${esc(t("tipGlasses"))}</span></li>
      <li>${icon("volume-2", { size: 20 })}<span>${esc(t("tipVolume"))}</span></li>
      <li>${icon("message-circle-question", { size: 20 })}<span>${t("tipHelp", { help: `<strong>${esc(t("helpLabel"))}</strong>` })}</span></li>
    </ul>
    <label class="check">
      <input type="checkbox" id="consent" />
      <span>${esc(t("consent"))}</span>
    </label>
    <div class="row">
      <button class="btn btn-primary btn-lg" id="go" disabled>${esc(t("yesMe"))}</button>
      <a class="btn btn-ghost" href="#/self">${esc(t("notMe"))}</a>
    </div>
    ${secureNote()}
  </section>`, () => viewSelfConfirm(p));
  const consent = $<HTMLInputElement>("#consent");
  const go = $<HTMLButtonElement>("#go");
  consent.addEventListener("change", () => { go.disabled = !consent.checked; });
  go.addEventListener("click", () => viewSelfCapture(p));
}

function viewSelfCapture(p: Pensioner): void {
  setView(`
  <section class="panel narrow">
    ${stepHeader(3, 3)}
    <h1>${esc(t("liveSelfie"))}</h1>
    <p class="muted">${esc(t("liveSelfieLead"))}</p>
    ${captureMarkup({ allowSwitch: false, l: lang })}
    ${secureNote()}
  </section>`);
  cleanup = mountCapture(app, {
    facing: "user",
    onCancel: () => viewSelfConfirm(p),
    onDone: async (res) => {
      const face = faceDecision(p.id, res);
      if (face.verdict === "fail") { store.recordFaceFailure(p.id); return viewFail(p, face, "#/self"); }
      setView(`<section class="panel narrow center-text"><div class="risk-card loading"><span class="spinner"></span> ${esc(t("confirming"))}</div></section>`);
      const risk = await ai.risk(riskContext(p, res, face, { channel: "self" }));
      const rec = store.addVerification(buildRecord(p, res, face, { channel: "self", risk, review: reviewFromRisk(risk) }));
      viewSelfDone(p, rec);
    },
  });
}

function viewSelfDone(p: Pensioner, rec: VerificationRecord, sendSms = true): void {
  const pending = rec.review.status === "pending";
  setView(`
  <section class="panel narrow center-text">
    ${resultIcon(pending ? "pending" : "ok")}
    <h1>${esc(t(pending ? "thanksTitle" : "verifiedTitle", { name: firstName(p.name) }))}</h1>
    <p class="lead">${esc(t(pending ? "pendingLead" : "okLead"))} ${esc(t("smsSent", { phone: maskPhone(p.phone) }))}</p>
    ${badgeMarkup(p, rec, lang, { agentView: false })}
    <div class="row center">
      <button class="btn" onclick="window.print()">${esc(t("print"))}</button>
      <a class="btn btn-ghost" href="#/">${esc(t("done"))}</a>
    </div>
  </section>`, () => { viewSelfDone(p, rec, false); });
  renderQr(app, rec);
  if (sendSms) setTimeout(() => sendConfirmationSms(p, rec), 600);
}

function viewFail(p: Pensioner, face: FaceDecision, back: string): void {
  const agent = back.startsWith("#/agent");
  // Agents see the similarity score; pensioners get plain advice (a % confuses them and coaches fraudsters).
  const l: Lang = agent ? "en" : lang;
  const tr = (k: StringKey) => esc(translate(l, k));
  setView(`
  <section class="panel narrow center-text">
    ${resultIcon("warn")}
    <h1>${tr("failTitle")}</h1>
    <p class="lead">${agent ? `${esc(face.label)}.` : tr("failLead")}</p>
    <p class="muted">${tr("failHelp")}</p>
    <div class="row center">
      <button class="btn btn-primary" id="retry">${tr("tryAgain")}</button>
      <a class="btn btn-ghost" href="${back}">${tr("back")}</a>
    </div>
    ${agent ? "" : `<p><a href="#/places?town=${encodeURIComponent(p.district)}">${icon("map-pin", { size: 16 })} ${esc(t("findOffice"))}</a></p>`}
  </section>`, agent ? null : () => viewFail(p, face, back));
  $("#retry").addEventListener("click", () => (agent ? viewAgentPensioner(p) : viewSelfCapture(p)));
}

// ---------------------------------------------------------------------------
// Find an office: NSSA offices + partner bank branches (shared/places.ts)
// ---------------------------------------------------------------------------
type PlaceFilter = "all" | PlaceKind;
const placesState: {
  filter: PlaceFilter;
  query: string;
  /** Device location; never leaves the browser. */
  here: { lat: number; lng: number } | null;
  locating: boolean;
  locError: boolean;
  /** District of the last pensioner looked up, shown first as "Your area". */
  homeTown: string;
} = { filter: "all", query: "", here: null, locating: false, locError: false, homeTown: "" };

const KIND_ORDER: Record<PlaceKind, number> = { nssa_office: 0, partner_branch: 1 };
const mapsUrl = (p: Place) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([p.name, p.address, p.town, "Zimbabwe"].filter(Boolean).join(", "))}`;

function sortedPlaces(): (Place & { km?: number })[] {
  const st = placesState;
  const shown = PLACES.filter((p) => (st.filter === "all" || p.kind === st.filter) && matchesQuery(p, st.query));
  if (st.here) return nearest(st.here, shown);
  const home = st.homeTown.toLowerCase();
  return shown
    .map((p, i) => ({ p, i }))
    .sort((a, b) => Number(b.p.town.toLowerCase() === home) - Number(a.p.town.toLowerCase() === home)
      || KIND_ORDER[a.p.kind] - KIND_ORDER[b.p.kind] || a.i - b.i)
    .map(({ p }) => p);
}

function placeItem(p: Place & { km?: number }): string {
  const nssa = p.kind === "nssa_office";
  const mine = !placesState.here && p.town.toLowerCase() === placesState.homeTown.toLowerCase();
  const km = p.km == null ? "" : ` · ${esc(t("kmAway", { km: p.km < 10 ? p.km.toFixed(1) : Math.round(p.km) }))}`;
  return `<li class="place${p.demo ? " place-demo" : ""}">
    <span class="place-icon${nssa ? "" : " place-icon-bank"}" aria-hidden="true">${icon(nssa ? "building-2" : "landmark", { size: 22 })}</span>
    <div class="place-body">
      <div class="place-name">${esc(p.name)}</div>
      <div class="place-tags">
        <span class="tag">${esc(t(nssa ? "kNssa" : "kPartner"))}</span>
        ${mine ? `<span class="tag tag-home">${esc(t("yourArea"))}</span>` : ""}
      </div>
      <div class="muted">${esc(p.town)}${p.province === p.town ? "" : ` · ${esc(p.province)}`}${km}</div>
      ${p.demo ? "" : `<div class="${p.address ? "" : "muted place-noaddr"}">${esc(p.address ?? t("noAddress"))}</div>`}
    </div>
    ${p.demo ? "" : `<a class="btn btn-sm place-go" href="${esc(mapsUrl(p))}" target="_blank" rel="noopener noreferrer">${icon("navigation", { size: 16 })}<span>${esc(t("directions"))}</span></a>`}
  </li>`;
}

function renderPlaceList(): void {
  const list = $opt("#plist");
  if (!list) return; // view changed
  const st = placesState;
  const items = sortedPlaces();
  list.innerHTML = items.length
    ? items.map(placeItem).join("")
    : `<li class="place-empty muted">${esc(t("noPlaces", { q: st.query }))}</li>`;
  $("#pstatus").textContent = st.locating ? t("locating") : st.locError ? t("locFailed") : st.here ? t("sortedNear") : "";
  $<HTMLButtonElement>("#near").disabled = st.locating;
  $all<HTMLButtonElement>("[data-kind]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.kind === st.filter)));
}

function viewPlaces(town = ""): void {
  if (town) { placesState.query = town; placesState.here = null; }
  const st = placesState;
  const filters: [PlaceFilter, StringKey][] = [["all", "fAll"], ["nssa_office", "fNssa"], ["partner_branch", "fPartner"]];
  const other: [string, StringKey, StringKey][] = [
    ["calendar-days", "payDayTitle", "payDayText"],
    ["house", "homeVisitTitle", "homeVisitText"],
    ["plane", "abroadTitle", "abroadText"],
  ];
  setView(`
  <section class="panel places">
    <h1>${esc(t("placesTitle"))}</h1>
    <p class="muted">${esc(t("placesLead"))}</p>
    <div class="places-tools">
      <div>
        <button type="button" id="near" class="btn btn-primary">${icon("locate-fixed", { size: 18 })} ${esc(t("nearMe"))}</button>
        <p class="hint">${icon("lock", { size: 13 })} ${esc(t("nearMeNote"))}</p>
      </div>
      <label class="field">
        <span>${esc(t("searchTown"))}</span>
        <input id="pq" type="search" value="${esc(st.query)}" placeholder="Gweru, Masvingo…" autocomplete="off" />
      </label>
      <div class="seg" role="group" aria-label="${esc(t("placesTitle"))}">
        ${filters.map(([k, label]) => `<button type="button" data-kind="${k}" aria-pressed="${st.filter === k}">${esc(t(label))}</button>`).join("")}
      </div>
    </div>
    <p id="pstatus" class="pstatus" role="status"></p>
    <ul id="plist" class="place-list" aria-live="polite"></ul>
    <p class="place-call">${icon("phone", { size: 18 })}<span>${esc(t("callFirst", { phone: NSSA_PHONE }))}</span></p>
  </section>
  <section class="panel">
    <h2>${esc(t("otherWays"))}</h2>
    <ul class="other-ways">
      ${other.map(([ic, title, text]) => `<li><span class="place-icon" aria-hidden="true">${icon(ic, { size: 20 })}</span><div><strong>${esc(t(title))}</strong><p class="muted">${esc(t(text))}</p></div></li>`).join("")}
    </ul>
  </section>
  <p class="muted fine">${esc(t("placesSource", { date: fmtDate("2026-12-05") }))}</p>`, () => viewPlaces());

  renderPlaceList();
  $<HTMLInputElement>("#pq").addEventListener("input", (e) => {
    st.query = (e.target as HTMLInputElement).value;
    renderPlaceList();
  });
  $all<HTMLButtonElement>("[data-kind]").forEach((b) => b.addEventListener("click", () => {
    st.filter = (b.dataset.kind as PlaceFilter) || "all";
    renderPlaceList();
  }));
  $("#near").addEventListener("click", () => {
    if (!navigator.geolocation) { st.locError = true; renderPlaceList(); return; }
    st.locating = true; st.locError = false; renderPlaceList();
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        st.locating = false;
        st.here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        st.query = "";
        const q = $opt<HTMLInputElement>("#pq");
        if (q) q.value = "";
        renderPlaceList();
      },
      () => { st.locating = false; st.locError = true; renderPlaceList(); },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 },
    );
  });
}

// ---------------------------------------------------------------------------
// Mode 2: Agent
// ---------------------------------------------------------------------------
function requireAgent(): AgentSession | null {
  if (!session.agent) viewAgentLogin();
  return session.agent;
}

function viewAgentLogin(): void {
  setView(`
  <section class="panel narrow">
    <h1>Agent login</h1>
    <p class="muted">For bank tellers and field agents.</p>
    <form id="login" class="stack" autocomplete="off">
      <label class="field"><span>Agent ID</span><input id="aid" placeholder="AG-1021" required autofocus /></label>
      <label class="field"><span>PIN</span><input id="apin" type="password" inputmode="numeric" maxlength="6" placeholder="••••" required /></label>
      <p id="lerr" class="error" role="alert" hidden></p>
      <button class="btn btn-primary btn-lg" type="submit">Log in</button>
    </form>
    <details class="demo-hint">
      <summary>Demo agents (PIN 1234)</summary>
      <ul>${AGENTS.map((a) => `<li><button type="button" class="linklike mono" data-fill="${esc(a.id)}">${esc(a.id)}</button> · ${esc(a.name)}, ${esc(a.branch)}</li>`).join("")}</ul>
    </details>
  </section>`);
  const aid = $<HTMLInputElement>("#aid");
  const apin = $<HTMLInputElement>("#apin");
  $all("[data-fill]", app).forEach((b) => b.addEventListener("click", () => { aid.value = b.dataset.fill ?? ""; apin.value = "1234"; }));
  $("#login").addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#lerr");
    let a: AgentSession | null = null;
    try { a = await store.agentLogin(aid.value.trim().toUpperCase(), apin.value); }
    catch (ex) { err.textContent = `Could not log in: ${ex instanceof Error ? ex.message : String(ex)}`; err.hidden = false; return; }
    if (!a) { err.textContent = "Wrong agent ID or PIN."; err.hidden = false; return; }
    session.agent = { id: a.id, name: a.name, branch: a.branch, lat: a.lat, lng: a.lng };
    try { sessionStorage.setItem("lifecheck.agent", JSON.stringify(session.agent)); } catch { /* storage blocked */ }
    viewAgentHome();
  });
}

function viewAgentHome(query = ""): void {
  const a = requireAgent();
  if (!a) return;
  setHelpContext(null);
  const recent = store.allVerifications().slice(0, 8);
  const queue = store.pendingReviews();
  const channelLabel = (v: VerificationRecord) => (v.channel === "agent" && v.agent ? `Agent ${esc(v.agent.id)}` : "Self-service");
  setView(`
  <section class="panel">
    <div class="agent-bar">
      <div><strong>${esc(a.name)}</strong> <span class="mono muted">${esc(a.id)}</span><br><span class="muted">${esc(a.branch)}</span></div>
      <button class="btn btn-ghost btn-sm" id="logout">Log out</button>
    </div>
    <h1>Find pensioner</h1>
    <label class="field search">
      <span class="sr-only">Search by name, national ID or pension number</span>
      <input id="q" type="search" placeholder="Name, National ID or pension number" value="${esc(query)}" autofocus />
    </label>
    <ul class="results" id="results"></ul>
  </section>

  <section class="panel">
    <h2 class="h3">Human review queue <span class="count">${queue.length}</span></h2>
    <p class="muted small">Cases the AI risk review sent to a person. Only a person can approve or reject.</p>
    ${queue.length ? `<ul class="queue">${queue.map((v) => `
      <li class="queue-item">
        <div class="queue-main">
          <strong>${esc(v.pensionerName)}</strong> ${riskPill(scored(v.risk)?.risk_level ?? "")}
          <div class="muted small">${esc(v.ref)} · ${fmtTime(v.timestamp)} · ${channelLabel(v)}</div>
          ${scored(v.risk)?.reviewer_summary ? `<p class="small">${esc(scored(v.risk)?.reviewer_summary)}</p>` : ""}
        </div>
        <div class="queue-actions">
          <a class="btn btn-sm" href="#/verify/${esc(v.ref)}">Details</a>
          <button class="btn btn-sm btn-primary" data-approve="${esc(v.ref)}">Approve</button>
          <button class="btn btn-sm btn-danger" data-reject="${esc(v.ref)}">Reject</button>
        </div>
      </li>`).join("")}</ul>` : `<p class="muted">Nothing waiting for review.</p>`}
  </section>

  ${ussdRequestsPanel()}

  <section class="panel">
    <h2 class="h3">Recent verifications</h2>
    ${recent.length ? `<table class="log"><thead><tr><th>Ref</th><th>Pensioner</th><th>When</th><th>Channel</th><th>Risk</th><th>Status</th></tr></thead><tbody>
      ${recent.map((r) => `<tr>
        <td class="mono"><a href="#/verify/${esc(r.ref)}">${esc(r.ref)}</a></td>
        <td>${esc(r.pensionerName)}</td>
        <td>${fmtTime(r.timestamp)}</td>
        <td>${channelLabel(r)}</td>
        <td>${scored(r.risk) ? riskPill(scored(r.risk)!.risk_level) : "—"}</td>
        <td>${esc((r.review?.status || "").replace("_", " "))}</td></tr>`).join("")}
    </tbody></table>` : `<p class="muted">No verifications yet in this demo.</p>`}
  </section>

  <section class="panel">
    <h2 class="h3">CAIMEx activity</h2>
    <p class="muted small">Every AI call: task, model, latency and outcome. No images or ID numbers are logged.</p>
    <div id="ailog"><span class="spinner"></span></div>
  </section>`);

  const q = $<HTMLInputElement>("#q");
  const renderResults = () => {
    const list = store.searchPensioners(q.value);
    $("#results").innerHTML = list.length ? list.map((p) => `
      <li><button class="result" data-id="${esc(p.id)}">
        <span class="avatar sm">${esc(initials(p.name))}</span>
        <span class="result-main"><strong>${esc(p.name)}</strong><span class="mono muted">${esc(p.id)} · ${esc(p.pensionNo)}</span></span>
        ${statusPill(p)}
      </button></li>`).join("") : `<li class="muted">No pensioner matches “${esc(q.value)}”.</li>`;
    $all(".result", app).forEach((b) => b.addEventListener("click", () => {
      const p = store.findPensioner(b.dataset.id ?? "");
      if (p) viewAgentPensioner(p);
    }));
  };
  q.addEventListener("input", renderResults);
  renderResults();

  const decide = (ref: string, status: Review["status"]) => {
    store.updateVerification(ref, { review: { status, by: a.id, at: new Date().toISOString() } });
    viewAgentHome(q.value);
  };
  $all("[data-approve]", app).forEach((b) => b.addEventListener("click", () => decide(b.dataset.approve ?? "", "approved")));
  $all("[data-reject]", app).forEach((b) => b.addEventListener("click", () => {
    if (confirm("Reject this proof of life? The pensioner will be asked to visit a branch.")) decide(b.dataset.reject ?? "", "rejected");
  }));

  $("#logout").addEventListener("click", () => {
    session.agent = null;
    try { sessionStorage.removeItem("lifecheck.agent"); } catch { /* storage blocked */ }
    viewAgentLogin();
  });

  ai.aiLog().then((r) => {
    const el = $opt("#ailog");
    if (!el) return;
    if (isOffline(r)) { el.innerHTML = `<p class="muted">Server unreachable. Start it with <code>npm start</code>.</p>`; return; }
    el.innerHTML = r.events.length ? `<table class="log"><thead><tr><th>Time</th><th>Task</th><th>Model</th><th>Latency</th><th>Outcome</th></tr></thead><tbody>
      ${r.events.slice(0, 12).map((e) => `<tr><td>${new Date(e.at).toLocaleTimeString("en-GB")}</td><td>${esc(e.task)}</td><td class="mono">${esc(e.model || "—")}</td>
      <td>${e.latencyMs != null ? `${e.latencyMs} ms` : "—"}</td><td><span class="outcome outcome-${esc(e.outcome)}">${esc(e.outcome)}</span>${e.note ? ` <small class="muted">${esc(e.note.slice(0, 80))}</small>` : ""}</td></tr>`).join("")}
      </tbody></table>` : `<p class="muted">No AI calls yet.</p>`;
  });
}

type IdShown = IdVerdict | IdDocumentStatus;
const ID_VERDICT: Record<IdShown, string> = {
  match: "Card matches the record",
  mismatch: "Card does NOT match the record",
  unreadable: "Card could not be fully read",
  needs_original: "Possible screen or photocopy — ask for the original",
  ai_unavailable: "Automatic reading unavailable",
  manual: "Checked by hand by the agent",
};
const ID_VERDICT_ICON: Record<IdShown, [string, string]> = { match: ["circle-check", "tone-ok"], mismatch: ["circle-x", "tone-bad"], unreadable: ["triangle-alert", "tone-warn"], needs_original: ["triangle-alert", "tone-warn"], ai_unavailable: ["rotate-ccw", "tone-warn"], manual: ["user-check", "tone-ok"] };
function idVerdict(v: IdShown): string {
  const [name, cls] = ID_VERDICT_ICON[v] || ["info", "muted"];
  return `${icon(name, { size: 18, cls })}<span>${esc(ID_VERDICT[v] || v)}</span>`;
}

function viewAgentPensioner(p: Pensioner): void {
  if (!requireAgent()) return;
  const s = store.statusOf(p);
  const st: { idResult: IdCheckResponse | null; busy: boolean } = { idResult: null, busy: false };
  // Shown next to what CAIMEx read from the card; keys match the server's check names (server/logic.ts).
  const recordValue: Record<string, string> = { "ID number": maskId(p.id), "Name": p.name, "Date of birth": p.dob };
  setView(`
  <section class="panel narrow">
    <button class="btn btn-ghost btn-sm back-link" id="back">${icon("arrow-left", { size: 18 })} Back to search</button>
    <div class="who">
      <div class="avatar">${esc(initials(p.name))}</div>
      <div><div class="who-name">${esc(p.name)}</div><div class="muted">Age ${age(p.dob)} · ${esc(p.district)}</div></div>
    </div>
    <dl class="kv">
      <dt>National ID</dt><dd class="mono">${esc(p.id)}</dd>
      <dt>Pension no.</dt><dd class="mono">${esc(p.pensionNo)}</dd>
      <dt>Date of birth</dt><dd>${fmtDate(p.dob)}</dd>
      <dt>Phone (SMS)</dt><dd>${esc(p.phone)}</dd>
      <dt>Last proof of life</dt><dd>${fmtDate(s.last)}</dd>
      <dt>Status</dt><dd>${statusPill(p)}</dd>
      <dt>Reference face</dt><dd>${store.getFace(p.id) ? "Enrolled" : "Not yet enrolled. This capture will enrol it."}</dd>
      <dt>Reference voice</dt><dd id="agent-voice-dd">${store.getVoice(p.id) ? "Enrolled" : "Not yet enrolled"}</dd>
    </dl>

    <h2 class="h3">1 · Check the ID card</h2>
    <p class="muted small">Take a photo of the pensioner’s ID card. CAIMEx reads it and LifeCheck compares it with the record. The photo is not stored.</p>
    <div class="row">
      <label class="btn">
        ${icon("camera", { size: 20 })} Photograph ID card
        <input type="file" id="idfile" accept="image/*" capture="environment" hidden />
      </label>
      <button class="btn btn-ghost btn-sm" id="demo-ok" type="button">Demo: matching card</button>
      <button class="btn btn-ghost btn-sm" id="demo-bad" type="button">Demo: wrong card</button>
    </div>
    <div id="idres" class="idres" aria-live="polite"></div>

    <h2 class="h3">2 · Capture the live face</h2>
    <label class="check" id="manual-wrap" hidden><input type="checkbox" id="manual" /><span id="manual-text">I checked the original ID card by hand and it matches this record.</span></label>
    <button class="btn btn-primary btn-lg" id="cap" disabled>Capture live face</button>

    <h2 class="h3" style="margin-top:1.5rem">3 · Enrol voiceprint (for basic-phone calls)</h2>
    <div id="agent-voice-box"></div>
  </section>`);

  const manual = $<HTMLInputElement>("#manual");
  const cap = $<HTMLButtonElement>("#cap");

  const renderId = () => {
    const el = $opt("#idres");
    if (!el) return; // agent left this screen while CAIMEx was still reading
    const r = st.idResult;
    if (st.busy) { el.innerHTML = `<div class="risk-card loading"><span class="spinner"></span> CAIMEx is reading the card…</div>`; return; }
    if (!r) { el.innerHTML = ""; return; }
    el.innerHTML = `
      <div class="id-card-result id-${esc(r.verdict)}">
        <strong class="with-icon">${idVerdict(r.verdict)}</strong>
        ${r.checks?.length ? `<table class="log compact id-compare"><thead><tr><th>Field</th><th>Pension record</th><th>On card</th><th></th></tr></thead><tbody>
          ${r.checks.map((c) => `<tr class="${c.ok === false ? "row-bad" : c.ok == null ? "row-unknown" : ""}"><td>${esc(c.field)}</td><td class="mono">${esc(recordValue[c.field] ?? "—")}</td><td class="mono">${c.found == null ? `<span class="muted">unreadable</span>` : esc(c.found)}</td><td class="ok-cell">${c.ok === true ? icon("circle-check", { size: 18, cls: "tone-ok", label: "matches" }) : c.ok === false ? icon("circle-x", { size: 18, cls: "tone-bad", label: "does not match" }) : "—"}</td></tr>`).join("")}</tbody></table>` : ""}
        ${r.warnings?.length ? `<ul class="warns">${r.warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>` : ""}
        <div>${aiTag(r.ai)}</div>
      </div>`;
    const ok = r.verdict === "match";
    $("#manual-wrap").hidden = ok;
    $("#manual-text").textContent = r.verdict === "mismatch"
      ? "Override: I checked the original card by hand and I am sure it is this pensioner. (Sent to human review.)"
      : "I checked the original ID card by hand and it matches this record.";
    cap.disabled = !(ok || manual.checked);
  };

  const runCheck = async (dataUrl: string, demo = false) => {
    st.busy = true; st.idResult = null; renderId();
    cap.disabled = true;
    const r = await ai.idCheck(dataUrl, { id: p.id, name: p.name, dob: p.dob }, demo);
    st.busy = false;
    st.idResult = isOffline(r) ? { verdict: "ai_unavailable", checks: [], warnings: ["Server unreachable. Check the card by hand."], ai: r.ai } : r;
    manual.checked = false;
    renderId();
  };

  $<HTMLInputElement>("#idfile").addEventListener("change", async (e) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (f) runCheck(await ai.toJpeg(f));
  });
  $("#demo-ok").addEventListener("click", async () => runCheck(await ai.toJpeg(ai.demoIdCard(p)), true));
  $("#demo-bad").addEventListener("click", async () => {
    const other = PENSIONERS.find((x) => x.id !== p.id) ?? p;
    runCheck(await ai.toJpeg(ai.demoIdCard(other)), true);
  });
  manual.addEventListener("change", () => { cap.disabled = !manual.checked && st.idResult?.verdict !== "match"; });
  $("#back").addEventListener("click", () => viewAgentHome());
  cap.addEventListener("click", () => {
    const v = st.idResult?.verdict;
    const idDocument: IdDocumentStatus = v === "match" ? "match" : v === "mismatch" ? "mismatch" : "manual";
    viewAgentCapture(p, idDocument);
  });

  // Guided 9s voiceprint enrolment + 4s verification test before saving to Supabase
  const voiceState: {
    step: "idle" | "preview" | "recording" | "ready" | "testing";
    embedding: number[] | null;
    audioUrl: string | null;
    testPct: number | null;
    error: string;
    countdown: number;
  } = { step: "idle", embedding: null, audioUrl: null, testPct: null, error: "", countdown: 0 };

  const renderVoiceBox = () => {
    const box = $opt("#agent-voice-box");
    const dd = $opt("#agent-voice-dd");
    if (!box) return;
    const enrolled = Boolean(store.getVoice(p.id));
    if (dd) dd.textContent = enrolled ? "Enrolled" : "Not yet enrolled";
    const first = p.name.split(" ")[0];
    const readPrompt = `My name is ${p.name} and I live in ${p.district}. Today I am completing my LifeCheck voice enrolment so I can confirm my pension by phone.`;
    const testPrompt = `Hello LifeCheck, this is ${first} calling from ${p.district} today.`;

    if (voiceState.step === "preview") {
      box.innerHTML = `
        <p class="small"><strong>Prepare to read aloud:</strong> have ${esc(first)} read the sentence below naturally in a quiet spot, then press <strong>Start 9s recording</strong>.</p>
        <blockquote class="small" style="margin:0.5rem 0;padding:0.6rem 0.8rem;background:var(--surface-2);border-left:3px solid var(--accent);border-radius:6px">"${esc(readPrompt)}"</blockquote>
        <div class="row" style="margin-top:0.6rem">
          <button type="button" class="btn btn-primary" id="av-begin">Start 9s recording</button>
          <button type="button" class="btn btn-ghost" id="av-cancel">Cancel</button>
        </div>`;
      $opt("#av-begin")?.addEventListener("click", startGuidedEnroll);
      $opt("#av-cancel")?.addEventListener("click", () => { voiceState.step = "idle"; renderVoiceBox(); });
      return;
    }

    if (voiceState.step === "recording") {
      box.innerHTML = `
        <p class="small"><strong>Read aloud clearly (${voiceState.countdown}s remaining):</strong></p>
        <blockquote class="small" style="margin:0.5rem 0;padding:0.6rem 0.8rem;background:var(--surface-2);border-left:3px solid var(--accent);border-radius:6px">"${esc(readPrompt)}"</blockquote>
        <p class="muted small">Recording microphone audio...</p>`;
      return;
    }

    if (voiceState.step === "ready" || voiceState.step === "testing") {
      const testPassed = voiceState.testPct !== null && voiceState.testPct >= 62;
      box.innerHTML = `
        <p class="small"><strong>1. Listen back to the 9-second sample:</strong></p>
        ${voiceState.audioUrl ? `<audio controls src="${voiceState.audioUrl}" style="width:100%;margin:0.4rem 0;height:36px"></audio>` : ""}
        <p class="small" style="margin-top:0.6rem"><strong>2. Test recognition before saving:</strong> have ${esc(first)} say: <em>"${esc(testPrompt)}"</em></p>
        ${voiceState.testPct !== null ? `<p class="small">Test match score: <span class="pill ${testPassed ? "ok" : "warn"}">${voiceState.testPct}% ${testPassed ? "Recognised" : "Too low — redo in a quieter spot"}</span></p>` : ""}
        ${voiceState.error ? `<p class="small warn">${esc(voiceState.error)}</p>` : ""}
        <div class="row" style="margin-top:0.6rem">
          <button type="button" class="btn btn-ghost" id="av-test" ${voiceState.step === "testing" ? "disabled" : ""}>${voiceState.step === "testing" ? "Testing (4s)..." : "Run 4s voice test"}</button>
          <button type="button" class="btn btn-primary" id="av-save" ${!voiceState.embedding || voiceState.step === "testing" ? "disabled" : ""}>Save voiceprint</button>
          <button type="button" class="btn btn-ghost" id="av-redo" ${voiceState.step === "testing" ? "disabled" : ""}>Redo</button>
        </div>`;

      $opt("#av-test")?.addEventListener("click", async () => {
        if (!voiceState.embedding) return;
        voiceState.step = "testing";
        voiceState.error = "";
        renderVoiceBox();
        try {
          const clip = await voice.recordEnrollmentClip(4000);
          const testEmb = await voice.extractSpeakerEmbedding(clip.audioUrl);
          const sim = voice.cosineSimilarity(voiceState.embedding, testEmb);
          voiceState.testPct = sim !== null ? Math.round(sim * 100) : null;
        } catch (e) {
          voiceState.error = e instanceof Error ? e.message : String(e);
        }
        voiceState.step = "ready";
        renderVoiceBox();
      });

      $opt("#av-save")?.addEventListener("click", () => {
        if (!voiceState.embedding) return;
        const agentId = session.agent?.id;
        store.enrollVoice(p.id, voiceState.embedding, voiceState.audioUrl ?? undefined, agentId);
        voiceState.step = "idle";
        voiceState.embedding = null;
        voiceState.testPct = null;
        renderVoiceBox();
      });

      $opt("#av-redo")?.addEventListener("click", () => {
        voiceState.step = "preview";
        voiceState.embedding = null;
        voiceState.audioUrl = null;
        voiceState.testPct = null;
        voiceState.error = "";
        renderVoiceBox();
      });
      return;
    }

    const savedUrl = store.getVoiceSample(p.id);
    box.innerHTML = `
      <p class="muted small">Record a guided 9-second speech sample so ${esc(first)} can verify their identity by voice on a basic phone (*384*55#).</p>
      <div class="row" style="align-items:center">
        <span class="small">Status: ${enrolled ? `<span class="pill ok">Enrolled</span>` : `<span class="pill">Not enrolled</span>`}</span>
        <button type="button" class="btn btn-ghost" id="av-start">${enrolled ? "Re-enrol voiceprint" : "Enrol voiceprint (9s)"}</button>
        ${enrolled ? `<button type="button" class="btn btn-ghost small" id="av-clear">Clear</button>` : ""}
      </div>
      ${savedUrl ? `<audio controls src="${savedUrl}" style="width:100%;margin-top:0.5rem;height:36px"></audio>` : ""}
      ${voiceState.error ? `<p class="small warn">${esc(voiceState.error)}</p>` : ""}`;

    $opt("#av-start")?.addEventListener("click", () => {
      voiceState.step = "preview";
      voiceState.error = "";
      renderVoiceBox();
    });
    $opt("#av-clear")?.addEventListener("click", () => {
      store.clearVoice(p.id);
      renderVoiceBox();
    });
  };

  const startGuidedEnroll = async () => {
    voiceState.step = "recording";
    voiceState.error = "";
    voiceState.testPct = null;
    voiceState.countdown = 9;
    renderVoiceBox();
    const timer = setInterval(() => {
      if (voiceState.countdown > 1) {
        voiceState.countdown--;
        renderVoiceBox();
      }
    }, 1000);
    try {
      const clip = await voice.recordEnrollmentClip(9000);
      clearInterval(timer);
      voiceState.audioUrl = clip.audioUrl;
      const box = $opt("#agent-voice-box");
      if (box) box.innerHTML = `<p class="muted small"><span class="spinner"></span> Extracting 512-d WavLM speaker voiceprint...</p>`;
      voiceState.embedding = await voice.extractSpeakerEmbedding(clip.audioUrl);
      voiceState.step = "ready";
    } catch (e) {
      clearInterval(timer);
      voiceState.step = "idle";
      voiceState.error = `Could not record voiceprint: ${e instanceof Error ? e.message : String(e)}`;
    }
    renderVoiceBox();
  };

  renderVoiceBox();
}

function getGps(agent: AgentSession): Promise<Gps> {
  return new Promise((resolve) => {
    const fallback = (why: string) => resolve({ lat: agent.lat, lng: agent.lng, accuracy: null, source: `Branch location (${why})` });
    if (!navigator.geolocation) return fallback("GPS unavailable");
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: +pos.coords.latitude.toFixed(5), lng: +pos.coords.longitude.toFixed(5), accuracy: Math.round(pos.coords.accuracy), source: "Device GPS" }),
      (err) => fallback(err.code === 1 ? "GPS permission denied" : "GPS timeout"),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 }
    );
  });
}

function viewAgentCapture(p: Pensioner, idDocument: IdDocumentStatus): void {
  const a = requireAgent();
  if (!a) return;
  const gpsPromise = getGps(a); // start early so it's ready by the end of capture
  setView(`
  <section class="panel narrow">
    <p class="step-label">Agent-assisted capture · ${esc(p.name)}</p>
    <h1>Capture live face</h1>
    <p class="muted">Use the back camera to film the pensioner, or turn the screen so they can follow the prompts.</p>
    ${captureMarkup({ allowSwitch: true })}
  </section>`);
  cleanup = mountCapture(app, {
    facing: "environment",
    onCancel: () => viewAgentPensioner(p),
    onDone: async (res) => {
      const face = faceDecision(p.id, res);
      if (face.verdict === "fail") { store.recordFaceFailure(p.id); return viewFail(p, face, "#/agent"); }
      $(".prompt-text", app).textContent = "Attaching agent ID and location…";
      const gps = await gpsPromise;
      viewAgentReview(p, res, face, gps, idDocument);
    },
  });
}

function viewAgentReview(p: Pensioner, res: LivenessPass, face: FaceDecision, gps: Gps, idDocument: IdDocumentStatus): void {
  const a = requireAgent();
  if (!a) return;
  const mapUrl = `https://www.openstreetmap.org/?mlat=${gps.lat}&mlon=${gps.lng}#map=16/${gps.lat}/${gps.lng}`;
  let risk: Risk = null;
  setView(`
  <section class="panel narrow">
    <h1>Review and submit</h1>
    <div class="review">
      ${res.snapshot ? `<img class="review-photo" src="${res.snapshot}" alt="Captured face" />` : `<div class="review-photo placeholder">${esc(initials(p.name))}</div>`}
      <dl class="kv">
        <dt>Pensioner</dt><dd>${esc(p.name)} <span class="mono muted">${esc(p.id)}</span></dd>
        <dt>ID card</dt><dd class="with-icon">${idVerdict(idDocument)}</dd>
        <dt>Liveness</dt><dd class="with-icon">${icon("circle-check", { size: 18, cls: "tone-ok" })} ${livenessIcons(res)} ${res.simulated ? "(simulated)" : "passed"}</dd>
        <dt>Face</dt><dd class="with-icon">${face.verdict === "pass" ? icon("circle-check", { size: 18, cls: "tone-ok" }) : icon("circle-x", { size: 18, cls: "tone-bad" })} ${esc(face.label)}</dd>
        <dt>Agent ID</dt><dd class="mono">${esc(a.id)} · ${esc(a.name)}</dd>
        <dt>Branch</dt><dd>${esc(a.branch)}</dd>
        <dt>GPS</dt><dd><a href="${mapUrl}" target="_blank" rel="noopener">${gps.lat}, ${gps.lng}</a>${gps.accuracy ? ` ±${gps.accuracy} m` : ""}<br><small class="muted">${esc(gps.source)}</small></dd>
        <dt>Time</dt><dd>${fmtTime(new Date())}</dd>
        <dt>SMS to</dt><dd>${esc(p.phone)}</dd>
      </dl>
    </div>
    <h2 class="h3">AI risk review</h2>
    <div id="risk">${riskCardMarkup(null)}</div>
    <div class="row">
      <button class="btn btn-primary btn-lg" id="submit" disabled>Submit and send SMS</button>
      <button class="btn btn-ghost" id="redo">Recapture</button>
    </div>
  </section>`);
  $("#redo").addEventListener("click", () => viewAgentCapture(p, idDocument));

  ai.risk(riskContext(p, res, face, { channel: "agent", gps, idDocument })).then((r) => {
    risk = r;
    const box = $opt("#risk");
    if (!box) return; // navigated away
    box.innerHTML = riskCardMarkup(r);
    const btn = $<HTMLButtonElement>("#submit");
    btn.disabled = false;
    if (reviewFromRisk(r).status === "pending") btn.textContent = "Submit for human review";
  });

  $("#submit").addEventListener("click", () => {
    const rec = store.addVerification(buildRecord(p, res, face, {
      channel: "agent",
      agent: { id: a.id, name: a.name, branch: a.branch },
      gps,
      idCheck: idDocument,
      risk,
      review: reviewFromRisk(risk),
    }));
    viewAgentDone(p, rec);
  });
}

function viewAgentDone(p: Pensioner, rec: VerificationRecord): void {
  const pending = rec.review.status === "pending";
  setView(`
  <section class="panel narrow center-text">
    ${resultIcon(pending ? "pending" : "ok")}
    <h1>${pending ? "Sent for human review" : "Submitted"}</h1>
    <p class="lead">${pending
      ? `${esc(p.name)}’s proof of life is in the review queue. Payments are not paused while it is checked.`
      : `${esc(p.name)} is verified until ${fmtDate(rec.validUntil)}.`} An SMS is on its way.</p>
    ${badgeMarkup(p, rec)}
    <div class="row center">
      <button class="btn btn-primary" id="next">Next pensioner</button>
      <button class="btn" onclick="window.print()">Print receipt</button>
    </div>
  </section>`);
  renderQr(app, rec);
  $("#next").addEventListener("click", () => viewAgentHome());
  setTimeout(() => sendConfirmationSms(p, rec), 600);
}

// ---------------------------------------------------------------------------
// Verification lookup (QR target + review details)
// ---------------------------------------------------------------------------
function viewVerify(ref: string): void {
  const rec = store.allVerifications().find((r) => r.ref === ref);
  const p = rec && store.findPensioner(rec.pensionerId);
  if (!rec || !p) {
    setView(`<section class="panel narrow center-text">${resultIcon("warn")}<h1>${esc(t("notFound"))}</h1><p class="muted mono">${esc(ref)}</p><a class="btn" href="#/">${esc(t("home"))}</a></section>`, () => viewVerify(ref));
    return;
  }
  if (!session.agent) return viewVerifyPublic(p, rec);
  setView(`
  <section class="panel narrow">
    <p class="step-label">Verification lookup</p>
    ${badgeMarkup(p, rec)}
    ${rec.gps ? `<p class="muted">Captured at ${rec.gps.lat}, ${rec.gps.lng} (${esc(rec.gps.source)})</p>` : ""}
    ${rec.review?.by ? `<p class="muted">Review: ${esc(rec.review.status)} by ${esc(rec.review.by)} on ${fmtTime(rec.review.at ?? "")}</p>` : ""}
    ${rec.risk ? `<h2 class="h3">AI risk review</h2>${riskCardMarkup(rec.risk)}` : ""}
    <div class="row"><button class="btn btn-ghost" onclick="history.back()">${icon("arrow-left", { size: 18 })} Back</button></div>
  </section>`);
  renderQr(app, rec);
}

/**
 * What anyone scanning the QR code sees: enough to check the certificate is real
 * and current, and nothing more. No photo, GPS, agent, ID number or risk review.
 */
function viewVerifyPublic(p: Pensioner, rec: VerificationRecord): void {
  const st = rec.review?.status;
  const expired = new Date(rec.validUntil) < new Date();
  const [kind, key, ico]: [ResultKind, StringKey, string] = st === "pending" ? ["pending", "pvPending", "clock"]
    : st === "rejected" ? ["warn", "pvRejected", "circle-x"]
    : expired ? ["warn", "pvExpired", "calendar-x"]
    : ["ok", "pvValid", "circle-check"];
  setView(`
  <section class="panel narrow center-text">
    <p class="step-label">${esc(t("pvTitle"))}</p>
    ${resultIcon(kind)}
    <h1 class="with-icon pv-status pv-${kind}">${icon(ico, { size: 26 })} ${esc(t(key))}</h1>
    <dl class="kv pv-kv">
      <dt>${esc(t("pvName"))}</dt><dd>${esc(maskName(p.name))}</dd>
      <dt>${esc(t("ref"))}</dt><dd class="mono">${esc(rec.ref)}</dd>
      <dt>${esc(t("verified"))}</dt><dd>${fmtDate(rec.timestamp)}</dd>
      <dt>${esc(t("validUntil"))}</dt><dd>${st === "pending" ? esc(t("afterReview")) : st === "rejected" ? "—" : fmtDate(rec.validUntil)}</dd>
    </dl>
    ${secureNote(t("pvNote"))}
    <div class="row center"><a class="btn btn-ghost" href="#/agent">${esc(t("agentLogin"))}</a></div>
  </section>`, () => viewVerifyPublic(p, rec));
}

// ---------------------------------------------------------------------------
// USSD simulator: a basic phone dialling *384*55#. The menu runs on the server
// (server/ussd.ts) exactly as it would behind a real USSD gateway.
// ---------------------------------------------------------------------------
const USSD_CODE = "*384*55#";
const UNREGISTERED_PHONE = "+263 77 000 0000";
const REPORT_LABEL: Record<ReportCategory, string> = {
  someone_else_collecting: "Someone else collecting", asked_for_pin: "Asked for PIN", fake_agent: "Suspicious agent",
  lost_id: "Lost ID", payment_problem: "Payment problem", other: "Other",
};

function ussdRequestsPanel(): string {
  const bookings = store.ussdBookings().slice(0, 6);
  const reports = store.ussdReports().slice(0, 6);
  return `<section class="panel">
    <h2 class="h3">From basic phones (USSD ${USSD_CODE}) <span class="count">${bookings.length + reports.length}</span></h2>
    <p class="muted small">Visit bookings and problem reports. CAIMEx sorts each report; code sets the urgency. Nothing here pauses a pension.</p>
    ${reports.length ? `<ul class="queue">${reports.map((r) => `
      <li class="queue-item">
        <div class="queue-main">
          <strong>${esc(r.pensionerName)}</strong>
          <span class="pill ${r.urgency === "urgent" ? "pill-risk-high" : "pill-risk-low"}">${r.urgency === "urgent" ? "Urgent" : "Normal"}</span>
          <span class="pill pill-cat">${esc(REPORT_LABEL[r.category] ?? r.category)}</span>
          <div class="muted small">${esc(r.ref)} · ${fmtTime(r.at)} · ${esc(maskPhone(r.phone))}</div>
          <p class="small">${esc(r.summary)}</p>
          <p class="small muted">Typed: “${esc(r.text)}”</p>
          ${aiTag(r.ai)}
        </div>
        <div class="queue-actions"><a class="btn btn-sm" href="tel:${esc(r.phone.replace(/\s/g, ""))}">Call back</a></div>
      </li>`).join("")}</ul>` : ""}
    ${bookings.length ? `<table class="log"><thead><tr><th>Ref</th><th>Pensioner</th><th>Request</th><th>When</th></tr></thead><tbody>
      ${bookings.map((b) => `<tr><td class="mono">${esc(b.ref)}</td><td>${esc(b.pensionerName)}</td>
        <td>${b.kind === "home_visit" ? `Home visit, ${esc(b.district)}` : `Will visit ${esc(b.place ?? "an office")}`}</td><td>${fmtTime(b.at)}</td></tr>`).join("")}
    </tbody></table>` : ""}
    ${!reports.length && !bookings.length ? `<p class="muted">No USSD requests yet. <a href="#/ussd">Open the phone simulator</a>.</p>` : ""}
  </section>`;
}

function viewUssd(): void {
  setHelpContext(null);
  const phones = [...PENSIONERS.map((p) => ({ phone: p.phone, label: `${p.name} · ${p.phone}` })), { phone: UNREGISTERED_PHONE, label: `Unregistered (a relative's phone) · ${UNREGISTERED_PHONE}` }];
  const st = {
    phone: PENSIONERS[0].phone,
    phase: "idle" as "idle" | "session" | "busy" | "ended",
    sessionId: "",
    keys: [] as string[],
  };
  setView(`
  <section class="panel ussd-intro">
    <h1>Basic phone (USSD)</h1>
    <p class="muted">Many pensioners have a phone with no camera and no internet. They dial <strong class="mono">${USSD_CODE}</strong> to check their status, book an agent visit, check an agent is real, ask a question or report a problem. A proof of life still needs a face check, so USSD guides them to one; it never completes one.</p>
  </section>
  <div class="ussd-layout">
    <div class="phone" aria-label="Basic phone simulator">
      <div class="phone-top"><span>Econet</span><span aria-hidden="true">▂▄▆█</span></div>
      <div class="phone-screen" id="ussd-screen" aria-live="polite"></div>
      <form id="ussd-form" class="phone-entry" autocomplete="off">
        <label class="sr-only" for="ussd-input">Type on the phone</label>
        <input id="ussd-input" maxlength="160" spellcheck="false" />
      </form>
      <div class="phone-keys">
        <button type="button" class="pk pk-red" data-act="cancel" aria-label="Cancel">${icon("phone-off", { size: 18 })}</button>
        <button type="button" class="pk" data-act="del" aria-label="Delete">${icon("delete", { size: 18 })}</button>
        <button type="button" class="pk pk-green" data-act="send" aria-label="Send">${icon("phone", { size: 18 })}</button>
        ${["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"].map((k) => `<button type="button" class="pk" data-key="${k}">${k}</button>`).join("")}
      </div>
    </div>
    <div class="ussd-side">
      <section class="panel">
        <label class="field"><span>Calling from</span>
          <select id="ussd-phone">${phones.map((x) => `<option value="${esc(x.phone)}">${esc(x.label)}</option>`).join("")}</select>
        </label>
        <div class="row"><button class="btn btn-primary" id="ussd-dial">Dial ${USSD_CODE}</button></div>
        <p class="muted small">Use the keypad or your keyboard. For a question or report, type words in the box and press the green key.</p>
        <div id="voice-enroll-box"></div>
      </section>
      <section class="panel hidden" id="voice-call-panel"></section>
      <section class="panel">
        <h2 class="h3">SMS inbox</h2>
        <div id="ussd-inbox"></div>
      </section>
      <details class="panel demo-hint">
        <summary>How it works</summary>
        <ul class="small">
          <li>The phone sends every key pressed so far (for example <code>1*2*1</code>) to <code>POST /api/ussd</code>, the same format a USSD gateway uses. Replies start with <code>CON</code> (wait for input) or <code>END</code>.</li>
          <li>Menus are fixed text in English, Shona and Ndebele, at most 160 characters per screen. The AI never writes menu text.</li>
          <li>CAIMEx writes the answer to a typed question (sent by SMS, checked by code) and sorts problem reports. Code decides urgency.</li>
          <li>Agents can see bookings and reports on the agent dashboard.</li>
        </ul>
      </details>
    </div>
  </div>`);

  const screen = $("#ussd-screen");
  const input = $<HTMLInputElement>("#ussd-input");
  const select = $<HTMLSelectElement>("#ussd-phone");
  select.value = st.phone;

  const show = (text: string, hint = "") => {
    screen.innerHTML = `<pre>${esc(text)}</pre>${hint ? `<p class="phone-hint">${esc(hint)}</p>` : ""}`;
  };
  const idle = (msg = "") => {
    st.phase = "idle"; st.keys = []; input.value = "";
    show(msg || "Ready", `Dial ${USSD_CODE} and press the green key`);
  };
  const renderInbox = () => {
    const el = $opt("#ussd-inbox");
    if (!el) return;
    const msgs = store.ussdSmsFor(st.phone);
    el.innerHTML = msgs.length ? `<ul class="sms-list">${msgs.map((m) => `<li><p>${esc(m.text)}</p><div class="muted small">${fmtTime(m.at)} ${aiTag(m.ai)}</div></li>`).join("")}</ul>`
      : `<p class="muted">No messages for this phone yet.</p>`;
  };
  const keep = (r: UssdResponse) => {
    r.sms.forEach((m) => store.addUssdSms(m));
    if (r.booking) store.addUssdBooking(r.booking);
    if (r.report) store.addUssdReport(r.report);
    if (r.sms.length) renderInbox();
    if (r.voiceCall) void startVoiceCall(r.voiceCall);
  };

  const selectedPensioner = () => PENSIONERS.find((p) => p.phone === st.phone) ?? null;

  const renderEnrollBox = () => {
    const box = $opt("#voice-enroll-box");
    if (!box) return;
    const p = selectedPensioner();
    if (!p) {
      box.innerHTML = `<p class="muted small">Voiceprint: select a registered pensioner number to check enrolment status.</p>`;
      return;
    }
    const enrolled = Boolean(store.getVoice(p.id));
    box.innerHTML = `
      <div class="row" style="margin-top:0.75rem;justify-content:space-between;align-items:center">
        <span class="small"><strong>Voiceprint:</strong> ${enrolled ? `<span class="pill ok">Enrolled</span>` : `<span class="pill">Not enrolled</span>`}</span>
        ${enrolled ? "" : `<a href="#/agent" class="btn btn-ghost small">Enrol via agent</a>`}
      </div>`;
  };

  let activeVad: { cancel: () => void } | null = null;
  let activeStream: MediaStream | null = null;

  const stopMedia = () => {
    activeVad?.cancel();
    activeVad = null;
    if (activeStream) {
      activeStream.getTracks().forEach((t) => t.stop());
      activeStream = null;
    }
    if ("speechSynthesis" in window) {
      try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
    }
  };

  async function startVoiceCall(vc: NonNullable<UssdResponse["voiceCall"]>): Promise<void> {
    stopMedia();
    const panel = $opt("#voice-call-panel");
    if (!panel) return;
    if (!store.getVoice(vc.pensionerId)) {
      panel.classList.remove("hidden");
      panel.innerHTML = `
        <div class="row" style="justify-content:space-between;align-items:center">
          <h2 class="h3">Live voice check</h2>
          <span class="pill warn">Not enrolled</span>
        </div>
        <p class="small">No voiceprint is enrolled for ${esc(vc.pensionerName)}. Please visit an agent to enrol a voiceprint first, or use the face life check.</p>
        <div class="row">
          <a href="#/self" class="btn btn-primary">Try face life check</a>
          <a href="#/agent" class="btn btn-ghost">Enrol via agent</a>
        </div>`;
      return;
    }
    panel.classList.remove("hidden");

    const history: VoiceTurnMessage[] = [];
    const turns: VoiceTurnRecord[] = [];
    const turnEmbeddings: number[][] = [];
    let callCancelled = false;

    const renderCall = (opts: {
      badge: string;
      badgeClass?: string;
      body: string;
      controls?: string;
      meter?: boolean;
    }) => {
      if (!$opt("#voice-call-panel") || callCancelled) return;
      const logHtml = history.length
        ? `<ul class="sms-list">${history.map((m) => `<li><p><strong>${m.role === "assistant" ? "LifeCheck" : esc(vc.pensionerName.split(" ")[0])}:</strong> ${esc(m.text)}</p>${m.latencyMs != null ? `<div class="muted small">Response delay: ${(m.latencyMs / 1000).toFixed(1)}s</div>` : ""}</li>`).join("")}</ul>`
        : "";
      const meterHtml = opts.meter
        ? `<div style="height:6px;background:var(--surface-2);border-radius:999px;overflow:hidden;margin:0.5rem 0"><div id="vc-level" style="height:100%;width:4%;background:var(--accent);transition:width 60ms linear"></div></div>`
        : "";
      panel.innerHTML = `
        <div class="row" style="justify-content:space-between;align-items:center">
          <h2 class="h3">Live voice check</h2>
          <span class="pill ${opts.badgeClass || ""}">${esc(opts.badge)}</span>
        </div>
        <p class="muted small">${esc(vc.pensionerName)} (${esc(vc.lang.toUpperCase())})</p>
        ${logHtml}
        ${meterHtml}
        <p class="small">${opts.body}</p>
        ${opts.controls || ""}`;
    };

    const endBtnHtml = `<div class="row"><button type="button" class="btn btn-ghost" id="vc-end">End call</button></div>`;
    const bindEnd = () => {
      $opt("#vc-end")?.addEventListener("click", () => {
        callCancelled = true;
        stopMedia();
        panel.classList.add("hidden");
      });
    };

    // Wait for one click to answer the call and grant microphone access for the whole conversation.
    renderCall({
      badge: "Incoming call",
      body: "Answer to start a hands-free voice conversation with LifeCheck. Speak naturally when it is your turn; the call listens and responds automatically.",
      controls: `<div class="row">
        <button type="button" class="btn btn-primary" id="vc-answer">Answer call</button>
        <button type="button" class="btn btn-ghost" id="vc-end">Decline</button>
      </div>`,
    });
    bindEnd();

    await new Promise<void>((resolve) => {
      $opt("#vc-answer")?.addEventListener("click", () => resolve(), { once: true });
    });
    if (callCancelled) return;

    try {
      activeStream = await voice.openMicStream();
    } catch (e) {
      renderCall({
        badge: "Mic blocked",
        badgeClass: "warn",
        body: `Could not access microphone: ${e instanceof Error ? e.message : String(e)}`,
        controls: `<div class="row"><a href="#/self" class="btn btn-primary">Try face life check</a><button type="button" class="btn btn-ghost" id="vc-end">Close</button></div>`,
      });
      bindEnd();
      return;
    }

    renderCall({ badge: "Connecting", body: "Starting live call with LifeCheck...", controls: endBtnHtml });
    bindEnd();

    const startRes = await ai.voiceCheck({
      mode: "start",
      lang: vc.lang,
      pensionerName: vc.pensionerName,
      district: vc.district,
      history: [],
    });
    if (callCancelled) return;
    if (isOffline(startRes) || !startRes.question) {
      stopMedia();
      renderCall({ badge: "Offline", badgeClass: "warn", body: "Could not start the voice call.", controls: endBtnHtml });
      bindEnd();
      return;
    }

    let currentQuestion = startRes.question;
    let totalWords = 0;
    let totalSpokenMs = 0;
    const retryPrompt: Record<Lang, string> = {
      en: "I did not quite catch that. Could you please say that again?",
      sn: "Handina kunzwa zvakanaka. Mungadzokororawo here?",
      nd: "Angikuzwanga kuhle. Ungaphinda futhi na?",
    };
    const helpline = "0800 000 000";

    for (let turnIdx = 0; turnIdx < 5; turnIdx++) {
      if (callCancelled || !activeStream) return;
      history.push({ role: "assistant", text: currentQuestion });
      renderCall({ badge: "Speaking", body: "Listen to LifeCheck...", controls: endBtnHtml });
      bindEnd();

      await voice.speakPrompt(currentQuestion, vc.lang);
      await voice.echoGuardPause(300);
      if (callCancelled || !activeStream) return;

      let vadRes: voice.VadTurnResult | null = null;
      let answerText = "(no speech detected)";

      for (let attempt = 0; attempt < 2; attempt++) {
        await voice.playListeningChime();
        renderCall({
          badge: "Listening",
          body: attempt === 0 ? "Speak naturally — listening automatically..." : "Listening again — please speak clearly...",
          meter: true,
          controls: endBtnHtml,
        });
        bindEnd();

        const speech = voice.startSpeechRecognition(vc.lang);
        const vad = voice.listenWithVad(activeStream, {
          onLevel: (lvl) => {
            const bar = $opt<HTMLElement>("#vc-level");
            if (bar) bar.style.width = `${Math.max(4, Math.round(lvl * 100))}%`;
          },
          onSpeechStart: () => {
            const badge = panel.querySelector(".pill");
            if (badge) badge.textContent = "Speaking detected";
          },
        });
        activeVad = { cancel: () => { speech.stop(); vad.cancel(); } };
        vadRes = await vad.result;
        speech.stop();
        activeVad = null;
        if (callCancelled) return;

        if (vadRes.spoke && vadRes.audioUrl) {
          renderCall({ badge: "Processing", body: "Checking 512-d speaker voiceprint...", controls: endBtnHtml });
          bindEnd();
          const [speechRes, embRes] = await Promise.allSettled([
            speech.result,
            voice.extractSpeakerEmbedding(vadRes.audioUrl),
          ]);
          if (callCancelled) return;
          if (speechRes.status === "fulfilled" && speechRes.value.transcript) {
            answerText = speechRes.value.transcript;
          }
          if (embRes.status === "fulfilled") {
            turnEmbeddings.push(embRes.value);
          } else {
            renderCall({
              badge: "Voiceprint error",
              badgeClass: "warn",
              body: `Could not extract speaker voiceprint: ${embRes.reason instanceof Error ? embRes.reason.message : String(embRes.reason)}`,
              controls: `<div class="row"><a href="#/self" class="btn btn-primary">Try face life check</a><button type="button" class="btn btn-ghost" id="vc-end">Close</button></div>`,
            });
            bindEnd();
            stopMedia();
            return;
          }
          break;
        }

        if (attempt === 0) {
          renderCall({ badge: "Speaking", body: "Did not catch speech — repeating prompt...", controls: endBtnHtml });
          bindEnd();
          await voice.speakPrompt(retryPrompt[vc.lang], vc.lang);
          await voice.echoGuardPause(300);
          if (callCancelled || !activeStream) return;
        }
      }

      const latencyMs = vadRes?.firstSpeechMs ?? 9500;
      totalSpokenMs += vadRes?.spokenMs ?? 0;
      totalWords += answerText === "(no speech detected)" ? 0 : answerText.trim().split(/\s+/).filter(Boolean).length;

      history.push({ role: "user", text: answerText, latencyMs });
      renderCall({ badge: "Evaluating", body: "Checking answer relevance with CAIMEx...", controls: endBtnHtml });
      bindEnd();

      const turnRes = await ai.voiceCheck({
        mode: "turn",
        lang: vc.lang,
        pensionerName: vc.pensionerName,
        district: vc.district,
        history,
        answer: answerText,
        responseLatencyMs: latencyMs,
        turnIndex: turnIdx,
        totalWords,
        totalSpokenMs,
      });
      if (callCancelled) return;
      if (isOffline(turnRes)) {
        stopMedia();
        renderCall({ badge: "Offline", badgeClass: "warn", body: `Could not reach server: ${turnRes.error}`, controls: endBtnHtml });
        bindEnd();
        return;
      }

      if (turnRes.evaluation) {
        turns.push({
          question: currentQuestion,
          answer: answerText,
          responseLatencyMs: latencyMs,
          ...turnRes.evaluation,
        });
      }
      if (turnRes.question) currentQuestion = turnRes.question;
      if (turnRes.done) break;
    }

    stopMedia();
    if (callCancelled) return;

    renderCall({ badge: "Scoring", body: "Computing voice match, timing, and relevance score..." });
    const refVoice = store.getVoice(vc.pensionerId);
    let similarity: number | null = null;
    if (refVoice && turnEmbeddings.length > 0) {
      const sims = turnEmbeddings
        .map((e) => voice.cosineSimilarity(refVoice, e))
        .filter((x): x is number => x !== null);
      if (sims.length > 0) similarity = sims.reduce((a, b) => a + b, 0) / sims.length;
    }

    const score = await ai.voiceScore({
      voiceSimilarity: similarity,
      enrolled: Boolean(refVoice),
      turns,
    });
    if (callCancelled) return;
    if (isOffline(score)) {
      renderCall({ badge: "Offline", badgeClass: "warn", body: `Scoring failed: ${score.error}` });
      return;
    }

    const ref = store.newRef();
    const first = vc.pensionerName.split(" ")[0];

    if (score.passed) {
      const now = new Date();
      const validUntil = new Date(now.getTime() + 365 * 86400000).toISOString();
      store.addVerification({
        ref,
        pensionerId: vc.pensionerId,
        pensionerName: vc.pensionerName,
        timestamp: now.toISOString(),
        validUntil,
        challenges: [],
        simulated: false,
        attempts: 1,
        face: { verdict: "pass", label: `Voice match ${score.voiceScore}%`, score: score.voiceScore },
        snapshot: null,
        device: "USSD Voice Call",
        channel: "voice",
        risk: null,
        review: { status: "auto_approved", by: "Voice + CAIMEx", at: now.toISOString() },
      });
      const smsRes = await ai.sms({
        first_name: first,
        verified_on: now.toISOString().slice(0, 10),
        where: "Voice check (*384*55#)",
        reference: ref,
        next_due: validUntil.slice(0, 10),
      }, vc.lang, "confirmed");
      if (!isOffline(smsRes)) {
        store.addUssdSms({ to: st.phone, text: smsRes.sms, ai: smsRes.ai });
        renderInbox();
      }
      renderCall({
        badge: "Passed",
        badgeClass: "ok",
        body: `${score.summary} Reference: ${ref}. Confirmation SMS sent.`,
        controls: `
          <p class="small">Voice match: <strong>${score.voiceScore}/100</strong> · Timing: <strong>${score.timingScore}/100</strong> · Relevance: <strong>${score.relevanceScore}/100</strong></p>
          <div class="row"><button type="button" class="btn btn-ghost" id="vc-close">Done</button></div>`,
      });
      $opt("#vc-close")?.addEventListener("click", () => { panel.classList.add("hidden"); });
      await voice.speakPrompt(`Thank you, ${first}. Your voice proof of life is confirmed, reference ${ref}. A confirmation SMS has been sent to your phone.`, vc.lang);
    } else {
      const failSmsMap: Record<Lang, string> = {
        en: `LifeCheck: Dear ${first}, your voice check (${ref}) could not be confirmed. Your pension is NOT paused. Please complete a face check or visit an agent/office. Help: ${helpline}.`,
        sn: `LifeCheck: ${first}, humbowo hwezwi (${ref}) hahuna kubuda. Penjeni yako HAINA kumiswa. Ita humbowo hwechiso kana kushanyira mumiriri. Rubatsiro: ${helpline}.`,
        nd: `LifeCheck: ${first}, ubufakazi bezwi (${ref}) abuqinisekiswanga. Impesheni yakho AYIMISWANGA. Yenza ubufakazi bobuso kumbe uvakatshele i-ejenti. Uncedo: ${helpline}.`,
      };
      store.addUssdSms({ to: st.phone, text: failSmsMap[vc.lang], ai: { source: "template", promptVersion: "voice-1" } });
      renderInbox();
      renderCall({
        badge: "Not passed",
        badgeClass: "warn",
        body: `${score.summary} Guidance SMS sent.`,
        controls: `
          <p class="small">Voice match: <strong>${score.voiceScore}/100</strong> · Timing: <strong>${score.timingScore}/100</strong> · Relevance: <strong>${score.relevanceScore}/100</strong></p>
          ${score.flags.length ? `<p class="muted small">Flags: ${esc(score.flags.join(", "))}</p>` : ""}
          <div class="row">
            <a href="#/self" class="btn btn-primary">Try face life check</a>
            <a href="#/agent" class="btn btn-ghost">Agent-assisted check</a>
            <button type="button" class="btn btn-ghost" id="vc-close">Close</button>
          </div>`,
      });
      $opt("#vc-close")?.addEventListener("click", () => { panel.classList.add("hidden"); });
      await voice.speakPrompt(`Thank you, ${first}. We could not confirm your voice check today, and your pension is not paused. Please try the face life check or visit an agent. An SMS with details has been sent.`, vc.lang);
    }
  }

  const request = async () => {
    const voiceEnrolled = PENSIONERS.filter((p) => Boolean(store.getVoice(p.id))).map((p) => p.id);
    const req = { sessionId: st.sessionId, phoneNumber: st.phone, text: st.keys.join("*"), known: store.lastVerifiedMap(), voiceEnrolled };
    st.phase = "busy";
    show("USSD code running…");
    const r = await ai.ussd({ ...req, wait: false });
    if (!$opt("#ussd-screen")) return; // left the view
    if (isOffline(r)) { idle(`Connection problem.\n${r.error}`); return; }
    keep(r);
    const ended = r.reply.startsWith("END ");
    st.phase = ended ? "ended" : "session";
    show(r.reply.replace(/^(CON|END) /, ""), ended ? "Press any key to close" : "");
    input.value = "";
    if (r.pending) {
      // The real network would deliver this SMS a little later; fetch it now.
      const inbox = $opt("#ussd-inbox");
      inbox?.insertAdjacentHTML("afterbegin", `<p class="muted small" id="sms-wait"><span class="spinner"></span> SMS on its way (CAIMEx)…</p>`);
      const full = await ai.ussd({ ...req, wait: true });
      $opt("#sms-wait")?.remove();
      if (!isOffline(full)) keep(full);
    }
  };

  const send = () => {
    const v = input.value.trim();
    if (st.phase === "busy") return;
    if (st.phase === "ended") { idle(); return; }
    if (st.phase === "idle") {
      if (v.replace(/\s/g, "") !== USSD_CODE) { show(v ? "Unknown USSD code." : "Ready", `Try ${USSD_CODE}`); return; }
      st.sessionId = `sim-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      st.keys = [];
      void request();
      return;
    }
    if (!v) return;
    st.keys.push(v.replace(/\*/g, " ")); // "*" separates inputs, so it can't appear in typed text
    void request();
  };

  $all<HTMLButtonElement>("[data-key]", app).forEach((b) => b.addEventListener("click", () => {
    if (st.phase === "ended") { idle(); return; }
    if (st.phase === "busy") return;
    input.value += b.dataset.key ?? "";
    if (st.phase === "idle") show(input.value);
  }));
  $all<HTMLButtonElement>("[data-act]", app).forEach((b) => b.addEventListener("click", () => {
    const act = b.dataset.act;
    if (act === "send") send();
    else if (act === "cancel") idle("Session ended");
    else if (act === "del") { input.value = input.value.slice(0, -1); if (st.phase === "idle") show(input.value || "Ready"); }
  }));
  input.addEventListener("input", () => { if (st.phase === "idle") show(input.value || "Ready"); });
  $("#ussd-form").addEventListener("submit", (e) => { e.preventDefault(); send(); });
  $("#ussd-dial").addEventListener("click", () => { idle(); input.value = USSD_CODE; send(); });
  select.addEventListener("change", () => { st.phone = select.value; idle(); renderInbox(); renderEnrollBox(); });

  idle();
  renderInbox();
  renderEnrollBox();
}

// ---------------------------------------------------------------------------
// Health badge, router, boot
// ---------------------------------------------------------------------------
async function refreshHealth(): Promise<void> {
  const el = $("#ai-status");
  const h = await ai.health();
  if (isOffline(h)) { el.textContent = "AI: server offline"; el.dataset.state = "off"; return; }
  if (h.caimex.configured && h.caimex.reachable) { el.textContent = `AI: CAIMEx connected · ${h.models.text[0]}`; el.dataset.state = "on"; }
  else { el.textContent = `AI: rules fallback (${h.caimex.configured ? h.caimex.reason : "no API key"})`; el.dataset.state = "fallback"; }
}

function route(): void {
  const h = location.hash.replace(/^#/, "") || "/";
  $all("[data-mode]").forEach((el) => {
    const on = el.dataset.mode === "home" ? h === "/" : h.startsWith(`/${el.dataset.mode}`);
    el.classList.toggle("active", on);
    if (on) el.setAttribute("aria-current", "page"); else el.removeAttribute("aria-current");
  });
  setMenu(false);
  // Help assistant is for pensioners: show on home + self-service.
  $("#help-fab").hidden = h.startsWith("/agent") || h.startsWith("/ussd");
  if (h.startsWith("/agent")) { help.open = false; renderHelp(); }
  if (h.startsWith("/self")) {
    viewSelf();
    const id = new URLSearchParams(h.split("?")[1] ?? "").get("id");
    if (id) { $<HTMLInputElement>("#pid").value = id; $<HTMLFormElement>("#idform").requestSubmit(); }
    return;
  }
  if (h.startsWith("/agent")) {
    if (!session.agent) return viewAgentLogin();
    viewAgentHome();
    // Pick up checks, reviews and USSD activity from other devices.
    store.sync().then((changed) => {
      if (changed && location.hash === `#${h}` && session.agent && $opt("#results")) viewAgentHome($opt<HTMLInputElement>("#q")?.value ?? "");
    });
    return;
  }
  if (h.startsWith("/verify/")) return viewVerify(decodeURIComponent(h.slice(8)));
  if (h.startsWith("/ussd")) return viewUssd();
  if (h.startsWith("/places")) return viewPlaces(new URLSearchParams(h.split("?")[1] ?? "").get("town") ?? "");
  return viewHome();
}

window.addEventListener("hashchange", route);

// ---------------------------------------------------------------------------
// Header: mobile menu sheet, display-settings popover, scroll shadow, hero parallax
// ---------------------------------------------------------------------------
const menu = $("#menu");
const menuBtn = $("#menu-btn");
function setMenu(open: boolean): void {
  if (menu.classList.contains("open") === open) return;
  menuBtn.setAttribute("aria-expanded", String(open));
  document.body.classList.toggle("menu-open", open);
  if (open) {
    menu.hidden = false;
    requestAnimationFrame(() => menu.classList.add("open"));
    $<HTMLInputElement>("#menu-q").focus({ preventScroll: true });
  } else if (!menu.hidden) {
    menu.classList.remove("open");
    setTimeout(() => { if (!menu.classList.contains("open")) menu.hidden = true; }, reducedMotion.matches ? 0 : 320);
  }
}
menuBtn.addEventListener("click", () => setMenu(!menu.classList.contains("open")));
$("#menu-close").addEventListener("click", () => { setMenu(false); menuBtn.focus(); });
$all("a", menu).forEach((a) => a.addEventListener("click", () => setMenu(false)));
$("#menu-search").addEventListener("submit", (e) => {
  e.preventDefault();
  const q = $<HTMLInputElement>("#menu-q").value.trim();
  setMenu(false);
  location.hash = q ? `#/self?id=${encodeURIComponent(q)}` : "#/self";
});
$all<HTMLButtonElement>(".menu-langs [data-lang]").forEach((b) => b.addEventListener("click", () => {
  const sel = $<HTMLSelectElement>("#lang");
  sel.value = b.dataset.lang ?? "en";
  sel.dispatchEvent(new Event("change"));
}));

const a11yBtn = $("#a11y-btn");
const a11yPop = $("#a11y-pop");
const setA11y = (open: boolean) => { a11yPop.hidden = !open; a11yBtn.setAttribute("aria-expanded", String(open)); };
a11yBtn.addEventListener("click", (e) => { e.stopPropagation(); setA11y(a11yPop.hidden !== false); });
document.addEventListener("click", (e) => { if (!a11yPop.hidden && !(e.target as Element).closest(".a11y")) setA11y(false); });
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!a11yPop.hidden) { setA11y(false); a11yBtn.focus(); }
  if (!menu.hidden) { setMenu(false); menuBtn.focus(); }
});

const topbar = $(".topbar");
let ticking = false;
window.addEventListener("scroll", () => {
  if (ticking) return;
  ticking = true;
  requestAnimationFrame(() => {
    ticking = false;
    topbar.classList.toggle("scrolled", window.scrollY > 8);
    const img = $opt<HTMLImageElement>(".hero-img img");
    if (img && !reducedMotion.matches) img.style.transform = `translateY(${Math.min(window.scrollY, 600) * 0.06}px) scale(1.06)`;
  });
}, { passive: true });

/** Text that lives in index.html rather than in a view. */
function applyStaticText(): void {
  document.documentElement.lang = lang;
  $("#lang-label").textContent = t("language");
  $(".help-fab-label").textContent = t("helpLabel");
  $('.modes a[data-mode="places"]').textContent = t("navPlaces");
  $all(".get-started-label").forEach((el) => { el.textContent = t("getStarted"); });
  $all<HTMLButtonElement>(".menu-langs [data-lang]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.lang === lang)));
  $(".help-head strong").textContent = t("helperTitle");
  $<HTMLInputElement>("#help-input").placeholder = t("helpPlaceholder");
  $("#help-form button").textContent = t("send");
  $(".help-note").textContent = t("helpNote");
  $(".helpline-label").textContent = t("helplineLabel");
  $(".helpline").setAttribute("aria-label", `${t("helplineLabel")} 0800 000 000`);
  $(".display-ctrls").setAttribute("aria-label", t("displayGroup"));
  // Accessible names start with the visible text (WCAG 2.5.3 label in name)
  $("#text-smaller").setAttribute("aria-label", `A− ${t("textSmaller")}`);
  $("#text-larger").setAttribute("aria-label", `A+ ${t("textLarger")}`);
  $(".contrast-label").textContent = t("contrast");
}

/* Display settings: 3 text sizes + high contrast, remembered on this device.
   index.html applies the saved values before first paint; this wires the buttons. */
const root = document.documentElement;
const MAX_TEXT_SIZE = 2;
let textSize = Number(root.dataset.textSize ?? 0) || 0;
function applyDisplay(): void {
  if (textSize) root.dataset.textSize = String(textSize); else delete root.dataset.textSize;
  $<HTMLButtonElement>("#text-smaller").disabled = textSize <= 0;
  $<HTMLButtonElement>("#text-larger").disabled = textSize >= MAX_TEXT_SIZE;
  $("#contrast").setAttribute("aria-pressed", String(root.dataset.contrast === "high"));
  try {
    localStorage.setItem("lifecheck.textSize", String(textSize));
    localStorage.setItem("lifecheck.contrast", root.dataset.contrast === "high" ? "high" : "normal");
  } catch { /* storage blocked */ }
}
$("#text-smaller").addEventListener("click", () => { textSize = Math.max(0, textSize - 1); applyDisplay(); });
$("#text-larger").addEventListener("click", () => { textSize = Math.min(MAX_TEXT_SIZE, textSize + 1); applyDisplay(); });
$("#contrast").addEventListener("click", () => {
  if (root.dataset.contrast === "high") delete root.dataset.contrast; else root.dataset.contrast = "high";
  applyDisplay();
});
applyDisplay();

const langSel = $<HTMLSelectElement>("#lang");
langSel.value = lang;
langSel.addEventListener("change", () => {
  lang = asLang(langSel.value);
  try { localStorage.setItem("lifecheck.lang", lang); } catch { /* storage blocked */ }
  applyStaticText();
  renderHelp();
  rerender?.(); // redraw the current pensioner screen; the camera screen picks it up on the next try
});
applyStaticText();

$("#reset").addEventListener("click", async () => {
  const shared = store.storeMode() === "supabase";
  if (!confirm(shared
    ? "Reset the shared Supabase demo data? This reloads the demo pensioners, history, reviews and SMS for everyone using this demo."
    : "Clear all demo verifications, enrolled faces, reviews and SMS?")) return;
  const btn = $<HTMLButtonElement>("#reset");
  btn.disabled = true;
  try { await store.resetDemo(); }
  catch (e) { alert(`Reset failed: ${e instanceof Error ? e.message : String(e)}`); }
  finally { btn.disabled = false; }
  $("#sms").hidden = true;
  help.msgs = [];
  refreshDbStatus();
  route();
});

function refreshDbStatus(): void {
  const el = $("#db-status");
  const err = store.storeError();
  if (store.storeMode() === "supabase") {
    el.textContent = err ? "Data: Supabase (last save failed)" : "Data: Supabase";
    el.dataset.state = err ? "fallback" : "on";
    el.title = err || "Shared demo data stored in Supabase";
  } else {
    el.textContent = "Data: this browser";
    el.dataset.state = err ? "fallback" : "local";
    el.title = err ? `Supabase unavailable: ${err}` : "Supabase not configured: demo data is kept in this browser";
  }
}
store.onStoreStatus(refreshDbStatus);

window.addEventListener("load", () => loadModels()); // warm up face models
hydrateIcons();
refreshHealth();
await store.initStore();
refreshDbStatus();
route();
