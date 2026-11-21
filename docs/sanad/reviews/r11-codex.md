VERDICT: needs-changes
READY FOR PHASE B: no — B5 still permits split vacancy identities, and B6 does not establish recruitment authority independently of the imported posting.

## Unresolved from round 10

- **W2:** B6 treats employer/apply-domain equality as recruitment authority without independently establishing the employer’s domain, verifying application use, or retaining evidence; an attacker-controlled `employer_website` can satisfy it (`PLAN.md:248,265–266`).
- **W5:** B5 lacks a required canonical alias index linking domain-based and name-based employer keys, and bilingual role aliases; duplicate vacancies can therefore receive separate backstop limits (`PLAN.md:248–254`).
- **W7, partially:** F8 fixes the purge clocks, but F1’s customer notice still omits the explicit-deletion deadline of 30 days (`PLAN.md:354–358,396–399`).
- **W10, partially:** Upload dimensions, edits and aggregate budgets are bounded, but extraction attempts and replacement uploads within the claimed preview attempt remain unspecified (`PLAN.md:361–369`).

## New findings

### Y1 [major] Handoff removes the provider protection while retaining Sanad data

**Where:** S6, D2, E2–E3.

**Problem:** Protection depends on current ownership. After payment or CV handoff changes ownership to `human`, the normal sales AI can read recent Sanad profile text and conversation history. Pausing AI sending also does not prevent draft generation. The manual suggestion endpoint provides another entry point outside webhook routing.

**Evidence:** `gateway-ai.ts:118–124,183–211,247–249` builds history and generates before the send-only checks at `:292`. `src/ai/flows/whatsapp-ai.ts:246–255,302–309` forwards context to NVIDIA and Zen fallbacks. `src/app/api/waha/ai/route.ts:39` directly invokes generation.

**Fix:** Add to D2/E3: “Sanad-origin messages and derived data retain immutable processing restrictions after handoff, expiry, disablement and deletion requests. Every AI history reader, including manual suggestions and conversation quality review, must enforce these restrictions before provider invocation. Mixed histories use D2 adapters or exclude protected content. Changing conversation ownership never authorises the dashboard fallback ladder.”

### Y2 [major] The private-media branch leaves public recovery paths open

**Where:** S12, E2, K4.

**Problem:** Changing the inbound webhook download does not cover media retry, history import, manual transcription recovery or outbound phone echoes. Those paths can create a public copy independently. History backfill can also restore content after a Sanad purge.

**Evidence:** `save.ts:235–236,576–577` marks media pending. `src/app/api/cron/gateway-media-retry/route.ts:41,77–104` uploads and transcribes pending media without ownership checks. The webhook uploads phone-outbound media at `route.ts:96–100`. Historical writes occur at `save.ts:587–601`.

**Fix:** Add to E2/K4: “Persist immutable media privacy provenance at message creation. Webhook processing, phone echoes, history sync/import, media retry and manual transcription must use the same private-media router. Sanad media never enters the public recovery queue. These paths enforce consent, D2/D3 and deletion tombstones; backfill cannot recreate purged content.”

### Y3 [major] A newly created Firestore document does not prove a new conversation

**Where:** E1.

**Problem:** An established WhatsApp customer may have no imported gateway document. Conversely, history sync can create a document before its first live webhook. Phone and unresolved-LID identities can also produce different documents. E1 lacks a reliable, transactional definition of “no earlier messages.”

**Evidence:** `save.ts:172–190` selects phone/LID threads; `:301–302` creates a conversation when its document is absent. History independently creates conversations at `:592–600`. The existing history walker enumerates only the default 300 chats (`gateway-history-sync/route.ts:69`; `waha-client.ts:56`).

**Fix:** Replace E1’s automatic-entry rule with: “Before go-live, establish a complete, checkpointed inventory of existing 99 chats and identity aliases. Unknown historical coverage defaults to sales ownership. Decide and persist ownership in the same transaction as the first live inbound save, returning the committed decision to routing. History, duplicates and identity resolution cannot manufacture newness or overwrite ownership. Test live/backfill races and phone/LID aliases.”

### Y4 [major] The shared slot helper does not implement the proposed Sanad sub-cap

**Where:** S5, E4.

