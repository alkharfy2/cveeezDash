VERDICT: needs-changes

## Findings

### C1 [major] Phone echoes bypass Sanad privacy

**Where:** `src/lib/gateway/save.ts:530`, `src/app/api/waha/webhook/route.ts:116`.

**Input:** A CV or voice note is sent from the phone while the conversation belongs to Sanad. Separately, a recognised Sanad reply echo arrives when the transport returned no message ID.

**Wrong result:** The phone save writes no privacy tag and retains `mediaPending`; the webhook uploads media publicly. The reply echo remains untagged because the dispatcher mirrors its fallback ID into a different document. AI readers and purge subsequently treat that echo as ordinary sales content.

**Fix:** Determine immutable privacy inside the phone-save transaction, before changing ownership. Route protected media privately and mark recognised Sanad echoes as Sanad automation. Apply equivalent protection to outbound history imports.

### C2 [major] Purge retains the copied private handoff note

**Where:** `src/lib/sanad/funnel/purge.ts:136`, `src/lib/gateway/sanad-handoff.ts:90`.

**Input:** A customer supplies a profile, reaches handoff, then requests erasure or reaches retention expiry.

**Wrong result:** Purge clears `sanad_handoffs.noteAr`, but its copy under `gateway_conversations/{id}/notes/sanad_*` remains. That copy contains the private profile summary and suitable roles.

**Fix:** Tombstone the corresponding inbox notes during gateway purge. Preserve their IDs and prevent a delayed routing worker from restoring purged text.

### C3 [major] Handoff sends bypass Sanad’s runtime and session gates

**Where:** `src/lib/gateway/sanad-handoff.ts:109`.

**Input:** A CV handoff’s announcement has been sent, but routing remains pending. An administrator switches that session to `off` before the next tick.

**Wrong result:** Routing still invokes the sales AI, whose autosend checks never consult Sanad’s session mode. A real reply can therefore be generated and sent while Sanad is off. Dry handoffs have the same problem: a `dry_run` announcement permits a real sales-AI call.

**Fix:** Check each event’s allowlist, pepper, fresh runtime and session mode before routing. Enforce real-send permission again at the actual handoff send boundary.

### C4 [major] An in-flight handoff reply can follow an erasure confirmation

**Where:** `src/lib/sanad/gateway/privacy.ts:8`, `src/lib/gateway/gateway-ai.ts:307`, `src/lib/gateway/gateway-ai.ts:314`.

**Input:** A normal CV handoff starts slow sales-AI generation at night. The customer sends «امسح بياناتي», and Sanad sends its confirmation before generation finishes.

**Wrong result:** Erasure leaves the owner human and does not set `optedOut`. `isSanadAiBlocked` ignores the erasure marker, and `afterSanadHandoff` explicitly permits sending after a latest `sanad-system` message. The stale sales reply is sent after erasure.

**Fix:** Cancel pending handoff drafts on erasure and fence their final sends against the original ownership sequence and control-request generation.

### C5 [major] An unavailable alias inventory still permits live ownership

**Where:** `src/lib/sanad/gateway/inventory.ts:48`, `src/lib/sanad/gateway/inventory.ts:59`, `src/lib/sanad/gateway/action-rules.ts:40`.

**Input:** WAHA lists an existing sales chat only as `L@lid`, `/lids` returns 404, and that chat has no Firestore record. After inventory completes and live mode starts, the customer messages as `P@c.us`.

**Wrong result:** Inventory records only `lids_unavailable` and still becomes complete. Since alias `P` is absent, the first save assigns Sanad ownership to an existing sales chat.

**Fix:** Treat unavailable or incomplete alias coverage as incomplete inventory. Unknown identity/history must remain sales-owned until positively resolved.

### C6 [major] Campaign ownership is checked before the final awaited claims

**Where:** `src/lib/gateway/campaign-engine.ts:451`, `src/lib/gateway/campaign-engine.ts:501`, `src/lib/gateway/campaign-engine.ts:536`.

**Input:** An idle, human-owned former Sanad conversation passes campaign validation. While the send-slot claim is awaiting completion, a moderator presses «رجّع لسند».

**Wrong result:** The campaign sends without reading ownership again. The follow-up runner has a final check after its claim; the campaign runner does not.

**Fix:** Recheck current exclusion and suppression immediately before delivery, after all claims, including before an alternate-session delivery.

### C7 [major] A declined AI handoff is recorded as successfully routed

**Where:** `src/lib/gateway/sanad-handoff.ts:109`, `src/lib/gateway/sanad-handoff.ts:120`, `src/lib/gateway/gateway-ai.ts:185`.

**Input:** A CV request reaches handoff at night with no moderator active, while AI suggestions are disabled or generation fails.

**Wrong result:** `generateAndSaveGatewaySuggestion` returns `void`, including on refusals and swallowed failures. Routing records completion and `route: 'sales_ai'`, without creating the visible escalated queue item.

**Fix:** Return an explicit outcome from the AI boundary. Convert unavailable or declined handling to the visible queue; ambiguous sends must also queue for review without retrying transport.

### C8 [major] The unconfigured production path adds Firestore reads

**Where:** `src/components/whatsapp/chat-panel/sanad-controls.tsx:30`, `src/app/api/sanad/gateway/conversation/route.ts:51`, `src/lib/transcribe-message.ts:50`.

**Input:** `SANAD_GATEWAY_SESSIONS` is empty. Staff open ordinary gateway chats or ordinary inbound audio is transcribed.

**Wrong result:** Every opened chat triggers an eligibility document read, and gateway transcription adds a message read. Trivial AI acknowledgements also now incur the conversation read at `gateway-ai.ts:189` before the cost guard. The production default therefore does extra reads.

**Fix:** Make unavailable-feature eligibility return without database access and reuse trusted snapshots already available to transcription and AI callers. Preserve privacy checks for previously protected messages.

### C9 [major] STOP can arrive during the transport’s unchecked typing delay

**Where:** `src/lib/gateway/waha-client.ts:365`, `src/lib/gateway/waha-client.ts:372`, `src/lib/gateway/waha-client.ts:375`.

**Input:** A queued Sanad reply passes its final checks and enters `sendWahaText`. STOP is saved while the helper awaits presence requests or its typing delay.

**Wrong result:** The helper subsequently calls `/api/sendText` without another check, sending the old reply after STOP.

**Fix:** Perform presence and typing delays before final authorisation, or invoke a fresh pre-send guard immediately before `/api/sendText`.

### C10 [minor] Live handoff never enables the return button

**Where:** `src/components/whatsapp/chat-panel/sanad-controls.tsx:41`.

**Input:** Staff open a Sanad-owned conversation, receiving `eligible: false`. While it remains open, Sanad hands it to a human.

**Wrong result:** Eligibility remains false because the live update computes `snapshot.eligible && …`. «رجّع لسند» stays hidden until the panel is reopened. Successful transfers also force this stale false state.

**Fix:** Refresh eligibility when ownership sequence changes, or recompute action eligibility from current ownership and separately maintained session permissions.

## Low

- `src/lib/gateway/save.ts:828`: a delayed mirror racing purge can overwrite an existing deletion tombstone; make mirroring preserve purged content.