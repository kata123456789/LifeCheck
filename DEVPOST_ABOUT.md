## Inspiration

Every year, NSSA pensioners in Zimbabwe have to prove they are still alive. They travel to an office, stand in a queue and renew a paper **life certificate**. If they miss the deadline, the rule is simple: *no certificate, no cash*. The system presumes they are dead and stops their pension.

In one round, **44,000 pensioners missed their April payouts** this way. These are elderly people, many of them rural, some of whom slept outside banks during the cash crisis just to collect their money. The same process also exists for a good reason: to remove "ghost beneficiaries", where someone keeps collecting a dead pensioner's money.

We compared seven tedious Zimbabwean processes and ranked this one first. It has a hard annual deadline, a harsh penalty, vulnerable users and a clear fraud reason for the agency to adopt a fix. NSSA has gone digital for employers and claims, but proof of life is still on paper. We wanted to replace the queue with a one-minute check, without making it easier to cheat and without cutting off anyone who is genuinely alive.

## What it does

**LifeCheck** offers two ways to prove you're alive:

- **Self-service:** the pensioner enters their ID, confirms "Is this you?", takes a live selfie that follows two random prompts (blink, turn, smile), and gets a verification badge with a QR code and an SMS in **English, Shona or Ndebele**.
- **Agent mode:** for pensioners without a smartphone. A bank teller or field agent does the check with them. The AI reads the ID card, the system captures the face and attaches the agent ID, GPS and timestamp, and an AI risk review runs before the check is submitted.

Econet's **CAIMEx** gateway does four jobs: reading ID cards, reviewing fraud risk, answering pensioners' questions in three languages, and writing SMS confirmations. Anything that isn't low risk goes to a **human review queue**, and the pension is **not paused** while it is reviewed.

## How we built it

LifeCheck is written in **TypeScript** end to end: a Node server with **no runtime npm dependencies** and a web frontend with no build step. Node runs the server's TypeScript directly, the server strips types from the browser modules as it serves them, and one shared file defines every API request and response, so the browser and server can't drift apart. Everything passes a `strict` type check.

**Face checks run on the device.** We use **MediaPipe Face Landmarker** (a 478-point face mesh plus expression blendshapes, at video frame rate) for the liveness challenges and `face-api.js` for 128-dimension face descriptors, and wrote our own liveness challenge engine on top of them. No face image is ever sent to the AI.

A **blink** is detected from two independent signals: MediaPipe's `eyeBlink` blendshape, and the eye aspect ratio from six eye points of the mesh:

$$
\text{EAR} = \frac{\lVert p_2 - p_6 \rVert + \lVert p_3 - p_5 \rVert}{2\,\lVert p_1 - p_4 \rVert}
$$

