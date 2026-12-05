// USSD channel for pensioners with a basic phone (no camera, no internet).
//
// It GUIDES; it never completes a proof of life (that needs a face check with
// an agent or on a smartphone). Menu: status, book a visit, check an agent is
// real, ask a question (CAIMEx answer by SMS), report a problem (CAIMEx triage).
//
// Stateless, like a real USSD gateway callback: each request carries every key
// pressed so far ("1*2*1"), and `handleUssd` replays them from the start. The
// reply starts with "CON " (wait for more input) or "END " (session over).
// Menu text is fixed and translated here; the AI never writes menu text.
import type { Lang, Pensioner, Place, ReportTriage, UssdBooking, UssdReport, UssdSms } from "../shared/types.ts";
import { agentById, pensionerById, pensionerByPhone, statusFrom } from "../shared/registry.ts";
import { PLACES, nearest } from "../shared/places.ts";
import * as caimex from "./caimex.ts";
import * as P from "./prompts.ts";
import * as L from "./logic.ts";

export const USSD_CODE = P.USSD_CODE;
export const HELPLINE = "0800 000 000";
/** Longest screen we send. Gateways allow about 182 characters; 160 fits every handset. */
export const MAX_SCREEN = 160;

// ---------------------------------------------------------------------------
// Menu text in English, Shona and Ndebele. Written by the team; production
// would have these checked by native speakers.
// ---------------------------------------------------------------------------
const S = {
  en: {
    hello: "Hello {name}",
    menu: "1 My status\n2 Book a visit\n3 Is this agent real?\n4 Ask a question\n5 Report a problem\n6 Voice life check",
    back: "0 Back",
    retry: "Not valid. Try again.",
    notRegistered: "This number is not registered. Enter your ID or pension number:",
    idNotFound: "ID not found. Try again or call {helpline}.",
    valid: "Your proof of life is up to date until {due}.",
    due: "Your proof of life is due by {due}. Please book a visit.",
    overdue: "Overdue! Payments pause on {pause}. Please book a visit now.",
    suspended: "Your payments are paused. Do your proof of life to restart them.",
    bookOption: "1 Book a visit",
    bookMenu: "Book a visit:\n1 Agent visits my home\n2 I will go to an office",
    confirmHome: "An agent will visit you at home in {district}. Confirm?\n1 Yes",
    bookedHome: "Booked. Ref {ref}. An agent will phone you first. A real agent will tell you this ref. Never give your PIN.",
    pickOffice: "Choose an office:",
    bookedOffice: "Go to {place}, {town}. Bring your ID and a copy. Ref {ref}. Details sent by SMS.",
    agentPrompt: "Type the agent's ID number (for example 1021):",
    agentReal: "REAL agent: {name}, {branch}. Agents never ask for your PIN.",
    agentFake: "WARNING: {id} is NOT a LifeCheck agent. Do not give documents or money. Call {helpline}.",
    askPrompt: "Type your question:",
    askDone: "Thank you. The answer will come by SMS in a few minutes.",
    reportPrompt: "What happened? Type a short message:",
    reportDone: "Received. Ref {ref}. Your pension is NOT paused. Staff will call you. Help: {helpline}",
    smsHome: "LifeCheck: Dear {first}, your home visit is booked. Ref {ref}. A real agent will tell you this ref and will never ask for your PIN. Help: {helpline} (free).",
    smsOffice: "LifeCheck: Dear {first}, go to {place}, {town} for your proof of life. Bring your original ID and a copy. Ref {ref}. Help: {helpline} (free).",
    smsReport: "LifeCheck: Dear {first}, we received your report. Ref {ref}. Your pension is NOT paused. {next} Never share your PIN. Help: {helpline} (free).",
    urgent: "Our fraud team will call you first.",
    normal: "A staff member will call you.",
    voiceCallStart: "Starting your LifeCheck voice call. Answer the call on screen now.",
    voiceNotEnrolled: "No voiceprint enrolled for {first}. Please visit an agent or office to enrol your voice first.",
  },
  sn: {
    hello: "Mhoro {name}",
    menu: "1 Mamiriro angu\n2 Bhuka kushanyirwa\n3 Mumiriri ndewechokwadi?\n4 Bvunza mubvunzo\n5 Taura dambudziko\n6 Humbowo hwezwi",
    back: "0 Dzokera",
    retry: "Hazvina kunaka. Edzazve.",
    notRegistered: "Nhamba iyi haina kunyoreswa. Nyora ID kana nhamba yepenjeni:",
    idNotFound: "ID haina kuwanikwa. Edzazve kana fonera {helpline}.",
    valid: "Humbowo hwekurarama hwakanaka kusvika {due}.",
    due: "Humbowo hwekurarama hunodiwa na{due}. Bhuka kushanyirwa.",
    overdue: "Yapfuura! Mari inomiswa {pause}. Bhuka kushanyirwa izvozvi.",
    suspended: "Mari yako yakamiswa. Ita humbowo hwekurarama kuti itangezve.",
    bookOption: "1 Bhuka kushanyirwa",
    bookMenu: "Bhuka kushanyirwa:\n1 Mumiriri auye kumba\n2 Ndichaenda kuhofisi",
    confirmHome: "Mumiriri achakushanyira kumba ku{district}. Unobvuma?\n1 Hongu",
    bookedHome: "Zvabhukwa. Ref {ref}. Mumiriri achatanga kukufonera. Mumiriri wechokwadi anokuudza ref iyi. Usape PIN yako.",
    pickOffice: "Sarudza hofisi:",
    bookedOffice: "Enda ku{place}, {town}. Uya neID nekopi. Ref {ref}. Ruzivo rwatumirwa neSMS.",
    agentPrompt: "Nyora nhamba yeID yemumiriri (semuenzaniso 1021):",
    agentReal: "Mumiriri WECHOKWADI: {name}, {branch}. Vamiriri havakumbiri PIN yako.",
    agentFake: "NJODZI: {id} HAASI mumiriri weLifeCheck. Usape magwaro kana mari. Fonera {helpline}.",
    askPrompt: "Nyora mubvunzo wako:",
    askDone: "Tatenda. Mhinduro ichauya neSMS mumaminitsi mashoma.",
    reportPrompt: "Chii chaitika? Nyora meseji pfupi:",
    reportDone: "Zvagamuchirwa. Ref {ref}. Penjeni yako HAINA kumiswa. Vashandi vachakufonera. Rubatsiro: {helpline}",
    smsHome: "LifeCheck: {first}, kushanyirwa kumba kwabhukwa. Ref {ref}. Mumiriri wechokwadi anokuudza ref iyi uye haakumbiri PIN yako. Rubatsiro: {helpline} (mahara).",
    smsOffice: "LifeCheck: {first}, enda ku{place}, {town} kuti uite humbowo hwekurarama. Uya neID yepakutanga nekopi. Ref {ref}. Rubatsiro: {helpline} (mahara).",
    smsReport: "LifeCheck: {first}, tagamuchira chichemo chako. Ref {ref}. Penjeni yako HAINA kumiswa. {next} Usape PIN yako. Rubatsiro: {helpline} (mahara).",
    urgent: "Chikwata chinorwisa hutsotsi chichatanga kukufonera.",
    normal: "Mushandi achakufonera.",
    voiceCallStart: "Kutanga runhare rweLifeCheck. Pindura runhare pachiratidziro izvozvi.",
    voiceNotEnrolled: "Izwi renyu harisati ranyoreswa, {first}. Shanyirai mumiriri kana hofisi kuti munyorese izwi renyu kutanga.",
  },
  nd: {
    hello: "Sawubona {name}",
    menu: "1 Isimo sami\n2 Bhuka ukuvakatshelwa\n3 I-ejenti ngeyeqiniso?\n4 Buza umbuzo\n5 Bika inkinga\n6 Ubufakazi bezwi",
    back: "0 Buyela emuva",
    retry: "Akulunganga. Zama futhi.",
    notRegistered: "Inombolo le ayibhaliswanga. Bhala i-ID kumbe inombolo yempesheni:",
    idNotFound: "I-ID ayitholakalanga. Zama futhi kumbe ufonele {helpline}.",
    valid: "Ubufakazi bokuphila bulungile kuze kube ngu-{due}.",
    due: "Ubufakazi bokuphila bufuneka ngo-{due}. Bhuka ukuvakatshelwa.",
    overdue: "Sekwedlulile! Imali izamiswa ngo-{pause}. Bhuka ukuvakatshelwa khathesi.",
    suspended: "Imali yakho imisiwe. Yenza ubufakazi bokuphila ukuze iqale futhi.",
    bookOption: "1 Bhuka ukuvakatshelwa",
    bookMenu: "Bhuka ukuvakatshelwa:\n1 I-ejenti ize ekhaya\n2 Ngizaya ehhovisi",
    confirmHome: "I-ejenti izakuvakatshela ekhaya e{district}. Uyavuma?\n1 Yebo",
    bookedHome: "Kubhukiwe. Ref {ref}. I-ejenti izakufonela kuqala. I-ejenti yeqiniso izakutshela le-ref. Ungapheni i-PIN yakho.",
    pickOffice: "Khetha ihhovisi:",
    bookedOffice: "Yana e{place}, {town}. Phatha i-ID lekhophi. Ref {ref}. Imininingwane ithunyelwe nge-SMS.",
    agentPrompt: "Bhala inombolo ye-ID ye-ejenti (isibonelo 1021):",
    agentReal: "I-ejenti YEQINISO: {name}, {branch}. Ama-ejenti kawakaceli i-PIN yakho.",
    agentFake: "QAPHELA: {id} AYISIYO i-ejenti yeLifeCheck. Unganiki amaphepha kumbe imali. Fonela {helpline}.",
    askPrompt: "Bhala umbuzo wakho:",
    askDone: "Siyabonga. Impendulo izafika nge-SMS emizuzwini embalwa.",
    reportPrompt: "Kwenzakalani? Bhala umlayezo omfitshane:",
    reportDone: "Kwamukelwe. Ref {ref}. Impesheni yakho AYIMISWANGA. Abasebenzi bazakufonela. Uncedo: {helpline}",
    smsHome: "LifeCheck: {first}, ukuvakatshelwa ekhaya kubhukiwe. Ref {ref}. I-ejenti yeqiniso izakutshela le-ref, njalo kayisoze icele i-PIN yakho. Uncedo: {helpline} (mahala).",
    smsOffice: "LifeCheck: {first}, yana e{place}, {town} ukuze wenze ubufakazi bokuphila. Phatha i-ID yokuqala lekhophi. Ref {ref}. Uncedo: {helpline} (mahala).",
    smsReport: "LifeCheck: {first}, sitholile umbiko wakho. Ref {ref}. Impesheni yakho AYIMISWANGA. {next} Ungapheni i-PIN yakho. Uncedo: {helpline} (mahala).",
    urgent: "Iqembu elilwisa inkohliso lizakufonela kuqala.",
    normal: "Isisebenzi sizakufonela.",
    voiceCallStart: "Siqala ucingo lweLifeCheck. Phendula ucingo esikrinini khathesi.",
    voiceNotEnrolled: "Ilizwi lakho alikabhaliswa, {first}. Vakashela i-ejenti kumbe ihhovisi ukuze ubhalise ilizwi lakho kuqala.",
  },
} satisfies Record<Lang, Record<string, string>>;

