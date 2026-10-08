> Recon report (read-only code audit, 2026-10-08). Source model: GPT-6.1 via Codex (read-only sandbox). Claims were spot-checked by Claude; treat unchecked items as leads, not facts.

## 1. Inventory

| Files | Responsibility |
|---|---|
| `src/lib/whatsapp/conversations.ts:54` | Assignment, AI pause, ownership locking (`:272`). |
| `src/lib/whatsapp/messages.ts:80` | Official inbound persistence; outbound identity, takeover, coverage and timing (`:455`). |
| `src/lib/whatsapp/distribution.ts:10` | Eligibility, backlog filtering, rotation/load selection; official assignment (`:281`). |
| `src/lib/gateway/save.ts:87` | Gateway inbound, phone-originated outbound (`:334`), dashboard outbound (`:595`), assignment (`:736`). |
| `src/lib/messenger/save-message.ts:35` | Messenger persistence; polling has a separate writer (`src/lib/messenger/poll-import.ts:151`). |
| `src/app/api/whatsapp/webhook/handlers/ai-handler.ts:49` | Official distribution, funnel, escalation and AI reply orchestration. |
| `src/lib/shift-service.ts:19`, `src/lib/moderator-presence-utils.ts:38` | Cached shift roster versus heartbeat-derived presence. |
| `src/lib/server/moderator-stats.ts:205`, `src/lib/server/moderator-cockpit.ts:193` | Performance aggregation and ownership-based lead economics. |
| `src/app/api/admin/conversations-export/route.ts:45` | Actual XLSX filtering/attribution; invoked by `src/app/dashboard/conversations-export/page.tsx:74`. |

**WIP:** Git diffs confirm new escalation stamps, changed stats, and handoff/sweep guards. The two new cron routes and intent documents are untracked; their behavior must not be assumed deployed. Intent: `SMART_ESCALATION_SYSTEM.md:25`, `ESCALATION_SYSTEM_UPGRADE.md:44`. Deployment state and actual Firestore settings remain **INFERENCE**.

## 2. Data model

| Collections / fields | Writers → readers |
|---|---|
| `whatsapp_conversations`, `sales_whatsapp_conversations` | Official-line collection mapping (`src/lib/whatsapp/official-line.ts:25`); inbound writer stores counters, `firstMessageAt`, `lastMessageAt`, direction (`src/lib/whatsapp/messages.ts:319`) → distribution, cockpit, handoff. |
| `assignedModerator`, `assignedModeratorName`, `assignedToAi` | Assignment writes these (`src/lib/whatsapp/conversations.ts:63`). **WIP:** `assignToAi` writes `'AI'` (`:85`). |
| `ownerModerator`, `ownerModeratorName`, `ownerLocked`, lock timestamp/reason | Sale/funnel locking writes these and also overwrites assignment (`src/lib/whatsapp/conversations.ts:307`). `ownerOf` prefers a locked owner (`src/lib/whatsapp/ownership.ts:186`). |
| `needsCoverage`, `coverageSince`, `coveredBy` | Inbound coverage and human replies mutate them (`src/lib/whatsapp/messages.ts:219`, `:549`) → visibility (`src/lib/whatsapp/ownership.ts:308`). |
| `gateway_conversations`, `gateway_messages` | Transactional gateway writer (`src/lib/gateway/save.ts:286`); identity includes session, `brandId`, phone/LID (`:242`). IDs are session-qualified (`src/lib/gateway/normalize.ts:49`). |
| `messenger_conversations`, `messenger_messages` | PSID-keyed; `pageId`, `brandId`, direction, timestamps (`src/lib/messenger/save-message.ts:86`, `:107`). Manual assignment exists (`src/app/api/messenger/conversations/route.ts:48`). |
| All four message collections | Official/Messenger outbound store `sentBy`, optional `sentByName`, status and timestamp; **WIP:** automation classification (`src/lib/whatsapp/messages.ts:513`, `src/lib/messenger/save-message.ts:157`). Gateway equivalents: `src/lib/gateway/save.ts:649`. |
| `users`, `shift_settings/config`, `whatsapp_settings` | Eligibility reads `isActive`, role, `isTrainee`, `allowedBrands`, `shiftSchedule`, `maxOpen`; settings control distribution/AI (`src/lib/whatsapp/distribution.ts:21`, `:45`; `src/lib/shift-service.ts:26`; `src/lib/whatsapp/settings.ts:20`, `:74`). |
| `moderator_presence`, `employee_attendance` | Heartbeat writes visibility/shift/current conversation and attendance minutes (`src/app/api/moderator/heartbeat/route.ts:148`, `:189`) → handoff/presence readers. |
| `moderator_daily_stats`, `sales`, `tasks` | Daily rollup writer (`src/app/api/cron/moderator-daily-rollup/route.ts:70`); sale registrar (`src/app/api/whatsapp/register-sale/route.ts:51`); night-sale task/sale writers (`src/lib/night-sale.ts:277`, `:349`) → stats/cockpit. |

