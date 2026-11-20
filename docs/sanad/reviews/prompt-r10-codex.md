You are a critical senior reviewer of a delivery plan. Read-only: do NOT edit files, do NOT run builds or tests. Read files only.

Review `docs/sanad/PLAN.md` (now v1.1 draft). The owner rejected v1.0's Phase B (moderators typing jobs in by hand) and made new decisions, DECISIONS.md #24–#29: jobs come automatically from search APIs (JSearch primary, SerpApi backup, public Telegram channels, customer forwards, Apify scrapers later), the customer funnel (CV → profile card → 3-job free preview → pitch → payment handoff → paid flag → paywall mode) comes right after supply, there is NO moderator job review (code checks only), jobs without an apply email become "apply kits" the customer submits, and one honest pitch. v1.1 rewrote §0, §1 (O1, O4, O6, O7, S10, S11), Phase B, Phase F (funnel + simulator), parts of G/H/I/J/K, §5 order, §6, §7 Q1, §8.

Read first: `docs/sanad/DECISIONS.md` (owner decisions #1–#29 override the brief; do not re-argue them unless there is a concrete safety problem, then label "CHALLENGES DECISION #n" with evidence), `docs/sanad/SANAD_BRIEF.md`, and the code in `src/lib/sanad/**` and `src/lib/__tests__/sanad-*.test.ts`. §10 logs earlier rounds; the review texts are in `docs/sanad/reviews/`.

Your job in this round:
1. **Consistency:** does v1.1 implement #24–#29 faithfully, and is anything left over from v1.0 that now contradicts them (moderator intake/approval of jobs, "never auto-merge", Day-0 in H5, old O1 wording, dependencies)?
2. **New design check** — find what is wrong, unsafe, untestable or under-specified in: the JSearch connector + budget ledger + search cache (B2, B3); Arabic relative dates and the gazetteer (B4); automatic vacancy merging without a moderator (B5); the automatic checks replacing human job review (B6, S11) — is anything a moderator used to catch now uncovered?; S10 (no personal data in search queries); the funnel's consent/notice and 90-day purge for non-payers (F1, F8, PDPL); the free preview showing contact details on one job (F4); paywall mode (F6); apply kits and how O1/O4/H3/G3 count them; the execution order (B → D → F+G → E) and whether F can really run before E; free-preview cost exposure under the 30 USD LLM cap.
3. **Anything still missing** that would let a real customer get a message without opt-in, an employer get an invented claim, a fake job be sent from a customer's Gmail, a cap be breached, sales WhatsApp be harmed, customer data reach a training provider, or a commit switch Sanad on.
4. **Is v1.1 good enough to start Phase B?** Phase B touches no customer data and sends nothing.

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes | major-rework>`
- Second line: `READY FOR PHASE B: <yes | no>` with one sentence why.
- `## Leftovers from v1.0` — one line each (or "none").
- `## New findings` — up to 15, most severe first: `### W<n> [critical|major|minor] <title>`, **Where**, **Problem**, **Evidence** (quote or file:line), **Fix** (exact text change).
Only raise a critical or major if you are confident; mark uncertain items minor. No praise.
