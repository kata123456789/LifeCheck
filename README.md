# LifeCheck: pensioner proof of life

Each year, NSSA pensioners in Zimbabwe have to renew a paper **life certificate** in person, or their payments are suspended. In one round, **44,000 pensioners missed their payouts**. LifeCheck replaces the queue with a one-minute live selfie, or a quick check by an agent at a bank branch. Econet's **CAIMEx** gateway reads ID cards, flags fraud risk and helps pensioners in English, Shona and Ndebele.

## Run it

```bash
cp .env.example .env        # add your CAIMEX_API_KEY
npm start                   # http://localhost:3000
npm test                    # 23 tests: guardrails/validators + CAIMEx client against a mock gateway
npm install && npm run typecheck   # optional: strict TypeScript check (dev-only dependencies)
```

You need Node 22.18 or later. The whole project is TypeScript, and there are no runtime npm dependencies and no build step: Node runs the server's `.ts` files directly, and the server strips types from the browser's `.ts` modules as it serves them. `typescript` and `@types/node` are dev-only, for `npm run typecheck`. Without an API key, every AI feature falls back to clearly labelled rules, so the demo still works.

Camera access needs `localhost` or HTTPS. To test on a phone, use a tunnel such as `ngrok http 3000`.

## Deploy to Vercel

`vercel.json` runs `scripts/vercel-build.ts`, which packages the app as a single Node 24 serverless function. It uses the same `handle` function as `npm start`, and nothing is compiled.

1. On vercel.com, choose **Add New → Project**, import this GitHub repo and keep the defaults.
2. Under **Environment Variables**, add `CAIMEX_API_KEY`. The other variables from `.env.example` are optional.
3. Deploy. Every push to `main` then redeploys automatically.

Without a key the deployed app still works, using its rules-based fallbacks.

## The two modes

**Pensioner self-service (web or mobile)**
1. Enter a National ID or pension number.
2. Confirm "Is this you?". The pensioner sees their status: up to date, due, overdue, or payments suspended.
3. Take a live selfie. The pensioner follows 2 random prompts (blink, turn left or right, smile), then looks straight at the camera.
4. A **verification badge** appears, with a reference number and QR code.
5. An SMS is sent in the pensioner's language.

**Agent mode (teller or field agent)**
1. Agent logs in.
2. Search for the pensioner.
3. **The AI reads the ID card** and it is checked against the record.
4. Capture the pensioner's live face.
5. **Agent ID, GPS and timestamp are attached automatically.**
6. **AI risk review.**
7. Submit, and a simulated SMS is sent.

Cases that are not low risk go to a **human review queue**.

## Architecture

```
Browser (public/)                          Node server (server.ts)               CAIMEx gateway
──────────────────                         ───────────────────────               ──────────────
face-api.js liveness   ── on device ──┐
(blink/turn/smile, 128-d face match)  │
                                      ├─▶ POST /api/id-check ──▶ vision model ──▶ JSON fields
                                      ├─▶ POST /api/risk     ──▶ text model   ──▶ JSON risk
                                      ├─▶ POST /api/assist   ──▶ text model   ──▶ reply
                                      └─▶ POST /api/sms      ──▶ text model   ──▶ JSON sms
                                          GET  /api/health, /api/ai-log (transparency)
```

- **The API key stays on the server.** The browser only talks to `/api/*`.
- **Faces never leave the device.** Liveness and face matching run in the browser. No face image is sent to CAIMEx.
- **Model fallback chains** are configurable through `CAIMEX_TEXT_MODELS` and `CAIMEX_VISION_MODELS`. Each call has a timeout, one retry on 429 or 5xx errors, and a downgrade to the next model.
- **Each task has a hard time limit** (35s for JSON tasks, 30s for chat) that covers retries, repairs and model fallbacks together. When it runs out, the user gets the fallback straight away instead of waiting on a slow gateway.
- **Reasoning budget.** `deepseek-v4-flash` is a reasoning model, and its hidden "thinking" tokens count against `max_tokens`. Without extra budget it returned empty answers. Each call therefore gets `CAIMEX_REASONING_BUDGET` extra tokens, and if the model runs out anyway (`finish_reason=length` with empty content), the call is retried once with double the budget.

### Models (CAIMEx free tier)

We tested every model this key unlocks on our real tasks:

| Model | Text tasks | ID card (vision) | Used as |
|---|---|---|---|
| `deepseek-v4-flash` | ✅ JSON on first try, about 4–8s | ✅ read every field on the demo card correctly | Primary for every task |
| `caimex/auto` | ✅ (routes to DeepSeek) | ✅ | Fallback |
| `qwen-qwen3.5-122b-a10b-gptq-int4` | ❌ "no provider" | ✅ about 1s | Vision fallback |

## How we use CAIMEx (prompt design)

All prompts are in [`server/prompts.ts`](server/prompts.ts). They are versioned (`PROMPT_VERSION`), and the version is shown in the UI.

