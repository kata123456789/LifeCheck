// USSD menu engine: every branch, every language, screen-length limits,
// and the deterministic parts of the CAIMEx follow-ups.
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleUssd, officesFor, MAX_SCREEN, type UssdInput } from "../server/ussd.ts";
import * as L from "../server/logic.ts";
import { PENSIONERS } from "../shared/registry.ts";
import type { Lang } from "../shared/types.ts";

const NOW = new Date("2026-12-05T10:00:00Z");
const TENDAI = "+263 77 123 4567"; // valid until 20 Nov 2026 -> overdue on NOW
const GRACE = "+263 71 234 5678"; // payments suspended
const JOSEPH = "+263783456789"; // valid until Feb 2027 (no spaces: phone numbers are normalised)
const STRANGER = "+263 77 000 0000";

const dial = (phoneNumber: string, text: string, extra: Partial<UssdInput> = {}) =>
  handleUssd({ sessionId: "s1", phoneNumber, text, now: NOW, ...extra });
const body = (reply: string) => reply.replace(/^(CON|END) /, "");
const LANG_KEY: Record<Lang, string> = { en: "1", sn: "2", nd: "3" };

/** Every path a pensioner can take, per language (free text in place of typed input). */
function allPaths(l: string): string[] {
  return [
    "", l, `${l}*9`,
    `${l}*1`, `${l}*1*0`, `${l}*1*1`, `${l}*1*1*1`, `${l}*1*1*1*1`,
    `${l}*2`, `${l}*2*0`, `${l}*2*1`, `${l}*2*1*1`, `${l}*2*2`, `${l}*2*2*1`, `${l}*2*2*2`, `${l}*2*2*3`, `${l}*2*2*7`,
    `${l}*3`, `${l}*3*1021`, `${l}*3*9999`, `${l}*3*FA-3007`,
    `${l}*4`, `${l}*4*hi`, `${l}*4*when is my due date`,
    `${l}*5`, `${l}*5*someone asked for my pin`,
  ];
}

test("every screen in every language starts with CON/END and fits a basic phone", () => {
  for (const lang of Object.keys(LANG_KEY) as Lang[]) {
    for (const phone of [TENDAI, GRACE, JOSEPH]) {
      for (const text of allPaths(LANG_KEY[lang])) {
        const r = dial(phone, text);
        assert.match(r.reply, /^(CON|END) /, `${lang} ${text}`);
        assert.ok(body(r.reply).length <= MAX_SCREEN, `${lang} ${phone} "${text}" is ${body(r.reply).length} chars:\n${r.reply}`);
        assert.doesNotMatch(r.reply, /\{\w+\}/, `unfilled placeholder in ${lang} "${text}"`);
      }
    }
  }
});

test("booking SMS texts are filled in and short enough for one SMS page set", () => {
  for (const lang of Object.keys(LANG_KEY) as Lang[]) {
    for (const p of PENSIONERS) {
      for (const tail of ["2*1*1", "2*2*1", "2*2*2", "2*2*3"]) {
        const r = dial(p.phone, `${LANG_KEY[lang]}*${tail}`);
        assert.ok(r.sms, `${lang} ${p.name} ${tail}`);
        assert.doesNotMatch(r.sms!, /\{\w+\}/);
        assert.ok(r.sms!.length <= 320, `${r.sms!.length}: ${r.sms}`);
        assert.ok(body(r.reply).length <= MAX_SCREEN, `${lang} ${p.name} ${tail}: ${r.reply}`);
      }
    }
  }
});

test("dial shows the language menu; a known number goes straight to the main menu", () => {
  assert.match(dial(TENDAI, "").reply, /^CON Welcome to LifeCheck/);
  assert.match(dial(TENDAI, "1").reply, /^CON Hello Tendai\n1 My status/);
  assert.match(dial(TENDAI, "2").reply, /^CON Mhoro Tendai/);
  assert.match(dial(TENDAI, "3").reply, /^CON Sawubona Tendai/);
});

test("status reflects the record, and the web app's newer verification wins", () => {
  assert.match(dial(TENDAI, "1*1").reply, /Overdue! Payments pause on 19 Jan 2027/);
  assert.match(dial(TENDAI, "1*1").reply, /1 Book a visit/);
  assert.match(dial(GRACE, "1*1").reply, /payments are paused/);
  assert.match(dial(JOSEPH, "1*1").reply, /up to date until 11 Feb 2027/);
  assert.doesNotMatch(dial(JOSEPH, "1*1").reply, /Book a visit/);
  const known = { [PENSIONERS[0].id]: "2026-12-01T09:00:00Z" };
  assert.match(dial(TENDAI, "1*1", { known }).reply, /up to date until 1 Dec 2027/);
  // an older date from the browser never overrides the record
  assert.match(dial(TENDAI, "1*1", { known: { [PENSIONERS[0].id]: "2020-01-01" } }).reply, /Overdue/);
});

test("status -> 1 jumps to booking; 0 goes back", () => {
  assert.match(dial(TENDAI, "1*1*1").reply, /^CON Book a visit:/);
  assert.match(dial(TENDAI, "1*1*0").reply, /^CON Hello Tendai/);
  assert.match(dial(JOSEPH, "1*1*1").reply, /^CON Not valid\. Try again\./); // nothing to book when up to date
});

