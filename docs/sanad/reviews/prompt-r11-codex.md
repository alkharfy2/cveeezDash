You are a critical senior reviewer of a delivery plan. Read-only: do NOT edit files, do NOT run builds or tests. Read files only.

Review `docs/sanad/PLAN.md` v1.2. Since your round 10 review (`docs/sanad/reviews/r10-codex.md`, findings W1–W15) two things changed:
(a) v1.2 applies your W1–W15 and Gemini's X1–X12 (`docs/sanad/reviews/r10-gemini.md`); §10 says what was accepted/rejected and §10.1 maps each id to a section.
(b) New owner decisions DECISIONS.md #30–#31: Sanad no longer gets its own number/container. It runs INSIDE the existing gateway (WAHA) session of number 99, which stays a sales number too. Sanad owns only new conversations (or ones handed to it); a CV request hands off to the normal sales flow (moderator by day, the existing sales AI at night); payment is handled in the same conversation and a moderator presses «تفعيل سند». Phase E was rewritten for this.

Read: `docs/sanad/DECISIONS.md` (#1–#31 override the brief; label any challenge "CHALLENGES DECISION #n" with evidence), and the real gateway code the new Phase E depends on: `src/app/api/waha/webhook/route.ts`, `src/lib/gateway/gateway-autosend.ts`, `src/lib/gateway/gateway-ai.ts`, `src/lib/gateway/save.ts`, `src/lib/gateway/waha-client.ts`, plus `src/lib/sanad/**`.

Your job:
1. **Regression:** list only W1–W15 that v1.2 does NOT resolve or resolves wrongly.
2. **New Phase E on 99 against the real code:** can the webhook really route a Sanad-owned conversation without the sales AI draft, heat classification, distribution, public R2 media upload or history sync touching it? Is the ownership rule (new conversations only) implementable with how gateway conversations are created/assigned today? Does sharing `claimNumberSendSlot` work for Sanad's replies (inbound-triggered, often by day when the AI shift is off)? What breaks for sales on 99 (moderators, commissions, distribution, campaigns, follow-ups, opt-out)? Is the 99-week gate measurable?
3. **Anything still missing** that would let a real customer get a message without opt-in, an employer get an invented claim, a fake job be sent from a customer's Gmail, a cap be breached, sales on 99 be harmed, customer data reach a training provider, or a commit switch Sanad on.
4. **Is v1.2 good enough to start Phase B?**

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes | major-rework>`
- Second line: `READY FOR PHASE B: <yes | no>` with one sentence why.
- `## Unresolved from round 10` — ids with one line each (or "none").
- `## New findings` — up to 12, most severe first: `### Y<n> [critical|major|minor] <title>`, **Where**, **Problem**, **Evidence** (quote or file:line), **Fix** (exact text change).
Only raise a critical or major if you are confident; mark uncertain items minor. No praise.
