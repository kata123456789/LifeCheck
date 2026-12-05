# LifeCheck: Progress & Feature Log

This file tracks workflow rules, features completed, decisions made, and work in progress.

---

## Workflow Rules

1. **Confirm before building:** Before starting any feature, confirm in plain, human-readable language *what* is being built and *how* it will be built.
2. **Preserve existing UI:** Do not change existing UI without checking what is already there and getting confirmation first.
3. **Follow existing UI patterns:** Match the existing spacing, colors, typography, widths, strokes, lengths, and layout conventions.
4. **No emojis or sparkling AI icons:** Do not use emojis or sparkling/magic AI icons in UI, copy, or documentation.
5. **Log progress here:** Record discussed, in-progress, and completed features in `PROUD.md`.
6. **No git push:** Do not push to git; only the repository owner pushes.

---

## Baseline (Completed)

- **Self-service proof-of-life flow** (`public/ts/app.ts`, `public/ts/liveness.ts`, `public/ts/facesignals.ts`)
  - Record lookup by National ID or pension number, status display (up to date, due, overdue in 60-day grace period, payments suspended).
  - Explicit consent before camera activation.
  - On-device liveness challenges (blink, turn left, turn right, smile) using MediaPipe / face-api.js, with spoken prompts in English, Shona, and Ndebele.
  - On-device face matching, QR verification badge, and validated SMS confirmation.
- **Agent-assisted flow** (`public/ts/app.ts`, `server.ts`, `server/logic.ts`)
  - Agent login and pensioner search.
  - ID card extraction via CAIMEx vision (`POST /api/id-check`) with deterministic field comparison (`compareIdToRecord`) and masked ID responses.
  - Automatic attachment of agent ID, device GPS (with branch fallback), and timestamp.
  - Hybrid fraud risk review (`POST /api/risk`): CAIMEx reviews derived signals only, bounded by a deterministic rule floor (`rulesRisk`, `mergeRisk`), routing medium/high risk to a human review queue without pausing payments.
- **USSD channel (`*384*55#`)** (`server/ussd.ts`, `POST /api/ussd`)
  - Stateless USSD menu for basic phones plus an in-app feature-phone simulator.
  - Status check, home-visit and nearest-office booking, agent check, CAIMEx-answered SMS questions, and CAIMEx-triaged problem reports with urgency decided in code.
- **Shared registry & office finder** (`shared/registry.ts`, `shared/places.ts`)
  - Shared pensioner/agent registry and Zimbabwe office/branch directory with distance sorting and query matching.
- **Multilingual helper & SMS writer** (`server/prompts.ts`, `server/logic.ts`, `server/caimex.ts`)
  - "LifeCheck Helper" (`POST /api/assist`) in English, Shona, and Ndebele with scam warnings, prompt-injection safeguards, and FAQ fallback.
  - Validated SMS generation (`POST /api/sms`) with repair round-trips, model fallback chains, and English template fallback.
- **UI & i18n** (`public/index.html`, `public/css/styles.css`, `public/ts/i18n.ts`)
  - Life Care visual design, mobile menu sheet, reduced-motion support, and high-contrast accessible typography.
- **Verification** (`npm run check`)
  - Strict TypeScript typechecking (`tsconfig.json`, `tsconfig.client.json`) and 59 passing unit/integration tests across `test/*.test.ts`.

---

## In Progress / Planned

*(None currently — ready for the next feature.)*

---

## Completed Features

### Voice Proof-of-Life Check (Under Basic Phone / USSD `*384*55#`)
- **USSD option 6 (`server/ussd.ts`):** Added `6 Voice life check` (English), `6 Humbowo hwezwi` (Shona), and `6 Ubufakazi bezwi` (Ndebele) within the 160-character screen limit, returning `voiceCall` metadata to launch the live call.
- **Hands-free live call & on-device voice biometrics (`public/ts/voice.ts`, `public/ts/store.ts`):**
  - `openMicStream` + `listenWithVad` provide a continuous, hands-free conversation loop: the user clicks **Answer call** once, CAIMEx speaks (selecting the most natural neural/online browser voice available), and Web Audio RMS Voice Activity Detection automatically detects speech start (for exact response latency) and stops on ~1.4s of silence.
  - `extractSpeakerEmbedding` runs `Xenova/wavlm-base-plus-sv` (`AutoProcessor` + `AutoModelForXVector`) in the browser to compute 512-d speaker x-vectors (with no weak fallback), while browser `SpeechRecognition` transcribes the caller's speech in real time.
- **Agent-assisted voice enrolment & Supabase persistence (`supabase/migrations/001_voice_templates.sql`, `server/db.ts`, `server/dbops.ts`, `public/ts/app.ts`):**
  - Agents record a guided 9-second speech sample for a pensioner in `#/agent`, play it back, run a 4-second verification test to confirm recognition (`>= 62%`), and save the 512-d embedding to Supabase (`voice_templates`, with `localStorage` fallback).
  - `#/ussd` shows a read-only voiceprint status pill and directs unenrolled callers to an agent.
  - Added `supabase/migrations/001_voice_templates.sql` (without modifying `supabase/schema.sql`) to create `voice_templates` and allow `'voice'` in `verifications.channel`.
- **CAIMEx conversation & strict deterministic scoring (`server/prompts.ts`, `server/logic.ts`, `server.ts`):**
  - `POST /api/voice-check` selects randomized everyday topics (`VOICE_TOPICS`), conducts an adaptive conversation in EN/SN/ND where CAIMEx decides `done` once sufficient speech (`wordCount` / `spokenMs`, up to 5 turns) is collected, and generates comprehensive explanations when answers are generic or off-topic.
  - `POST /api/voice-score` (`evaluateVoiceCheck`) enforces strict thresholds across voice similarity (45%, `>= 0.62`), response timing (25%, flagging delays `> 8000ms` to deter external TTS/voice cloning), and conversational relevance (30%).
  - Outcomes are both spoken aloud on the live call and delivered via SMS (confirmation on pass; non-punitive guidance to **Face life check** or **Agent-assisted check** on fail), with demo details visible on screen.
- **Live-call UX polish (`public/ts/voice.ts`, `public/ts/app.ts`):**
  - 300ms echo-guard pause after AI speech, soft listening chime when the mic opens, and 1 gentle retry on silence before counting a missed turn.
- **Verification:** `npm run check` passes (`tsc` strict typecheck + 65 tests including `test/voice.test.ts`).
