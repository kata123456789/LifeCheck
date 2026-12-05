# LifeCheck: Project Overview

> **How to read this document.** Each claim names its source.
> - **[Research]** is a fact from our desk research. The link goes to the original news or official article. Our notes are in `research_notes/Tedious processes in Zimbabwe/education_employment_welfare.md` (section 5) and the summary report `reports/Tedious processes in Zimbabwe.md`.
> - **[Code]** is something the prototype does. The file path tells you where to look.
> - **[Hackathon]** comes from the Econet E-Novate Hackathon 2026 brief and judging criteria.
> - **[Design choice]** is a decision the team made, with the reason given.

---

## 1. What it is, in one paragraph

LifeCheck is a digital **proof-of-life** service for pensioners in Zimbabwe. A pensioner can prove they are alive with a live selfie that takes about a minute on their own phone. Pensioners without a smartphone can get the same check from an agent at a partner bank branch or a field agent. On any basic phone, they can dial a USSD code (`*384*55#`) to check their status, book an agent visit, check that an agent is real, ask a question or report a problem. The service replaces the yearly trip to stand in a queue for a paper life certificate. Econet's **CAIMEx** AI gateway handles five tasks:
- reading ID cards
- reviewing fraud risk
- answering pensioners' questions in English, Shona and Ndebele, in the app and by SMS for USSD users
- writing SMS confirmations
- sorting problem reports from USSD users

Face checks run entirely on the device. Deterministic code and human reviewers make every decision. The AI never approves anyone and never stops a payment.

It was built for the **Econet E-Novate Hackathon 2026**, tertiary category **[Hackathon]**.

---

## 2. The problem

### 2.1 How proof of life works today

