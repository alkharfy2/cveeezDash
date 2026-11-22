You are doing a READ-ONLY correctness review of code in this repository (a Next.js 15 + TypeScript + Firebase Admin
dashboard). Do not edit any file. Do not run git commands that change state. You may read files and run read-only
commands (Get-Content, Select-String, git log/show/diff).

CONTEXT
"Sanad" is a job-search assistant. Its conversation engine (src/lib/sanad/funnel/engine.ts, a pure state machine) now
has a second transport: one existing WhatsApp gateway number (WAHA, unofficial WhatsApp Web) that ALSO stays a sales
number. The design is docs/sanad/PLAN.md section "Phase E — Sanad on gateway number 99" (E1–E8) plus safety goals S3,
S5, S6, S9, S12 in §1.2, and docs/sanad/DECISIONS.md #30 and #31. Read those sections first. Phase E commits:
`git log --oneline 0464e40..HEAD` (Phase E commits are the ones titled "Phase E-…", "shared per-number send claimant",
and "authz matrix row"; other commits in that range belong to unrelated work).

Hard requirements the code must meet (any violation is at least major):
R1. Production stays inert unless SANAD_GATEWAY_SESSIONS lists the session, Sanad is enabled, SANAD_ID_PEPPER is set
    and sanad_gateway_sessions/{session}.mode is on; automatic ownership of new chats ('live') additionally needs a
    complete inventory, a go-live time and real (non-dry) sends. For sessions/conversations Sanad does not own,
    behaviour must be exactly as before (same documents written, same post-processing).
R2. Sanad never takes over an existing sales conversation by itself; unknown history defaults to sales; history sync,
    duplicates and lid/phone identity resolution never create "newness" or overwrite ownership.
R3. Media (CV files, voice notes) of Sanad-owned conversations never reach a public URL or the public retry queue; they
    go only to Sanad's private storage. Every inbound message of a Sanad-owned chat and every Sanad reply carries
    privacy:'sanad'; no AI history reader (gateway AI draft, manual suggestion, heat classification, AI stage decision,
    quality scoring) sends such messages to a model.
R4. No inbound message is lost or processed twice; per-conversation order is kept; a crash at any point resumes
    (duplicate webhook or the cron tick) without a second reply.
R5. No WhatsApp message is ever sent twice, sent after STOP/«امسح بياناتي» (except the confirmation of that request),
    sent after the conversation's owner changed (seq fence), or sent while the number is halted / not WORKING. An
    ambiguous transport failure is never retried.
R6. Subscription and payment never go to the sales AI; CV requests go to a moderator when one is active, to the sales
    AI only inside its night window (00:00–09:00 Cairo) with no moderator active, otherwise to a visible inbox queue.
R7. Campaigns and «بيفكر» follow-ups exclude Sanad-owned (and Sanad-stopped) conversations at selection AND final send.
R8. Firestore cost: no unbounded query or per-message read on a hot path that grows with history; the production
    default does zero extra reads.

Phrase findings as a correctness review of an input parser / state machine. Report only REAL defects you can tie to
code: for each give file:line, the concrete input/sequence, the wrong outcome, and the fix. Rare theoretical edge cases
that need several unlikely failures at once: list them separately at the end as "low", one line each.

OUTPUT (markdown, your final message only):
VERDICT: <ready | needs-changes>
## Findings
### <ID> [critical|major|minor] <title>
Where / Input / Wrong result / Fix
## Low
- …
