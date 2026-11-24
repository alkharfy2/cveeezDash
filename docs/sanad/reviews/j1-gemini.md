VERDICT: major-rework

## Findings

### G1 [critical] Autopilot consent hijacked by morning digest approval «1»
**Where**: `replies.ts` (`replyToDaily`) & `grammar.ts` (`autopilotReply`)
**Input**: Text `"1"` sent during working hours when today's morning digest is open and `conv.state.autopilot.offerSummaryId` matches today's summary.
**Wrong result**: In `replyToDaily`, `grammar.autopilotReply("1")` returns `"1"`. The condition `(businessYmd(opts.nowMs) === businessYmd(atMs) && a!.offerSummaryId === summaryIdFor(convId, businessYmd(atMs)))` evaluates to `true`. `replyToDaily` intercepts `"1"`, returns `{ autopilot: 'on', text: AUTOPILOT_ON }`, and short-circuits before reaching `replyToDigest`. Job #1 from today's digest is never approved, and automatic CV dispatch is enabled without informed consent.
**Fix**: Remove bare `"1"` from `autopilotReply` or require explicit phrasing such as `«شغّل التلقائي»`, or ensure `replyToDaily` never interprets `"1"` as autopilot activation while an open daily digest is awaiting user selection.

### G2 [critical] Pending bounce clarification hijacks multi-number digest replies and reports false bounces
**Where**: `replies.ts` (`replyToDaily`)
**Input**: Text `"1 2"` sent to approve jobs 1 and 2 from today's digest, while `conv.bounceClarify` remains set from a bounce query sent within the last 7 days.
**Wrong result**: `selection?.kind === 'numbers'` matches `"1 2"`. Because `selection.numbers.length === 2`, `n` evaluates to `null`. The handler enters the `else` branch, queries sent allocations across the past 7 days, and if `sent.length === 1`, executes `reportBounce` on that prior sent email and returns `BOUNCE_CONFIRMED`. Today's digest jobs 1 and 2 are dropped, and a legitimate previously delivered application is falsely recorded as bounced.
**Fix**: Restrict bounce clarification matching strictly to single numbers (`selection.numbers.length === 1`), clear `bounceClarify` upon delivery of any new daily digest, and give priority to today's open digest.

### G3 [critical] `replyToDigest` uses `digestIdFor` on `sanad_summaries`, preventing digest closure
**Where**: `store.ts` (`replyToDigest`)
**Input**: Any digest selection (e.g. `"1"`) sent after the 19:00 summary turn has committed.
**Wrong result**: `replyToDigest` looks up `db.doc('sanad_summaries/' + digestIdFor(convId, today))`. Summary documents in Firestore are keyed by `summaryIdFor(convId, today)` (as used throughout `replies.ts`), not `digestIdFor`. The document lookup returns `undefined`, so `summary?.status === 'built' && summary.turnCommittedAtMs <= opts.inboundAtMs` is never met. `replyToDigest` never returns `{ kind: 'closed' }` and executes `markApproved` on stale allocations after the daily run is already closed.
**Fix**: Import `summaryIdFor` from `./summary-store` into `store.ts` and use `summaryIdFor(convId, today)` when checking `sanad_summaries`.

### G4 [major] `autopilotCancel` fails on «الغي رقم 2» and «الغي كله»
**Where**: `grammar.ts` (`autopilotCancel`)
**Input**: Text `«الغي رقم 2»` or `«الغي كله»`.
**Wrong result**: `autopilotCancel` slices the prefix word and passes `"رقم 2"` to `digestSelection`. Unlike `bounceReport` and `outcomeReport`, it does not strip `^رقم\s+`, so `digestSelection("رقم 2")` fails the numeric regex and returns `null`. For `«الغي كله»`, `digestSelection` returns `{ kind: 'all' }`, which is rejected by `selection?.kind === 'numbers'`. Both return `null`, so the cancellation is ignored and the job application is dispatched automatically.
**Fix**: Strip leading `^رقم\s+` from the sliced text before calling `digestSelection`, and accept `{ kind: 'all' }` to cancel all pending autopilot items for the day.

