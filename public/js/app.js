import { AGENTS, PENSIONERS } from "./data.js";
import * as store from "./store.js";
import * as ai from "./ai.js";
import {
  loadModels, startCamera, stopCamera, runLiveness, euclidean, matchScore,
  MATCH_THRESHOLD, PROMPTS, CHALLENGE_ICONS,
} from "./liveness.js";
import { icon, hydrateIcons } from "./icons.js";
import { translate } from "./i18n.js";

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------
const $ = (sel, root = document) => root.querySelector(sel);
const app = $("#app");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtDate = (d) => new Date(d).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
const fmtTime = (d) => new Date(d).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const age = (dob) => Math.floor((Date.now() - new Date(dob)) / (365.25 * 86400000));
const maskName = (n) => n.split(" ").map((w) => w[0] + "•".repeat(Math.max(2, w.length - 1))).join(" ");
const maskPhone = (p) => p.slice(0, 8) + p.slice(8, -4).replace(/\d/g, "•") + p.slice(-4);
const initials = (n) => n.split(" ").map((w) => w[0]).join("").slice(0, 2);
const DAY = 86400000;

let lang = "en";
try { lang = localStorage.getItem("lifecheck.lang") || "en"; } catch (_) {}
/** Pensioner-facing text in the selected language. Vars are inserted raw: escape them first. */
const t = (key, vars) => translate(lang, key, vars);
let cleanup = null; // stops camera / aborts liveness when leaving a view
let rerender = null; // redraws the current pensioner screen when the language changes
const session = { agent: null };
try { session.agent = JSON.parse(sessionStorage.getItem("lifecheck.agent")); } catch (_) {}

