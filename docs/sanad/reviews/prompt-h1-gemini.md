Correctness review of newly written TypeScript. The files are inlined below; review only them.

Context: Sanad is a job-application assistant for Egyptian accountants and engineers. Two parts are under review (you get one part per run):
- **Part A — an input parser over public job posts** (`requirements-extract.ts`, with `vocab.ts` for the ids and schema and `places.ts` for the gazetteer). Code-only extraction of a post's HARD requirements (gender, military service, nationality, experience min/max, certificate any-of groups, residency, unmapped wording) and skills, from Egyptian-Arabic and English text. The raw text is not stored, so a miss is permanent. Preferred wording («يفضل», "is a plus") is not a requirement.
- **Part B — a matching core** (`match/*.ts`). It checks a customer profile against a vacancy and returns pass, fail or unknown. Unknown means either the customer is asked, or the job lacks data, and in both cases it blocks allocation. A confidential employer always needs the customer's approval. Location matches the metro area unless the customer restricts it. It also scores 0–100 with Arabic reasons and ranks deterministically.

A wrong answer means a customer is applied to a job they don't qualify for, or a qualified customer loses a job, or the same inputs rank differently.

Find real defects. Each needs a concrete input (a post sentence, or a profile/job pair) and the wrong output it produces. Check especially:
- Arabic normalisation: ة/ه, أ/ا, ى/ي, hamza, tatweel, Arabic-Indic digits, attached و/ب/ل prefixes, «،».
- Preferred vs required.
- Age read as experience.
- OR-groups of certificates.
- Determinism.
- Old data without the new fields.

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes | major-rework>`
- `## Findings` — at most 10, most severe first: `### X<n> [critical|major|minor] <title>`, **Where** (file + function), **Input**, **Wrong result**, **Fix**.
Only raise critical or major when confident. Do not report style. No praise.