### G5 [major] `bounceReport` and `outcomeReport` use ASCII `\d` and drop Arabic-Indic digits
**Where**: `grammar.ts` (`bounceReport` and `outcomeReport`)
**Input**: Text `«الإيميل رجع ٢»`, `«الميل رجع رقم ١»`, or `«رقم ٢ كلموني»` (using Arabic digits U+0661–U+0669).
**Wrong result**: In JavaScript RegExp, `\d` and `[1-9]` only match ASCII `0-9`. While `digestSelection` converts `[٠-٩۰-۹]` to ASCII digits, `bounceReport` and `outcomeReport` test raw text against `/^[1-9]\d*$/`, `/^رقم\s+([1-9]\d*)\s+رجع$/u`, and `/^رقم\s+(\d+)\s+كلموني$/u`. All bounce and outcome reports containing Arabic-Indic digits fail to match and return `null`.
**Fix**: Normalize Arabic-Indic and Persian digits (`[٠-٩۰-۹]`) to ASCII at the entry of `bounceReport` and `outcomeReport` before executing numeric regexes.

### G6 [major] Bare affirmative «اه» / «ايوه» / «نعم» in `outcomeReport` returns null
**Where**: `grammar.ts` (`outcomeReport`)
**Input**: Text `«اه»` or `«ايوه»` sent in response to the weekly outcome prompt.
**Wrong result**: `patterns` tests `value.startsWith(`${word} `)`, which requires a trailing space and a following number. Standalone single-word matching only checks `['محدش', 'لا', 'لسه']`. A bare `«اه»` falls through to `digestSelection('اه')`, returns `null`, and `replyToDaily` ignores the confirmation that an employer called.
**Fix**: Add `['اه', 'ايوه', 'نعم']` to the standalone word checks in `outcomeReport` to return `{ kind: 'called', numbers: [], explicit: true }`.

### G7 [major] `digestSelection` misses Egyptian negative «لأ» / «لاء» and rejects trailing punctuation or emoji
**Where**: `grammar.ts` (`digestSelection`)
**Input**: Text `«لأ»`, `«لاء»`, `«1.»`, or `«1 👍»` in response to the daily digest.
**Wrong result**: `digestSelection` only checks `['ولا واحدة', 'لا']`. Common Egyptian spellings `«لأ»` (with hamza) and `«لاء»` are not normalized to `«لا»` by `normalizeLoose`. Furthermore, `/^\d+(?:...)*$/` fails when input ends with trailing punctuation (`.`, `!`) or emojis (`👍`). The reply returns `null` instead of `{ kind: 'none' }` or `{ kind: 'numbers', numbers: [1] }`.
**Fix**: Add `'لأ'` and `'لاء'` to the `none` check in `digestSelection`, and strip trailing punctuation and emojis (`/[.!؟?،\s\p{Emoji}]+$/u`) before numeric validation.

### G8 [major] Standalone «لا» answering non-digest messages declines all open allocations
**Where**: `grammar.ts` (`digestSelection`) & `store.ts` (`replyToDigest`)
**Input**: Text `«لا»` sent while today's digest is open, in response to an unrelated onboarding, CV profile, or support question.
**Wrong result**: In `replyToDaily`, `outcomeReport('لا')` returns `{ explicit: false }`, which returns `null` before 19:00 (`!todayClosed`). The message falls through to `replyToDigest`. Because `digestSelection('لا')` returns `{ kind: 'none' }`, `bindDigestSelection` returns all digest items, and `replyToDigest` calls `releaseAllocation` on every reserved allocation, silently declining the customer's entire daily digest.
**Fix**: Route `{ kind: 'none' }` to `replyToDigest` only when conversation state confirms that the active prompt awaiting reply is the daily digest.

### G9 [minor] Assistant name «سند» in `jobs` phrase list misclassifies conversational text
**Where**: `grammar.ts` (`routingIntent`)
**Input**: Text `«شكرا يا سند»` or `«عايز cv يا سند»`.
**Wrong result**: `'سند'` is in the `jobs` phrase list. `phrase(text, jobs)` checks `padded.includes(" سند ")`, which matches any sentence addressing the assistant by name. A thank-you message is classified as `'job'`, and `«عايز cv يا سند»` is misclassified as `'mixed'` instead of `'cv'`.
**Fix**: Remove standalone `'سند'` from the `jobs` array in `grammar.ts`.

### G10 [minor] `menuChoice` and `cardReply` fail on Arabic-Indic numerals
**Where**: `grammar.ts` (`menuChoice` and `cardReply`)
**Input**: Text `«١»` or `«٢»` sent during onboarding menu selection or profile card confirmation.
**Wrong result**: `menuChoice` compares `value === String(n)` against ASCII `"1"`, `"2"`, etc., without converting Arabic-Indic digits. `confirm` in `cardReply` also only contains ASCII `'1'`. Egyptian users on standard mobile Arabic keyboards receive `null`.
**Fix**: Normalize Arabic-Indic digits (`[٠-٩۰-۹]`) to ASCII in `exactText` or `menuChoice` before evaluating menu options.