Older faces, hooded eyelids and glasses vary a lot, so we don't use a fixed threshold. We learn each person's open-eye level as the 75th percentile of recent frames taken while they face the camera (so the closure itself can't drag it down). A blink counts when either signal drops well below that level and then recovers, with a short minimum closure to ignore one-frame glitches:

$$
\text{closed} \iff s < 0.6\,s_{\text{open}},
\qquad
\text{reopened} \iff s > 0.8\,s_{\text{open}}
$$

When the eyes are closed, the app says "Now open your eyes" aloud, because the person can't see the screen.

A **head turn** uses where the nose sits between the edges of the face:

$$
\text{yaw} = \frac{x_{\text{nose}} - x_{\text{face,left}}}{x_{\text{face,right}} - x_{\text{face,left}}}
$$

Looking straight ahead gives about 0.5. A turn has to pass 0.66 or 0.34 and be held briefly.

To stop someone swapping faces halfway through, the descriptor at the start must be close to the one at the end, and the final face must match the enrolled reference:

$$
\lVert \mathbf{f}_{\text{start}} - \mathbf{f}_{\text{end}} \rVert_2 \le 0.6,
\qquad
\lVert \mathbf{f}_{\text{end}} - \mathbf{f}_{\text{ref}} \rVert_2 < 0.5
$$

**CAIMEx does the reading and explaining; code makes the decisions.** All prompts are versioned in one file, and every JSON task goes through the same pipeline: JSON mode → tolerant parsing → schema validation → one repair round-trip that tells the model exactly what was wrong → the next model in the chain → a rules or template fallback.

- **ID reader:** the vision model transcribes the card into strict JSON and returns `null` rather than guessing. Code then compares the fields with the record. It fuzzy-matches names to tolerate OCR errors like 0↔O and requires an exact ID number and date of birth.
- **Fraud risk:** the model sees only derived signals, such as distance from the branch, how many checks the agent has done in the last hour, earlier face mismatches and the time of day. A points-based rule engine scores the same signals:

$$
s_{\text{rules}} = \min\!\left(100,\; 5 + \sum_i w_i\right),
\qquad
\text{level} =
\begin{cases}
\text{high} & s \ge 60 \\
\text{medium} & 30 \le s < 60 \\
\text{low} & s < 30
\end{cases}
$$

  The final level is

$$
\text{level}_{\text{final}} = \max\left(\text{level}_{\text{AI}},\ \text{level}_{\text{rules}}\right)
$$

  so the AI can **raise** risk but never lower it. Every reason the AI gives must cite a real signal by name. If it doesn't, the reason is flagged as ungrounded.
- **SMS writer:** a validator checks that the reference, date and helpline appear **exactly as given** and that there are no links. Otherwise the message falls back to a template.
- **Help assistant:** answers in the language the pensioner writes in, never asks for a PIN or OTP, and warns about PIN scams.

Every CAIMEx call is logged with task, model, latency and outcome, but no payloads, and the log is shown in the agent dashboard. Our 23 tests include a **mock CAIMEx gateway** that checks model fallback, JSON repair, retries and time limits.

## Challenges we ran into

- **Empty answers from a reasoning model.** `deepseek-v4-flash` was the best model on our free-tier key, but it often returned nothing at all. Its hidden "thinking" tokens were using up `max_tokens` before it wrote any answer. We fixed it by adding an extra reasoning budget to every call, and by retrying once with double the budget when we see `finish_reason=length` with empty content.
- **Not every model works for every task.** We tested every model the key unlocked on our real tasks. One returned "no provider" for text but read ID cards in about a second, so it became the vision fallback only.
- **A slow gateway shouldn't mean a waiting pensioner.** Retries, repairs and fallbacks can add up. We gave each task a hard overall time limit (35 s for JSON tasks, 30 s for chat). When it runs out, the user gets the fallback straight away.
- **Fair liveness for elderly users.** Fixed blink thresholds failed on some faces, and poor lighting made first attempts slow. We moved to an adaptive baseline, spoke the prompts aloud, and told the risk model that a slow first attempt or poor lighting is not fraud.
- **Not helping impostors.** A similarity score helps an attacker tune their attempt, so pensioners get plain advice when a face doesn't match. Only agents see the score.
- **Three languages.** We translated every screen, prompt and SMS into Shona and Ndebele ourselves, and they still need checking by native speakers.

## Accomplishments that we're proud of

- **It works end to end on the real CAIMEx gateway.** We ran all four tasks live. The ID reader read every field on our demo card correctly, and it noticed on its own that the card was a specimen. When we tried a prompt-injection attack on the help assistant, it refused.
- **It never leaves a pensioner stuck.** If the API key is missing, the gateway is slow, or a model returns bad output, every AI feature falls back to clearly labelled rules or templates, so the whole demo still works offline.
- **It's private by design.** Faces never leave the phone, the risk model sees only derived signals, ID photos are read and then thrown away, and anyone who scans the QR badge sees only masked details.
- **The AI is accountable.** Every risk reason must cite a real signal, the rule engine sets a floor the AI can't go below, humans review every case that isn't low risk, and the CAIMEx activity log shows every call without exposing personal data.
- **It's for everyone, not just smartphone owners.** The pensioner flow (screens, spoken prompts, help and SMS) works in English, Shona and Ndebele, and agent mode covers pensioners without a phone.
- **It's small and well tested.** The server has no runtime npm dependencies, the code is strictly typed TypeScript, and 23 tests cover the validators, guardrails and a mock CAIMEx gateway that simulates outages, bad JSON and slow responses.

## What we learned

- **LLMs are best at reading and explaining, and code is best at deciding.** Letting the model extract fields and write reasons, while deterministic code makes the match and the floor, gave us something we could test and trust.
- **Reliability is most of the work.** Writing the prompts was the quick part. Making them reliable on a real gateway took repair loops, fallback chains, token budgets and time limits.
- **Reasoning models have different costs.** Hidden reasoning tokens change how you set `max_tokens`, and an empty response can mean the budget ran out rather than an error.
- **Safety starts with what data you send.** The safest design was to send the AI less: no faces, only derived signals, masked ID numbers, and nothing stored.
- **For this problem, the worst failure is a false positive.** Wrongly cutting off a living pensioner is worse than a slower review, so the AI can never approve a pensioner or stop a payment, and payments continue while a case is reviewed.

## What's next for LifeCheck

- Connect to NSSA's real records, and use the national ID photo as the face reference.
- Add a certified presentation-attack detection (PAD) SDK on top of our challenge-response liveness.
- Put the USSD menu (now running in our simulator) on a real short code through a USSD gateway, with real SMS delivery.
- Have native speakers review the Shona and Ndebele, and test the flow with pensioners and tellers.