## 3. Flows

**Outbound human identity.** Dashboard send paths stamp authenticated UIDs on all transports: official text/media (`src/app/api/whatsapp/send/route.ts:153`, `upload-send/route.ts:19`); Prompt Master (`send-sales/route.ts:31`, `upload-send-sales/route.ts:81`); gateway text/media (`src/app/api/waha/send/route.ts:147`, `send-media/route.ts:206`); Messenger text/library/upload (`src/app/api/messenger/send/route.ts:123`, `send-from-library/route.ts:61`, `upload-send/route.ts:86`). Task replies and official owner-relay replies also stamp the actor (`src/app/api/whatsapp/task-send/route.ts:86`, `:119`; `src/lib/whatsapp/owner-relay.ts:214`).

**Therefore: yes for these dashboard paths; no for every human outbound.** Gateway phone/history messages use `sentBy:'phone'`; Messenger polling imports outbound without `sentBy`, and webhook echoes are discarded (`src/lib/gateway/save.ts:425`, `:554`; `src/lib/messenger/poll-import.ts:156`; `src/app/api/messenger/webhook/route.ts:81`).

**Distribution, step by step:**

1. Read enabled settings; select active `role:'moderator'`, exclude trainees, apply brand access and current-day/current-shift schedule. Presence is not checked. Missing/empty `allowedBrands` permits every brand (`src/lib/whatsapp/distribution.ts:19`, `:45`; `src/lib/whatsapp/brand-access.ts:34`).
2. Count unread assigned threads in the destination collection. Exclude moderators at `maxUnanswered` (default five); if everyone exceeds it, select the least behind (`src/lib/whatsapp/distribution.ts:99`, `:116`, `:129`).
3. Hybrid/round-robin use shared, nontransactional rotation documents. Hybrid optionally includes AI. Load-based chooses the smallest recent conversation count, but counts **official cveeez conversations even for other transports** (`src/lib/whatsapp/distribution.ts:180`, `:193`, `:214`, `:256`).
4. No eligible humans: night or unconfigured shift returns AI; empty evening can return AI when enabled. Morning gaps remain unassigned (`src/lib/whatsapp/distribution.ts:141`).
5. Cveeez initially assigns only when unassigned and `messageCount<=1`; AI-owned threads attempt human handback on later inbound. Prompt Master disallows AI ownership in its normal distribution path. Gateway assigns unowned threads but skips AI selections. Messenger has manual assignment, with shared visibility rather than equivalent automatic distribution (`ai-handler.ts:148`, `:224`; `src/lib/whatsapp/distribution.ts:369`; `src/lib/gateway/save.ts:740`; `src/lib/whatsapp/ownership.ts:83`, `:279`).

**Coverage/reassignment.** Official human replies adopt unassigned/AI chats, clear coverage, and add a non-owner replier to `coveredBy`; an owner reply clears that list. Gateway adopts only an empty assignee and uses `assignedModerator`, not locked-owner precedence. Messenger saves replies without equivalent takeover/coverage handling (`src/lib/whatsapp/messages.ts:583`, `:607`; `src/lib/gateway/save.ts:677`; `src/lib/messenger/save-message.ts:171`).

Official locked buyers receive a 30-minute coverage grace without surrendering ownership; unlocked off-shift owners/coverers are evaluated against the roster. Coverage visibility expires after 24 hours of inactivity (`src/lib/whatsapp/messages.ts:229`; `src/lib/whatsapp/ownership.ts:51`, `:232`, `:345`).

