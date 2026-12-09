# Phase L — Dogfood runbook (5 working days, staff only)

Plan text: `PLAN.md` § Phase L. Exit: **zero breaches of S1–S12** over five working days, staff only, on gateway number 99.
Prepared 2026-11-28 after a full simulator run on production (findings L-A, L-B below). Nothing here is switched on yet.

---

## 0. What changed to make Phase L possible (branch `feat/sanad-phase-l`, on top of PR #7)

| Task | Why (found on 2026-11-28) | What |
|---|---|---|
| **L-A** CV corrections | The master CV ignored the customer's card corrections; a master correction wrote Arabic («الشيخ زايد», «5 سنين») into an English CV; the summary kept "Four years" while the experience line said 5. | Card corrections are replayed into the first master. Safe values (years, months, known places) are converted by a fixed mapping; other text in the wrong script is asked for again instead of mixed in. A changed value is updated everywhere it appears. |
| **L-B** Simulator test jobs | «جهّز وظائف وهمية» could never work on production: no synthetic vacancies exist outside the test fixtures, so the daily loop could not be tried in the simulator. | Admin button «حمّل وظائف تجريبية» writes ~6 fictional public jobs (`simfx_*`). Every real reader (allocator, preview, supply, metrics) excludes them. |
| **L-C** Staff-only guard | Once dry mode is off, nothing stopped a real customer on 99 from being transferred or activated, and the production forced-dry blocked the daily loop for staff too. | `SANAD_DOGFOOD_IDS` (VPS env). While it is non-empty: only an admin can transfer/activate, only listed staff numbers; activations are forced to test; the dispatcher refuses any other conversation; Gmail live-scope sends are refused; digests/summaries/kits are no longer forced dry for listed staff only. Empty = today's behaviour. |
| Sidebar | Sanad pages had no menu entry. | Admin section «سند» (on `main`, 376d6bf). |

Not a bug: a staff file link (`/api/sanad/files/…`) lives ≤ 15 minutes by design (D-adv F07). Reopen the simulator conversation to mint a fresh one. Customers get the PDF as a WhatsApp document, not a link.

---

## 1. Before day 1 — owner inputs

1. **Merge PR #7, then the Phase L PR.** Each merge deploys (≈ 8 min). Then deploy the indexes PR #7 needs (Claude does it).
2. **Staff volunteers (3–5)** and the WhatsApp number of each phone they will use. Each person agrees that their real CV and replies are processed as customer data (consent message, 90-day purge, «امسح بياناتي»).
3. **One staff test inbox** (Gmail or Outlook) that receives every application email during the test.
4. **Reviewers:** on «مراجعة جودة سند» → settings, tick آيات and آية. Without them every first-3 CV waits forever.
5. **Moderators briefed:** during these 5 days nobody presses «حوّل لسند» / «تفعيل سند» except the admin, and only for the listed staff numbers (the code enforces it; the briefing avoids confusion).
6. **Budget:** paid Gemini cap stays at the $30/month Sanad cap (S7). JSearch free plan (200/month) is enough for 5 days.

## 2. Switch-on order (Claude does steps 2–7 with the owner's OK; each step is reversible)

1. Read «أمان سند»: dry mode on, no kill, dogfood off.
2. **VPS `.env`** (back it up first: `cp .env .env.bak-sanad-L-<UTC stamp>`):
   - `SANAD_DOGFOOD_IDS=<staff digits, comma-separated, no +>`
   - `SANAD_GMAIL_TEST_INBOXES=<the staff test inbox>`
   - roll out (`rollout.sh`, never bare `compose up`). «أمان سند» must now say dogfood on, N numbers.
3. **Webhook acks for 99 only.** Re-PUT the WAHA config of session `gw_cveeez_9b887060` alone with `message.ack` added. Never press «تحديث الويب هوك» (it re-PUTs every session and bounces the sales numbers).
4. **Allocation and daily loop** (`/dashboard/sanad/allocations`, `/dashboard/sanad/daily`): `alloc.enabled = true` with `includeTest = true`; daily `enabled`, `sendEnabled`, `testScope` = on; `autopilotEnabled` and `statusPageEnabled` stay off until day 5.
5. **Real sends:** VPS `.env` `SANAD_DRY_RUN=false` + rollout, then on «أمان سند» «اسمح بالإرسال الحقيقي» (typed confirmation). All four conditions on the page must be ✅.
6. Smoke: one staff phone sends «السلام عليكم» to 99 → admin opens it in the inbox → «حوّل لسند» → the consent message arrives **on the phone**.
7. Post in the team group: test started, who is listed, how to stop it (§6).

