You are reviewing a TypeScript change (Next.js 15 + Firebase Admin Firestore) for correctness: check that the code meets the specification below. Report only real defects you can point to in the inlined code, with file + the exact code line, why it is wrong, and the concrete input or timing that triggers it. Do not report style. If unsure, say "unsure" and why. Rank critical / major / minor. If you find nothing, say so.

## Specification (Sanad module, Phase K task K-T2 — human quality review)

Sanad tailors a CV + email (or an "apply kit" the customer sends themselves) for each job and sends it from the customer's Gmail after the customer approves the job in a morning digest. Brief rule G12: hold each customer's **first 3** CVs plus a **5% random sample** for a person to review **before sending**.

1. A tailored record (`sanad_tailored/{applicationId}`) gets status `needs_review` with `reviewReasons` (`first_three` — fewer than 3 earlier `ready` records of this customer; `sample` — a deterministic hash of the application id under `samplePct`; `master_unverified`; `translation`). The customer's digest reply «1» approves the allocation but never clears a review.
2. Only a reviewer (configured uids in `sanad_config/review`, or an admin) may decide. **Approve** binds to the exact `contentHash` the reviewer saw: the record becomes `ready` with `approval.by = 'reviewer'`. That approval must survive a re-preparation that produces byte-identical content, and must NOT carry over to different content. **Reject** (fixed reason enum) blocks the record (`review_rejected`, a stable block) and releases the allocation (`review_rejected`, not re-offered); a retry of a rejection is harmless.
3. Nothing is sent unreviewed: the mail queue and the evening kit delivery require `status === 'ready'` and a matching approval hash (existing code). With no reviewer configured or on duty, items simply wait.
4. Kits are delivered in the 19:00 summary; reviewers work 10:00–18:00. A kit still under review at the summary keeps its allocation slot **once**, until the next working day's summary (`kitHeldForYmd` + `deliverDeadlineMs` moved to the start of the day after that working day), and the summary says items are still being reviewed. The next summary must include the kit once it is approved (its digest is the original day's digest).
5. The summary also counts today's approved emails still under review and today's review rejections.
6. The review log keeps ids and enums only (it outlives data erasure).
7. The API admits only admins or configured reviewers (they see customer CVs); config changes are admin-only.

## What to check
- Any path where a `needs_review` item is sent or delivered without a reviewer approval of the same bytes.
- Any path where a reviewer approval is applied to content the reviewer did not see.
- Firestore transaction rules (reads before writes), races between two reviewers, between a reviewer and a re-preparation, and between a rejection and the release.
- The kit hold: off-by-one days (Cairo time, working days Sun–Thu), double extension, held kit never delivered, or a held kit delivered twice.
- The first-three count: can it stay stuck forever, or be bypassed?
- Anything in the tests that does not prove what its title claims.

Files: the unified diff of existing files, then the new files in full.