The handoff cron covers only the two official lines. **WIP:** transactions recheck recent unread/inbound state, purchase/lock, owner presence and a 15-minute human-reply grace before transfer, preserving the previous owner in `coveredBy` (`src/app/api/cron/ownership-handoff/route.ts:76`; `src/lib/server/ownership-handoff-guard.ts:19`, `:55`). Managers can transfer locked ownership explicitly (`src/app/api/whatsapp/conversations/route.ts:187`, `:216`). Deactivation invokes orphan reassignment; its pool prefers anyone with some roster, not necessarily currently on shift, and balances only that reassignment batch (`src/app/api/admin/set-user-active/route.ts:83`; `src/lib/whatsapp/reassign-orphaned.ts:190`, `:194`).

**AI decision.** Generic official processing is:

`aiEnabled && !aiPaused && scheduleAllowsAi && (assignedToAi || eligibleAiOnlyExperiment)`

The experiment requires no human assignee/escalation. Schedule disabled permits all times; configured intervals support midnight wrapping (`ai-handler.ts:689`; `src/lib/whatsapp/settings.ts:139`). Auto-send additionally applies confidence, hybrid/global-auto-send or experiment rules, fallback suppression and safety checks (`ai-handler.ts:1165`, `:1183`). A last human outbound defers that chat for six hours; it is not a team-presence gate (`:1353`).

Separate paths matter: gateway auto-send uses `canGatewayAutoSend`, hardcoded **16:00–08:00**, brand opt-in, confidence/caps/cooldown; Messenger generates suggestions only. The official funnel runs before generic AI, using its own gate and 12-hour per-chat human silence. Night-sale receipt handling independently creates tasks and sends confirmations (`src/lib/gateway/gateway-autosend.ts:56`, `:153`; `src/app/api/messenger/webhook/route.ts:135`; `ai-handler.ts:323`; `src/lib/funnel/gate.ts:349`; `src/lib/payment-analyzer.ts:324`; `src/lib/night-sale.ts:422`).

## 4. Defects & inaccuracies

- **Critical — attribution can be forged.** Official rules permit staff message creation and unrestricted conversation updates; sale registrar trusts body `createdBy` despite authenticating `op`. These undermine auditable identity (`firestore.rules:633`, `:652`, `:831`; `src/app/api/whatsapp/register-sale/route.ts:17`, `:69`).

- **High — owner and replier metrics disagree.** Committed stats attribute stored response time to assignment; legacy analytics still do so, including all conversation messages in the owner’s count. Reassignment/coverage therefore shifts historical credit to someone who did not reply (**HEAD** `src/lib/server/moderator-stats.ts:240`, `:245`; `src/lib/whatsapp/analytics.ts:57`, `:63`). **WIP** correctly counts successful human messages across four collections, but conversion remains owner-based (`src/lib/server/moderator-stats.ts:278`, `:305`).

- **High — three incompatible clocks.** Official/Messenger `responseTimeSeconds` is first outbound processing time minus conversation creation-time, without a human-only guard; AI/system replies qualify. Inbound message timestamps use provider time while conversation starts use processing time. Client activity delay uses the **latest** inbound and browser clock, before sending (`src/lib/whatsapp/messages.ts:127`, `:325`, `:694`; `src/lib/messenger/save-message.ts:70`, `:117`, `:180`; `src/components/whatsapp/chat-panel.tsx:1118`). Zero-second samples are excluded by legacy analytics (`src/lib/whatsapp/analytics.ts:50`).

- **High — WIP timing is not the target KPI.** It measures every inbound wait answered by a successful human, from the earliest pending inbound within a UTC day. AI outbound does not clear/exclude that wait; shifts/breaks are not applied; midnight waits become unmeasured. Statistics are median/p90, not mean first-response at 80 seconds (`src/lib/server/moderator-stats.ts:252`, `:273`, `:295`, `:357`). Non-moderator staff are absent from the roster; they can clear pending waits before being excluded (`:175`, `:278`, `:285`).