**Problem:** Direct `claimNumberSendSlot` calls work during the day: the helper has no AI-shift restriction. However, `dailyCap: 30` compares against **all** number sends, rather than Sanad sends. After 30 sales sends, Sanad would receive no slots even if it had sent nothing. The AI also updates a separate transaction without the shared pacing timestamp.

**Evidence:** `gateway-autosend.ts:96,112–125` supports no Sanad kind and checks total `count`. `:205–233` independently claims AI slots without updating `lastSendAt`.

**Fix:** Replace E4’s claim description with: “Extend the shared transactional claimant with `kind: 'sanad'`. Atomically enforce total count ≤80, Sanad count ≤30 and the shared pacing timestamp. Route AI claims through the same mechanism. Sanad replies bypass AI-shift policy, while retaining Sanad transport guards. Reserve measured capacity for sales; denied Sanad work queues or hands off without sending.”

### Y5 [major] There is no durable handoff from inbound persistence to the conversation engine

**Where:** E2, F’s state machine, E4.

**Problem:** The existing webhook’s save-and-`after()` pattern is insufficient for Sanad. If the process stops after saving but before engine completion, a repeated webhook is considered duplicate and skips downstream processing. An outbound outbox does not recover an inbound event that never reached the engine.

**Evidence:** `route.ts:110–120,133` saves before deferred processing and processes only nonduplicates. `save.ts:296,318` returns duplicate once the message exists.

**Fix:** Add to E2: “The inbound transaction writes a durable, uniquely keyed Sanad work item alongside the message and ownership decision. A fenced worker processes events in conversation order and atomically commits state transitions and outbox entries. Duplicate delivery resumes unfinished work. STOP and deletion restrictions become effective before acknowledging the webhook. Test crashes after save, during engine execution and before completion.”

### Y6 [major] Campaigns, follow-ups and STOP use independent rules

**Where:** E2, E5; campaign and follow-up integrations.

**Problem:** Skipping webhook distribution and AI does not suppress scheduled sales messages. Existing campaign and follow-up eligibility ignores Sanad ownership. STOP also has incompatible storage destinations: campaign suppression is not the `optedOut` field read by AI and follow-ups. Returning early for Sanad could bypass existing global suppression altogether.

**Evidence:** `campaign-engine.ts:728–740` checks opt-out and activity, but no Sanad ownership. `stage-follow-up.ts:114–136` likewise has no ownership check. `campaign-replies.ts:76,86–92` writes `campaignOptedOut` and `broadcast_optouts`; `ai-policy-gate.ts:50` and `stage-follow-up.ts:116` check `optedOut`.

**Fix:** Add to E5: “Run one durable STOP handler before product routing. Record Sanad cancellation and the existing gateway/global suppression state, and cancel pending Sanad, campaign and follow-up work. Campaign audience selection and final dispatch, plus follow-up selection and final dispatch, exclude Sanad-owned conversations. Handoff and resubscription have explicit restoration rules; activation never silently clears an opt-out.”

### Y7 [major] Handoff does not reliably activate the promised sales flow

**Where:** E3.

**Problem:** Running distribution only assigns a moderator; it does not replay the triggering request into the sales AI. Failed assignment has no specified recovery. Moreover, the stated night window does not exist in the real policy: it is 00:00–09:00. Decision #31 controls, so its 16:00–08:00 requirement needs an explicit implementation.

**Evidence:** `save.ts:770–790` performs assignment and logs failures. AI generation is separately scheduled at webhook `route.ts:161`. `gateway-autosend.ts:173–175` enforces `isAiShiftWindow`; `src/lib/whatsapp/ai-policy.ts:19,27–29` defines 00:00–09:00.

**Fix:** Replace E3’s execution rule with: “Commit an idempotent handoff event containing the triggering inbound ID and reason. Its worker performs distribution or sales-AI processing and retries incomplete routing. Implement #31’s 16:00–08:00 policy explicitly for these 99 handoffs, preserving other conversations’ existing policy. If no eligible responder exists, retain a visible, timed queue item. Payment handoff and F6 have one explicit state owner.”

### Y8 [major] A failure halt disappears at Cairo midnight

**Where:** E4’s failure-halt dependency.

**Problem:** A six-hour halt recorded shortly before midnight is stored in yesterday’s counter document. After midnight, Sanad’s claimant reads today’s document and can resume immediately. This defeats the promised pause precisely while the number is exhibiting transport failures.

