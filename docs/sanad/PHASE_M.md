# Phase M — «استكمال الـ CV» (CV completion interview)

Decisions: `DECISIONS.md` Round 19, #91–#96 (owner «نفذ المقترحات», 2026-12-10). Branch `feat/sanad-phase-m`, on top of batch 2 (`fix/sanad-muse-dec9-b2`).

## Why
The second Muse test (Dec 9) produced a master CV with only:
- a name, a title and a city;
- two jobs with one bullet each;
- education and skills.

It had no summary, no contact details, no languages and no courses.

The master is a verbatim copy of what the customer sent (#38), and nothing asked for the gaps. The renderer is already the paid-CV engine (cv-v2). The same CV with full content renders well; samples are in `C:\Users\Alkha\Documents\sanad-test\templates\` (A classic = current, B canadian-clean, C executive-bars, D executive).

A separate gap: an agricultural engineer's CV got `track: null`, so the conversation went to a human with reason `no_track` before payment.

## Work items
| Item | What | Who | State |
|---|---|---|---|
| M-A | 5 engineering roles: `eng_agri`, `eng_telecom`, `eng_interior`, `eng_automation`, `eng_industrial` (#95). JSearch/Wuzzuf/boards search agri + telecom; Bayt all 5. | Codex, Claude review | done (a0f48582) |
| M-B | Interview after onboarding, before the first master render (#91, #93): gaps by code (`cv/gaps.ts`), ≤10 prompts, «تخطي», voice, early end; drafted tasks/summary with «1 تمام / 2 عدّل / 3 شيلهم» and origin `customer_approved` (#92); one render at the end; content gate; languages on one line and courses after education (#94). | Codex, Claude review | done (329fbff2, 94bf4260) |
| M-C | Template samples A–D for the owner to pick (#94). Default stays `classic-professional`. | Claude | samples rendered; A checked with the M-B layout |
| M-D | Third Muse test covering batch 1 + batch 2 + Phase M (#96), new number, PDF CV. | Owner + Muse | after deploy |

## Searches (#95), Dec 10 numbers
- JSearch: 10 roles × 2 cities = 20 requests per run → 24 with agri + telecom. Runs Sun–Thu ≈ 22/month ≈ 530 of 1,200.
- Bayt (Apify): one start URL per role, so +5.
- Wuzzuf (Apify): +2.

## Open questions
None. Template A confirmed by the owner (#97). Phase M merges after stage 1 of the adversarial review (#98).

## Review notes (Claude, M-A and M-B)
- M-A: Codex let sector words beat function roles ("Quality Control Engineer" became automation). Fixed with a two-pass `classifyRole`: function roles first, the new specialties only when nothing else matched. «control engineer» is skipped next to quality/document/cost/project control. 15 regression titles are in `sanad-normalize.test.ts`.
- M-B: Codex's first suggestion validator rejected 6/6 real Gemini drafts; it used a closed list of task words. It was rewritten to reject only what is not in the customer's data: companies, numbers, dates, credentials, grades, and Latin names absent from the source. Real drafts: 6/6 accepted. The invented-content tests still reject.
- Copy: a one-time intro before the first question; the contact question names only the missing item; the suggestion heading says whether it is tasks for a job or a summary.
- `master_thin` is logged on every sent version that still misses core sections, edits included.
- A new CV as a PDF or image mid-interview replaces the source; the rebuilt master keeps `interviewDone`, so it is not interviewed again. A CV pasted as text mid-interview is read as the answer to the current question.

## Codex review (Dec 10), 7 findings, all fixed
1. Arabic grades («تقدير جيد», «جيد جدا», «ممتاز») and «شركة X» with X not in the CV now fail, in summaries too. Bare «تقدير» stays allowed (تقدير الكميات). A bare Arabic name without «شركة» (e.g. «مع أوراسكوم») cannot be caught by code; customer approval (#92) is the guard there.
2. Numbers in a tasks suggestion must come from that job's own lines. Summaries may use the whole CV plus the card years.
3. When the remaining questions are not more than the unoffered core gaps, only core gaps are asked. Summary can no longer be squeezed out by the cap.
4. If the summary draft fails, Sanad asks the customer for their own two-line summary instead of dropping it.
5. Card years now reach approval re-validation. Before, an approved "5 years" summary was rejected.
6. Generic «الشركة/للشركة», "the company" and «مجموعة من» are allowed.
7. Software/test/QA/RPA automation titles no longer map to `eng_automation` unless PLC/SCADA/DCS/industrial/instrumentation is in the title. "Executive Process Automation Engineer" → null.

## Log
- 2026-12-10: decisions recorded; M-A sent to Codex; M-C samples rendered; M-B brief written.
- 2026-12-10: M-A and M-B reviewed and committed; rebased onto main (PR #44); unit 170/170, emulator funnel flow updated.
