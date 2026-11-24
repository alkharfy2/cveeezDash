Read-only correctness review of newly written code. Do NOT edit files, do NOT run builds or tests. Read files only.

Context: `docs/sanad/PLAN.md` §1.2 S1 ("zero invented claims reach an employer") and Phase I (I3 claim validator, I4 PDF gate), `docs/sanad/DECISIONS.md` #37, #38, #43. Sanad applies to jobs from a customer's own Gmail with a tailored CV and email. Everything an employer reads must be provably built from the customer's approved master clauses, the job post, onboarding answers or fixed templates. Area B is the code that decides this: a provenance validator over composed text, a validator over the mapped CV, a two-engine PDF gate (pdf.js geometry + poppler text) and the per-piece check of model-written text.

Code to review (commits 6eabef1, 00bed77, 1aabb97 and later fixes):
- `src/lib/sanad/cv/`: segments.ts, claim-scan.ts, validate.ts, validate-cv.ts, pdf-gate.ts, pdf-poppler.ts, labels.ts, model-piece.ts, model-layer.ts, model-provider.ts, translate.ts, clause-language.ts, selection-to-cv.ts (generated pieces, approved translations, `printedFields`)
- tests: `src/lib/__tests__/sanad-cv-validate.test.ts`, `sanad-cv-validate-cv.test.ts`, `sanad-cv-pdf-gate.test.ts`, `sanad-cv-pdf-poppler.test.ts`, `sanad-cv-pdf-gate-render.test.ts`, `sanad-cv-model-layer.test.ts`, `sanad-cv-translate.test.ts`

Find real defects, each with a concrete input that the code ACCEPTS although an employer would read a claim the customer never made (or, second priority, that the code wrongly BLOCKS for a common Egyptian CV). Priorities:
1. **Validator bypasses.** A composed text, a model piece or a printed CV field carrying a new employer, title, seniority, degree, certificate, tool, skill, number, date, percentage, URL or contact, that passes: via normalisation (NFKC, digits, Arabic letter folding, stemming), Unicode tricks (homoglyphs, combining marks, bidi/zero-width, Arabic presentation forms), token boundaries (claims split or merged across segments), the neutral-word list, a citation that covers a word in a different sense, approved translations used as support, or an exception path that returns ok.
2. **CV-level gaps.** A string the renderer prints that `printedFields` / the exhaustive walk doesn't cover (pickBilingual fallbacks, custom blocks, titles, links), so an unvalidated string reaches the PDF.
3. **PDF gate.** A rendered PDF with text added, removed, reordered between strings or duplicated that both engines accept; the poppler letter-level match accepting a different word order or a missing word; a label line hiding content; engine errors that pass; temp files left behind.
4. **Model layer.** Cache reuse that serves a piece validated against a different selection or master; a rejected piece that still prints; the kill switch not stopping calls; customer data sent with `dataClass: 'public'`.
5. **Translation.** A translation printed without approval, or approved with a changed claim the code checks miss.
6. Tests that pass for the wrong reason (planted cases that fail on an unrelated violation).

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes | major-rework>`
- Second line: `S1 HOLDS FOR THE CODE PATHS REVIEWED: <yes | no>` with one sentence why.
- `## Findings` — at most 15, most severe first: `### B<n> [critical|major|minor] <title>`, **Where** (file:line), **Input**, **Wrong result**, **Fix**.
Only raise critical or major when confident; uncertain items are minor. No praise.
