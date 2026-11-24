Read-only correctness review of newly written code. Do NOT edit files, do NOT run builds or tests. Read files only.

Context: `docs/sanad/PLAN.md` Phase I ("Tailor + validate + PDF") and `docs/sanad/DECISIONS.md` #4, #37, #38, #43. Sanad is a job-application assistant inside this dashboard for Egyptian accountants and engineers. Phase I area A is the **master CV**: an input parser that copies a customer's own CV (PDF, photo, text or voice transcript) into numbered clauses through a model, then checks in code that each clause is verbatim in the CV's text layer; customer corrections arrive as edit operations; the result is stored versioned and hash-bound, rendered to PDF, sent on WhatsApp and must be approved («1 تمام») before the customer becomes `active`. Tailored CVs (other areas) are built only from these clauses, so a wrong clause here reaches employers.

Code to review (commits 1b35672, d5162f2 and later fixes):
- `src/lib/sanad/cv/`: types.ts, wire.ts, verbatim.ts, dates-cv.ts, structure.ts, master.ts, extract-master.ts, correct-ops.ts, correct-master.ts, store.ts, store-pdf.ts, render-master.ts, selection-to-cv.ts (the mapping + `printedFields`)
- `src/lib/sanad/funnel/`: prepare-cv-input.ts, master-services.ts, and the master parts of engine.ts (`upgradeFunnelState`, `sendMaster`, `enterActive`, `masterAnswer`), types.ts, grammar.ts (`masterReply`), runner.ts, store.ts, sim-api.ts, purge.ts (master deletion)
- gateway document path: `src/lib/sanad/gateway/dispatch.ts` (document entries), `src/lib/gateway/waha-client.ts` (`sendWahaFileGuarded`), `src/lib/gateway/sanad-bridge.ts`
- tests: `src/lib/__tests__/sanad-cv-master.test.ts`, `sanad-cv-dates.test.ts`, `sanad-cv-correct.test.ts`, `sanad-cv-render-map.test.ts`, `sanad-emu-cv-master.test.ts`, `sanad-funnel-master.test.ts`, `sanad-emu-funnel-flow.test.ts`, the document cases of `sanad-emu-gateway-dispatch.test.ts`

Find real defects, each with a concrete input that produces a wrong result. Priorities:
1. **Verbatim check of the input parser.** A model answer that changes the customer's claim (an employer, date, number, title, skill) yet is marked `verbatim: true`; normalisation that equates different claims (digits, Arabic letter folding, punctuation removal joining tokens); a reversed-PDF-line fallback that accepts text that isn't there; truncation that keeps a changed meaning.
2. **Corrections.** An operation list that changes a clause the customer didn't mention, leaves an orphan or a dangling id, merges two experiences, or marks invented text as `verbatim: true`.
3. **Approval binding.** Any path where a customer becomes `active` (or allocation can run) without an approval bound to the current master hash and an active, subject-owned PDF; a stale approval surviving a new extraction or correction; a race between approve and a correction.
4. **Privacy.** A master PDF or CV text reaching a public URL, a log, a non-subject reader, a non-allowlisted model provider, or a document send with a URL; erasure/retention leaving master data behind.
5. **The document dispatch.** A path where the file is sent without the final guard, sent twice, sent after STOP/erasure/revocation, or retried after an ambiguous transport call.
6. **Funnel regressions.** An existing funnel path (consent, card, paywall, onboarding, handoff, renewal, return to Sanad) that now behaves differently, or the engine mutating its input state.
7. Tests that pass for the wrong reason.

Output, English markdown only:
- First line: `VERDICT: <ready | needs-changes | major-rework>`
- Second line: `SAFE FOR STAFF TESTING (dry): <yes | no>` with one sentence why.
- `## Findings` — at most 15, most severe first: `### A<n> [critical|major|minor] <title>`, **Where** (file:line), **Input**, **Wrong result**, **Fix**.
Only raise critical or major when confident; uncertain items are minor. No praise.
