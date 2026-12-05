import test from "node:test";
import assert from "node:assert/strict";
import { handleUssd } from "../server/ussd.ts";
import {
  VOICE_MAX_TURNS,
  evaluateVoiceCheck,
  validateVoiceStart,
  validateVoiceTurn,
  voiceTurnFallback,
} from "../server/logic.ts";
import { VOICE_TOPICS, pickVoiceTopic } from "../server/prompts.ts";
import { decodeAudioDataUrl } from "../server/hf.ts";
import { PENSIONERS } from "../shared/registry.ts";

const REGISTERED = PENSIONERS[0];

test("USSD option 6 blocks call when no voiceprint is enrolled and starts call when enrolled", () => {
  for (const [key, lang] of [["1", "en"], ["2", "sn"], ["3", "nd"]] as const) {
    const blocked = handleUssd({
      sessionId: `voice-none-${lang}`,
      phoneNumber: REGISTERED.phone,
      text: `${key}*6`,
      voiceEnrolled: [],
    });
    assert.ok(blocked.reply.startsWith("END "), `expected END when unenrolled for ${lang}`);
    assert.equal(blocked.voiceCall, undefined);
    assert.ok(blocked.reply.length - 4 <= 160, `screen too long for ${lang}`);

    const res = handleUssd({
      sessionId: `voice-${lang}`,
      phoneNumber: REGISTERED.phone,
      text: `${key}*6`,
      voiceEnrolled: [REGISTERED.id],
    });
    assert.ok(res.reply.startsWith("END "), `expected END for ${lang}`);
    assert.ok(res.voiceCall, `expected voiceCall for ${lang}`);
    assert.equal(res.voiceCall.lang, lang);
    assert.equal(res.voiceCall.pensionerId, REGISTERED.id);
  }
});

test("validateVoiceStart and validateVoiceTurn enforce schema", () => {
  assert.deepEqual(validateVoiceStart({ question: "How are you today?" }), []);
  assert.ok(validateVoiceStart({ question: "" }).length > 0);

  assert.deepEqual(
    validateVoiceTurn({
      relevance: "relevant",
      relevance_score: 90,
      reason: "Answered clearly.",
      done: true,
      question: "Where are you calling from?",
    }),
    [],
  );
  assert.ok(
    validateVoiceTurn({
      relevance: "unknown",
      relevance_score: 120,
      reason: "",
      question: "",
    }).length >= 4,
  );
});

test("evaluateVoiceCheck passes only when voice, timing, and relevance all meet strict thresholds", () => {
  const pass = evaluateVoiceCheck({
    enrolled: true,
    voiceSimilarity: 0.86,
    turns: [
      { question: "How is your morning?", answer: "Very good thank you", responseLatencyMs: 1800, relevance: "relevant", relevanceScore: 95, reason: "Natural reply" },
      { question: "Which town are you in?", answer: "I am in Harare", responseLatencyMs: 2100, relevance: "relevant", relevanceScore: 92, reason: "Named district" },
    ],
  });
  assert.equal(pass.passed, true);
  assert.ok(pass.totalScore >= 75);
  assert.deepEqual(pass.fallbackOptions, []);

  // Not enrolled
  const notEnrolled = evaluateVoiceCheck({
    enrolled: false,
    voiceSimilarity: null,
    turns: [
      { question: "Q1", answer: "Fine", responseLatencyMs: 1200, relevance: "relevant", relevanceScore: 90, reason: "ok" },
      { question: "Q2", answer: "Harare", responseLatencyMs: 1200, relevance: "relevant", relevanceScore: 90, reason: "ok" },
    ],
  });
  assert.equal(notEnrolled.passed, false);
  assert.ok(notEnrolled.flags.includes("no_enrolled_voice"));
  assert.deepEqual(notEnrolled.fallbackOptions, ["face_check", "agent_check"]);

  // Owner with natural short-turn variation (0.65) passes
  const ownerShort = evaluateVoiceCheck({
    enrolled: true,
    voiceSimilarity: 0.65,
    turns: [
      { question: "Q1", answer: "I am doing well", responseLatencyMs: 1500, relevance: "relevant", relevanceScore: 90, reason: "ok" },
      { question: "Q2", answer: "Harare", responseLatencyMs: 1600, relevance: "relevant", relevanceScore: 90, reason: "ok" },
    ],
  });
  assert.equal(ownerShort.passed, true);

  // Voice mismatch (0.45)
  const mismatch = evaluateVoiceCheck({
    enrolled: true,
    voiceSimilarity: 0.45,
    turns: [
      { question: "Q1", answer: "Fine", responseLatencyMs: 1200, relevance: "relevant", relevanceScore: 90, reason: "ok" },
      { question: "Q2", answer: "Harare", responseLatencyMs: 1200, relevance: "relevant", relevanceScore: 90, reason: "ok" },
    ],
  });
  assert.equal(mismatch.passed, false);
  assert.ok(mismatch.flags.includes("voice_mismatch"));

  // Suspiciously slow response (e.g. external TTS / voice cloning)
  const slow = evaluateVoiceCheck({
    enrolled: true,
    voiceSimilarity: 0.9,
    turns: [
      { question: "Q1", answer: "Fine", responseLatencyMs: 9500, relevance: "relevant", relevanceScore: 90, reason: "ok" },
      { question: "Q2", answer: "Harare", responseLatencyMs: 2000, relevance: "relevant", relevanceScore: 90, reason: "ok" },
    ],
  });
  assert.equal(slow.passed, false);
  assert.ok(slow.flags.includes("slow_response"));

  // Absurd / pre-recorded answer includes detailed relevance review in summary
  const absurd = evaluateVoiceCheck({
    enrolled: true,
    voiceSimilarity: 0.9,
    turns: [
      { question: "Q1", answer: "Buy cheap shoes now", responseLatencyMs: 1200, relevance: "absurd", relevanceScore: 10, reason: "Answer was an unrelated advertisement." },
      { question: "Q2", answer: "Harare", responseLatencyMs: 1200, relevance: "relevant", relevanceScore: 90, reason: "ok" },
    ],
  });
  assert.equal(absurd.passed, false);
  assert.ok(absurd.flags.includes("absurd_answer"));
  assert.ok(absurd.summary.includes("Answer was an unrelated advertisement."));
});

test("voiceTurnFallback adapts call length to collected speech and respects max turns", () => {
  const empty = voiceTurnFallback("en", "Tendai", " ", 0, 0, 0);
  assert.equal(empty.evaluation.relevance, "absurd");
  assert.equal(empty.done, false);

  const brief = voiceTurnFallback("en", "Tendai", "Good", 1, 3, 1800);
  assert.equal(brief.done, false);

  const enough = voiceTurnFallback("en", "Tendai", "I had sadza and vegetables with my grandchildren", 1, 14, 6500);
  assert.equal(enough.evaluation.relevance, "relevant");
  assert.equal(enough.done, true);

  const capped = voiceTurnFallback("en", "Tendai", "Yes", VOICE_MAX_TURNS - 1, 5, 2000);
  assert.equal(capped.done, true);
});

test("pickVoiceTopic selects from diverse everyday topics", () => {
  const t = pickVoiceTopic();
  assert.ok((VOICE_TOPICS as readonly string[]).includes(t));
});

test("decodeAudioDataUrl handles mime parameters like codecs=opus", () => {
  const b64 = Buffer.from("hello").toString("base64");
  const parsed = decodeAudioDataUrl(`data:audio/webm;codecs=opus;base64,${b64}`);
  assert.equal(parsed.contentType, "audio/webm");
  assert.equal(parsed.bytes.toString(), "hello");
});