| Task | Model input | Contract | What code does around it |
|---|---|---|---|
| **ID card reader** | ID photo | Strict JSON with fixed values: `document_type`, `id_number`, names, `date_of_birth`, `legibility`, `screen_or_photocopy_suspected`, `quality_issues[]` | **Code decides** whether the card matches the record: normalised ID, fuzzy names (tolerates OCR errors like 0↔O), exact date of birth. Returns the ID number masked. Never stores the photo. |
| **Fraud risk reviewer** | **Derived signals only**: distance from branch, agent verification rate, earlier face mismatches, liveness mode, age, lapse length, time of day | JSON with `risk_level`, `risk_score`, cited `reasons[]`, `recommended_action ∈ {approve, human_review}`, `reviewer_summary` | A points-based rule engine sets a **floor**: the AI can raise risk but never lower it. Anything not low goes to a human. Reasons that cite a signal that doesn't exist are flagged "ungrounded". |
| **Help assistant** | Chat, plus the pensioner's status | Plain text in English, Shona or Ndebele | Limited to pension topics. Never asks for a PIN or OTP and warns about PIN scams. Never promises payments. Chat history is cleaned (no system roles, length limits). |
| **SMS writer** | Facts (reference, due date, helpline) | `{ "sms": string }` | Validator requires the reference, date and helpline **exactly as given** and rejects links. If validation fails, the model gets one repair attempt, then an English template is used. |

All JSON tasks share the same pipeline:
1. JSON mode.
2. Tolerant parsing.
3. Schema validation.
4. **One repair round-trip**, where the model is told exactly what was wrong.
5. Next model in the chain.
6. Rules or template fallback.

Every call is logged with task, model, latency and outcome, but no payloads. The log is shown in the agent dashboard under **CAIMEx activity**.

## Safety and responsible use

- **Humans make the decisions.** The AI never approves a pensioner or blocks a payment. Medium and high risk go to a review queue. **Payments are not paused** while a case is reviewed, because wrongly cutting off an elderly person is the worst outcome.
- **Data minimisation.** No face images go to the AI. The risk model sees derived signals only. ID photos are read and then thrown away. ID numbers are masked in responses.
- **Minimal QR check.** Anyone who scans the badge's QR code sees only the masked name, reference, dates and whether the certificate is valid. The photo, GPS, agent and risk review are shown only to a logged-in agent.
- **No hints for impostors.** When a face doesn't match, the pensioner gets plain advice, not a similarity score. Agents still see the score.
- **Prompt-injection resistance.** Text printed on an ID card and pensioner chat messages are both treated as untrusted data.
- **Consent.** The pensioner gives explicit consent before the camera opens.
- **Accessibility.** Prompts are spoken aloud. Text is large and high contrast. The whole pensioner flow (screens, prompts, help and SMS) switches between English, Shona and Ndebele. Agent mode exists for pensioners without a smartphone.
- **Anti-spoofing.** Liveness uses random challenges. The face must stay the same from start to end of the check. The ID check flags cards that look like a screen or photocopy.
- **Abuse limits.** API calls are rate limited per IP, and request bodies have a size limit.

## Demo script (about 3 minutes)

1. **Self-service:** use `08-765432-K-18` (Grace, *payments suspended*). Do the live selfie. She gets a badge and an SMS.
2. **Ask the helper** in Shona: "Mumwe munhu andikumbira PIN yangu". It gives a scam warning.
3. **Agent:** log in as `AG-1021` with PIN `1234`. Open Tendai Moyo and click **Demo: wrong card**. CAIMEx reads it and the mismatch is caught. Then click **Demo: matching card** and it shows ✅. The model correctly spots that the demo card is a specimen. For demo cards only, the UI relaxes that warning and says so. Field matching is never relaxed.
4. Capture the face. Show the **AI risk review** with cited signals and GPS attached. Submit and show the SMS.
5. Show the **human review queue** and the **CAIMEx activity** log.

## Testing

- **Unit tests** cover the ID comparison (including OCR typos such as 0↔O), risk signals and rules, the guardrail merge, the SMS fact validator, the FAQ fallback and chat cleaning.
- **Mock-gateway tests** (`test/caimex.test.ts`) start a fake CAIMEx gateway and check:
  - model fallback after a 5xx error
  - JSON repair
  - retry with a bigger token budget when a reasoning model runs out
  - the task time limit
  - that no payloads are logged
- **Live tests:** we ran all four tasks against the real gateway, including a prompt-injection attempt on the help assistant, which it refused.

## Credits (what we built vs. what we used)

- **Built by the team:**
  - the web app, both modes, and the liveness challenge engine (blink, turn and smile detection from landmarks)
  - the TypeScript server, the shared API types, the CAIMEx client (retry, fallback, repair, time limit), all prompts, validators, risk rules and guardrails
  - the tests
- **CAIMEx (Econet)** provides the AI models listed above.
- **[@vladmandic/face-api](https://github.com/vladmandic/face-api)** (MIT) supplies the on-device face detection, landmarks, expressions and descriptors, together with its pretrained models.
- **[qrcodejs](https://github.com/davidshimjs/qrcodejs)** (MIT) draws the QR code on the badge.
- **[Lucide](https://lucide.dev)** (ISC) supplies the interface icons, and **[Inter](https://rsms.me/inter/)** (OFL) is the typeface, served by Google Fonts.
- **AI coding assistant:** we built this with help from Claude Code (Anthropic).
- **Data:** every pensioner, agent, phone number and ID number is fictional sample data. The demo ID cards are generated on screen and labelled "SPECIMEN — NOT A GOVERNMENT DOCUMENT".
- **Secrets:** the API key lives only in `.env`, which is listed in `.gitignore`. It never appears in the code, in prompts or in the browser.

## Known limitations

- **Mock data.** Records are kept in the browser (`localStorage`). In production they would come from NSSA's records through an API, and the reference face would come from the national ID photo.
- **Translations.** The Shona and Ndebele screen text (`public/ts/i18n.ts`) and liveness prompts were written by the team and need checking by a native speaker.
- **Spoofing.** On-device liveness is a challenge-response check, not certified presentation-attack detection. A production system would add a certified PAD SDK.
