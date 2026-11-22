Read-only correctness review of newly written code. Do NOT edit files, do NOT run builds or tests. Read files only.

Context: `docs/sanad/PLAN.md` v1.4, Phase F ("Funnel + onboarding", F1–F10) and `docs/sanad/DECISIONS.md` (#1, #8, #17, #20, #25–#31). Sanad is a job-application assistant inside this dashboard for Egyptian accountants and engineers. Phase F builds the customer conversation, transport-free, with a staff-only simulator as its first transport (gateway WhatsApp number 99 comes later, Phase E):
1. A routing question (job seeking vs. a CV to be made). CV requests, «معنديش CV», «الاتنين», «بكام» and conversations from a CVeeez ad go to human sales at once.
2. A versioned consent notice; NOTHING is analysed by AI before an affirmative reply (files that arrive early only wait).
3. CV intake (PDF ≤ 5 MB and ≤ 4 pages, ≤ 3 photos, typed text, voice ≤ 2 min via Groq), one free preview attempt per number (≤ 2 extraction attempts, ≤ 1 replacement upload), extraction into facts through Sanad's budgeted AI boundary (customer data only to non-training providers).
4. A profile card «انت: …» with ≤ 3 edit rounds; a fact counts only once confirmed.
5. A free preview of ≤ 3 matching vacancies where EXACTLY ONE carries a checked contact (site link first, else a verbatim apply email) and the other two carry none in text or payload; the approved pitch; «اشترك» → a human (never the sales AI).
6. Paywall mode: canned replies only, payment intents → a human, no LLM, no processing of new media.
7. After a (simulated) activation: onboarding questions and a versioned consent to apply.
8. STOP and «امسح بياناتي» in every stage; erasure revokes the customer's private files at once.
9. Persistence: one Firestore transaction per turn, fenced by a lease; inbound de-duplication; keyed (HMAC) ids for conversations and numbers.
10. Retention (F8): non-subscriber data physically purged ≤ 90 days after the last genuine customer message; «امسح بياناتي» purged on the next daily run; consents and events kept as hashed proof.
11. Customer forwards (F9, paid subscribers): only a code-verified verbatim job extract, with the customer's wrapper removed, may enter the shared job pool; everything else stays private to that customer.
12. A funnel report (F10) of counts and step medians for staff.

A wrong answer here means: a customer's CV reaches an AI before consent or reaches a provider that trains on inputs; a preview leaks more than one contact; a second free preview for the same number; a payment or subscription question answered by a bot instead of a human; STOP or erasure ignored in some stage; a turn's state lost or applied twice; a moderator-owned conversation answered by Sanad; or a real customer's CV processed in a "synthetic" simulator conversation.

Code to review (commits 361cb41 → 3911a44):
- `src/lib/sanad/funnel/` — types.ts (the contract), engine.ts, grammar.ts, copy.ts, profile.ts, onboarding.ts, cv-input.ts, extract.ts, preview-claim.ts, preview.ts, scrub.ts, ids.ts, store.ts, services.ts, runner.ts, sim-api.ts, fixtures.ts, purge.ts, report.ts, forwards.ts
- routes `src/app/api/cron/sanad-purge/route.ts`, `src/app/api/sanad/funnel-report/route.ts`
- the AI boundary changes for PDF documents: `src/lib/sanad/llm/types.ts`, `llm/budgeted.ts`, `llm/providers/anthropic.ts`, `llm/providers/gemini.ts`, `budget/tariffs.ts`
- `src/lib/sanad/match/pool.ts`; the `description` field in `jobs/normalize.ts` / `jobs/store.ts`; the `pool` option in `jobs/collect.ts`
- routes `src/app/api/sanad/sim/route.ts`, `src/app/api/sanad/sim/action/route.ts`, page `src/app/dashboard/sanad/sim/page.tsx`, rows in `src/lib/sanad/authz-matrix.ts`
- tests: `src/lib/__tests__/sanad-funnel-*.test.ts`, `sanad-llm-documents.test.ts`, `sanad-emu-preview*.test.ts`, `sanad-emu-funnel-flow.test.ts`

Find real defects, each with a concrete input or sequence that produces a wrong result. Priorities:
1. **Consent and data class.** Any path where a file, voice note or CV text reaches `transcribe` / `extractCv` / `applyCorrection` before consent; a customer-data request that can reach a provider with `trainsOnInputs` (including a "synthetic" conversation carrying non-fixture text); a document or image request not classed as customer data.
2. **The engine state machine.** A message sequence that lands in a wrong stage, loops, double-claims the preview, burns attempts without a provider call, skips the handoff for payment/subscription, lets Sanad answer while `owner === 'human'`, or ignores STOP / erasure. Grammar: a realistic Egyptian-Arabic or English message classified wrongly in a way that matters (a CV request routed to job seeking or the reverse; «وقف التحويل» read as STOP; a payment question treated as courtesy).
3. **The preview.** More than one contact in the returned items or the message text; a contact-bearing title, employer or reason that survives scrubbing; a vacancy shown that the preview rules exclude; budget pool or search parameters wrong (S10: canonical ids only).
4. **Persistence and purge.** Lost or duplicated turns under retries and concurrency; a lease that can be stolen mid-turn; erasure that leaves the old subject's files readable or never purged; a retention purge that misses data, purges a subscriber, or fires early/late; reset that deletes another staff member's data; ids that can collide or be reversed; a forward whose customer text reaches the shared pool.
5. **Routes.** Missing admin checks, access to another admin's simulator conversation, unbounded uploads or reads, error responses that echo internals.
6. Tests that pass for the wrong reason.

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes | major-rework>`
- Second line: `SAFE FOR THE OWNER TO TRY IN THE SIMULATOR: <yes | no>` with one sentence why.
- `## Findings` — at most 15, most severe first: `### F<n> [critical|major|minor] <title>`, **Where** (file:line), **Input**, **Wrong result**, **Fix**.
Only raise critical or major when confident; uncertain items are minor. No praise.