- **High — false backlog/SLA.** Opening clears unread without replying. Automation changes `lastMessageDirection`; gateway automation also clears unread. These can hide unanswered customers or restart delays on repeated inbound. SLA charges the current assignee, checks only cveeez official, uses latest inbound within six hours, and caps at 200 (`src/lib/whatsapp/conversations.ts:46`; `src/lib/whatsapp/messages.ts:538`; `src/lib/gateway/save.ts:665`; `src/lib/attendance/sla.ts:80`, `:95`, `:124`).

- **High — unequal/racy distribution.** Global cursors, changing eligibility, load-based ties and read-then-write rotation cannot guarantee equal per-brand allocation. Gateway assignment also races its concurrently scheduled AI work (`src/lib/whatsapp/distribution.ts:193`, `:214`, `:275`; `src/app/api/waha/webhook/route.ts:134`).

- **High — WIP escalation is unsafe to deploy unchanged.** `shift-escalation` skips all coverage reconciliation after `firstModeratorReplyAt`, yet handoff still permits transfer. It can assign AI during daytime or to suggestion-only Prompt Master; its candidate picker does not actually exclude the previous owner. Second escalation waits 30 minutes, contradicting the upgrade’s 10-minute diagram. Assignment/history writes are separate and do not recheck locks/replies (`src/app/api/cron/shift-escalation/route.ts:75`, `:118`, `:161`, `:189`; `ESCALATION_SYSTEM_UPGRADE.md:48`).

- **High — WIP alerts/handback misroute and miss work.** Alerts target assignee, not coverer, lack shift checks, abandon waits over 30 minutes, and limit before time filtering. AI-distribution reads `data.brand`, although official creation does not stamp it; it has no online check or transactional ownership recheck (`post-reply-alerts/route.ts:54`, `:64`, `:73`; `ai-distribution/route.ts:60`; `src/lib/whatsapp/messages.ts:309`). Gateway alert counters reset only on the first reply, Messenger never stamps the first-human field (`src/lib/gateway/save.ts:700`; `src/lib/messenger/save-message.ts:173`).

- **Medium — export explanation.** Export selects threads where a selected UID sent any outbound in-range, then includes **all participants’ in-range rows**. It does not filter by owner. Failed/automated UID-stamped sends can qualify; metadata-only identity is labeled but not scoped. Only cveeez official is exported; the earliest 50,000 messages are capped before moderator filtering; fixed `+02:00` disagrees with timezone-aware formatting during differing offsets (`src/app/api/admin/conversations-export/route.ts:73`, `:80`, `:98`, `:113`, `:122`).

- **Medium — misleading aggregates.** WIP rollup percentiles use bucket midpoints; display helper averages moderator medians, not team samples. No “last N conversations” limit exists in the inspected stats scan, but export/escalation/SLA caps do. Session activity bridges 30-minute gaps; heartbeat minutes lack the required recent-reply condition (`src/lib/server/moderator-stats.ts:147`, `:259`; **WIP** `src/lib/moderator-metric-display.ts:34`; `src/lib/moderator-sessions.ts:46`; `src/app/api/moderator/heartbeat/route.ts:173`).

## 5. Coupling

Ownership feeds inbox visibility and queue filtering; changing it changes who sees/open chats (`src/app/dashboard/whatsapp/page.tsx:909`; `src/app/dashboard/whatsapp/queue/page.tsx:194`). The compatibility barrel exports these helpers (`src/lib/whatsapp-firestore.ts:2`).

Cockpit imports stats, while nightly rollup writes their output; changing semantics requires versioned rollups, not mixing old/new days (**WIP** `src/lib/server/moderator-cockpit.ts:34`; `src/app/api/cron/moderator-daily-rollup/route.ts:4`; `src/lib/server/moderator-stats.ts:521`).

VPS schedules handoff every five minutes, sweep every minute, shift escalation every five minutes, SLA every two minutes and Messenger polling every three. Neither new WIP cron is scheduled (`deploy/vps/cveeez-dash.cron:35`, `:51`, `:56`, `:57`, `:70`). Removing queue UI does not replace these backend duties.

