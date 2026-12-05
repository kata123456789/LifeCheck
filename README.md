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

### Shared storage with Supabase (optional)

Without Supabase, demo data lives in the browser's `localStorage`. With it, every device (a pensioner's phone, an agent's laptop, the USSD simulator) shares one database, so a check done on one device shows up in the agent review queue on another.

1. Create a free project at [supabase.com](https://supabase.com).
2. In **SQL Editor**, paste and run [`supabase/schema.sql`](supabase/schema.sql) (8 tables, row-level security on).
3. In **Project Settings → API Keys**, copy the project URL and a **secret** key into `.env` as `SUPABASE_URL` and `SUPABASE_SECRET_KEY` (and into Vercel's environment variables when deploying).
4. Run `npm run db:seed` to load the demo data, then `npm start`. The footer shows **Data: Supabase**.

Only the server talks to Supabase, through its REST API with plain `fetch` (still no runtime dependencies). The browser loads data from `GET /api/state` and sends each change to `POST /api/db`, which validates it first (`server/dbops.ts`). The key never reaches the browser, and agent PINs are checked on the server (`POST /api/agent-login`). **Reset demo** reloads the seed for everyone.

The demo seed (`server/seed.ts`, dates relative to the day you seed) adds 7 pensioners and 2 agents to the 5 core pensioners, plus a history: auto-approved, agent-approved and rejected checks, two cases waiting in the review queue (one medium risk with earlier face mismatches, one high risk captured 42 km from the branch by an agent doing 14 checks an hour), and USSD bookings, scam reports and SMS. The core 5 pensioners get no seeded checks, so the demo script below works the same.

Camera access needs `localhost` or HTTPS. To test on a phone, use a tunnel such as `ngrok http 3000`.

## Deploy to Vercel

`vercel.json` runs `scripts/vercel-build.ts`, which packages the app as a single Node 24 serverless function. It uses the same `handle` function as `npm start`, and nothing is compiled.

1. On vercel.com, choose **Add New → Project**, import this GitHub repo and keep the defaults.
2. Under **Environment Variables**, add `CAIMEX_API_KEY`, and `SUPABASE_URL` + `SUPABASE_SECRET_KEY` for shared storage. The other variables from `.env.example` are optional.
3. Deploy. Every push to `main` then redeploys automatically.

Without a key the deployed app still works, using its rules-based fallbacks.

## The two modes, plus a basic-phone channel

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

**Find an office (`#/places`, "Offices" in the top bar)**
- Lists the 17 NSSA offices we could confirm (head office, regional and sub offices) with street addresses where a source gave one, plus the demo partner bank branches. Filter by type, or search by town or province.
- **Show the nearest to me** sorts by distance using the phone's location. The location stays in the browser and is never sent to the server.
- "Other ways to renew": the pay-day service points NSSA ran at POSB, NBS and ZimPost branches in 2025, home visits for bedridden pensioners, and the diaspora email route.
- The list lives in [`shared/places.ts`](shared/places.ts). The page, the help assistant's prompt and the offline FAQ all read from it, so they always agree. Sources: NSSA's contacts page and 2025 life-certificate notices, plus a public business directory (about 2019) for some street addresses, checked 5 December 2026. Offices with no confirmed street address say so instead of guessing.

**Basic phone: USSD `*384*55#` (`#/ussd`, "USSD" in the top bar)**

For pensioners with a phone that has no camera and no internet. USSD **guides**; it never completes a proof of life, because that needs a face check.
- **1 My status:** up to date, due, overdue or paused, with the date. If action is needed, it offers to book a visit.
- **2 Book a visit:** an agent visits the pensioner's home, or they pick one of the 3 nearest offices to their district. They get a reference by SMS, and are told that a real agent will quote it and never asks for a PIN.
- **3 Is this agent real?:** type the ID from the person at the door (for example `1021`). The menu confirms the agent's name and branch, or warns that it is a scam.
- **4 Ask a question:** CAIMEx answers by SMS in the pensioner's language.
- **5 Report a problem:** CAIMEx sorts the report into a category, and code decides the urgency. Fraud and scam reports are urgent. The SMS says the pension is **not paused**. Agents see bookings and reports on their dashboard.
- Unknown phone number (for example a relative's phone): the menu asks for the ID or pension number first.
- The in-app simulator is a feature phone with a keypad and an SMS inbox. The server speaks the standard USSD gateway format: `text` holds every key pressed so far (`1*2*1`), and replies start with `CON` (wait for input) or `END`. A real gateway (such as Africa's Talking, or Econet's own) could therefore call `POST /api/ussd` with only a form-encoding adapter. Menus are fixed text in 3 languages, with at most 160 characters per screen (enforced by a test). The AI never writes menu text.

## Architecture

```
Browser (public/)                          Node server (server.ts)               CAIMEx gateway
──────────────────                         ───────────────────────               ──────────────
MediaPipe + face-api  ── on device ──┐
(blink/turn/smile, 128-d face match)  │
                                      ├─▶ POST /api/id-check ──▶ vision model ──▶ JSON fields
                                      ├─▶ POST /api/risk     ──▶ text model   ──▶ JSON risk
                                      ├─▶ POST /api/assist   ──▶ text model   ──▶ reply
                                      ├─▶ POST /api/sms      ──▶ text model   ──▶ JSON sms
USSD simulator (basic phone) ─────────┴─▶ POST /api/ussd     ──▶ menu in code; text model ──▶ SMS answer, report triage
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
| **Help assistant** | Chat, plus the pensioner's status and home district, plus the office list from `shared/places.ts` | Plain text in English, Shona or Ndebele | Limited to pension topics. Never asks for a PIN or OTP and warns about PIN scams. Never promises payments. May only name offices on the list, and must say when a street address is unconfirmed. Chat history is cleaned (no system roles, length limits). The offline FAQ answers "where is the office in Gweru?" (also with Shona/Ndebele locatives like *kuGweru*, *eGwanda*) from the same list, and the PIN-scam warning always takes priority. |
| **USSD answer** | A question typed on a keypad, plus the pensioner's status and district | `{ "sms": string }`, at most 280 characters | Same rules as the help assistant, plus the limits of a basic phone (no buttons or links; point to `*384*55#`). Validator rejects links, over-long text and any answer that asks for a PIN, OTP or card number. Fallback: the FAQ, rewritten for SMS. |
| **Report triage** | A problem report typed on a keypad, fenced as untrusted data | `{ "category": one of 6, "summary": string }` | **Code sets the urgency** from the category: someone else collecting, a PIN request or a suspicious agent are urgent. The model only classifies. Fallback: keyword rules (English, Shona, Ndebele cues). |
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
- **Database access.** Only the server holds the Supabase secret key. Every table has row-level security on with no public policies, so the public key can read nothing. Writes from the browser are validated (shape, size, reference format) before they are stored. Face matching stores descriptors (numbers), not face images; the capture photo is kept with the verification record only so a reviewer can see it.

## Demo script (about 3 minutes)

1. **Self-service:** use `08-765432-K-18` (Grace, *payments suspended*). Do the live selfie. She gets a badge and an SMS.
2. **Ask the helper** in Shona: "Mumwe munhu andikumbira PIN yangu". It gives a scam warning.
3. **Agent:** log in as `AG-1021` with PIN `1234`. Open Tendai Moyo and click **Demo: wrong card**. CAIMEx reads it and the mismatch is caught. Then click **Demo: matching card** and it shows ✅. The model correctly spots that the demo card is a specimen. For demo cards only, the UI relaxes that warning and says so. Field matching is never relaxed.
4. Capture the face. Show the **AI risk review** with cited signals and GPS attached. Submit and show the SMS.
5. Show the **human review queue** and the **CAIMEx activity** log.
6. **Basic phone:** open **USSD**, call as Grace, and dial `*384*55#`. Press `2` (Shona), then `1` for status (*payments paused*). Then `0`, `4`, and type *"mari yangu yakamiswa ndoita sei"*. The screen ends at once, and a Shona SMS answer from CAIMEx arrives in the inbox. Dial again: `1`, `3`, `5555` shows a fake-agent warning. Back on the agent dashboard, the booking and report appear under **From basic phones**.

## Testing

- **Unit tests** cover the ID comparison (including OCR typos such as 0↔O), risk signals and rules, the guardrail merge, the SMS fact validator, the FAQ fallback (including office lookups), the office directory (distance sorting, town matching) and chat cleaning.
- **Mock-gateway tests** (`test/caimex.test.ts`) start a fake CAIMEx gateway and check:
  - model fallback after a 5xx error
  - JSON repair
  - retry with a bigger token budget when a reasoning model runs out
  - the task time limit
  - that no payloads are logged
- **USSD tests** (`test/ussd.test.ts`) walk every menu path in all 3 languages and check that every screen starts with `CON`/`END`, fits in 160 characters, and has no unfilled placeholders. They also cover invalid input, unregistered phone numbers, agent checks and the triage rules. `test/ussd-ai.test.ts` uses a mock gateway to check that an answer asking for a PIN is rejected and the fallback is sent, and that triage falls back to rules when the gateway is down.
- **Storage tests** (`test/db.test.ts`) check the demo seed (statuses, review queue risk levels, every row passes write validation), that bad writes are rejected, and the Supabase REST client's headers and its "run schema.sql" hint, against a mocked `fetch`.
- **Live tests:** we ran all four tasks against the real gateway, including a prompt-injection attempt on the help assistant, which it refused.

## Credits (what we built vs. what we used)

- **Built by the team:**
  - the web app, both modes, and the liveness challenge engine (blink, turn and smile detection from landmarks)
  - the TypeScript server, the shared API types, the CAIMEx client (retry, fallback, repair, time limit), all prompts, validators, risk rules and guardrails
  - the tests
- **CAIMEx (Econet)** provides the AI models listed above.
- **[Supabase](https://supabase.com)** (hosted Postgres) stores the shared demo data when configured, through its REST API.
- **[MediaPipe Face Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker)** (Google, Apache-2.0) supplies the on-device 478-point face mesh and blendshapes (eye blink, smile) that drive the liveness challenges.
- **[@vladmandic/face-api](https://github.com/vladmandic/face-api)** (MIT) supplies the 128-d face descriptors for face matching (and runs the challenges if MediaPipe can't load), together with its pretrained models.
- **[qrcodejs](https://github.com/davidshimjs/qrcodejs)** (MIT) draws the QR code on the badge.
- **[Lucide](https://lucide.dev)** (ISC) supplies the interface icons, and **[Inter](https://rsms.me/inter/)** (OFL) is the typeface, served by Google Fonts.
- **Photos** from [Unsplash](https://unsplash.com) (Unsplash License), stored in `public/img/`: home hero by Christer Gundersen (Uganda); smartphone card by angga; branch card by Centre for Ageing Better; keypad phone by Fotografia Lui Vlad; community banner by Random Institute (Kenema, Sierra Leone); "How it works" by SHIMO yann (Ruhango, Rwanda).
- **Design reference:** the layout (cream page card, large teal headings, pill buttons, teal mobile menu) is inspired by a website concept for Life Care, a South Australian aged-care provider. LifeCheck uses its own name and logo.
- **AI coding assistant:** we built this with help from Claude Code (Anthropic).
- **Data:** every pensioner, agent, phone number and ID number is fictional sample data. The demo ID cards are generated on screen and labelled "SPECIMEN — NOT A GOVERNMENT DOCUMENT".
- **Secrets:** the API key lives only in `.env`, which is listed in `.gitignore`. It never appears in the code, in prompts or in the browser.

## Known limitations

- **Office list.** NSSA's website blocks automated fetches, so the office list was assembled from search results quoting it and may be incomplete. Coordinates are town centres, good enough for sorting by distance, not for navigation (the Directions button searches the address instead).
- **Mock data.** Records are kept in Supabase when configured, otherwise in the browser (`localStorage`). Agent login is a demo PIN check, not real authentication. In production they would come from NSSA's records through an API, and the reference face would come from the national ID photo.
- **USSD is simulated.** The menu runs behind `POST /api/ussd` in the standard gateway format, but no real short code is registered, and SMS messages appear in the simulator's inbox instead of being sent. Going live needs a gateway account, a short code from the network operator and an SMS sender. Bookings and reports are stored with the rest of the demo data.
- **Translations.** The Shona and Ndebele screen text (`public/ts/i18n.ts`), the USSD menus (`server/ussd.ts`) and liveness prompts were written by the team and need checking by a native speaker.
- **Spoofing.** On-device liveness is a challenge-response check, not certified presentation-attack detection. A production system would add a certified PAD SDK.
