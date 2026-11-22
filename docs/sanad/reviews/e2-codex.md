VERDICT: needs-changes

## Fix verification

- **Trigger-based STOP/erasure fence:** PARTLY — inbound replies carry their input time, but transfer/return replies use millisecond action times against second-rounded control times. A later STOP can therefore permit an earlier reply (`src/lib/sanad/funnel/runner.ts:72`, `src/lib/sanad/gateway/dispatch.ts:171`; N1).
- **Guard after presence/typing:** FIXED — the adapter checks immediately before POST. Its `check(false)` does not claim another slot or reserve again; ordinary aborts cancel or requeue the entry.
- **Stable number-health check:** FIXED.
- **Missing-pepper dispatch gate:** FIXED.
- **Campaign final revalidation:** PARTLY — STOP during a slot claim is caught, but STOP during the subsequent typing dwell still permits delivery (`src/lib/gateway/campaign-engine.ts:548`, `src/lib/gateway/waha-client.ts:385`). Pass the guard into the transport.
- **Follow-up opt-out/STOP recheck:** FIXED.
- **Handoff runtime/session gates:** PARTLY — switching the session off during sales-AI generation still permits its eventual send. The gate runs before generation; the send does not recheck it (`src/lib/gateway/sanad-handoff.ts:94`, `src/lib/gateway/gateway-ai.ts:331`).
- **Unanswered sales-AI handoff becomes a queue item:** FIXED for normal declines and failures.
- **Phone-echo identity/privacy:** PARTLY — handoff commits human ownership before its announcement sends. Even a matching echo then fails `owned && isSanadEcho` and is saved as ordinary phone content. With a null transport ID, the fallback mirror never replaces that document (`src/lib/gateway/save.ts:538`).
- **Phone-media privacy:** PARTLY — public upload is prevented, but the attachment has no private-storage transition or retry path (`src/lib/gateway/save.ts:543`; N5).
- **Controls independent of the routing gate, including captions:** PARTLY — suppression markers and webhook exclusions work, but an off gate still creates no control work. Erasure revokes the subject without scheduling rotation/purge (`src/lib/gateway/save.ts:304`, `src/lib/gateway/save.ts:352`; N4).
- **Unavailable LID inventory blocks entering live mode:** FIXED.
- **Monotonic input sequence/order:** PARTLY — sequence allocation is atomic, but limiting precedes sorting. With 101 pending items, an excluded `seq=1` can be processed after selected later inputs (`src/lib/sanad/gateway/worker.ts:35`).
- **Pre-erasure work skipped; controls never stale:** PARTLY — older CVs no longer block erasure, but the timestamp barrier also consumes later inputs in the same second (`src/lib/sanad/gateway/worker.ts:73`; N2).
- **Session-off controls-only worker:** PARTLY — ordinary processing is suppressed, but its retained page can permanently hide controls (N3). Also, switching off during the first long turn does not prevent subsequent ordinary turns because mode is read once (`src/lib/sanad/gateway/worker.ts:41`).
- **Transient media-fetch retries:** FIXED for the production fetcher’s `null` failure result.
- **Production-off read-cost fixes:** PARTLY — trivial AI messages and ordinary inbox eligibility now avoid their added reads. Unconditional reads remain for reminders (`src/lib/whatsapp/stage-follow-up-run.ts:179`) and gateway transcription (`src/lib/transcribe-message.ts:50`); campaigns gain another read in this commit (N6).
- **Purge copied handoff notes:** PARTLY — existing notes are tombstoned, but routing can capture `entry.noteAr`, wait while purge finishes, then create the missing note from that stale value (`src/lib/gateway/sanad-handoff.ts:102`). Fresh notes are also over-purged (N7).
- **Live handoff refreshes the return button:** FIXED.

## New findings

### N1 [major] Moderator replies escape a later control within the same second

**Where:** `src/lib/sanad/funnel/runner.ts:72`; `src/lib/sanad/gateway/dispatch.ts:165`.

