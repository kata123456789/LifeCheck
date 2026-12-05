// Supabase storage: demo seed, write validation and the REST calls (fetch is mocked).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSeed } from "../server/seed.ts";
import { validateDbOp } from "../server/dbops.ts";
import { PENSIONERS, statusFrom } from "../shared/registry.ts";

const NOW = new Date("2026-12-05T10:00:00Z");

test("seed: core registry kept, extras added, review queue has medium and high risk", () => {
  const s = buildSeed(NOW);
  assert.equal(s.pensioners.length, 12);
  assert.equal(s.agents.length, 5);
  assert.ok(s.pensioners.some((p) => p.name === "Tendai Moyo" && p.lastVerified === "2025-11-20"));
  // Core pensioners have no seeded checks, so the demo script's statuses are unchanged.
  const core = new Set(s.pensioners.slice(0, 5).map((p) => p.id));
  assert.ok(s.verifications.every((v) => !core.has(v.pensionerId)));
  const pending = s.verifications.filter((v) => v.review.status === "pending");
  assert.deepEqual(pending.map((v) => v.risk.risk_level).sort(), ["high", "medium"]);
  assert.ok(s.verifications.some((v) => v.review.status === "rejected"));
  assert.ok(s.verifications.every((v) => new Date(v.timestamp) < NOW));
  // Statuses spread across the dashboard
  const codes = new Set(s.pensioners.map((p) => statusFrom(new Date(p.lastVerified), NOW).code));
  for (const c of ["valid", "due", "overdue", "suspended"]) assert.ok(codes.has(c as never), c);
});

test("seed: every row passes the same validation as browser writes", () => {
  const s = buildSeed(NOW);
  for (const v of s.verifications) assert.equal(validateDbOp({ op: "addVerification", record: v as unknown as Record<string, unknown> }).op, "addVerification");
  for (const b of s.bookings) assert.deepEqual(validateDbOp({ op: "ussdBooking", booking: b as unknown as Record<string, unknown> }), { op: "ussdBooking", booking: b });
  for (const r of s.reports) assert.equal(validateDbOp({ op: "ussdReport", report: r as unknown as Record<string, unknown> }).op, "ussdReport");
  const ids = new Set(s.pensioners.map((p) => p.id));
  for (const x of [...s.verifications, ...s.bookings, ...s.reports]) assert.ok(ids.has(x.pensionerId));
});

test("validateDbOp rejects bad writes", () => {
  assert.throws(() => validateDbOp({ op: "drop tables" }), /unknown op/);
  assert.throws(() => validateDbOp({ op: "updateVerification", ref: "PL-2026-000001", review: { status: "pending", by: "AG-1021", at: NOW.toISOString() } }), /approved or rejected/);
  assert.throws(() => validateDbOp({ op: "updateVerification", ref: "x'; drop", review: { status: "approved", by: "AG-1021", at: NOW.toISOString() } }), /bad ref/);
  assert.throws(() => validateDbOp({ op: "enrollFace", pensionerId: "63-123456-A-42", descriptor: ["a"] }), /bad descriptor/);
  assert.throws(() => validateDbOp({ op: "enrollVoice", pensionerId: "63-123456-A-42", embedding: ["a"] }), /bad embedding/);
  assert.equal(validateDbOp({ op: "enrollVoice", pensionerId: "63-123456-A-42", embedding: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8], enrolledBy: "AG-1021" }).op, "enrollVoice");
  assert.equal(validateDbOp({ op: "clearVoice", pensionerId: "63-123456-A-42" }).op, "clearVoice");
  const rec = buildSeed(NOW).verifications[0] as unknown as Record<string, unknown>;
  assert.equal(validateDbOp({ op: "addVerification", record: { ...rec, channel: "voice" } }).op, "addVerification");
  assert.throws(() => validateDbOp({ op: "addVerification", record: { ...rec, snapshot: "javascript:alert(1)" } }), /bad snapshot/);
  assert.throws(() => validateDbOp({ op: "addVerification", record: { ...rec, snapshot: `data:image/jpeg;base64,${"A".repeat(500_000)}` } }), /too large/);
  const sms = validateDbOp({ op: "addSms", channel: "web", to: "+263 77 123 4567", text: "hi", at: NOW.toISOString(), ai: { source: "caimex" } });
  assert.ok(!("ai" in sms), "web SMS carry no AI tag");
});

test("REST client: secret key only in apikey, legacy key also as Bearer; missing table explained", async () => {
  process.env.SUPABASE_URL = "https://demo.supabase.co/";
  process.env.SUPABASE_SECRET_KEY = "sb_secret_test";
  const db = await import(`../server/db.ts?t=${Date.now()}`) as typeof import("../server/db.ts");
  const calls: { url: string; init: RequestInit }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (String(url).includes("missing")) return new Response(JSON.stringify({ code: "PGRST205", message: "no table" }), { status: 404 });
    return new Response("[]", { status: 200 });
  }) as typeof fetch;
  try {
    assert.ok(db.dbEnabled());
    await db.rest("GET", "pensioners?select=*");
    assert.equal(calls[0]!.url, "https://demo.supabase.co/rest/v1/pensioners?select=*");
    const h = calls[0]!.init.headers as Record<string, string>;
    assert.equal(h.apikey, "sb_secret_test");
    assert.equal(h.authorization, undefined);
    await assert.rejects(db.rest("GET", "missing"), /schema\.sql/);
    db.dbConfig.key = "eyJlegacy";
    await db.rest("GET", "agents");
    assert.equal((calls.at(-1)!.init.headers as Record<string, string>).authorization, "Bearer eyJlegacy");
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SECRET_KEY;
  }
});

test("seed ignores the live registry, which Supabase rows replace in place", () => {
  const saved = PENSIONERS.splice(0, PENSIONERS.length);
  try {
    PENSIONERS.push(...[...saved].reverse()); // e.g. rows sorted by name
    const s = buildSeed(NOW);
    assert.equal(s.pensioners[0]!.name, "Tendai Moyo");
    assert.equal(s.verifications.length, 6);
  } finally { PENSIONERS.splice(0, PENSIONERS.length, ...saved); }
});