test("invalid choices re-show the same screen with an error", () => {
  const r = dial(TENDAI, "1*9");
  assert.match(r.reply, /^CON Not valid\. Try again\.\nHello Tendai/);
  assert.match(dial(TENDAI, "7").reply, /^CON Not valid\. Try again\.\nWelcome/);
  assert.match(dial(TENDAI, "1*2*1*1*1*1").reply, /^END Booked/); // extra keys after END are ignored
});

test("home visit booking returns a stable reference and a booking record", () => {
  const a = dial(TENDAI, "1*2*1*1");
  const b = dial(TENDAI, "1*2*1*1");
  assert.match(a.reply, /^END Booked\. Ref V-\d{4}\..*Never give your PIN/);
  assert.equal(a.reply, b.reply);
  assert.equal(a.booking?.kind, "home_visit");
  assert.equal(a.booking?.pensionerName, "Tendai Moyo");
  assert.ok(a.sms?.includes(a.booking!.ref));
});

test("office booking lists the 3 nearest places to the pensioner's district", () => {
  const offices = officesFor(PENSIONERS[1]); // Bulawayo
  assert.equal(offices.length, 3);
  assert.deepEqual(offices.map((o) => o.town), ["Bulawayo", "Bulawayo", "Gwanda"]); // nearest first
  const r = dial(GRACE, "1*2*2");
  assert.match(r.reply, /^CON Choose an office:\n1 NSSA House Bulawayo/);
  const done = dial(GRACE, "1*2*2*1");
  assert.match(done.reply, /^END Go to NSSA House Bulawayo, Bulawayo/);
  assert.equal(done.booking?.kind, "office");
});

test("agent check: real IDs by number or full ID, unknown IDs get a scam warning", () => {
  assert.match(dial(TENDAI, "1*3*1021").reply, /^END REAL agent: Rudo Makoni, Harare First St Branch/);
  assert.match(dial(TENDAI, "1*3*fa-3007").reply, /REAL agent: Nyasha Gumbo, Field agent, Mutare Rural/);
  assert.match(dial(TENDAI, "1*3*5555").reply, /^END WARNING: 5555 is NOT a LifeCheck agent/);
  assert.doesNotMatch(dial(TENDAI, "1*3*1021").reply, /1234/); // never reveals the agent PIN
});

test("ask and report end the session and hand the text to the follow-up step", () => {
  const ask = dial(TENDAI, "2*4*ndingaita sei kuti mari idzoke");
  assert.match(ask.reply, /^END Tatenda/);
  assert.equal(ask.ask?.question, "ndingaita sei kuti mari idzoke");
  assert.equal(ask.lang, "sn");
  assert.match(dial(TENDAI, "1*4*hi").reply, /^CON Not valid/); // too short
  const rep = dial(TENDAI, "1*5*a man took my card");
  assert.match(rep.reply, /^END Received\. Ref R-\d{4}\. Your pension is NOT paused/);
  assert.equal(rep.report?.text, "a man took my card");
});

test("unregistered number asks for an ID first", () => {
  assert.match(dial(STRANGER, "1").reply, /^CON This number is not registered/);
  assert.match(dial(STRANGER, "1*12345").reply, /^CON ID not found/);
  assert.match(dial(STRANGER, "1*NP-100871").reply, /^CON Hello Grace/);
  assert.match(dial(STRANGER, "1*08765432K18*1").reply, /payments are paused/);
});

// ---------------------------------------------------------------------------
// Deterministic pieces of the CAIMEx follow-ups
// ---------------------------------------------------------------------------
test("validateUssdAnswer rejects links, long text and requests for a PIN", () => {
  assert.deepEqual(L.validateUssdAnswer({ sms: "Dial *384*55# and choose 2 to book a visit." }), []);
  assert.ok(L.validateUssdAnswer({ sms: "See https://x.co" }).length);
  assert.ok(L.validateUssdAnswer({ sms: "x".repeat(301) }).length);
  assert.ok(L.validateUssdAnswer({ sms: "Please send your PIN to this number." }).length);
  assert.deepEqual(L.validateUssdAnswer({ sms: "Never give your PIN to anyone." }), []);
  assert.ok(L.validateUssdAnswer({ sms: "" }).length);
});

test("SMS FAQ fallback never tells a basic-phone user to tap a screen", () => {
  for (const q of ["where is the office in Gweru", "my selfie failed", "when is my date", "hello"]) {
    const a = L.ussdFaqAnswer(q, "*384*55#");
    assert.doesNotMatch(a, /Tap|screen/i, a);
    assert.ok(a.length <= 300);
  }
});

test("triage: validator, keyword fallback, and urgency decided by code", () => {
  assert.deepEqual(L.validateTriage({ category: "asked_for_pin", summary: "Caller asked for PIN." }), []);
  assert.ok(L.validateTriage({ category: "block_payment", summary: "x" }).length);
  assert.equal(L.triageRules("someone phoned asking my ecocash pin").category, "asked_for_pin");
  assert.equal(L.triageRules("my nephew is collecting my money").category, "someone_else_collecting");
  assert.equal(L.triageRules("I lost my ID").category, "lost_id");
  assert.equal(L.triageRules("hello").category, "other");
  assert.equal(L.reportUrgency("fake_agent"), "urgent");
  assert.equal(L.reportUrgency("lost_id"), "normal");
});