**Evidence:** `gateway-autosend.ts:102,109–110` reads the current daily document. `:269–282` stores `haltedUntil` in that day’s document; `:40` defines a six-hour duration.

**Fix:** Add to E4: “Store number health, failure streak and `haltedUntil` in a stable per-session record, separate from daily usage counters. Every automated claimant reads that record transactionally. Daily rollover never clears a halt. Test failures at 23:59 Cairo and denied sends after midnight until the original halt expires.”

### Y9 [major] The cancel-window delivery acknowledgement has no implementation task

**Where:** E2, J2.

**Problem:** J2 requires verified delivered/read acknowledgements, but the rewritten Phase E omits their ingestion and correlation. The actual webhook drops `message.ack`, so the planned autopilot remains held indefinitely.

**Evidence:** Webhook `route.ts:105–107` returns for every remaining non-`message` event. `PLAN.md:506–507` requires an acknowledgement and explicitly rejects dispatch without one.

**Fix:** Add to E2: “Implement authenticated, durable `message.ack` ingestion correlated by session and provider message ID to the Sanad outbox entry and immutable digest version. Deduplicate acknowledgements and advance delivery state monotonically. Start J2’s cancel deadline only from a valid delivered/read acknowledgement. Missing or uncorrelatable IDs hold dispatch. Contract-test early, late, repeated and out-of-order acknowledgements.”

### Y10 [major] The 99-week gate cannot be demonstrated by staff-only dogfood

**Where:** D7, E7, L, §5.

**Problem:** E7 measures a week owning real new conversations, while L is staff-only and M cannot start until D7 passes. Staff traffic cannot establish the CV-sales effect of routing real leads through Sanad. Historical halt attribution is also unavailable from the current mutable counter fields.

**Evidence:** `PLAN.md:461–463,540,556,573`. `gateway-autosend.ts:251–255,271–282` overwrites/reset failure state without an attributable halt-event history.

**Fix:** Replace the timing rule with: “After full-scope staff dogfood, the first controlled week of Phase M runs on 99. D7 blocks cohort expansion and any proposal for other numbers. Before exposure, validate baseline coverage and record metric definitions, minimum sample and owner-approved numeric thresholds. Record append-only send, failure, halt and ownership events with actor attribution. Separate CV revenue from Sanad revenue and measure handoff-to-sales response time. Missing evidence fails the gate.”

### Y11 [major] Individual invitations still have no opt-in authority

**Where:** Phase M; S3, E5.

**Problem:** “Invited one by one” limits volume but does not establish permission. A past CV purchase does not itself create a Sanad opt-in. Sending these invitations from Sanad also conflicts with E5’s paid-subscriber-only proactive rule.

**Evidence:** `PLAN.md:547` specifies invitations to past buyers; `:87,455–458` requires opt-in and restricts proactive recipients. The brief requires customer-initiated joining (`SANAD_BRIEF.md:232`).

**Fix:** Replace M’s invitation sentence with: “Past buyers receive an invitation only through a channel with recorded permission covering that invitation. Sanad sends no unsolicited WhatsApp invitation. Enrollment begins when the customer initiates with the invite code; record that inbound event and obtain the required processing and proactive-message consent separately.”

### Y12 [minor] Sales attribution and the outbound automation identity are unspecified

**Where:** E4, G1.

**Problem:** The plan does not define Sanad’s mirrored sender identity or whether activation references the normal sales record. Depending on implementation, bot replies could enter human-response bookkeeping, while a standalone paid flag could omit normal revenue and commission attribution.

**Evidence:** `save.ts:668,677,695–720` derives human status, ownership takeover and first-moderator-response fields from sender metadata. `ownership.ts:103–106` treats an ordinary `sanad` sender as human unless explicitly automated. `register-sale-core.ts:14–17,71–93` records the authenticated seller and sale.

**Fix:** Add to E4/G1: “Mirror every Sanad outbound with `sentBy: 'sanad-system'` and `automated: true`; bot replies never establish moderator response or ownership. Activation references one manually verified Sanad payment/sale with an idempotent activation ID, authenticated seller and product identifier. Preserve existing moderator ownership, buyer locks and commission attribution. Test duplicate activation and a later CV sale in the same conversation.”