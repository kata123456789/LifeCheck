// Validates writes the browser sends to POST /api/db before they reach Supabase.
// Bodies are untrusted: check shapes, cap sizes, and drop anything unexpected.
import type { AiMeta, DbOp, ReportCategory, UssdBooking, UssdReport } from "../shared/types.ts";
import { REPORT_CATEGORIES } from "./logic.ts";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number, name: string): string => {
  if (typeof v !== "string" || !v.trim()) throw new Error(`${name} required`);
  return v.slice(0, max);
};
const optStr = (v: unknown, max: number): string | undefined => (typeof v === "string" && v ? v.slice(0, max) : undefined);
const iso = (v: unknown, name: string): string => {
  const s = str(v, 40, name);
  if (Number.isNaN(Date.parse(s))) throw new Error(`${name} must be a date`);
  return s;
};
const REF = /^[A-Z]{1,4}-(\d{4}-)?[A-Z0-9]{4,8}$/;
const ref = (v: unknown): string => {
  const s = str(v, 30, "ref");
  if (!REF.test(s)) throw new Error("bad ref");
  return s;
};
const AI_SOURCES = ["caimex", "fallback", "template", "offline"];
function aiMeta(v: unknown): AiMeta {
  const o = isObj(v) ? v : {};
  const source = AI_SOURCES.includes(o.source as string) ? (o.source as AiMeta["source"]) : "template";
  const out: AiMeta = { source };
  const pv = optStr(o.promptVersion, 40); if (pv) out.promptVersion = pv;
  const m = optStr(o.model, 80); if (m) out.model = m;
  if (typeof o.latencyMs === "number") out.latencyMs = o.latencyMs;
  return out;
}

/** Keeps snapshots and whole records within sane limits (one data-URL photo). */
const MAX_RECORD_BYTES = 400_000;

export function validateDbOp(raw: Obj): DbOp {
  switch (raw.op) {
    case "addVerification": {
      if (!isObj(raw.record)) throw new Error("record required");
      const r = raw.record;
      ref(r.ref); str(r.pensionerId, 30, "pensionerId"); iso(r.timestamp, "timestamp"); iso(r.validUntil, "validUntil");
      if (r.channel !== "self" && r.channel !== "agent" && r.channel !== "voice") throw new Error("bad channel");
      if (!isObj(r.review)) throw new Error("review required");
      if (r.snapshot != null && (typeof r.snapshot !== "string" || !/^data:image\/(jpeg|png|webp);base64,/.test(r.snapshot))) throw new Error("bad snapshot");
      if (JSON.stringify(r).length > MAX_RECORD_BYTES) throw new Error("record too large");
      return { op: "addVerification", record: r };
    }
    case "updateVerification": {
      const rv = isObj(raw.review) ? raw.review : {};
      if (rv.status !== "approved" && rv.status !== "rejected") throw new Error("review.status must be approved or rejected");
      return { op: "updateVerification", ref: ref(raw.ref), review: { status: rv.status, by: str(rv.by, 20, "review.by"), at: iso(rv.at, "review.at") } };
    }
    case "enrollFace": {
      const d = raw.descriptor;
      if (!Array.isArray(d) || d.length < 8 || d.length > 1024 || !d.every((x) => typeof x === "number" && Number.isFinite(x))) throw new Error("bad descriptor");
      return { op: "enrollFace", pensionerId: str(raw.pensionerId, 30, "pensionerId"), descriptor: d as number[] };
    }
    case "enrollVoice": {
      const e = raw.embedding;
      if (!Array.isArray(e) || e.length < 8 || e.length > 1024 || !e.every((x) => typeof x === "number" && Number.isFinite(x))) throw new Error("bad embedding");
      const enrolledBy = optStr(raw.enrolledBy, 30);
      return { op: "enrollVoice", pensionerId: str(raw.pensionerId, 30, "pensionerId"), embedding: e as number[], ...(enrolledBy ? { enrolledBy } : {}) };
    }
    case "clearVoice":
      return { op: "clearVoice", pensionerId: str(raw.pensionerId, 30, "pensionerId") };
    case "faceFailure":
      return { op: "faceFailure", pensionerId: str(raw.pensionerId, 30, "pensionerId") };
    case "addSms": {
      const channel = raw.channel === "ussd" ? "ussd" : "web";
      return {
        op: "addSms", channel, to: str(raw.to, 25, "to"), text: str(raw.text, 1000, "text"), at: iso(raw.at, "at"),
        ...(channel === "ussd" ? { ai: aiMeta(raw.ai) } : {}),
      };
    }
    case "ussdBooking": {
      const b = isObj(raw.booking) ? raw.booking : {};
      const booking: UssdBooking = {
        ref: ref(b.ref), kind: b.kind === "office" ? "office" : "home_visit", pensionerId: str(b.pensionerId, 30, "pensionerId"),
        pensionerName: str(b.pensionerName, 80, "pensionerName"), phone: str(b.phone, 25, "phone"), district: str(b.district, 60, "district"),
        at: iso(b.at, "at"),
      };
      const place = optStr(b.place, 120); if (place) booking.place = place;
      return { op: "ussdBooking", booking };
    }
    case "ussdReport": {
      const r = isObj(raw.report) ? raw.report : {};
      const category = (REPORT_CATEGORIES as readonly string[]).includes(r.category as string) ? (r.category as ReportCategory) : "other";
      const report: UssdReport = {
        ref: ref(r.ref), pensionerId: str(r.pensionerId, 30, "pensionerId"), pensionerName: str(r.pensionerName, 80, "pensionerName"),
        phone: str(r.phone, 25, "phone"), text: str(r.text, 500, "text"), category, urgency: r.urgency === "urgent" ? "urgent" : "normal",
        summary: str(r.summary, 300, "summary"), at: iso(r.at, "at"), ai: aiMeta(r.ai),
      };
      return { op: "ussdReport", report };
    }
    case "reset":
      return { op: "reset" };
    default:
      throw new Error("unknown op");
  }
}
