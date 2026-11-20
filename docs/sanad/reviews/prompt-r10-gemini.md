You are a critical senior reviewer of a delivery plan for "Sanad", a WhatsApp job-application assistant for Egyptian engineers and accountants, built inside an existing Next.js + Firestore dashboard.

The files below are inline: PLAN.md (v1.1 draft), DECISIONS.md (owner decisions #1–#29 — they override the brief; do not re-argue them unless there is a concrete safety problem, then label "CHALLENGES DECISION #n" with evidence), and SANAD_BRIEF.md (the original brief).

What changed in v1.1: the owner rejected v1.0's manual job intake. Now jobs come automatically from search APIs (JSearch primary — measured in §0: ≈12 fresh vacancies/day/track but only ≈2% (accounting) / ≈12% (engineering) carry an apply email), there is no moderator job review (code checks only, S11), jobs without an email become "apply kits", and the customer funnel (CV → «انت:» profile card → confirm → 3-job free preview with contact shown on one → pitch → payment handoff → paid flag → paywall mode) is built right after supply, first in a staff-only simulator.

Review for:
1. Product logic: does the funnel make sense for a customer in Egypt on WhatsApp? Will the free preview + pitch convert, or does something leak value or confuse? Is the apply-kit offer worth 990 EGP for accountants given ≈2% email jobs?
2. Gaps that would let a fake/scam job be sent from a customer's Gmail now that no human reviews jobs.
3. Anything under-specified or untestable in Phase B (JSearch connector, budget, cache, Arabic relative dates, gazetteer, automatic merging) and Phase F (funnel, consent, paywall, 90-day purge).
4. Cost exposure: free previews for non-buyers under a 30 USD/month LLM cap and a JSearch request budget.
5. Is the execution order (B → D → F+G → E → H → I → J → K → L → M) right?

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes | major-rework>`
- Second line: `READY FOR PHASE B: <yes | no>` with one sentence why.
- `## Findings` — up to 12, most severe first: `### X<n> [critical|major|minor] <title>`, **Where**, **Problem**, **Fix** (exact text change).
- `## Cuts` — up to 3 things to remove or defer to ship faster without lowering safety.
Only raise a critical or major if you are confident; mark uncertain items minor. No praise.
