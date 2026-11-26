You are reviewing a TypeScript change (Next.js 15 + Firebase Admin Firestore) for correctness: check that the code meets the specification below. Report only real defects you can point to in the inlined code, with file + the exact code line, why it is wrong, and the concrete input or timing that triggers it. Do not report style. If you are unsure, say "unsure" and why. Rank findings critical / major / minor. If you find nothing, say so.

## Specification (Sanad module, Phase K task K-T1 — kill switches)

Sanad is a job-application assistant that sends WhatsApp messages (through a gateway dispatcher, `dispatch.ts`) and emails (through a mail queue, `send.ts`). It runs as two app instances at once (blue/green slots), so no switch may be cached in a process.

1. **Global kill**: `sanad_config/runtime.killed` (Firestore). Already existed and is read fresh before every transport call. New: an admin API can set it and the dry-run flag (`dryRun`), each change audited in `sanad_config_audit` in the same transaction. Leaving dry mode needs a typed confirmation in the API (`confirm: 'real-sends'`). The runtime doc alone must never enable real sends (env + production also required — see `resolveSanadRuntime`).
2. **Per-customer kill**: `sanad_customer_kills/{convId}.killed`. Admin-only writes, audited, fixed reason enum only (no free text: the doc outlives data erasure, so it must hold no personal data).
3. A killed customer gets **no WhatsApp message, email or kit**:
   - WhatsApp dispatcher: the kill is read inside the final check transaction (the same `check()` that runs right before the HTTP send, through `beforeSend`). A killed customer's queued entries are **cancelled** (reason `customer_killed`), never sent late. Other customers are unaffected.
   - Mail queue: a killed customer's item is skipped before preparation (no model spend) and blocked at the boundary checks; an approved email **waits** (stays `reserved`), it is not released, and goes after the kill is lifted.
   - Digest builder, evening summary builder and autopilot skip killed customers; the allocation snapshot excludes them, so they hold no vacancy slot.
   - Inbound messages are still processed (STOP and erasure still recorded).
4. Lifting a kill restores normal behaviour at the next tick.
5. A read failure of a kill doc must fail closed (no send).

## What to check
- Is there any path in the inlined code where a killed customer can still get a WhatsApp send or a Gmail send after the kill is committed?
- Firestore transaction rules: all reads before writes inside `runTransaction`; is the new read placed legally?
- Does cancelling at dispatch break ordering or another customer's sends?
- Audit/idempotency of the writers; input validation of the API route.
- Anything in the test that does not actually prove what its title claims.

Files: the unified diff of existing files, then the new files in full.