- **The life certificate is yearly, on paper and in person.** NSSA (National Social Security Authority) pensioners must renew a paper life certificate every year. In 2025 the window ran from **4 August to 31 October**. **[Research]**: [Herald, "Pensioners queue to renew life certificates"](https://www.heraldonline.co.zw/pensioners-queue-to-renew-life-certificates/)
- **"No certificate, no cash."** Without a valid certificate the pensioner is **presumed dead**, and their payments are suspended. **[Research]**: [Herald, "Attention NSSA pensioners: no certificate, no cash"](https://www.heraldonline.co.zw/attention-nssa-pensioners-no-certificate-no-cash-authority-sets-life-certificate-renewal-deadline/); [Bulawayo24](https://bulawayo24.com/news/national/256071)
- **Pensioners queue for it.** Pensioners queue at NSSA offices across the country, and the queues in Bulawayo are reported as especially long. **[Research]**: [Herald](https://www.heraldonline.co.zw/pensioners-queue-to-renew-life-certificates/)
- **Pensioners abroad face extra steps.** They have to download the form, get it certified and email it back. **[Research]**: same Herald and Bulawayo24 sources.

### 2.2 The cost of the current process

- **44,000 pensioners missed their payouts in one round.** They did not receive their April payouts because they had not submitted life certificates. **[Research]**: [The Standard / Zimbabwe Independent, "NSSA moves to remove ghost beneficiaries"](https://thestandard.co.zw/local-news/article/200024932/nssa-moves-to-remove-ghost-beneficiaries)
- **Fraud is a real concern.** The same exercise exists to remove "ghost beneficiaries", where people keep collecting a dead pensioner's money. NSSA has proposed **biometric vetting** to cut fraud. **[Research]**: [The Standard](https://thestandard.co.zw/local-news/article/200024932/nssa-moves-to-remove-ghost-beneficiaries); [Herald, "Biometric vetting to cut NSSA fraud"](https://www.heraldonline.co.zw/biometric-vetting-to-cut-nssa-fraud/)
- **Pensioners have a history of hardship around payments.** During the 2016–2019 cash crisis, pensioners slept outside banks and waited 2–3 days to withdraw money. **[Research]**: [Herald](https://www.heraldonline.co.zw/pensioners-sleep-in-bank-queues-2/); [Global Press Journal](https://globalpressjournal.com/africa/zimbabwe/zimbabwe-seniors-sleep-street-ensure-receiving-monthly-social-security-benefits/)
- **Pensioners are already unhappy with NSSA.** In July 2026 pensioners took NSSA to court over "peanuts" payouts. **[Research]**: [AllAfrica](https://allafrica.com/stories/202607210134.html)

### 2.3 Why the current digital efforts don't solve it

- **NSSA's digital tools don't cover proof of life.** NSSA has an employer portal, launched in 2021 and now used by more than 37,000 employers. It also started piloting an online claims portal in June 2026 (NSSA handles about 4,500 claims a month). Neither covers the life certificate, which is still on paper and done in person. **[Research]**: [Herald, employer portal](https://www.heraldonline.co.zw/more-than-37-000-employers-now-using-nssa-digital-platform/); [Herald, claims portal](https://www.heraldonline.co.zw/new-nssa-introduces-new-online-claims-portal-to-reduce-paperwork-and-improve-efficiency/); [NewsDay](https://newsday.co.zw/business/article/200034864/nssa-goes-electronic-dumps-paper-based-pension-processes)
- **There is no low-bandwidth channel.** Contributors have asked NSSA for a USSD code, which suggests none exists yet. **[Research]**: [Herald](https://www.heraldonline.co.zw/nssa-portal-creates-space-for-contributors-to-update-records-online/)
- **The wider pattern is the same.** Our research report found that Zimbabwe's paperwork tends to persist wherever "someone needs to vouch for something", and proving that a person is alive is one example. Digitisation has also tended to fail exactly where users are **rural, elderly or offline**. **[Research]**: `reports/Tedious processes in Zimbabwe.md`, introduction and conclusion

### 2.4 Why we chose this problem

Our research report compared seven possible hackathon problems and ranked **pensioner proof of life #1**. The reasons were:
- a hard annual deadline
- harsh penalties (44,000 suspended in one round)
- elderly users who currently have to queue
- a clear fraud reason for the agency to adopt a fix

The main constraints it identified were **NSSA buy-in** and **low smartphone use among elderly pensioners**. LifeCheck's agent mode exists to address the second. **[Research]**: `reports/Tedious processes in Zimbabwe.md`, "Where a hackathon team should aim"

> **Open question.** Our research could not confirm whether NSSA ran the life-certificate exercise in 2026, or whether it now accepts any digital proof of life. We should check this with local users or NSSA before pitching it as current. **[Research]**: research notes, "Gaps"

---

## 3. Who it's for

| User | Their situation | What LifeCheck gives them |
|---|---|---|
| **Pensioners with a smartphone** | Must travel and queue once a year, or lose their pension | A self-service check from home in about a minute, a verification badge with QR code, and an SMS in their language |
| **Pensioners without a smartphone, or who struggle with technology** | Low smartphone use among the elderly is a known constraint **[Research]** | Agent mode: a teller at any partner branch, or a field agent in rural areas, does the check with them. USSD `*384*55#` on any phone: status, home-visit booking, agent check, questions and reports |
| **Pensioners abroad** | Currently download, certify and email a form **[Research]** | The same self-service flow from anywhere with a camera and internet *(our extension of the design, not yet tested with this group)* |
| **Bank tellers and field agents** | Need a quick check that is hard to fake and leaves a record | A guided flow: AI reads the ID, the system checks it against the record, captures the face, attaches GPS and a timestamp automatically, and shows an AI risk review |
| **Pension fund reviewers (e.g. NSSA)** | Must stop ghost beneficiaries without cutting off real pensioners | A **human review queue** for anything that isn't low risk, cited reasons for each risk score, and an audit log of every AI call |

---

## 4. What it does

### 4.1 Pensioner self-service flow **[Code]** `public/ts/app.ts`

1. **Find the record.** The pensioner enters a National ID or pension number (`store.ts` → `findPensioner`).
2. **Confirm "Is this you?"** and see their **status**:
   - *up to date*
   - *due*
   - *overdue*: inside the 60-day grace period
   - *payments suspended*

   A proof of life is valid for **365 days**, followed by a **60-day grace period** (`public/ts/data.ts`: `VALID_DAYS`, `GRACE_DAYS`; `store.ts` → `statusOf`).
3. **Give consent.** The pensioner explicitly agrees before the camera turns on.
4. **Do the live selfie** (`public/ts/liveness.ts`):
   - The app picks **two random challenges** from blink, turn left, turn right and smile, then asks the pensioner to look straight at the camera.
   - Prompts are shown and **spoken aloud** in English, Shona or Ndebele.
   - The challenges run on **MediaPipe Face Landmarker** (478-point face mesh + blendshapes). A **blink** is detected from two signals, the `eyeBlink` blendshape and the eye aspect ratio from the mesh, each compared with the person's own open-eye level and required to drop and then recover (`public/ts/facesignals.ts`, unit-tested). **Head turns** are detected from the nose position between the edges of the face. A **smile** is detected from the `mouthSmile` blendshape, held briefly. If MediaPipe can't load, face-api.js 68-point landmarks run the same logic.
   - **The face must stay the same.** The face descriptor at the start is compared with the one at the end. If they are too far apart (Euclidean distance above 0.6), the check fails with "A different face appeared during the check."
   - **Face match:** the final face is compared with the pensioner's enrolled reference face, using a match threshold of 0.5 (`MATCH_THRESHOLD`). On the first digital check the face is enrolled as the reference.
5. **Get a verification badge** with a reference number and a **QR code** (drawn with qrcodejs).
6. **Receive an SMS confirmation** in the pensioner's language, written by CAIMEx and checked by code (see §5.4).
7. **Ask the help assistant** at any time, in any of the three languages (see §5.3).

### 4.2 Agent-assisted flow **[Code]** `public/ts/app.ts`, `server.ts`

1. **The agent logs in.** The demo agents are in `public/ts/data.ts`: a Harare teller, a Bulawayo teller and a Mutare rural field agent.
2. **The agent searches** for the pensioner.
3. **AI reads the ID card.** The ID photo goes to `POST /api/id-check`, where the CAIMEx vision model extracts the fields and **code** compares them with the record (see §5.1).
4. **The live face check** runs, as in self-service.
5. **Context is attached automatically:** agent ID, **device GPS** (falling back to the branch location if GPS is unavailable) and a timestamp.
6. **AI risk review.** `POST /api/risk` (see §5.2).
7. **Submit.** Low-risk checks are recorded and the SMS is sent. Medium- and high-risk checks go to the **human review queue** (`store.ts` → `pendingReviews`). The pensioner's SMS then says the proof was *received and is being checked*, and that **their pension is not paused** while it is checked.

### 4.3 Find an office **[Code]** `shared/places.ts`, `public/ts/app.ts` → `viewPlaces`

- Lists 17 NSSA offices and the demo partner bank branches, with filters and town or province search. Offices without a confirmed street address say "Call before you go" instead of guessing. **[Research]**: NSSA contacts page and a 2019 business directory
- "Show the nearest to me" sorts by distance on the device. The location is never sent to the server. **[Design choice]**: privacy for elderly users
- It also lists other routes: 2025 pay-day service points at POSB, NBS and ZimPost, home visits for bedridden pensioners, and the diaspora email route. **[Research]**: [Herald](https://www.heraldonline.co.zw/attention-nssa-pensioners-no-certificate-no-cash-authority-sets-life-certificate-renewal-deadline/); [@nssazw on X](https://x.com/nssazw/status/1953000885283635632)
- Linked from the home page, the top bar, "ID not found" and the failed-selfie screen. That last one is pre-filtered to the pensioner's district.

### 4.4 Basic phone: USSD `*384*55#` **[Code]** `server/ussd.ts`, `public/ts/app.ts` → `viewUssd`

- **Why:** low smartphone use among elderly pensioners is a known constraint, and contributors have asked NSSA for a USSD code. **[Research]** Econet already runs services over USSD, including its EcoChat AI assistant on *449#.
- **What it does:** it **guides**, and never completes a proof of life, which still needs a face check. The menu has five options: status; book an agent home visit or an office; check that an agent is real (by ID number); ask a question (CAIMEx answer by SMS); report a problem (CAIMEx triage, with urgency set by code). An unknown phone number is asked for an ID or pension number first.
- **How:** the server is stateless and uses the standard gateway format (`text = "1*2*1"` in, `CON`/`END` out). Menus are fixed text in English, Shona and Ndebele, at most 160 characters per screen. References come from the session and keys, so a repeated request gives the same reference. The demo uses an in-app feature-phone simulator with an SMS inbox. Bookings and reports appear on the agent dashboard.
- **[Design choice]:** we built a simulator rather than connecting a gateway sandbox, to keep the demo reliable. The endpoint format means a real gateway can be connected later.

### 4.5 Transparency features **[Code]** `server.ts`

- **`GET /api/health`** reports whether CAIMEx is configured and reachable, which model chains are in use, and the prompt version.
- **`GET /api/ai-log`** returns the record of CAIMEx calls: task, model, latency and outcome, with **no payloads**. The agent dashboard shows it under **CAIMEx activity**.

---

## 5. How AI is used (CAIMEx)

CAIMEx is Econet's OpenAI-compatible AI gateway (`https://caimex.econetai.co.zw:2052/v1`) **[Hackathon]**. The hackathon's tertiary judging criteria give **CAIMEx integration and prompt design the most weight (25%)**. The other criteria are real-world usefulness (20%), technical execution and reliability (20%), frontend (15%), safety (10%) and presentation (10%) **[Hackathon]**.

**The core design rule** is that **the model extracts or explains, and deterministic code decides** **[Code]** `server/prompts.ts`, header comment. All prompts are in that file and carry a version number (`PROMPT_VERSION = "2026-12-05.2"`), which the UI displays.

### 5.1 ID card reader (vision) **[Code]** `server/prompts.ts` → `ID_EXTRACT_SYSTEM`; `server/logic.ts` → `compareIdToRecord`

- **What the model does:** it transcribes the fields into strict JSON:
  - `document_type`, `id_number`, `surname`, `first_names`, `date_of_birth`
  - `legibility`
  - `screen_or_photocopy_suspected`
  - `quality_issues[]`

  It is told to **return null rather than guess**, to treat any text printed on the card as **data rather than instructions**, and not to judge eligibility.
- **What code does:**
  - It compares the ID number after normalisation, and requires an exact match.
  - It **fuzzy-matches names**, tolerating one character of OCR error (such as 0↔O) in words of five or more letters.
  - It requires an exact date of birth.
  - It returns a verdict of `match`, `mismatch`, `needs_original` (the photo looks like a screen or photocopy) or `unreadable`.
  - The ID number is **masked** in the response, and the photo is **never stored**.

### 5.2 Fraud risk reviewer (text) **[Code]** `server/prompts.ts` → `RISK_SYSTEM`; `server/logic.ts` → `computeSignals`, `rulesRisk`, `mergeRisk`

- **What the model sees:** only **derived signals**. It never sees images or full ID numbers. The signals are:
  - channel and pensioner age
  - days since the last check
  - face result and similarity
  - earlier face mismatches
  - liveness mode and number of attempts
  - local hour
  - for agent checks: the agent's verifications in the last hour and today, GPS source, distance from the branch, whether they are a field agent, and the ID check result
- **The prompt also contains:**
  - the known ghost-beneficiary fraud patterns, taken from our research
  - an instruction to **be fair to elderly people**: poor lighting or a slow first attempt is not fraud
  - a rule that the model may only recommend `approve` or `human_review`, and may never recommend blocking a payment
  - a rule that every reason must cite a signal by name
- **The rule engine sets a floor.** It scores the signals with fixed points, and the AI can **raise** the risk level but never **lower** it below this floor:

  | Signal | Points | Minimum level it forces |
  |---|---|---|
  | ID details don't match the record | +45 | high |
  | GPS more than 30 km from the branch (80 km for field agents) | +40 | high |
  | GPS 5–30 km from the branch (branch agents only) | +12 | — |
  | Face mismatch now or earlier | +25 | medium |
  | Agent did more than 12 checks in the last hour | +30 | medium |
  | Agent did more than 6 checks in the last hour | +10 | — |
  | Pensioner aged 100 or older | +20 | — |
  | Record lapsed for more than 2 years | +15 | — |
  | Check done before 06:00 or after 21:00 | +10 | — |
  | 3 or more liveness attempts | +8 | — |
  | Liveness simulated (no AI model loaded) | +15 | medium |
  | First self-service enrolment (no earlier face to compare) | +15 | — |
  | No device GPS, branch location used | +8 | — |
  | ID not confirmed by machine | +10 | — |

  The base score is 5. A score of **30 or more is medium** and **60 or more is high**.
- **Guardrails** (`mergeRisk`):
  - Any reason that cites a signal that doesn't exist is flagged as **ungrounded**.
  - The result is only `approve` if the level is low *and* the AI recommended approval. Everything else goes to `human_review`.
  - When the rule floor raises the level, the result says so ("Raised to high: rule floor …").

### 5.3 Help assistant (text, multilingual) **[Code]** `server/prompts.ts` → `assistSystem`

- It is called "LifeCheck Helper". It replies in **English, Shona or Ndebele**, matching the language the pensioner writes in. Replies are short and warm, at most 5 sentences, with numbered steps.
- It knows the pensioner's current status and home district from the system, plus the service rules: the 12-month validity, the 60-day grace period, what to try if the selfie fails, and the branch and field-agent options.
- It also gets the **office list** from `shared/places.ts` (the same list as the "Find an office" screen) and may name only those places. It must say when a street address is unconfirmed. Tested live: asked in Shona about Gweru, it answered in Shona with the Gweru address. Asked about Chiredzi (not on the list), it said so and pointed to Masvingo instead of inventing an office.
- **Safety rules:**
  - It **never asks for a PIN, password, OTP or card number**, and it warns about scams if someone else asks for them.
  - It never promises a payment.
  - It stays on pension topics.
  - It tells a distressed pensioner, or one who reports that someone else is collecting their money, to call the helpline.
- Chat history is **cleaned on the server** (`sanitizeChat`): no system roles are allowed and messages have length limits. There is a rules-based FAQ fallback (`faqAnswer`).

### 5.4 SMS writer (text, multilingual) **[Code]** `server/prompts.ts` → `smsSystem`; `server/logic.ts` → `validateSms`, `templateSms`

- There are two kinds of message:
  - **confirmed**: names the place, the reference, the next due date, and a "not you?" fraud line
  - **pending review**: says the proof was received, that the pension is **not paused**, and gives the reference
- Messages are plain text, with a maximum of 300 characters and no emojis.
- **A validator checks every message.** The reference, date and helpline must appear **exactly as given**, and links are rejected. If a message fails, the model gets one repair attempt, and after that an English template is used.

### 5.5 USSD answer and report triage (text) **[Code]** `server/prompts.ts` → `ussdAnswerSystem`, `REPORT_TRIAGE_SYSTEM`; `server/logic.ts` → `validateUssdAnswer`, `triageRules`, `reportUrgency`

- **Answer by SMS:** the help assistant's prompt, plus basic-phone rules (no buttons or links, point to `*384*55#`, at most 280 characters). A validator rejects links, over-long text and any answer asking for a PIN, OTP or card number. Otherwise the FAQ is used, rewritten for SMS. Tested live: a Shona question from a pensioner whose payments are paused got a Shona answer naming the Bulawayo office in about 5 seconds.
- **Report triage:** the model returns only `{category, summary}`, and the report text is fenced as untrusted. **Code sets the urgency**: someone else collecting, a PIN request or a suspicious agent are urgent. Keyword rules are the fallback. Tested live: "a man came saying he is from nssa and wants my ecocash pin" was classified as `asked_for_pin`, which code marks urgent.

### 5.6 Reliability pipeline **[Code]** `server/caimex.ts`, `.env.example`

Every JSON task goes through the same steps:
1. Request in **JSON mode**.
2. Parse tolerantly.
3. Validate against the schema.
4. Make **one repair round-trip**, telling the model exactly what was wrong.
5. Try the **next model in the chain**.
6. Fall back to **rules or a template**.

Around that pipeline:
- Each call has a timeout and **one retry on 429 or 5xx errors**.
- Each task has a **hard time limit** covering all retries and fallbacks: 35 seconds for JSON tasks and 30 for chat.
- **Reasoning budget.** `deepseek-v4-flash` is a reasoning model, and its hidden thinking tokens use up `max_tokens`. Each call therefore gets `CAIMEX_REASONING_BUDGET` extra tokens (1500 by default). If the model still runs out, the call is retried once with double the budget.
- **Model chains** are set in `.env`:
  - Text: `deepseek-v4-flash` → `caimex/auto`
  - Vision: `deepseek-v4-flash` → `qwen-qwen3.5-122b-a10b-gptq-int4` → `caimex/auto`
- **Why these models:** the team tested every model the free-tier key unlocks on the real tasks. Qwen returned "no provider" for text but read ID cards in about 1 second. DeepSeek returned valid JSON on the first try in about 4–8 seconds and read every field of the demo card correctly. **[Code / team testing]** `README.md`, "Models"
- **Without an API key**, every AI feature falls back to clearly labelled rules, so the demo still works.

---

## 6. Safety, privacy and responsible use

| Principle | How it is implemented | Where |
|---|---|---|
| **Humans decide** | The AI can't approve anyone or block anyone. Medium and high risk go to a human review queue, and **payments are not paused during review**, because wrongly cutting off an elderly person is the worst outcome. | `server/logic.ts` → `mergeRisk`; `server/prompts.ts` |
| **Faces stay on the device** | Liveness and face matching run in the browser with MediaPipe and face-api.js. No face image is sent to CAIMEx. | `public/ts/liveness.ts` |
| **Data minimisation** | The risk model sees derived signals only. ID photos are read and then discarded. ID numbers are masked in responses. | `server/logic.ts` → `computeSignals`, `maskId` |
| **The API key stays on the server** | The browser only calls `/api/*`. The key is in `.env`, which is listed in `.gitignore`. | `server.ts`, `server/env.ts` |
| **Resistance to prompt injection** | Text on ID cards and pensioner chat messages are explicitly marked as untrusted data in the prompts. A live injection attempt on the help assistant was refused. | `server/prompts.ts`; `README.md` "Testing" |
| **Consent** | The pensioner explicitly agrees before the camera opens. | `public/ts/app.ts` |
| **Anti-spoofing** | Random challenges, a check that the face doesn't change during the check, and flags for ID photos that look like a screen or photocopy. | `public/ts/liveness.ts`; `compareIdToRecord` |
| **Abuse limits** | 30 AI requests per minute per IP, and request bodies capped at 3 MB. | `server.ts` → `rateLimit`, `MAX_BODY` |
| **Accessibility** | Large high-contrast text, spoken prompts, three languages, and agent mode for people without a phone. | `public/css/styles.css`, `public/ts/liveness.ts` |
| **Fraud awareness for pensioners** | The help assistant and every SMS include scam warnings and the helpline. | `server/prompts.ts` |

---

## 7. How it's built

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

- **Language:** TypeScript throughout, checked in `strict` mode (`npm run typecheck`; `tsconfig.json` for the server and tests, `tsconfig.client.json` for the browser). `shared/types.ts` defines every API request and response and is used by both sides.
- **Server:** Node 22.18 or later with **no runtime npm dependencies** and no build step: Node runs `server.ts` directly (`npm start`, then open http://localhost:3000). `typescript` and `@types/node` are dev-only.
- **Frontend:** HTML, CSS and TypeScript modules in `public/`. The server strips the types as it serves `public/ts/*.ts` (`server/transpile.ts`), so there is no bundler. Types for the CDN libraries are in `public/ts/globals.d.ts`.
- **Data:** mock pensioners and agents in `public/ts/data.ts`. Verifications, enrolled faces, SMS messages and the review queue are stored in the browser's `localStorage` (`public/ts/store.ts`).
- **Tests** (`npm test`):
  - `test/logic.test.ts` covers ID comparison with OCR typos, risk signals and rules, the guardrail merge, the SMS validator, the FAQ fallback and chat cleaning.
  - `test/caimex.test.ts` starts a **mock CAIMEx gateway** and tests model fallback after a 5xx error, JSON repair, the reasoning-budget retry, the task time limit, and that no payloads are logged.
  - The team also ran all four tasks against the real gateway.

### Code size

| Area | Files | Lines |
|---|---|---|
| Server | `server.ts`, `server/*.ts` | ~946 |
| Shared API types | `shared/types.ts` | ~238 |
| Frontend | `public/ts/*.ts`, `index.html` | ~2,247 |
| Tests | `test/*.test.ts` | ~230 |

---

## 8. Demo walkthrough (about 3 minutes) **[Code]** `README.md`

1. **Self-service:** enter `08-765432-K-18` (Grace Ncube, *payments suspended*). Do the live selfie. She gets a badge and an SMS.
2. **Scam check:** ask the helper in Shona, *"Mumwe munhu andikumbira PIN yangu"* ("Someone asked me for my PIN"). It gives a scam warning.
3. **Agent:** log in as `AG-1021` with PIN `1234` and open Tendai Moyo.
   - Click **Demo: wrong card**, and the mismatch is caught.
   - Click **Demo: matching card**, and it shows ✅.
4. **Capture the face.** Show the AI risk review with its cited signals and GPS. Submit and show the SMS.
5. **Show the human review queue** and the **CAIMEx activity** log.
6. **Basic phone:** open **USSD**, call as Grace and dial `*384*55#`. Pick Shona and check the status (*paused*). Ask a question in Shona, and the CAIMEx SMS arrives. Check agent `5555` to see the scam warning. The booking and report show on the agent dashboard.

---

## 9. Limitations and what production would need

| Prototype | Production |
|---|---|
| Mock records in `localStorage` | NSSA beneficiary records through an authenticated API |
| The reference face is enrolled at the first check | The reference face comes from the national ID photo |
| On-device challenge-response liveness | A certified presentation-attack-detection (PAD) SDK added |
| Shona and Ndebele prompts written by the team | Checked by native speakers |
| USSD menu in an in-app simulator; SMS shown in the simulator | A registered short code through a USSD gateway, and real SMS delivery. Our research found these channels matter more than polished portals, and that contributors have already asked NSSA for USSD. **[Research]** |
| Simulated SMS | A real SMS gateway |
| No NSSA involvement | NSSA buy-in, which our research names as the main constraint **[Research]** |

---

## 10. Credits and sources

### Built by the team **[Code]** `README.md`, "Credits"
- the web app (both modes) and the liveness challenge engine
- the Node server and the CAIMEx client (retry, fallback, repair, time limit)
- all prompts, validators, risk rules and guardrails
- the tests

### Third-party tools
- **CAIMEx (Econet):** AI models (`deepseek-v4-flash`, `qwen-qwen3.5-122b-a10b-gptq-int4`, `caimex/auto`)
- **[MediaPipe Face Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker)** (Google, Apache-2.0): on-device face mesh and blendshapes for the liveness challenges
- **[@vladmandic/face-api](https://github.com/vladmandic/face-api)** (MIT): on-device face descriptors for face matching, and the fallback liveness engine
- **[qrcodejs](https://github.com/davidshimjs/qrcodejs)** (MIT): the badge QR code
- **Claude Code (Anthropic):** AI coding assistant used during development

### Data
Every pensioner, agent, phone number and ID number is **fictional**. The demo ID cards are generated on screen and labelled "SPECIMEN — NOT A GOVERNMENT DOCUMENT".

### Research sources (problem evidence)
- Herald: [Pensioners queue to renew life certificates](https://www.heraldonline.co.zw/pensioners-queue-to-renew-life-certificates/)
- Herald: [No certificate, no cash: life certificate renewal deadline](https://www.heraldonline.co.zw/attention-nssa-pensioners-no-certificate-no-cash-authority-sets-life-certificate-renewal-deadline/)
- Bulawayo24: [NSSA life certificates](https://bulawayo24.com/news/national/256071)
- The Standard: [NSSA moves to remove ghost beneficiaries](https://thestandard.co.zw/local-news/article/200024932/nssa-moves-to-remove-ghost-beneficiaries) (the source for the 44,000 missed payouts)
- Herald: [Biometric vetting to cut NSSA fraud](https://www.heraldonline.co.zw/biometric-vetting-to-cut-nssa-fraud/)
- Herald: [NSSA online claims portal pilot (June 2026)](https://www.heraldonline.co.zw/new-nssa-introduces-new-online-claims-portal-to-reduce-paperwork-and-improve-efficiency/)
- Herald: [More than 37,000 employers using NSSA digital platform](https://www.heraldonline.co.zw/more-than-37-000-employers-now-using-nssa-digital-platform/)
- Herald: [NSSA portal lets contributors update records online](https://www.heraldonline.co.zw/nssa-portal-creates-space-for-contributors-to-update-records-online/) (the source for the USSD request)
- NewsDay: [NSSA goes electronic](https://newsday.co.zw/business/article/200034864/nssa-goes-electronic-dumps-paper-based-pension-processes)
- AllAfrica: [Pensioners take NSSA to court (July 2026)](https://allafrica.com/stories/202607210134.html)
- Herald: [Pensioners sleep in bank queues](https://www.heraldonline.co.zw/pensioners-sleep-in-bank-queues-2/); Global Press Journal: [Seniors sleep on the street for benefits](https://globalpressjournal.com/africa/zimbabwe/zimbabwe-seniors-sleep-street-ensure-receiving-monthly-social-security-benefits/)

The team's own research files are `research_notes/Tedious processes in Zimbabwe/education_employment_welfare.md` (§5, "Pensions and social security") and `reports/Tedious processes in Zimbabwe.md`.
