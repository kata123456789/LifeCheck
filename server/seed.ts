// Demo data loaded into Supabase by `npm run db:seed` and by "Reset demo".
// Every person, phone number and ID number is fictional. Dates are relative
// to the moment of seeding so the dashboard always looks current.
//
// The five pensioners and three agents in shared/registry.ts are kept as they
// are (the demo script and tests rely on them, and they have no seeded
// verifications, so their status is unchanged). The extra people below give
// the agent dashboard a realistic history: auto-approved and human-approved
// checks, a rejected one, two waiting in the review queue, and USSD bookings
// and reports.
import { DEMO_AGENTS, DEMO_PENSIONERS } from "../shared/registry.ts";
import type {
  Agent, Channel, Gps, IdDocumentStatus, Pensioner, ReportCategory, RiskContext, RiskResponse, StatusCode, UssdBooking, UssdReport,
} from "../shared/types.ts";
import { computeSignals, reportUrgency, rulesRisk } from "./logic.ts";

const DAY = 86400000;
const HOUR = 3600000;

export const EXTRA_PENSIONERS: Omit<Pensioner, "lastVerified">[] = [
  { id: "07-224466-F-21", pensionNo: "NP-103140", name: "Chipo Mlambo", dob: "1950-08-19", district: "Chitungwiza", phone: "+263 77 612 3048", payPoint: "Chitungwiza Town Centre Branch" },
  { id: "18-558812-R-35", pensionNo: "NP-103377", name: "Farai Zvobgo", dob: "1949-04-02", district: "Kwekwe", phone: "+263 71 845 2206", payPoint: "Kwekwe Robert Mugabe Way Branch" },
  { id: "08-991204-N-08", pensionNo: "NP-103512", name: "Nomsa Khumalo", dob: "1946-12-11", district: "Bulawayo", phone: "+263 78 210 9937", payPoint: "Bulawayo Main St Branch" },
  { id: "24-336120-P-63", pensionNo: "NP-103866", name: "Peter Mapfumo", dob: "1952-06-27", district: "Marondera", phone: "+263 77 390 5521", payPoint: "Marondera Main St Branch" },
  { id: "21-447719-E-50", pensionNo: "NP-104021", name: "Esther Banda", dob: "1947-02-08", district: "Kadoma", phone: "+263 71 662 0418", payPoint: "Kadoma Union St Branch" },
  { id: "70-118853-L-32", pensionNo: "NP-104290", name: "Lovemore Chirwa", dob: "1955-09-14", district: "Chinhoyi", phone: "+263 78 774 3120", payPoint: "Chinhoyi Magamba Way Branch" },
  { id: "56-602931-S-73", pensionNo: "NP-104455", name: "Sibongile Ndlovu", dob: "1945-05-03", district: "Hwange", phone: "+263 77 905 6684", payPoint: "Field Agent – Matabeleland North" },
];

export const EXTRA_AGENTS: Agent[] = [
  { id: "AG-3110", pin: "1234", name: "Tatenda Chari", branch: "Kwekwe Robert Mugabe Way Branch", lat: -18.9281, lng: 29.8149 },
  { id: "FA-4002", pin: "1234", name: "Nkosana Moyo", branch: "Field Agent – Matabeleland North", lat: -18.3644, lng: 26.4988 },
];

/** Same shape as VerificationRecord in public/ts/types.ts. */
export interface SeedVerification {
  ref: string;
  pensionerId: string;
  pensionerName: string;
  timestamp: string;
  validUntil: string;
  challenges: string[];
  simulated: boolean;
  attempts: number;
  face: { verdict: "pass" | "fail"; label: string; score: number | null; enrolled?: boolean };
  snapshot: null;
  device: string;
  channel: Channel;
  agent?: { id: string; name: string; branch: string };
  gps?: Gps;
  idCheck?: IdDocumentStatus;
  risk: RiskResponse;
  review: { status: "pending" | "auto_approved" | "approved" | "rejected"; by?: string; at?: string };
}

