// Integration tests for the CAIMEx client against a local mock gateway:
// fallback chain, JSON repair, reasoning-budget retry and the task deadline.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";

let server, calls = [];
// Behaviour per model id
const behaviour = {
  "broken-model": () => ({ status: 500, body: { error: { message: "boom" } } }),
  "good-model": () => ok('{"risk_level":"low"}'),
  "sloppy-model": (n) => ok(n === 1 ? "Sure! {risk_level: low}" : '```json\n{"risk_level":"low"}\n```'),
  "thinker-model": (n, body) => (body.max_tokens < 2000 ? ok("", "length") : ok('{"risk_level":"low"}')),
  "slow-model": () => new Promise((r) => setTimeout(() => r(ok('{"risk_level":"low"}')), 3000)),
};
function ok(content, finish = "stop") {
  return { status: 200, body: { model: "x", choices: [{ message: { content }, finish_reason: finish }], usage: {} } };
}

let caimex;
before(async () => {
  server = createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    const body = JSON.parse(raw);
    calls.push(body.model);
    const n = calls.filter((m) => m === body.model).length;
    const r = await behaviour[body.model](n, body);
    res.writeHead(r.status, { "content-type": "application/json" });
    res.end(JSON.stringify({ ...r.body, model: body.model }));
  });
  await new Promise((r) => server.listen(0, r));
  process.env.CAIMEX_API_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  process.env.CAIMEX_API_KEY = "test";
  process.env.CAIMEX_TIMEOUT_MS = "2000";
  process.env.CAIMEX_REASONING_BUDGET = "1000";
  caimex = await import("../server/caimex.js?mock"); // fresh module with mock config
});
after(() => server.close());

const validate = (o) => (["low", "medium", "high"].includes(o.risk_level) ? [] : ["risk_level invalid"]);
const run = (models, extra = {}) => caimex.chatJson({ task: "t", models, messages: [{ role: "user", content: "x" }], validate, maxTokens: 100, ...extra });

test("falls back to the next model when one fails", async () => {
  calls = [];
  const r = await run(["broken-model", "good-model"]);
  assert.equal(r.data.risk_level, "low");
  assert.equal(r.model, "good-model");
  assert.deepEqual(calls, ["broken-model", "broken-model", "good-model"]); // 1 retry on 5xx, then fallback
});

test("repairs malformed JSON with one extra round-trip", async () => {
  calls = [];
  const r = await run(["sloppy-model"]);
  assert.equal(r.data.risk_level, "low");
  assert.equal(calls.length, 2);
});

test("retries with a bigger token budget when a reasoning model runs out", async () => {
  calls = [];
  const r = await run(["thinker-model"]);
  assert.equal(r.data.risk_level, "low");
  assert.equal(calls.length, 2);
});

test("task deadline caps total time across retries and fallbacks", async () => {
  const t = Date.now();
  await assert.rejects(run(["slow-model", "slow-model"], { deadlineMs: 2500 }));
  assert.ok(Date.now() - t < 3500, `took ${Date.now() - t}ms`);
});

test("audit log records outcomes without message payloads", () => {
  const log = caimex.getAuditLog();
  assert.ok(log.length > 0);
  assert.ok(log.every((e) => !("messages" in e) && !("content" in e)));
});
