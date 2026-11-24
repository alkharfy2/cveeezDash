Read-only correctness review of newly written code. Do NOT edit files, do NOT run builds or tests. Read files only.

Context: `docs/sanad/PLAN.md` Phase H status block ("Rules later phases rely on") and Phase I (I1 tailoring, I2 outputs), `docs/sanad/DECISIONS.md` #25, #27, #29, #37, #38. Sanad applies to jobs from a customer's own Gmail. Area C turns one allocation (Phase H ledger) into a ready application: an input parser over the job post (cached brief: language, subject-line instruction, requested fields, keywords), a copy-only tailored selection of the customer's master clauses, a code-template email (≤ 120 words, post language) or apply-kit cover text, and the `sanad_tailored/{applicationId}` record that Phase J will send from.

Code to review (commits f39e381, cb39530 and later fixes):
- `src/lib/sanad/cv/`: job-brief.ts, job-vocabulary.ts, tailor-code.ts, coverage.ts, email.ts, requested.ts, kit.ts, segments.ts (templates), application.ts, store.ts (answers), clause-language.ts
- the relevant parts of `src/lib/sanad/jobs/parse.ts` and `src/lib/sanad/alloc/types.ts`
- tests: `src/lib/__tests__/sanad-cv-brief.test.ts`, `sanad-emu-cv-brief.test.ts`, `sanad-cv-tailor.test.ts`, `sanad-cv-email.test.ts`, `sanad-cv-kit.test.ts`, `sanad-emu-cv-application.test.ts`

Find real defects, each with a concrete input that produces a wrong result. Priorities:
1. **The job-post parser.** A real post (Egyptian Arabic, English or mixed) where the subject instruction, a requested field or a code to quote is invented, dropped or altered and still used; the post language misdetected so the email goes out in the wrong language; injection text in a post that changes the email.
2. **Requested fields (guardrail 11: never guess).** An email that states an expected/current salary, notice period or code the customer never gave; the onboarding salary floor appearing as an expected salary; a missing answer that doesn't hold the email.
3. **The application record.** A record marked `ready` while the master isn't approved, the posting changed, the customer stopped or erased, a gate or validator failed, or a translation is pending; an approval surviving a content change; two concurrent prepares producing two records or two PDFs; a PDF left in storage without a record; Phase J being able to send a `stale`, `needs_review` or `needs_answer` record.
4. **Tailoring.** A selection that drops an experience, reorders experiences, prints a clause twice, prints a clause in the wrong language without translation, or exceeds the page rule silently.
5. **Email quality and honesty.** Over 120 words, wrong grammar in a fixed template for a realistic headline, an employer named for a confidential post, the DECISIONS #29 promise broken (claiming to apply to a kit job).
6. Tests that pass for the wrong reason.

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes | major-rework>`
- Second line: `SAFE FOR PHASE J TO SEND FROM: <yes | no>` with one sentence why.
- `## Findings` — at most 15, most severe first: `### C<n> [critical|major|minor] <title>`, **Where** (file:line), **Input**, **Wrong result**, **Fix**.
Only raise critical or major when confident; uncertain items are minor. No praise.