type Key = keyof typeof S.en;
const LANG_BY_KEY: Record<string, Lang> = { 1: "en", 2: "sn", 3: "nd" };
const WELCOME = "Welcome to LifeCheck\n1 English\n2 chiShona\n3 isiNdebele";

const tr = (lang: Lang, key: Key, vars: Record<string, string> = {}): string =>
  S[lang][key].replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? (k === "helpline" ? HELPLINE : `{${k}}`));

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "20 Nov 2026" (UTC, the same on every server). */
export const fmtDay = (d: Date): string => `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
const firstName = (name: string) => name.split(" ")[0];

/** Short, stable reference from the session and keys, so a replayed request gives the same ref. */
export function ussdRef(prefix: string, seed: string): string {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return `${prefix}-${String((h >>> 0) % 10000).padStart(4, "0")}`;
}

/** Office names short enough for a menu line. */
export function shortPlace(p: Place): string {
  let n = p.name.replace(/\s*\(.*\)/, "").replace(/ Region$/, "");
  if (n === "NSSA House") n += ` ${p.town}`;
  return n.length > 30 ? `${n.slice(0, 29)}.` : n;
}

/** The 3 places nearest the pensioner's home district. */
export function officesFor(p: Pensioner): Place[] {
  const home = PLACES.find((x) => x.town === p.district) ?? PLACES.find((x) => x.name === p.payPoint) ?? PLACES[0];
  return nearest(home).slice(0, 3);
}

// ---------------------------------------------------------------------------
// State machine
// ---------------------------------------------------------------------------
type Screen = "lang" | "id" | "main" | "status" | "book" | "confirmHome" | "office" | "agent" | "ask" | "report";

const MAIN_MENU: Record<string, Screen> = { 1: "status", 2: "book", 3: "agent", 4: "ask", 5: "report" };

interface State {
  screen: Screen;
  lang: Lang;
  p: Pensioner | null;
  error: Key | null;
}

export interface UssdInput {
  sessionId: string;
  phoneNumber: string;
  text: string;
  /** Last verification date per pensioner ID (from the web app in the demo). */
  known?: Record<string, string>;
  /** Pensioner IDs with an enrolled voiceprint. */
  voiceEnrolled?: string[];
  now?: Date;
}

/** What happened in this request, besides the reply. The server runs the follow-up work. */
export interface UssdResult {
  reply: string;
  lang: Lang;
  pensioner: Pensioner | null;
  /** A fixed SMS to send now (booking confirmation). */
  sms?: string;
  booking?: UssdBooking;
  /** CAIMEx work: answer this question by SMS. */
  ask?: { question: string };
  /** CAIMEx work: triage this report. */
  report?: { ref: string; text: string };
  /** Option 6: start a live voice proof-of-life call. */
  voiceCall?: { pensionerId: string; pensionerName: string; district: string; lang: Lang };
}

export function handleUssd(input: UssdInput): UssdResult {
  const now = input.now ?? new Date();
  // Free text never contains "*" (it separates inputs), so split is safe.
  const inputs = input.text === "" ? [] : input.text.split("*").map((s) => s.trim());
  const caller = pensionerByPhone(input.phoneNumber);
  let st: State = { screen: "lang", lang: "en", p: caller, error: null };

  const ref = (prefix: string) => ussdRef(prefix, `${input.sessionId}|${input.text}`);
  const end = (msg: string, extra: Partial<UssdResult> = {}): UssdResult =>
    ({ reply: `END ${msg}`, lang: st.lang, pensioner: st.p, ...extra });
  const go = (screen: Screen): State => ({ ...st, screen, error: null });
  const bad = (error: Key = "retry"): State => ({ ...st, error });

  for (const k of inputs) {
    const p = st.p;
    switch (st.screen) {
      case "lang": {
        const lang = LANG_BY_KEY[k];
        st = lang ? { ...st, lang, screen: p ? "main" : "id", error: null } : bad();
        break;
      }
      case "id": {
        const found = pensionerById(k);
        st = found ? { ...st, p: found, screen: "main", error: null } : bad("idNotFound");
        break;
      }
      case "main": {
        if (k === "6") {
          const enrolled = (input.voiceEnrolled ?? []).includes(p!.id);
          if (!enrolled) {
            return end(tr(st.lang, "voiceNotEnrolled", { first: firstName(p!.name) }));
          }
          return end(tr(st.lang, "voiceCallStart"), {
            voiceCall: { pensionerId: p!.id, pensionerName: p!.name, district: p!.district, lang: st.lang },
          });
        }
        const next = MAIN_MENU[k];
        st = next ? go(next) : bad();
        break;
      }
      case "status":
        if (k === "0") st = go("main");
        else if (k === "1" && statusOfP(p!, input.known, now).code !== "valid") st = go("book");
        else st = bad();
        break;
      case "book":
        st = k === "1" ? go("confirmHome") : k === "2" ? go("office") : k === "0" ? go("main") : bad();
        break;
      case "confirmHome": {
        if (k === "0") { st = go("book"); break; }
        if (k !== "1") { st = bad(); break; }
        const r = ref("V");
        return end(tr(st.lang, "bookedHome", { ref: r }), {
          sms: tr(st.lang, "smsHome", { first: firstName(p!.name), ref: r }),
          booking: booking(p!, input.phoneNumber, r, "home_visit", now),
        });
      }
      case "office": {
        if (k === "0") { st = go("book"); break; }
        const place = officesFor(p!)[Number(k) - 1];
        if (!/^[1-3]$/.test(k) || !place) { st = bad(); break; }
        const r = ref("V");
        const vars = { place: shortPlace(place), town: place.town, ref: r, first: firstName(p!.name) };
        return end(tr(st.lang, "bookedOffice", vars), {
          sms: tr(st.lang, "smsOffice", vars),
          booking: { ...booking(p!, input.phoneNumber, r, "office", now), place: place.name },
        });
      }
      case "agent": {
        if (k === "0") { st = go("main"); break; }
        if (!k) { st = bad(); break; }
        const a = agentById(k);
        const branch = a ? a.branch.replace(/^Field Agent – /, "Field agent, ") : "";
        return end(a ? tr(st.lang, "agentReal", { name: a.name, branch }) : tr(st.lang, "agentFake", { id: k.slice(0, 12) }));
      }
      case "ask":
        if (k === "0") { st = go("main"); break; }
        if (k.length < 3) { st = bad(); break; }
        return end(tr(st.lang, "askDone"), { ask: { question: k.slice(0, 160) } });
      case "report": {
        if (k === "0") { st = go("main"); break; }
        if (k.length < 3) { st = bad(); break; }
        const r = ref("R");
        return end(tr(st.lang, "reportDone", { ref: r }), { report: { ref: r, text: k.slice(0, 160) } });
      }
    }
  }
  return { reply: `CON ${render(st, input.known, now)}`, lang: st.lang, pensioner: st.p };
}

function booking(p: Pensioner, phone: string, ref: string, kind: UssdBooking["kind"], now: Date): UssdBooking {
  return { ref, kind, pensionerId: p.id, pensionerName: p.name, phone, district: p.district, at: now.toISOString() };
}

function statusOfP(p: Pensioner, known: Record<string, string> | undefined, now: Date) {
  const k = known?.[p.id];
  const fromApp = k ? new Date(k) : null;
  const seed = new Date(p.lastVerified);
  const last = fromApp && !Number.isNaN(fromApp.getTime()) && fromApp > seed ? fromApp : seed;
  return statusFrom(last, now);
}

function render(st: State, known: Record<string, string> | undefined, now: Date): string {
  const { lang, p } = st;
  const err = st.error ? `${tr(lang, st.error)}\n` : "";
  const back = tr(lang, "back");
  switch (st.screen) {
    case "lang": return `${err}${WELCOME}`;
    case "id": return `${err}${tr(lang, "notRegistered")}`;
    case "main": return `${err}${tr(lang, "hello", { name: firstName(p!.name) })}\n${tr(lang, "menu")}`;
    case "status": {
      const s = statusOfP(p!, known, now);
      const line = tr(lang, s.code === "valid" ? "valid" : s.code, { due: fmtDay(s.due), pause: fmtDay(s.suspendOn) });
      return `${err}${line}\n${s.code === "valid" ? "" : `${tr(lang, "bookOption")}\n`}${back}`;
    }
    case "book": return `${err}${tr(lang, "bookMenu")}\n${back}`;
    case "confirmHome": return `${err}${tr(lang, "confirmHome", { district: p!.district })}\n${back}`;
    case "office": return `${err}${tr(lang, "pickOffice")}\n${officesFor(p!).map((x, i) => `${i + 1} ${shortPlace(x)}`).join("\n")}\n${back}`;
    case "agent": return `${err}${tr(lang, "agentPrompt")}`;
    case "ask": return `${err}${tr(lang, "askPrompt")}`;
    case "report": return `${err}${tr(lang, "reportPrompt")}`;
  }
}

// ---------------------------------------------------------------------------
// Follow-up work with CAIMEx (the server awaits these, then returns the SMS)
// ---------------------------------------------------------------------------
const meta = (source: UssdSms["ai"]["source"], extra: Partial<UssdSms["ai"]> = {}): UssdSms["ai"] =>
  ({ source, promptVersion: P.PROMPT_VERSION, ...extra });

/** Answer a typed question by SMS: CAIMEx in the pensioner's language, validated; FAQ fallback. */
export async function answerByUssd(question: string, lang: Lang, p: Pensioner, phone: string, known?: Record<string, string>): Promise<UssdSms> {
  const s = statusOfP(p, known, new Date());
  const ctx = {
    first_name: firstName(p.name),
    proof_of_life_status: s.code,
    due_date: fmtDay(s.due),
    payments_pause_on: fmtDay(s.suspendOn),
    home_district: p.district,
  };
  try {
    const r = await caimex.chatJson<{ sms: string }>({
      task: `ussd-answer-${lang}`,
      models: caimex.config.textModels,
      messages: [{ role: "system", content: P.ussdAnswerSystem(lang, ctx) }, { role: "user", content: question }],
      validate: L.validateUssdAnswer,
      maxTokens: 300,
      deadlineMs: 30000,
    });
    return { to: phone, text: `LifeCheck: ${r.data.sms.trim()}`, ai: meta("caimex", { model: r.model, latencyMs: r.latencyMs }) };
  } catch (e) {
    caimex.logEvent({ task: `ussd-answer-${lang}`, outcome: "fallback", note: caimex.errorMessage(e) });
    return { to: phone, text: `LifeCheck: ${L.ussdFaqAnswer(question, USSD_CODE)}`, ai: meta("fallback", { error: caimex.errorMessage(e) }) };
  }
}

/** Triage a report: CAIMEx classifies, code sets the urgency; keyword fallback. */
export async function triageUssdReport(report: { ref: string; text: string }, lang: Lang, p: Pensioner, phone: string): Promise<{ report: UssdReport; sms: UssdSms }> {
  let triage: ReportTriage;
  let ai: UssdReport["ai"];
  try {
    const r = await caimex.chatJson<ReportTriage>({
      task: "report-triage",
      models: caimex.config.textModels,
      messages: [{ role: "system", content: P.REPORT_TRIAGE_SYSTEM }, { role: "user", content: P.reportUser(report.text) }],
      validate: L.validateTriage,
      maxTokens: 200,
      deadlineMs: 30000,
    });
    triage = { category: r.data.category, summary: String(r.data.summary).slice(0, 240) };
    ai = meta("caimex", { model: r.model, latencyMs: r.latencyMs });
  } catch (e) {
    caimex.logEvent({ task: "report-triage", outcome: "fallback", note: caimex.errorMessage(e) });
    triage = L.triageRules(report.text);
    ai = meta("fallback", { error: caimex.errorMessage(e) });
  }
  const urgency = L.reportUrgency(triage.category);
  const text = tr(lang, "smsReport", { first: firstName(p.name), ref: report.ref, next: tr(lang, urgency) });
  return {
    report: { ref: report.ref, pensionerId: p.id, pensionerName: p.name, phone, text: report.text, ...triage, urgency, at: new Date().toISOString(), ai },
    sms: { to: phone, text, ai: meta("template") },
  };
}
