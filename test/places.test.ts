import { test } from "node:test";
import assert from "node:assert/strict";
import { PLACES, distanceKm, nearest, placesNamedIn, matchesQuery, placesForPrompt } from "../shared/places.ts";
import { AGENTS, PENSIONERS } from "../public/ts/data.ts";
import { faqAnswer } from "../server/logic.ts";
import { assistSystem } from "../server/prompts.ts";

test("place ids are unique and coordinates are inside Zimbabwe", () => {
  assert.equal(new Set(PLACES.map((p) => p.id)).size, PLACES.length);
  for (const p of PLACES) {
    assert.ok(p.lat < -15.5 && p.lat > -22.5 && p.lng > 25 && p.lng < 33.1, `${p.id} out of bounds`);
  }
});

test("only partner branches are demo data", () => {
  for (const p of PLACES) assert.equal(!!p.demo, p.kind === "partner_branch", p.id);
});

test("every demo pay point and agent branch is listed as a partner branch", () => {
  const partner = new Set(PLACES.filter((p) => p.kind === "partner_branch").map((p) => p.name));
  for (const p of PENSIONERS) assert.ok(partner.has(p.payPoint), p.payPoint);
  for (const a of AGENTS.filter((x) => !x.id.startsWith("FA-"))) assert.ok(partner.has(a.branch), a.branch);
});

test("distanceKm: Harare to Bulawayo is about 365 km", () => {
  const h = PLACES.find((p) => p.id === "nssa-harare")!;
  const b = PLACES.find((p) => p.id === "nssa-bulawayo")!;
  const d = distanceKm(h, b);
  assert.ok(d > 340 && d < 390, String(d));
  assert.equal(distanceKm(h, h), 0);
});

test("nearest sorts by distance from the given point", () => {
  const nearGweru = nearest({ lat: -19.45, lng: 29.82 });
  assert.equal(nearGweru[0].town, "Gweru");
  for (let i = 1; i < nearGweru.length; i++) assert.ok(nearGweru[i].km >= nearGweru[i - 1].km);
});

test("placesNamedIn matches towns, then provinces, as whole words", () => {
  assert.deepEqual(placesNamedIn("where is the office in Gweru?").map((p) => p.town), ["Gweru", "Gweru"]);
  assert.ok(placesNamedIn("I live in Victoria Falls").some((p) => p.id === "nssa-vicfalls"));
  assert.ok(placesNamedIn("near matabeleland south").every((p) => p.province === "Matabeleland South"));
  assert.deepEqual(placesNamedIn("hararewards"), []);
});

test("matchesQuery ignores case, spaces and punctuation", () => {
  const vf = PLACES.find((p) => p.id === "nssa-vicfalls")!;
  assert.ok(matchesQuery(vf, "victoria  FALLS"));
  assert.ok(matchesQuery(vf, ""));
  assert.ok(!matchesQuery(vf, "Mutare"));
});

test("FAQ fallback names the office in the town asked about", () => {
  const a = faqAnswer("Where is the NSSA office in Masvingo?");
  assert.match(a, /Compensation House, Robertson Street/);
  assert.match(a, /Find an office/);
  assert.match(faqAnswer("ihhovisi likuphi eGwanda"), /NSSA Gwanda.*not confirmed/);
  assert.match(faqAnswer("which branch can I visit"), /NSSA office or partner bank branch/);
  assert.match(faqAnswer("hofisi yeNSSA iripi kuGweru?"), /Compensation House, 45 5th Street/);
  assert.match(faqAnswer("someone at the Harare office asked for my PIN"), /Never share/); // safety wins over "where"
});

test("assistant prompt lists every place and forbids inventing new ones", () => {
  const sys = assistSystem("en", { home_district: "Gweru" });
  for (const p of PLACES) assert.ok(sys.includes(p.name), p.name);
  assert.match(sys, /never invent an office/);
  assert.equal(placesForPrompt().split("\n").length, PLACES.length);
});