Rules require coordinated permission changes (`firestore.rules:590`, `:625`, `:851`). **WIP** handoff queries depend on new date/unread indexes; the new alert composite indexes are absent from the inspected index definitions (`src/lib/server/cron-read-queries.ts:4`; `firestore.indexes.json:34`, `:48`; `post-reply-alerts/route.ts:55`).

## 6. Reuse

Reuse and correct these existing functions:

- `ownerOf`, `coverageOnInbound`, `isHumanSender` — `src/lib/whatsapp/ownership.ts:186`, `:345`, `:101`.
- Cached `getShiftConfig`, `getOnShiftModeratorSet` — `src/lib/shift-service.ts:19`, `:128`.
- `getLivePresenceStatus` — `src/lib/moderator-presence-utils.ts:38`.
- **WIP:** transaction guards, rollup compatibility, measured-value display — `src/lib/server/ownership-handoff-guard.ts:55`; `src/lib/server/moderator-stats.ts:521`; `src/lib/moderator-metric-display.ts:2`.
- **WIP:** Cairo date boundaries — `src/lib/tz.ts:95`.
- Configurable session resolution and WAHA sending, instead of duplicated alert HTTP code — `src/lib/attendance/resolve-session.ts:41`; `src/lib/attendance/sla.ts:224`.

## 7. Gap vs target — smallest safe steps

**Proposed canonical model:** assignment controls work routing; message actor controls reply credit; sale closer controls money. Coverage grants access only.

1. **Secure existing writes first.** Keep authenticated `sentBy`; add explicit actor kind (`human/ai/system/unknown`), channel-qualified conversation key and immutable provider timestamp. Restrict client message creation/ownership mutation; derive sale registrar from authentication. Extend the existing three persistence helpers rather than introducing parallel stores (`messages.ts:455`; `gateway/save.ts:595`; `messenger/save-message.ts:129`; `register-sale/route.ts:69`).

2. **Add transactional reply state.** On inbound, preserve `pendingInboundSince` across bursts. On successful outbound, record reply linkage, actual replier, first-human timestamp/UID and AI-first exclusion. Separate first-response from subsequent delays; snapshot applicable shift/policy. Retain failed attempts without treating them as replies. Replace current mutable timing sources (`messages.ts:694`; **WIP** `moderator-stats.ts:273`).

3. **Unify AI permission immediately before every automatic send:** enabled, Cairo overnight window beginning 00:00, no active human anywhere, conversation permitted. Apply to generic AI, funnel, gateway and night-sale confirmations; recheck after generation/debounce. Current independent gates are the change points (`ai-handler.ts:1373`; `gateway-autosend.ts:153`; `funnel/gate.ts:321`; `night-sale.ts:405`).

4. **Make distribution transactional per brand.** Extend `findBestModerator` with explicit excluded UIDs and configurable channel permissions; use one stable per-brand rotation and conditional assignment. Reconcile coverage even after first reply; remove daytime AI escalation (`distribution.ts:10`; `shift-escalation/route.ts:75`).

5. **Separate closer/assist from owner.** Store immutable closer actor plus sale-level human assists; summarize them on conversations. AI sales stay AI even after morning assignment. Currently night-sale tasks inherit assignee, while sale rows identify AI (`src/lib/night-sale.ts:303`, `:365`). Use collection-qualified links to prevent same-phone collisions.

6. **Rollups/backfill:** introduce a new schema/policy version; increment per-user/brand/day reply count, eligible-first-response sum/count, distinct-customer evidence, collections/refunds and assists idempotently. Read rollups for rankings/week/cycle, bounded deltas for today. Backfill once in timestamp pages with per-thread carry state across midnight; use recorded UID evidence only. Preserve unknown phone/polled actors and legacy ownership separately; never infer replier from current owner. Existing schema validation provides the migration seam (**WIP** `src/lib/server/moderator-stats.ts:539`).

**Owner decisions still needed:** overnight cutoff (08:00 or 09:00); whether “active human” includes away tabs/off-shift staff; first response per lifetime conversation or new episode; and whether automatic payment confirmations/delivery acknowledgements fall under the midnight restriction. Current alternatives differ at `src/lib/shift-types.ts:31`, `src/lib/moderator-presence-utils.ts:43`, and `src/lib/night-sale.ts:422`.
