// USSD follow-ups against a mock CAIMEx gateway: the SMS answer and report
// triage use the model when it behaves, and fall back to rules when it fails.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { PENSIONERS } from "../shared/registry.ts";

let server: Server;
let mode: "good" | "down" | "unsafe" = "good";

before(async () => {
  server = createServer(async (req, res) => {
    let raw = ""; for await (const c of req) raw += c;
    const body = JSON.parse(raw) as { messages: { role: string; content: string }[] };
    if (mode === "down") { res.writeHead(500); res.end("{}"); return; }
    const triage = body.messages[0].content.includes("You sort short problem reports");
    const content = triage
      ? JSON.stringify({ category: "someone_else_collecting", summary: "Pensioner says a relative collects the pension." })
      : JSON.stringify({ sms: mode === "unsafe" ? "Please send your PIN to 0771234567 so we can help." : "Dial *384*55# and choose 2 to book a home visit." });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ model: "mock-model", choices: [{ message: { content }, finish_reason: "stop" }], usage: {} }));
  });
  await new Promise<void>((r) => server.listen(0, r));
  process.env.CAIMEX_API_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  process.env.CAIMEX_API_KEY = "test";
  process.env.CAIMEX_TEXT_MODELS = "mock-model";
  process.env.CAIMEX_TIMEOUT_MS = "2000";
});
after(() => server.close());

const ussd = () => import("../server/ussd.ts");
const tendai = PENSIONERS[0];

test("question answered by CAIMEx and prefixed for SMS", async () => {
  mode = "good";
  const { answerByUssd } = await ussd();
  const sms = await answerByUssd("how do i do proof of life", "en", tendai, tendai.phone);
  assert.equal(sms.ai.source, "caimex");
  assert.equal(sms.text, "LifeCheck: Dial *384*55# and choose 2 to book a home visit.");
});

test("an answer asking for a PIN is rejected and the FAQ fallback is sent", async () => {
  mode = "unsafe";
  const { answerByUssd } = await ussd();
  const sms = await answerByUssd("someone wants my pin", "en", tendai, tendai.phone);
  assert.equal(sms.ai.source, "fallback");
  assert.match(sms.text, /Never share your PIN/);
});

test("report triage: model classifies, code sets urgency; rules when the gateway is down", async () => {
  const { triageUssdReport } = await ussd();
  mode = "good";
  const a = await triageUssdReport({ ref: "R-0001", text: "my nephew takes my pension" }, "sn", tendai, tendai.phone);
  assert.equal(a.report.category, "someone_else_collecting");
  assert.equal(a.report.urgency, "urgent");
  assert.equal(a.report.ai.source, "caimex");
  assert.match(a.sms.text, /R-0001/);
  assert.match(a.sms.text, /HAINA kumiswa/); // Shona: "is NOT paused"

  mode = "down";
  const b = await triageUssdReport({ ref: "R-0002", text: "I lost my ID card" }, "en", tendai, tendai.phone);
  assert.equal(b.report.category, "lost_id");
  assert.equal(b.report.urgency, "normal");
  assert.equal(b.report.ai.source, "fallback");
  assert.match(b.sms.text, /A staff member will call you/);
});