export interface SeedSms { channel: "web" | "ussd"; to: string; text: string; at: string; ai?: { source: "template" | "fallback" } }

export interface Seed {
  pensioners: Pensioner[];
  agents: Agent[];
  verifications: SeedVerification[];
  faceFailures: Record<string, number>;
  sms: SeedSms[];
  bookings: UssdBooking[];
  reports: UssdReport[];
}

const isoDate = (d: Date) => d.toISOString().slice(0, 10);
const ageOn = (dob: string, now: Date) => Math.floor((now.getTime() - new Date(dob).getTime()) / (365.25 * DAY));
const fmt = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Harare" });

interface VSpec {
  ref: string;
  who: string; // pensioner id
  ago: number; // ms before now
  agent?: string;
  statusBefore: StatusCode;
  daysSinceLast: number;
  face: SeedVerification["face"];
  priorFails?: number;
  attempts?: number;
  agentLoad?: { lastHour: number; today: number };
  gpsOffsetKm?: number; // north of the branch; 0 = at the branch
  idCheck?: IdDocumentStatus;
  review: SeedVerification["review"]["status"];
  reviewer?: string;
  reviewAfter?: number; // ms after the check
  summary: string;
}

/** Builds the full seed. Pure, so it can be tested without a database. */
export function buildSeed(now = new Date()): Seed {
  const t = now.getTime();
  const ago = (ms: number) => new Date(t - ms);
  const people = new Map<string, Pensioner>();
  for (const p of DEMO_PENSIONERS) people.set(p.id, { ...p });
  // Registry dates for the extras (before their LifeCheck history below).
  const lastVerified: Record<string, number> = {
    "07-224466-F-21": 380, "18-558812-R-35": 410, "08-991204-N-08": 395, "24-336120-P-63": 372,
    "21-447719-E-50": 470, "70-118853-L-32": 345, "56-602931-S-73": 400,
  };
  for (const p of EXTRA_PENSIONERS) people.set(p.id, { ...p, lastVerified: isoDate(ago((lastVerified[p.id] ?? 365) * DAY)) });
  const agents = [...DEMO_AGENTS.map((a) => ({ ...a })), ...EXTRA_AGENTS];
  const agentById = new Map(agents.map((a) => [a.id, a]));

  const specs: VSpec[] = [
    {
      ref: "PL-2026-418203", who: "07-224466-F-21", ago: 3 * DAY + 2 * HOUR, statusBefore: "overdue", daysSinceLast: 377,
      face: { verdict: "pass", label: "Matches registered face (91% similarity)", score: 91 }, review: "auto_approved",
      summary: "Self-service check from home. Face matched the enrolled reference and liveness passed first time. No risk signals.",
    },
    {
      ref: "PL-2026-530917", who: "24-336120-P-63", ago: 14 * DAY + 5 * HOUR, agent: "AG-1021", statusBefore: "overdue", daysSinceLast: 358,
      face: { verdict: "pass", label: "Reference face enrolled (first digital proof of life)", score: null, enrolled: true },
      gpsOffsetKm: 0, idCheck: "manual", review: "approved", reviewer: "AG-1021", reviewAfter: 40 * 60000,
      summary: "First digital proof of life at the branch. ID was checked by hand because the card photo was blurred.",
    },
    {
      ref: "PL-2026-662480", who: "56-602931-S-73", ago: 40 * DAY + 3 * HOUR, agent: "FA-4002", statusBefore: "overdue", daysSinceLast: 360,
      face: { verdict: "pass", label: "Reference face enrolled (first digital proof of life)", score: null, enrolled: true },
      gpsOffsetKm: 22, idCheck: "match", review: "auto_approved",
      summary: "Home visit by a field agent, 22 km from base, which is normal for field work. ID matched the record.",
    },
    {
      ref: "PL-2026-705114", who: "21-447719-E-50", ago: 5 * DAY + 1 * HOUR, agent: "AG-1021", statusBefore: "suspended", daysSinceLast: 465,
      face: { verdict: "pass", label: "Matches registered face (63% similarity)", score: 63 }, priorFails: 3, attempts: 3,
      gpsOffsetKm: 0, idCheck: "mismatch", review: "rejected", reviewer: "AG-1021", reviewAfter: 2 * HOUR,
      summary: "Three earlier face mismatches and the ID card did not match the record. Rejected: pensioner asked to visit the NSSA office in person.",
    },
    {
      ref: "PL-2026-771352", who: "18-558812-R-35", ago: 26 * HOUR, agent: "AG-3110", statusBefore: "overdue", daysSinceLast: 409,
      face: { verdict: "pass", label: "Matches registered face (71% similarity)", score: 71 }, priorFails: 2, attempts: 2,
      gpsOffsetKm: 0, idCheck: "match", review: "pending",
      summary: "Face passed, but two mismatches were recorded for this pensioner earlier this month. A reviewer should confirm.",
    },
    {
      ref: "PL-2026-809966", who: "08-991204-N-08", ago: 50 * 60000, agent: "AG-2044", statusBefore: "overdue", daysSinceLast: 395,
      face: { verdict: "pass", label: "Matches registered face (84% similarity)", score: 84 },
      agentLoad: { lastHour: 14, today: 31 }, gpsOffsetKm: 42, idCheck: "match", review: "pending",
      summary: "Captured 42 km from the agent's branch, and the agent has done 14 checks in the last hour. Possible batch verification away from the branch.",
    },
  ];

  const verifications = specs.map((s): SeedVerification => {
    const p = people.get(s.who)!;
    const ts = ago(s.ago);
    const a = s.agent ? agentById.get(s.agent)! : undefined;
    const gps: Gps | undefined = a ? { lat: a.lat + (s.gpsOffsetKm ?? 0) / 111, lng: a.lng, accuracy: 18, source: "Device GPS" } : undefined;
    const ctx: RiskContext = {
      channel: a ? "agent" : "self",
      pensioner: { age: ageOn(p.dob, ts), statusBefore: s.statusBefore, daysSinceLast: s.daysSinceLast },
      face: { verdict: s.face.verdict, score: s.face.score, enrolledNow: !!s.face.enrolled },
      history: { priorFaceFailures: s.priorFails ?? 0 },
      liveness: { simulated: false, attempts: s.attempts ?? 1 },
      localHour: Number(ts.toLocaleString("en-GB", { hour: "numeric", hour12: false, timeZone: "Africa/Harare" })) % 24,
      ...(a ? {
        agent: { ...(s.agentLoad ?? { lastHour: 2, today: 6 }), branchLat: a.lat, branchLng: a.lng, isField: a.id.startsWith("FA") },
        gps, idDocument: s.idCheck,
      } : {}),
    };
    const signals = computeSignals(ctx);
    const rules = rulesRisk(signals);
    const risk: RiskResponse = {
      risk_level: rules.risk_level, risk_score: rules.risk_score, reasons: rules.reasons,
      recommended_action: rules.risk_level === "low" ? "approve" : "human_review",
      reviewer_summary: s.summary, guardrail: null, signals, rules,
      ai: { source: "fallback", promptVersion: "demo-seed" },
    };
    const review: SeedVerification["review"] = { status: s.review };
    if (s.reviewer) { review.by = s.reviewer; review.at = new Date(ts.getTime() + (s.reviewAfter ?? HOUR)).toISOString(); }
    return {
      ref: s.ref, pensionerId: p.id, pensionerName: p.name, timestamp: ts.toISOString(),
      validUntil: new Date(ts.getTime() + 365 * DAY).toISOString(),
      challenges: ["blink", "left", "right", "smile"], simulated: false, attempts: s.attempts ?? 1,
      face: s.face, snapshot: null, device: "Demo seed data", channel: a ? "agent" : "self",
      ...(a ? { agent: { id: a.id, name: a.name, branch: a.branch }, gps } : {}),
      ...(s.idCheck ? { idCheck: s.idCheck } : {}),
      risk, review,
    };
  });

  // SMS confirmations sent after the approved checks (web channel).
  const sms: SeedSms[] = verifications
    .filter((v) => v.review.status === "auto_approved" || v.review.status === "approved")
    .map((v) => {
      const p = people.get(v.pensionerId)!;
      const where = v.agent ? v.agent.branch : "LifeCheck app (self-service)";
      return {
        channel: "web", to: p.phone, at: v.review.at ?? v.timestamp,
        text: `LifeCheck: Dear ${p.name.split(" ")[0]}, your proof of life was confirmed on ${fmt(new Date(v.timestamp))} at ${where}. Ref ${v.ref}. Next due ${fmt(new Date(v.validUntil))}. Help: 0800 000 000 (free).`,
      };
    });

  const booking = (ref: string, kind: UssdBooking["kind"], who: string, hoursAgo: number, place?: string): UssdBooking => {
    const p = people.get(who)!;
    return { ref, kind, pensionerId: p.id, pensionerName: p.name, phone: p.phone, district: p.district, ...(place ? { place } : {}), at: ago(hoursAgo * HOUR).toISOString() };
  };
  const bookings = [
    booking("V-4821", "home_visit", "70-118853-L-32", 30),
    booking("V-1367", "office", "42-112233-D-50", 6, "NSSA Gweru Office"),
    booking("V-9054", "home_visit", "29-135790-M-63", 52),
  ];

  const report = (ref: string, who: string, hoursAgo: number, text: string, category: ReportCategory, summary: string): UssdReport => {
    const p = people.get(who)!;
    return {
      ref, pensionerId: p.id, pensionerName: p.name, phone: p.phone, text, category, urgency: reportUrgency(category), summary,
      at: ago(hoursAgo * HOUR).toISOString(), ai: { source: "fallback", promptVersion: "demo-seed" },
    };
  };
  const reports = [
    report("R-2290", "08-765432-K-18", 4, "A man phoned saying he is from NSSA and wants my PIN to unblock my pension",
      "asked_for_pin", "Caller claiming to be NSSA asked for the pensioner's PIN. Likely scam."),
    report("R-6612", "21-447719-E-50", 28, "my nephew has my card and collects the money i have not seen it for two months",
      "someone_else_collecting", "Relative holds the pensioner's card and collects payments without passing them on."),
    report("R-0345", "07-224466-F-21", 75, "lost my id card on the bus", "lost_id", "Pensioner lost their national ID card."),
  ];

  for (const b of bookings) {
    const p = people.get(b.pensionerId)!;
    const text = b.kind === "home_visit"
      ? `LifeCheck: Dear ${p.name.split(" ")[0]}, your home visit is booked. Ref ${b.ref}. A real agent will tell you this ref and will never ask for your PIN. Help: 0800 000 000 (free).`
      : `LifeCheck: Dear ${p.name.split(" ")[0]}, go to ${b.place}, ${p.district} for your proof of life. Bring your original ID and a copy. Ref ${b.ref}. Help: 0800 000 000 (free).`;
    sms.push({ channel: "ussd", to: p.phone, text, at: b.at, ai: { source: "template" } });
  }
  for (const r of reports) {
    sms.push({
      channel: "ussd", to: r.phone, at: r.at, ai: { source: "template" },
      text: `LifeCheck: Dear ${r.pensionerName.split(" ")[0]}, we received your report. Ref ${r.ref}. Your pension is NOT paused. Staff will call you. Never share your PIN. Help: 0800 000 000 (free).`,
    });
  }

  return {
    pensioners: [...people.values()],
    agents,
    verifications,
    faceFailures: { "21-447719-E-50": 3, "18-558812-R-35": 2 },
    sms: sms.sort((a, b) => a.at.localeCompare(b.at)),
    bookings,
    reports,
  };
}