/** `again`: how to redraw this screen in a new language (omit for agent and camera screens). */
function setView(html, again = null) {
  if (cleanup) { cleanup(); cleanup = null; }
  hideSms();
  rerender = again;
  app.innerHTML = html;
  app.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

// Verification-flow chrome: step header with progress bar, result icon, privacy note.
function stepHeader(n, total, back) {
  const pct = Math.round((n / total) * 100);
  return `<div class="flow-head">
    ${back ? `<a class="flow-back" href="${back}" aria-label="Back">${icon("arrow-left", { size: 22 })}</a>` : `<span class="flow-back" aria-hidden="true"></span>`}
    <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${n}" aria-label="Step ${n} of ${total}"><span style="width:${pct}%"></span></div>
    <span class="step-count">${n}/${total}</span>
  </div>`;
}

const RESULT_ICONS = { ok: "check", pending: "clock", warn: "triangle-alert" };
function resultIcon(kind) {
  return `<div class="result-icon result-${kind}" aria-hidden="true">${icon(RESULT_ICONS[kind], { size: 36 })}</div>`;
}

function secureNote(text = t("secureFace")) {
  return `<p class="secure-note">${icon("lock", { size: 14 })}<span>${esc(text)}</span></p>`;
}

/** l: "en" on agent screens, the pensioner's language elsewhere. */
function statusPill(p, l = "en") {
  const s = store.statusOf(p);
  return `<span class="pill pill-${s.code}">${esc(translate(l, "status")[s.code])}</span>`;
}

/** Record value masked the same way the server masks the ID number it read from the card. */
const maskId = (id) => {
  const n = String(id || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return n.length <= 4 ? "••••" : `${n.slice(0, 2)}••••${n.slice(-3)}`;
};

function aiTag(meta) {
  if (!meta) return "";
  if (meta.source === "caimex") return `<span class="ai-tag" title="Prompt ${esc(meta.promptVersion)}">${icon("sparkles", { size: 13 })} CAIMEx · ${esc(meta.model)} · ${(meta.latencyMs / 1000).toFixed(1)}s</span>`;
  if (meta.source === "template") return `<span class="ai-tag muted-tag">Template</span>`;
  if (meta.source === "offline") return `<span class="ai-tag warn-tag">Server unreachable</span>`;
  return `<span class="ai-tag warn-tag" title="${esc(meta.error || "")}">${icon("rotate-ccw", { size: 13 })} Rules fallback (AI unavailable)</span>`;
}

const RISK_LABEL = { low: "Low risk", medium: "Medium risk", high: "High risk" };
const riskPill = (lvl) => `<span class="pill pill-risk-${esc(lvl)}">${RISK_LABEL[lvl] || "Unscored"}</span>`;

// ---------------------------------------------------------------------------
// Simulated SMS (text written by CAIMEx in the pensioner's language)
// ---------------------------------------------------------------------------
let smsTimer = null;
function hideSms() {
  clearTimeout(smsTimer);
  const el = document.getElementById("sms");
  if (el) el.hidden = true;
}

function showSms(to, text, meta) {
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

async function sendConfirmationSms(p, rec) {
  const pending = rec.review?.status === "pending";
  const facts = {
    first_name: p.name.split(" ")[0],
    verified_on: fmtTime(rec.timestamp),
    where: rec.channel === "agent" ? `at ${rec.agent.branch} (agent ${rec.agent.id})` : "via self-service",
    reference: rec.ref,
    next_due: fmtDate(rec.validUntil),
  };
  const r = await ai.sms(facts, lang, pending ? "pending" : "confirmed");
  const text = r.sms || (pending
    ? `LifeCheck: Dear ${facts.first_name}, we received your proof of life (Ref ${rec.ref}). A staff member will check it. Your pension is NOT paused while we check. Questions? Call 0800 000 000 (free).`
    : `LifeCheck: Dear ${facts.first_name}, your proof of life was confirmed on ${facts.verified_on} ${facts.where}. Ref ${facts.reference}. Pension payments continue. Next due ${facts.next_due}. Not you? Call 0800 000 000 (free).`);
  showSms(p.phone, text, r.ai);
}

// ---------------------------------------------------------------------------
// Help assistant (CAIMEx, multilingual)
// ---------------------------------------------------------------------------
const help = { open: false, msgs: [], ctx: {}, busy: false };
const HELP_CHIPS = {
  en: ["Why were my payments stopped?", "The selfie isn't working", "Someone asked for my PIN"],
  sn: ["Nei mari yangu yakamiswa?", "Selfie hairikushanda", "Mumwe munhu andikumbira PIN yangu"],
  nd: ["Kungani imali yami imisiwe?", "I-selfie ayisebenzi", "Omunye ungicela i-PIN yami"],
};

function setHelpContext(p) {
  if (!p) { help.ctx = {}; return; }
  const s = store.statusOf(p);
  help.ctx = { firstName: p.name.split(" ")[0], status: s.code, due: fmtDate(s.due), suspendOn: fmtDate(s.suspendOn) };
}

function renderHelp() {
  const panel = $("#help-panel");
  $("#help-fab").setAttribute("aria-expanded", String(help.open));
  panel.hidden = !help.open;
  if (!help.open) return;
  const log = $("#help-log");
  log.innerHTML = (help.msgs.length ? help.msgs : [{ role: "assistant", content: t("helpGreeting") }])
    .map((m) => `<div class="msg msg-${m.role}">${esc(m.content)}${m.ai ? `<div class="msg-meta">${aiTag(m.ai)}</div>` : ""}</div>`).join("")
    + (help.busy ? `<div class="msg msg-assistant typing">…</div>` : "");
  log.scrollTop = log.scrollHeight;
  $("#help-chips").innerHTML = (HELP_CHIPS[lang] || HELP_CHIPS.en).map((c) => `<button type="button" class="chip">${esc(c)}</button>`).join("");
  $("#help-chips").querySelectorAll(".chip").forEach((b) => b.addEventListener("click", () => askHelp(b.textContent)));
}

async function askHelp(text) {
  text = text.trim();
  if (!text || help.busy) return;
  help.msgs.push({ role: "user", content: text });
  help.busy = true; renderHelp();
  const r = await ai.assist(help.msgs.map(({ role, content }) => ({ role, content })), lang, help.ctx);
  help.busy = false;
  help.msgs.push({ role: "assistant", content: r.reply || t("helpSorry"), ai: r.ai });
  renderHelp();
}

$("#help-fab").addEventListener("click", () => { help.open = !help.open; renderHelp(); if (help.open) $("#help-input").focus(); });
$("#help-close").addEventListener("click", () => { help.open = false; renderHelp(); });
$("#help-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const v = $("#help-input").value; $("#help-input").value = "";
  askHelp(v);
});

// ---------------------------------------------------------------------------
// Capture component (shared by both modes)
// ---------------------------------------------------------------------------
function captureMarkup({ allowSwitch, l = "en" }) {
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

/** Mounts the camera + liveness flow inside `root`. Calls onDone(result). */
function mountCapture(root, { facing = "user", onDone, onCancel }) {
  const video = $("video", root);
  const canvas = $("canvas", root);
  const promptText = $(".prompt-text", root);
  const promptIcon = $(".prompt-icon", root);
  const promptBox = $(".prompt", root);
  const steps = $(".steps", root);
  const note = $(".cap-note", root);
  const startBtn = $('[data-act="start"]', root);
  const abort = { aborted: false };
  let simulate = false;
  let running = false;
  let attempts = 0;
  let lastSpoken = "";

  const setPrompt = (text, key) => {
    promptText.textContent = text;
    promptIcon.innerHTML = icon(key === "warn" ? "triangle-alert" : key === "done" ? "circle-check" : key === "hold" ? "camera" : CHALLENGE_ICONS[key] || "scan-face", { size: 24 });
    promptBox.dataset.kind = key;
    // Spoken prompts help elderly users who can't read the screen well.
    if (key !== "warn" && text !== lastSpoken && "speechSynthesis" in window && running) {
      lastSpoken = text;
      try {
        speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.rate = 0.9;
        speechSynthesis.speak(u);
      } catch (_) {}
    }
  };
  const setSteps = (i, list) => {
    steps.innerHTML = list.map((c, k) =>
      `<li class="${k < i ? "done" : k === i ? "active" : ""}">${icon(k < i ? "check" : CHALLENGE_ICONS[c], { size: 16 })}<span>${esc(PROMPTS[lang][c].replace(/…$/, ""))}</span></li>`
    ).join("");
  };

  async function boot() {
    try {
      await startCamera(video, facing);
      canvas.classList.toggle("mirrored", facing === "user");
    } catch (e) {
      note.textContent = `Camera unavailable (${e.message}). Running in simulated mode.`;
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
      startBtn.textContent = startBtn.dataset.retry;
      startBtn.disabled = false;
      return;
    }
    res.attempts = attempts;
    stopCamera(video);
    onDone(res);
  });

  $('[data-act="cancel"]', root).addEventListener("click", () => onCancel?.());
  $('[data-act="switch"]', root)?.addEventListener("click", async () => {
    if (running) return;
    stopCamera(video);
    facing = facing === "user" ? "environment" : "user";
    try {
      await startCamera(video, facing);
      canvas.classList.toggle("mirrored", facing === "user");
    } catch (e) { note.textContent = `Couldn’t switch camera: ${e.message}`; }
  });

  boot();
  return () => {
    abort.aborted = true;
    stopCamera(video);
    try { speechSynthesis.cancel(); } catch (_) {}
  };
}

/** Compare against the enrolled reference face, or enroll on first use. */
function faceDecision(pensionerId, res) {
  if (res.simulated || !res.descriptor) {
    return { verdict: "pass", label: "Face match not evaluated (simulated mode)", score: null, enrolled: false };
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

/** Build the context the server turns into risk signals (no images, no ID numbers). */
function riskContext(p, res, face, extra = {}) {
  const s = store.statusOf(p);
  const ctx = {
    channel: extra.channel,
    pensioner: { age: age(p.dob), statusBefore: s.code, daysSinceLast: Math.round((Date.now() - s.last) / DAY) },
    face: { verdict: face.verdict, score: face.score, enrolledNow: !!face.enrolled },
    history: { priorFaceFailures: store.faceFailures(p.id) },
    liveness: { simulated: !!res.simulated, attempts: res.attempts || 1 },
    localHour: new Date().getHours(),
  };
  if (extra.channel === "agent") {
    const a = session.agent;
    const counts = store.agentCounts(a.id);
    ctx.agent = { lastHour: counts.lastHour, today: counts.today, branchLat: a.lat, branchLng: a.lng, isField: a.id.startsWith("FA-") };
    ctx.gps = extra.gps;
    ctx.idDocument = extra.idDocument;
  }
  return ctx;
}

function riskCardMarkup(r) {
  if (!r) return `<div class="risk-card loading"><span class="spinner" aria-hidden="true"></span> CAIMEx is reviewing this verification for fraud signals…</div>`;
  if (r.offline) return `<div class="risk-card">${aiTag(r.ai)} Risk review unavailable. This verification will go to human review.</div>`;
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

function buildRecord(p, res, face, extra) {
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

function reviewFromRisk(r) {
  const needsHuman = !r || r.offline || r.recommended_action !== "approve";
  return { status: needsHuman ? "pending" : "auto_approved" };
}

/** Face result for the pensioner: no similarity percentage (confusing, and a hint to fraudsters). */
function faceText(face, l) {
  if (l === "en" && face.verdict !== "pass") return face.label;
  return translate(l, face.enrolled ? "faceEnrolled" : face.score == null ? "faceNotChecked" : "faceMatch");
}

/** l: "en" with full detail for agents; the pensioner's language for their own badge. */
function badgeMarkup(p, rec, l = "en", { agentView = true } = {}) {
  const tr = (k) => esc(translate(l, k));
  const who = rec.channel === "agent" ? `Agent ${esc(rec.agent.id)} · ${esc(rec.agent.branch)}` : tr("selfChannel");
  const pending = rec.review?.status === "pending";
  const rejected = rec.review?.status === "rejected";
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
        <dt>${tr("liveness")}</dt><dd class="with-icon">${rec.challenges.filter((c) => c !== "center").map((c) => icon(CHALLENGE_ICONS[c], { size: 16, cls: "muted" })).join("")} ${rec.simulated ? "(simulated)" : tr("passed")}</dd>
        <dt>${tr("face")}</dt><dd>${esc(agentView ? rec.face.label : faceText(rec.face, l))}</dd>
        ${agentView && rec.idCheck ? `<dt>ID card</dt><dd class="with-icon">${idVerdict(rec.idCheck)}</dd>` : ""}
        ${agentView && rec.risk && !rec.risk.offline ? `<dt>Risk</dt><dd>${riskPill(rec.risk.risk_level)}</dd>` : ""}
      </dl>
      <div class="qr" aria-label="QR code for verification reference"></div>
    </div>
  </article>`;
}

function renderQr(root, rec) {
  const el = $(".qr", root);
  if (!el) return;
  const url = `${location.origin}${location.pathname}#/verify/${rec.ref}`;
  if (window.QRCode) new window.QRCode(el, { text: url, width: 112, height: 112, correctLevel: window.QRCode.CorrectLevel.M });
  else el.textContent = rec.ref;
}

// ---------------------------------------------------------------------------
// Home
// ---------------------------------------------------------------------------
function viewHome() {
  setHelpContext(null);
  setView(`
  <section class="hero">
    <h1>${esc(t("heroTitle"))}</h1>
    <p class="lead">${esc(t("heroLead"))}</p>
  </section>
  <section class="cards">
    <a class="card card-link" href="#/self">
      <span class="card-icon" aria-hidden="true">${icon("smartphone", { size: 24 })}</span>
      <h2>${esc(t("selfTitle"))}</h2>
      <p>${esc(t("selfText"))}</p>
      <span class="card-cta">${esc(t("selfCta"))} ${icon("arrow-right", { size: 18 })}</span>
    </a>
    <a class="card card-link" href="#/agent">
      <span class="card-icon" aria-hidden="true">${icon("landmark", { size: 24 })}</span>
      <h2>${esc(t("agentTitle"))}</h2>
      <p>${esc(t("agentText"))}</p>
      <span class="card-cta">${esc(t("agentCta"))} ${icon("arrow-right", { size: 18 })}</span>
    </a>
  </section>
  <section class="how">
    <h2>${esc(t("howTitle"))}</h2>
    <ol>${t("how").map(([b, rest]) => `<li><strong>${esc(b)}</strong> ${esc(rest)}</li>`).join("")}</ol>
  </section>`, viewHome);
}

// ---------------------------------------------------------------------------
// Mode 1: Pensioner self-service
// ---------------------------------------------------------------------------
function viewSelf() {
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
  </section>`, () => { const typed = $("#pid")?.value; viewSelf(); if (typed) $("#pid").value = typed; });

  app.querySelectorAll("[data-fill]").forEach((b) => b.addEventListener("click", () => { $("#pid").value = b.dataset.fill; }));
  $("#idform").addEventListener("submit", (e) => {
    e.preventDefault();
    const p = store.findPensioner($("#pid").value);
    if (!p) {
      const err = $("#iderr");
      err.textContent = t("idNotFound");
      err.hidden = false;
      return;
    }
    viewSelfConfirm(p);
  });
}

function viewSelfConfirm(p) {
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
  $("#consent").addEventListener("change", (e) => { $("#go").disabled = !e.target.checked; });
  $("#go").addEventListener("click", () => viewSelfCapture(p));
}

function viewSelfCapture(p) {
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

function viewSelfDone(p, rec, sendSms = true) {
  const pending = rec.review.status === "pending";
  setView(`
  <section class="panel narrow center-text">
    ${resultIcon(pending ? "pending" : "ok")}
    <h1>${esc(t(pending ? "thanksTitle" : "verifiedTitle", { name: p.name.split(" ")[0] }))}</h1>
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

function viewFail(p, face, back) {
  const agent = back.startsWith("#/agent");
  // Agents see the similarity score; pensioners get plain advice (a % confuses them and coaches fraudsters).
  const l = agent ? "en" : lang;
  const tr = (k) => esc(translate(l, k));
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
  </section>`, agent ? null : () => viewFail(p, face, back));
  $("#retry").addEventListener("click", () => (agent ? viewAgentPensioner(p) : viewSelfCapture(p)));
}

// ---------------------------------------------------------------------------
// Mode 2: Agent
// ---------------------------------------------------------------------------
function requireAgent() {
  if (!session.agent) { viewAgentLogin(); return false; }
  return true;
}

function viewAgentLogin() {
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
  app.querySelectorAll("[data-fill]").forEach((b) => b.addEventListener("click", () => { $("#aid").value = b.dataset.fill; $("#apin").value = "1234"; }));
  $("#login").addEventListener("submit", (e) => {
    e.preventDefault();
    const id = $("#aid").value.trim().toUpperCase();
    const a = AGENTS.find((x) => x.id === id && x.pin === $("#apin").value);
    if (!a) { const el = $("#lerr"); el.textContent = "Wrong agent ID or PIN."; el.hidden = false; return; }
    session.agent = { id: a.id, name: a.name, branch: a.branch, lat: a.lat, lng: a.lng };
    try { sessionStorage.setItem("lifecheck.agent", JSON.stringify(session.agent)); } catch (_) {}
    viewAgentHome();
  });
}

function viewAgentHome(query = "") {
  if (!requireAgent()) return;
  setHelpContext(null);
  const a = session.agent;
  const recent = store.allVerifications().slice(0, 8);
  const queue = store.pendingReviews();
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
          <strong>${esc(v.pensionerName)}</strong> ${v.risk && !v.risk.offline ? riskPill(v.risk.risk_level) : riskPill("")}
          <div class="muted small">${esc(v.ref)} · ${fmtTime(v.timestamp)} · ${v.channel === "agent" ? `Agent ${esc(v.agent.id)}` : "Self-service"}</div>
          ${v.risk?.reviewer_summary ? `<p class="small">${esc(v.risk.reviewer_summary)}</p>` : ""}
        </div>
        <div class="queue-actions">
          <a class="btn btn-sm" href="#/verify/${esc(v.ref)}">Details</a>
          <button class="btn btn-sm btn-primary" data-approve="${esc(v.ref)}">Approve</button>
          <button class="btn btn-sm btn-danger" data-reject="${esc(v.ref)}">Reject</button>
        </div>
      </li>`).join("")}</ul>` : `<p class="muted">Nothing waiting for review.</p>`}
  </section>

  <section class="panel">
    <h2 class="h3">Recent verifications</h2>
    ${recent.length ? `<table class="log"><thead><tr><th>Ref</th><th>Pensioner</th><th>When</th><th>Channel</th><th>Risk</th><th>Status</th></tr></thead><tbody>
      ${recent.map((r) => `<tr>
        <td class="mono"><a href="#/verify/${esc(r.ref)}">${esc(r.ref)}</a></td>
        <td>${esc(r.pensionerName)}</td>
        <td>${fmtTime(r.timestamp)}</td>
        <td>${r.channel === "agent" ? `Agent ${esc(r.agent.id)}` : "Self-service"}</td>
        <td>${r.risk && !r.risk.offline ? riskPill(r.risk.risk_level) : "—"}</td>
        <td>${esc((r.review?.status || "").replace("_", " "))}</td></tr>`).join("")}
    </tbody></table>` : `<p class="muted">No verifications yet in this demo.</p>`}
  </section>

  <section class="panel">
    <h2 class="h3">CAIMEx activity</h2>
    <p class="muted small">Every AI call: task, model, latency and outcome. No images or ID numbers are logged.</p>
    <div id="ailog"><span class="spinner"></span></div>
  </section>`);

  const renderResults = () => {
    const list = store.searchPensioners($("#q").value);
    $("#results").innerHTML = list.length ? list.map((p) => `
      <li><button class="result" data-id="${esc(p.id)}">
        <span class="avatar sm">${esc(initials(p.name))}</span>
        <span class="result-main"><strong>${esc(p.name)}</strong><span class="mono muted">${esc(p.id)} · ${esc(p.pensionNo)}</span></span>
        ${statusPill(p)}
      </button></li>`).join("") : `<li class="muted">No pensioner matches “${esc($("#q").value)}”.</li>`;
    app.querySelectorAll(".result").forEach((b) => b.addEventListener("click", () => viewAgentPensioner(store.findPensioner(b.dataset.id))));
  };
  $("#q").addEventListener("input", renderResults);
  renderResults();

  const decide = (ref, status) => {
    store.updateVerification(ref, { review: { status, by: a.id, at: new Date().toISOString() } });
    viewAgentHome($("#q").value);
  };
  app.querySelectorAll("[data-approve]").forEach((b) => b.addEventListener("click", () => decide(b.dataset.approve, "approved")));
  app.querySelectorAll("[data-reject]").forEach((b) => b.addEventListener("click", () => {
    if (confirm("Reject this proof of life? The pensioner will be asked to visit a branch.")) decide(b.dataset.reject, "rejected");
  }));

  $("#logout").addEventListener("click", () => {
    session.agent = null;
    try { sessionStorage.removeItem("lifecheck.agent"); } catch (_) {}
    viewAgentLogin();
  });

  ai.aiLog().then((r) => {
    const el = $("#ailog");
    if (!el) return;
    if (r.offline) { el.innerHTML = `<p class="muted">Server unreachable. Start it with <code>npm start</code>.</p>`; return; }
    el.innerHTML = r.events.length ? `<table class="log"><thead><tr><th>Time</th><th>Task</th><th>Model</th><th>Latency</th><th>Outcome</th></tr></thead><tbody>
      ${r.events.slice(0, 12).map((e) => `<tr><td>${new Date(e.at).toLocaleTimeString("en-GB")}</td><td>${esc(e.task)}</td><td class="mono">${esc(e.model || "—")}</td>
      <td>${e.latencyMs != null ? `${e.latencyMs} ms` : "—"}</td><td><span class="outcome outcome-${esc(e.outcome)}">${esc(e.outcome)}</span>${e.note ? ` <small class="muted">${esc(e.note.slice(0, 80))}</small>` : ""}</td></tr>`).join("")}
      </tbody></table>` : `<p class="muted">No AI calls yet.</p>`;
  });
}

const ID_VERDICT = {
  match: "Card matches the record",
  mismatch: "Card does NOT match the record",
  unreadable: "Card could not be fully read",
  needs_original: "Possible screen or photocopy — ask for the original",
  ai_unavailable: "Automatic reading unavailable",
  manual: "Checked by hand by the agent",
};
const ID_VERDICT_ICON = { match: ["circle-check", "tone-ok"], mismatch: ["circle-x", "tone-bad"], unreadable: ["triangle-alert", "tone-warn"], needs_original: ["triangle-alert", "tone-warn"], ai_unavailable: ["rotate-ccw", "tone-warn"], manual: ["user-check", "tone-ok"] };
function idVerdict(v) {
  const [name, cls] = ID_VERDICT_ICON[v] || ["info", "muted"];
  return `${icon(name, { size: 18, cls })}<span>${esc(ID_VERDICT[v] || v)}</span>`;
}

function viewAgentPensioner(p) {
  if (!requireAgent()) return;
  const s = store.statusOf(p);
  const st = { idResult: null, busy: false };
  // Shown next to what CAIMEx read from the card; keys match the server's check names (server/logic.js).
  const recordValue = { "ID number": maskId(p.id), "Name": p.name, "Date of birth": p.dob };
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
  </section>`);

  const renderId = () => {
    const el = $("#idres");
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
    $("#cap").disabled = !(ok || $("#manual").checked);
  };

  const runCheck = async (dataUrl, demo = false) => {
    st.busy = true; st.idResult = null; renderId();
    $("#cap").disabled = true;
    const r = await ai.idCheck(dataUrl, { id: p.id, name: p.name, dob: p.dob }, demo);
    st.busy = false;
    st.idResult = r.offline ? { verdict: "ai_unavailable", checks: [], warnings: ["Server unreachable. Check the card by hand."], ai: r.ai } : r;
    $("#manual").checked = false;
    renderId();
  };

  $("#idfile").addEventListener("change", async (e) => {
    const f = e.target.files?.[0];
    if (f) runCheck(await ai.toJpeg(f));
  });
  $("#demo-ok").addEventListener("click", async () => runCheck(await ai.toJpeg(ai.demoIdCard(p)), true));
  $("#demo-bad").addEventListener("click", async () => {
    const other = PENSIONERS.find((x) => x.id !== p.id);
    runCheck(await ai.toJpeg(ai.demoIdCard(other)), true);
  });
  $("#manual").addEventListener("change", (e) => { $("#cap").disabled = !e.target.checked && st.idResult?.verdict !== "match"; });
  $("#back").addEventListener("click", () => viewAgentHome());
  $("#cap").addEventListener("click", () => {
    const v = st.idResult?.verdict;
    const idDocument = v === "match" ? "match" : v === "mismatch" ? "mismatch" : "manual";
    viewAgentCapture(p, idDocument);
  });
}

function getGps(agent) {
  return new Promise((resolve) => {
    const fallback = (why) => resolve({ lat: agent.lat, lng: agent.lng, accuracy: null, source: `Branch location (${why})` });
    if (!navigator.geolocation) return fallback("GPS unavailable");
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: +pos.coords.latitude.toFixed(5), lng: +pos.coords.longitude.toFixed(5), accuracy: Math.round(pos.coords.accuracy), source: "Device GPS" }),
      (err) => fallback(err.code === 1 ? "GPS permission denied" : "GPS timeout"),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 }
    );
  });
}

function viewAgentCapture(p, idDocument) {
  if (!requireAgent()) return;
  const gpsPromise = getGps(session.agent); // start early so it's ready by the end of capture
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
      app.querySelector(".prompt-text").textContent = "Attaching agent ID and location…";
      const gps = await gpsPromise;
      viewAgentReview(p, res, face, gps, idDocument);
    },
  });
}

function viewAgentReview(p, res, face, gps, idDocument) {
  const a = session.agent;
  const mapUrl = `https://www.openstreetmap.org/?mlat=${gps.lat}&mlon=${gps.lng}#map=16/${gps.lat}/${gps.lng}`;
  let risk = null;
  setView(`
  <section class="panel narrow">
    <h1>Review and submit</h1>
    <div class="review">
      ${res.snapshot ? `<img class="review-photo" src="${res.snapshot}" alt="Captured face" />` : `<div class="review-photo placeholder">${esc(initials(p.name))}</div>`}
      <dl class="kv">
        <dt>Pensioner</dt><dd>${esc(p.name)} <span class="mono muted">${esc(p.id)}</span></dd>
        <dt>ID card</dt><dd class="with-icon">${idVerdict(idDocument)}</dd>
        <dt>Liveness</dt><dd class="with-icon">${icon("circle-check", { size: 18, cls: "tone-ok" })} ${res.challenges.filter((c) => c !== "center").map((c) => icon(CHALLENGE_ICONS[c], { size: 16, cls: "muted" })).join("")} ${res.simulated ? "(simulated)" : "passed"}</dd>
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
    if (!$("#risk")) return; // navigated away
    $("#risk").innerHTML = riskCardMarkup(r);
    const btn = $("#submit");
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

function viewAgentDone(p, rec) {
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
function viewVerify(ref) {
  const rec = store.allVerifications().find((r) => r.ref === ref);
  if (!rec) {
    setView(`<section class="panel narrow center-text">${resultIcon("warn")}<h1>${esc(t("notFound"))}</h1><p class="muted mono">${esc(ref)}</p><a class="btn" href="#/">${esc(t("home"))}</a></section>`, () => viewVerify(ref));
    return;
  }
  const p = store.findPensioner(rec.pensionerId);
  if (!session.agent) return viewVerifyPublic(p, rec);
  setView(`
  <section class="panel narrow">
    <p class="step-label">Verification lookup</p>
    ${badgeMarkup(p, rec)}
    ${rec.gps ? `<p class="muted">Captured at ${rec.gps.lat}, ${rec.gps.lng} (${esc(rec.gps.source)})</p>` : ""}
    ${rec.review?.by ? `<p class="muted">Review: ${esc(rec.review.status)} by ${esc(rec.review.by)} on ${fmtTime(rec.review.at)}</p>` : ""}
    ${rec.risk ? `<h2 class="h3">AI risk review</h2>${riskCardMarkup(rec.risk)}` : ""}
    <div class="row"><button class="btn btn-ghost" onclick="history.back()">${icon("arrow-left", { size: 18 })} Back</button></div>
  </section>`);
  renderQr(app, rec);
}

/**
 * What anyone scanning the QR code sees: enough to check the certificate is real
 * and current, and nothing more. No photo, GPS, agent, ID number or risk review.
 */
function viewVerifyPublic(p, rec) {
  const st = rec.review?.status;
  const expired = new Date(rec.validUntil) < new Date();
  const [kind, key, ico] = st === "pending" ? ["pending", "pvPending", "clock"]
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
// Health badge, router, boot
// ---------------------------------------------------------------------------
async function refreshHealth() {
  const el = $("#ai-status");
  const h = await ai.health();
  if (h.offline) { el.textContent = "AI: server offline"; el.dataset.state = "off"; return; }
  if (h.caimex.configured && h.caimex.reachable) { el.textContent = `AI: CAIMEx connected · ${h.models.text[0]}`; el.dataset.state = "on"; }
  else { el.textContent = `AI: rules fallback (${h.caimex.configured ? h.caimex.reason : "no API key"})`; el.dataset.state = "fallback"; }
}

function route() {
  const h = location.hash.replace(/^#/, "") || "/";
  document.querySelectorAll(".modes a").forEach((el) => el.classList.toggle("active", h.startsWith(`/${el.dataset.mode}`)));
  // Help assistant is for pensioners: show on home + self-service.
  $("#help-fab").hidden = h.startsWith("/agent");
  if (h.startsWith("/agent")) { help.open = false; renderHelp(); }
  if (h.startsWith("/self")) return viewSelf();
  if (h.startsWith("/agent")) return session.agent ? viewAgentHome() : viewAgentLogin();
  if (h.startsWith("/verify/")) return viewVerify(decodeURIComponent(h.slice(8)));
  return viewHome();
}

window.addEventListener("hashchange", route);

/** Text that lives in index.html rather than in a view. */
function applyStaticText() {
  document.documentElement.lang = lang;
  $("#lang-label").textContent = t("language");
  $(".help-fab-label").textContent = t("helpLabel");
  $(".help-head strong").textContent = t("helperTitle");
  $("#help-input").placeholder = t("helpPlaceholder");
  $("#help-form button").textContent = t("send");
  $(".help-note").textContent = t("helpNote");
}

const langSel = $("#lang");
langSel.value = lang;
langSel.addEventListener("change", () => {
  lang = langSel.value;
  try { localStorage.setItem("lifecheck.lang", lang); } catch (_) {}
  applyStaticText();
  renderHelp();
  rerender?.(); // redraw the current pensioner screen; the camera screen picks it up on the next try
});
applyStaticText();

$("#reset").addEventListener("click", () => {
  if (!confirm("Clear all demo verifications, enrolled faces, reviews and SMS?")) return;
  store.resetDemo();
  $("#sms").hidden = true;
  help.msgs = [];
  route();
});

window.addEventListener("load", () => loadModels()); // warm up face models
hydrateIcons();
refreshHealth();
route();
