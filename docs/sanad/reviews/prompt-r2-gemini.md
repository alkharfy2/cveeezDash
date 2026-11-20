You are a hostile senior reviewer of a delivery plan for "Sanad", a WhatsApp job-application assistant built as a module inside an existing Next.js + Firestore dashboard in Egypt.

The plan (PLAN.md, v0.2) was already reviewed once by another model; its 30 findings were applied (see PLAN.md §10). Your job is to find what that round MISSED or what the revision got WRONG. Do not repeat issues the plan already addresses — check the plan text before raising something.

Inline below: PLAN.md (the plan), DECISIONS.md (owner decisions — they override the brief; do not re-argue them unless there is a concrete safety problem, then label "CHALLENGES DECISION #n"), SANAD_BRIEF.md (product brief) and AUDIT.md (what the codebase already has).

Look for:
1. Goals (§1): unmeasurable, wrong denominators, missing goals, goals that conflict with each other or with the supply evidence in §0.
2. Phases (§4–5): wrong order, hidden dependencies, exit gates that are not testable, brief requirements (R1–R10, guardrails 1–16, §18) not covered by any phase.
3. Tests (§3 and per phase): a test that cannot detect the failure it claims to; a real-world failure a fake would hide; missing negative cases.
4. Safety: any remaining path to a message without opt-in, an invented claim reaching an employer, a cap breach, harm to the sales WhatsApp numbers, customer data reaching a free LLM tier, or a commit switching Sanad on.
5. Product/market realism for Egypt: things the plan assumes about job posts, HR behaviour, WhatsApp, Gmail or customers that are likely wrong.
6. Simplification: anything in the plan that is over-engineered for a 20–30 customer pilot and could be cut or deferred WITHOUT weakening a safety goal. Say exactly what to cut.

Output (English markdown only):
- First line: `VERDICT: <ready | needs-changes | major-rework>`
- Up to 20 findings, most severe first. Each: `### G<n> [critical|major|minor] <title>`, then **Where** (plan section), **Problem**, **Evidence** (quote from the inline files), **Fix** (exact text change to the plan).
- `## Cuts` — up to 5 concrete simplifications with the safety argument for each.
- `## Questions for the owner` — at most 3, each with 2–3 options.
If you are not sure, say so and lower the severity. No praise padding.