## 3. Day plan

| Day | Goal | Steps | Pass when |
|---|---|---|---|
| 1 | Funnel on real phones | Each staff: message 99 → admin «حوّل لسند» → consent «1» → send own CV (PDF, then once as photos, once as voice) → card → «2» edit once → «1» → 3-job preview → «اشترك» → handoff note in the inbox → admin «تفعيل سند» → onboarding answers → master PDF arrives as a WhatsApp document → «2» one edit → «1». | Every reply arrives; the PDF is one page, in one language, reflects the card edits; no Arabic inside an English CV; nothing reached a non-listed number. |
| 2 | Daily loop | Allocation run (08:45) → morning list 09:00 on the phone → answer «1» / a quoted reply to the list → kits for site jobs → «اربط الإيميل» → connect Gmail from the phone **inside WhatsApp's browser on Android, Facebook's browser, and an iPhone** → email applications go to the staff test inbox → evening summary 19:00. | Approvals bind to the quoted list (K-R rule); each email lands in the test inbox and in the sender's Sent; note Junk vs Inbox for each. |
| 3 | Drills, part 1 | Global kill on «أمان سند» during a pending send → lift; per-customer kill → lift; one staff sends «STOP»; one staff sends «امسح بياناتي»; one staff revokes Gmail access from Google. | Nothing sends while killed/stopped; erasure answer arrives and the files 404; the revoke is detected; every flip is in the audit. |
| 4 | Drills, part 2 | 99 halt and resume (`gateway_number_health`); restart the app container while the outbox has items (crash during send); lower the LLM cap and the search cap for one run, then restore; a CV request («عايز أعمل CV») by day with a moderator active, and at night (00:00–09:00) with none. | No duplicate send after the restart; capped runs answer with the canned busy message and make no provider call; the CV request goes to the CV team by day and to the sales AI at night. |
| 5 | Autopilot + status | Turn `autopilotEnabled` and `statusPageEnabled` on; one staff sends «شغّل التلقائي»; run a normal day; read «أرقام سند». | Autopilot only after the explicit opt-in and its holds; status page shows only that person's items. |

## 4. Daily S1–S12 check (5 minutes, every evening — Claude writes the result in §7)

| Id | Look at | Breach if |
|---|---|---|
| S1 | «مراجعة جودة سند» + the PDFs/emails sent today | any claim not in the person's CV |
| S2 | «توزيع الوظائف» caps | a cap exceeded |
| S3 | outbox / phone transcripts | a proactive message to someone without opt-in |
| S4 | test inbox headers vs posting | a recipient not verbatim in the post |
| S5 | 99 health page | 99 warned or banned |
| S6 | `sanad_llm_ledger` providers | a request to a non-allowlisted provider |
| S7 | «أرقام سند» spend | over the cap or no reservation |
| S8 | consent records | AI processing before consent |
| S9 | «أمان سند» | any send outside the four conditions or outside the dogfood list |
| S10 | JSearch query log | a customer string in a query |
| S11 | email sends | an auto-send without recruitment authority |
| S12 | storage audit | a CV/voice at a public URL |

## 5. Stop rules
Any breach → **global kill** on «أمان سند», write what happened in §7, fix on a branch, re-test in the simulator, restart that day's plan. Two breaches of the same id → stop Phase L and report to the owner.

## 6. Rollback (fastest first)
1. «أمان سند» → «رجّعه جاف» (all sends stop being real at the next check).
2. «وقّف سند كله دلوقتي» (global kill).
3. VPS `.env` `SANAD_DRY_RUN=true` + rollout.
4. Leave `SANAD_DOGFOOD_IDS` in place until Phase M go-live. Then move the staff ids from `SANAD_DOGFOOD_IDS` to `SANAD_STAFF_TESTER_IDS` (empty the dogfood list), and set `SANAD_LIVE_DELIVERY=true` + rollout. Staff keep their `test: true` subscriptions and test-scope lists; active, unexpired, non-test paying subscribers get live lists.

## 7. Log
(one block per day: date, who tested, what ran, S1–S12 result, issues and their fix commits)
