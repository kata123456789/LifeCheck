// Tiny persistence layer. Uses localStorage so both modes (self-service and
// agent) share one "backend" in the same browser during a demo.
import { PENSIONERS, VALID_DAYS, GRACE_DAYS } from "./data.js";

const KEY = "lifecheck.v1";

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw);
  } catch (_) { /* storage blocked: fall through to fresh state */ }
  return { verifications: [], faces: {}, sms: [] };
}

let state = load();

function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (_) { /* ignore */ }
}

export function resetDemo() {
  state = { verifications: [], faces: {}, sms: [] };
  save();
}

const norm = (s) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

export function findPensioner(query) {
  const q = norm(query);
  if (!q) return null;
  return PENSIONERS.find((p) => norm(p.id) === q || norm(p.pensionNo) === q) || null;
}

export function searchPensioners(query) {
  const q = query.trim().toLowerCase();
  if (!q) return PENSIONERS;
  const nq = norm(query);
  return PENSIONERS.filter(
    (p) => p.name.toLowerCase().includes(q) || norm(p.id).includes(nq) || norm(p.pensionNo).includes(nq)
  );
}

export function lastVerification(p) {
  const v = state.verifications.filter((x) => x.pensionerId === p.id && x.review?.status !== "rejected");
  return v.length ? v[v.length - 1] : null;
}

const DAY = 86400000;

export function statusOf(p, now = new Date()) {
  const lv = lastVerification(p);
  const last = lv ? new Date(lv.timestamp) : new Date(p.lastVerified);
  const due = new Date(last.getTime() + VALID_DAYS * DAY);
  const suspendOn = new Date(due.getTime() + GRACE_DAYS * DAY);
  let code = "valid";
  if (now > suspendOn) code = "suspended";
  else if (now > due) code = "overdue";
  else if (due - now < 30 * DAY) code = "due";
  return { code, last, due, suspendOn, lastRecord: lv };
}

export function getFace(pensionerId) {
  return state.faces[pensionerId] || null;
}

export function enrollFace(pensionerId, descriptor) {
  state.faces[pensionerId] = Array.from(descriptor);
  save();
}

export function addVerification(rec) {
  state.verifications.push(rec);
  save();
  return rec;
}

export function allVerifications() {
  return [...state.verifications].reverse();
}

export function addSms(msg) {
  state.sms.push(msg);
  save();
}

export function newRef() {
  const n = Math.floor(Math.random() * 1e6).toString().padStart(6, "0");
  return `PL-${new Date().getFullYear()}-${n}`;
}

// ---- added for AI features ------------------------------------------------
export function recordFaceFailure(pensionerId) {
  state.faceFailures ||= {};
  state.faceFailures[pensionerId] = (state.faceFailures[pensionerId] || 0) + 1;
  save();
}
export function faceFailures(pensionerId) {
  return state.faceFailures?.[pensionerId] || 0;
}

export function agentCounts(agentId, now = Date.now()) {
  const mine = state.verifications.filter((v) => v.agent?.id === agentId);
  const startOfDay = new Date(now); startOfDay.setHours(0, 0, 0, 0);
  return {
    lastHour: mine.filter((v) => now - new Date(v.timestamp) < 3600000).length,
    today: mine.filter((v) => new Date(v.timestamp) >= startOfDay).length,
  };
}

export function updateVerification(ref, patch) {
  const v = state.verifications.find((x) => x.ref === ref);
  if (v) { Object.assign(v, patch); save(); }
  return v;
}

export function pendingReviews() {
  return state.verifications.filter((v) => v.review?.status === "pending").reverse();
}