**Input:** Transfer/return queues a reply at `10:00:00.100`. STOP arrives at `.500`, carrying WhatsApp timestamp `10:00:00.000`, before the final send guard.

**Wrong result:** `.100 > .000`, so the reply sends after STOP. `optedOut` does not block it because a STOP marker exists. Before this change, the later server-side `stopRequestedAtMs` cancelled it.

**Fix:** Fence every reply kind using an authoritative control generation/input sequence, including moderator actions.

### N2 [major] Erasure consumes subsequent fresh-start input

**Where:** `src/lib/sanad/gateway/worker.ts:73`.

**Input:** Erasure has sequence 20; a new CV has sequence 21. Both carry the same second-rounded WhatsApp timestamp.

**Wrong result:** The CV transitions directly from `pending` to `skipped/erased`, although it follows erasure. Redelivery cannot recover it.

**Fix:** Persist the erasure’s input sequence and skip only inputs preceding or equal to that sequence.

### N3 [major] Controls-only mode can make controls permanently unreachable

**Where:** `src/lib/sanad/gateway/worker.ts:35`; `src/lib/sanad/gateway/worker.ts:62`.

**Input:** Queue 100 ordinary items and a STOP/erasure whose document ID falls beyond their query page, then switch the session off.

**Wrong result:** Every invocation reads and retains the same 100 ordinary items. The control never runs; ordinary items cannot age out because `continue` precedes stale handling.

**Fix:** Persist control kind and select controls directly in sequence order while off. Apply ordering before pagination and ensure retained ordinary work cannot monopolize scanning.

### N4 [major] Off-gate erasure leaves the active subject revoked

**Where:** `src/lib/gateway/save.ts:304`; `src/lib/gateway/save.ts:344`; `src/lib/gateway/save.ts:352`.

**Input:** An established conversation requests erasure while routing is off. Re-enable routing and submit a fresh CV.

**Wrong result:** Erasure revoked the current subject but created no work to rotate it or schedule purge. The fresh CV uses that same subject, gets `subject_revoked`, and repeatedly fails instead of starting afresh.

**Fix:** Persist durable control work and the deletion obligation independently of routing. Complete subject rotation before ordinary processing resumes.

### N5 [major] Phone-media protection strands the attachment

**Where:** `src/lib/gateway/save.ts:543`; `src/lib/gateway/save.ts:575`; `src/app/api/waha/webhook/route.ts:114`.

**Input:** A person sends an image/document from the phone while Sanad owns the conversation.

**Wrong result:** Saving removes `mediaPending`, suppresses fetching, creates no private-media work, and flips ownership to human. The dashboard permanently retains an attachment shell without bytes or a usable file reference.

**Fix:** Queue a durable private-media fetch and store its private file reference, independently of the ownership change.

### N6 [major] Unconfigured production gains a campaign hot-path read

**Where:** `src/lib/gateway/campaign-engine.ts:537`.

**Input:** `SANAD_GATEWAY_SESSIONS` is empty; an ordinary campaign recipient passes existing validation and slot claims.

**Wrong result:** Every attempt now performs an additional conversation read. Failure of this added read also permanently marks the recipient `skipped/revalidate_failed`.

**Fix:** Gate additional Sanad checks using configuration/protected state, or reorganize existing validation so its conversation read occurs at the transport boundary without adding another read.

### N7 [major] An old erasure purge deletes fresh handoff notes

**Where:** `src/lib/sanad/funnel/purge.ts:57`.

**Input:** Erasure rotates the subject. Before its delayed purge runs, the customer completes a fresh consent/profile flow and receives a new handoff note.

**Wrong result:** Purging the old erasure blanks every `sanad_*` note, including the fresh subject’s note. The new handoff loses its moderator-facing context.

**Fix:** Associate notes with their subject/generation and purge only notes covered by that erasure. Preserve newer notes.

## Low

None identified.