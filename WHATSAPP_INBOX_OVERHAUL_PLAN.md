# WhatsApp Inbox — Root-Cause Diagnosis & Overhaul Plan

**Date:** 2026-07-25 · **Scope:** `/dashboard/whatsapp`
**Method:** 69-agent audit (8 investigation dimensions, adversarial verification pass, 5 web-research
tracks) + direct verification against live production Firestore (`cveeezdashfinal`) via MCP.
**Status:** diagnosis complete, nothing implemented yet.

Live baseline measured 2026-07-25: **8,768** conversations (**8,660** `status=='active'`),
**128,363** messages, **11** active moderators, **2,257** conversations owned by `AI`.

---

## 1. Root-cause table

| # | Complaint | Root cause | Evidence | Sev |
|---|---|---|---|---|
| 1a | Receiving slow | 4 unfiltered `limit(1000)` listeners → **1,452 docs per moderator**; full `snapshot.docs.map` re-map + Map rebuild + 2 sorts **per message event anywhere in the business** | `page.tsx:231,358,472,533`; `:302-306`; `:576-606` | **Critical** |
| 1b | Receiving slow | Zero `React.memo`, zero virtualization → ~1,452 rows × ~26 elements ≈ **38k React elements rebuilt per snapshot** | `conversation-list.tsx:685`; grep `React.memo` = 0 hits | **Critical** |
| 1c | Receiving slow | `formatTime` runs 3× `toDateString` + uncached `Intl('ar-EG')` per row per render | `conversation-list.tsx:154-173` | High |
| 1d | **Sending** slow | Every send **awaits a full serverless round-trip** to `/api/whatsapp/copilot` before sending — and that handler is a pure sync regex with zero I/O | `chat-panel.tsx:932-944`; `moderator-copilot.ts:423` | High |
| 1e | Sending slow | Guard **returns without sending** on any warning incl. cosmetic 💡 hints → forced 2nd click + 2nd RTT. 6 of the product's own 8 canned snippets trip it | `chat-panel.tsx:948-954` | High |
| 1g | Idle heaviness | 2-min heartbeat writes `users/{uid}` → `useUser` snapshot → new object identity → memo dep busts → full re-render, **720×/day** | `page.tsx:99-109,606` | Medium |
| 1h | Server latency | Unconditional awaited R2 `PutObject` **before** the 200-ack on every webhook incl. status callbacks | `webhook/route.ts:65-95` | Medium |
| 2 | Cluttered UI | ~10 visual variables per 72px row + a full Radix Popover **inside every row** + ~20 always-rendered filter controls | `conversation-list.tsx:705-830, 836-854, 436-663` | High |
| 3a | Girgis gets nothing | **Premise false** — 124 active convs assigned. But his `shiftSchedule` has **no `wednesday` key** → strict `=== true` benches him every Wednesday | `distribution.ts:31-34` + live user doc | Medium |
| 3b | Mariam gets nothing | **3 Mariams exist.** مريم هشام سعد is `isActive:false` since 2026-06-17 → permanently filtered at `distribution.ts:13` | live `users` | Medium |
| 3c | "Nothing is mine" | **No ownership enforcement anywhere.** `myConvsOnly` defaults `false` and hides in a collapsed filter block → colleagues answer each other's threads | `page.tsx:82` | **High** |
| 4a | Off-shift assignment | Online-fallback (`lastSeenAt < 10min`) with **zero shift check**; reached **8h/day guaranteed** because **no active moderator is rostered for `night` (00:00–08:00)** | `distribution.ts:48-65` | **High** |
| 4b | Off-shift assignment | **5 of 11** active moderators have empty/absent `shiftSchedule` (Engy, بلال, Donia, Eman, Radwa) → reachable *only* via off-shift paths | live users | High |
| 4c/d | Off-shift assignment | `escalation-service.ts:293-302` has an explicit "PRIORITY 3: any active moderator even offline and off-shift"; `ai-handler.ts:265-268` picks `online[0]` by doc-id | — | High |
| 5 | Zero off-shift visibility | Rules grant **blanket collection-wide read to every moderator**; queries carry no `where`. Not enforceable client-side | `firestore.rules:525-529` | **High** |
| 6a | AI replies over humans | `ai_only` experiment **live at 10%** and it **drops the "conversation is AI-assigned" condition from BOTH gates**; `experimentBucket` is **never cleared** on handoff | `ai-handler.ts:400-405, 820-824` | **High** |
| 6b | AI replies over humans | AI holds a **permanent rotation slot** (`hybridIncludeAi` absent → defaults `true`). Evening shift = 1 moderator + AI ⇒ **AI takes ~50%**; night ⇒ **100%** | `settings.ts:64`; `distribution.ts:75-77` | High |
| 6c | AI replies over humans | Pre-send re-read checks `escalated/aiPaused/optedOut` but **not `lastHumanReplyAt`** | `ai-handler.ts:1004-1010` | Medium |
| 6d | Hallucination | **No catalogue price check.** `ALLOWED_PRICE_RANGES` is defined with **0 consumers**; guard accepts any number 100–4500 | `hallucination-guard.ts:8-27,118-125` | Medium |
| 6e | Hallucination | Auto-list template fires ~1s after the reply with a **different price ladder** (VIP 980 vs بريميوم 1490) | `ai-handler.ts:1177-1211` | High |
| 6f | Hallucination | Few-shot examples **assert facts about the customer** ("بما إن حضرتك صاحب خبرة") and get copied verbatim | `whatsapp-ai.ts:524,537-539` | High |
| 7a | No least-busy | Hybrid = positional counter. `unreadCount` appears **0 times** in `distribution.ts` | `distribution.ts:68-100` | High |
| 7b | Least-busy is a **trap** | `load_based` compares **lifetime** `status=='active'` count to `maxDailyTasks` (Girgis 124 vs cap 5) → **returns `null` for everyone**; plus an **8,660-doc scan per new conversation** | `distribution.ts:104-106,131-137` | **High** |
| 8 | Follow-up stopped | `.where('lastMessageAt','>=',cutoff).limit(200)` **with no `orderBy`** → Firestore's implicit ASC → reads the **oldest 200 of 812**, all window-expired. Last run: `scanned 358, sent 1`, **231 `window_closed`** | `smart-follow-up-engine.ts:514-524` | **High** |
| 8b | Follow-up invisible | `recordLastRun` overwrites one doc — no history, no alert. `windowClosedDropped` reached **43,080** with no alarm | `:627-635` | Medium |

### Explicitly refuted — do not spend time here
- A rules predicate denying Girgis/Mariam (their docs pass `isModerator()` cleanly).
- A missing composite index breaking follow-up (the `(status, lastMessageDirection, lastMessageAt)` index **is** deployed).
- A `shiftSchedule` shape mismatch between the admin page and the readers (write and read paths agree; all 26 moderator docs have `uid === doc.id`).

### Hard proof for #3c (message-level)
Conversation `201204462342` — `assignedModerator: hraoASma…` (**Girgis**). **Every** outbound message
`sentBy: uigiRezU…` (**وفاء**). Conversation `201038393710` — assigned to **مريم عزت**, the only outbound
message `sentBy: uigiRezU…` (**وفاء**), text: *"أهلاً بحضرتك في CVeeez أنا وفاء…"*.
**Assignment is decorative.**

---

## 2. Target architecture

### 2a. Inbox data flow — one scoped listener instead of four unfiltered ones

Kill the 4× `limit(1000)` listeners and the client-side filters. Build a denormalized
**`inbox_index`** collection: one small doc per conversation, written server-side, holding only the
~18 fields the row renders (~250 B/doc vs the measured **3,445 B/doc** today — 84.5% of the current
payload is fields the list never renders; `referral` alone is 1,166 KB per 1,000 docs).

```
inbox_index/{channel}__{conversationId}
  convId, channel, brandId
  visibleTo: string[]          // uids allowed to see it RIGHT NOW  ← load-bearing
  assignedTo: string|'AI'|null, assignedName
  lastMessageAt, lastMessagePreview (80 chars), lastMessageDirection
  unreadCount, status, aiPaused, serviceWindowExpiresAt
  clientName, clientPhone, clientClassification, tags[≤3], hasPayment
```

```ts
// Moderator (95% case) — ONE listener, ~30-60 docs
query(collection(db,'inbox_index'),
      where('visibleTo','array-contains',uid),
      orderBy('lastMessageAt','desc'), limit(60))

onSnapshot(q, snap => {
  for (const c of snap.docChanges()) {        // incremental — NOT snapshot.docs.map
    if (c.type === 'removed') map.delete(c.doc.id); else map.set(c.doc.id, toRow(c.doc));
  }
  setRows(sortedFromMap(map));                // stable identity for unchanged rows
});
```

History = one-shot `getDocs` + `startAfter` cursor on scroll (not a listener).
Search across history = server route with an Admin-SDK projection.

**New indexes:** `inbox_index(visibleTo ARRAY_CONTAINS, lastMessageAt DESC)`,
`inbox_index(brandId, lastMessageAt DESC)`, `inbox_index(visibleTo ARRAY_CONTAINS, unreadCount ASC)`,
and `sales_whatsapp_messages(conversationId, timestamp DESC)` — **currently missing entirely**, so
`limitToLast()` in `chat-panel.tsx:398-403` throws `FAILED_PRECONDITION` on that channel today.

**Move off the hot conversation doc** (pure ballast that wakes every listener when the AI writes):
`referral`, `campaign`, `ctwaClid`, `toneHistory`, `latestAiSuggestion`, `funnelStages`, `leadScore`,
`clientProfile`, `pendingAiReplyStamp` → `whatsapp_conversations/{id}/meta/ai`. Removes ~7 of the 9
conversation-doc writes per inbound message ⇒ **~80% of the snapshot storm and ~80% of the write bill**.

**Rendering contract — all three or none:**
1. `docChanges()` + stable `Map`.
2. `React.memo` row with **primitive props only** + `useCallback`'d `onSelect(id)` (passing the object defeats memo).
3. `@tanstack/react-virtual` (optional at 60 rows; required for the admin unscoped view).

### 2b. One authoritative assignment function

Today there are **four** pickers — `distribution.ts:7`, `distribution.ts:131`,
`escalation-service.ts:244` (`getSmartModerator`), `ai-handler.ts:251` — and **only the first two are
shift-aware**. That fragmentation *is* the bug class (the per-brand work already hit it: 9 leaks).

Counters denormalized on `users/{uid}`, maintained **transactionally** — never by scanning
conversations: `openCount`, `unreadCount`, `lastAssignedAt`, `recentAssignN`, `recentAssignFrom`,
and a **new** `maxOpen` (do **not** reuse `maxDailyTasks` — a designer field silently written as 5 by
`users/[id]/edit/page.tsx:149`).

```
assign(conversationId, brand, now):

  # 1. ELIGIBILITY — hard gates, cost order
  slot = getCurrentShiftSlot(shiftConfig, now)
  if slot.shift == null: return PARK('outside_all_shifts')

  candidates = roster.filter(u =>
       !u.isTrainee
    && canAccessBrand(u, brand)
    && u.shiftSchedule?.[slot.day]?.[slot.shift] === true          # SHIFT GATE — no fallback
    && checkins[`${ymd}_${slot.shift}_${u.uid}`]?.status !== 'off' # WhatsApp day-off reply is
                                                                   # written today and read by NOBODY
    && u.openCount < u.maxOpen
    && burstOk(u, limit=3, window=60s))

  # NO "anyone online in the last 10 min" fallback. That fallback IS complaint #4.
  if candidates.isEmpty: return PARK('no_eligible_on_shift') + alertAdmins()

  # 2. THE UNREAD RULE — tiered cascade
  tier0 = candidates.filter(u => u.unreadCount == 0)
  pool  = tier0.nonEmpty ? tier0 : candidates          # "unless ALL have unread" → fall through

  # 3. LEAST-BUSY + TIE-BREAKERS
  pick = pool.sortBy(u => u.unreadCount, u => u.openCount, u => u.lastAssignedAt).first

  # 4. ATOMIC CLAIM — compare-and-set in a transaction
  runTransaction(tx => {
     if (tx.get(convRef).assignedTo != null) abort('already_claimed')
     tx.update(convRef,  {assignedTo: pick.uid, assignedAt: now, firstOpenedAt: null})
     tx.update(userRef,  {openCount: +1, unreadCount: +1, lastAssignedAt: now, recentAssignN: +1})
     tx.update(indexRef, {assignedTo: pick.uid, visibleTo: computeVisibleTo(pick.uid, slot)})
  })
```

**Why the unread rule works structurally:** an assigned-but-never-opened conversation *is* a pending
reservation (Twilio TaskRouter semantics — a pending reservation consumes capacity and blocks the
next offer). No reservation entity needed: `assignedTo != null && firstOpenedAt == null` **is** the
predicate. `firstOpenedAt` is set by the existing markRead PATCH (`chat-panel.tsx:557-564`).

**Reclaim sweep (cron, every 2 min)** — the Genesys "Not Responding" analogue:
```
for conv where assignedTo != null && firstOpenedAt == null
               && assignedAt < now-10min && reassignAttempts < 3:
    decrement(prevUser counters); conv.assignedTo = null; reassignAttempts += 1; assign(conv)
# at attempts == 3 → PARK + notify manager (a terminal state MUST exist or you get infinite ping-pong)
```

**Data repair required first, or the engine parks everything:**
- Roster **someone** for `night` (00:00–08:00), or make the slot inert so it PARKs honestly.
- Backfill `shiftSchedule` for Engy, بلال, Donia, Eman, Radwa.
- Add `wednesday: {morning:true}` for Girgis.
- Introduce `maxOpen` (25–40); stop `users/[id]/edit/page.tsx:149` writing `maxDailyTasks` for moderators.
- Fix `getCurrentShiftSlot` wrap-around (`shift-service.ts:49-55` is `start <= h < end` only, so a
  22:00→06:00 window is unsatisfiable for every hour) and add gap/overlap validation to
  `shifts/page.tsx:124-139`, which today writes any numbers with zero checks.

### 2c. Strict shift visibility — `visibleTo: string[]`

> **STATUS 2026-07-25 — owner chose the scoped-query option instead (shipped, `f2fa137`).**
> Moderators listen on `where('assignedModerator','in',[uid,'AI'])` and the mine-only toggle is
> gone, so the scope is enforced at the query rather than in the UI. That delivers the whole
> performance and cost win (~1,000 → ~130 docs) with none of the rules-deploy risk.
> What it does **not** do is make the rule unbypassable: `firestore.rules` still grants every
> moderator collection-wide read, so devtools can still reach any conversation, and
> `/api/whatsapp/search` deliberately searches unscoped (owner's call — a moderator must be able to
> find a customer who calls in). Everything below stays the plan **if** enforcement is ever wanted.

```
match /inbox_index/{docId} {
  allow read: if isAuthenticated() && (
       isAdmin() || isTeamLeader() || isModeratorManager()
    || (isModerator() && request.auth.uid in resource.data.visibleTo));
  allow write: if false;               // Admin SDK only
}
// same predicate on whatsapp_/gateway_/messenger_/sales_ conversations
```

`computeVisibleTo(uid, slot)` = `[uid]` while on shift; a shift-rollover cron rewrites it to `[]` (or
to the incoming shift's owner) at the boundary.

**Why this and not the alternatives:**
- **Not a time predicate in rules.** `request.time` is UTC-only with no timezone/DST support (Egypt
  observes DST) and — decisively — **an already-open `onSnapshot` is never re-evaluated at a
  wall-clock boundary**. A tab left open at 16:59 streams past 17:00 forever. A `visibleTo` change is
  a *document* change, which listeners **do** see, so revocation actually propagates.
- **Not `where('assignedTo','==',uid)` alone** — can't express "and only during your shift", and it
  hides the unassigned queue.
- **Not a server API + SSE** — a long-lived Firestore listener inside a Vercel serverless SSE route
  is a poor fit (max-duration caps, no cross-invocation state). Would need Cloud Run min-instances ≥ 1.

> ⚠️ **Deployment order is not negotiable — the repo already documents why.**
> `firestore.rules:477-482` carries this exact warning (written for `brandId`): Firestore evaluates
> **list** rules against the *query*, not per document. Adding `resource.data.visibleTo` to the read
> rule while `page.tsx:231` still issues an unconstrained query **rejects the entire listener and
> empties every inbox in the company** — and `page.tsx:310-313` swallows that into a `console.error`
> with no user-visible error.
> **Ship the client `array-contains` query first → verify inboxes populate → then tighten the rule.**

### 2d. AI gating — ownership state machine, fail-closed

One authoritative field: `owner: 'ai' | 'human' | 'pending'` + `ownerSetAt`, `ownerSetBy`.

```
AI      --(human sends any message)--------> HUMAN    [sticky — Intercom semantics]
AI      --(explicit takeover click)--------> HUMAN
AI      --(escalation: intent/anger/loop)--> PENDING
AI      --(ANY gate read errors)-----------> PENDING  [fail-closed]
PENDING --(human replies)------------------> HUMAN
PENDING --(SLA elapsed, no human)---------> PENDING + louder alert   [NEVER back to AI]
HUMAN   --(explicit "give back to AI")----> AI
HUMAN   --(resolved + new inbound after N days)--> AI
```

**Guards — complete list, all re-evaluated fresh immediately before `send()`:**
```
PRE-LLM (blocking — saves tokens):
  wamid already processed        → drop           [exists]
  owner != 'ai'                  → draft only
  optedOut / aiPaused / escalated→ silent         [exists]
  toxicity / PII                 → escalate       [exists] ⚠ change catch to fail-CLOSED
  outside AI schedule            → silent

POST-LLM, PRE-SEND (optimistic concurrency control — THE missing piece):
  owner changed since gen-start  → ABORT → save as suggestion
  lastHumanReplyAt > snapshot    → ABORT   ⚠ NOT CHECKED TODAY (:1004-1010 re-reads the very doc
                                             that holds this field and ignores it)
  lastInboundWamid changed       → ABORT (customer superseded the prompt)
  hallucination guard fails      → ABORT   ⚠ currently catch→continue = fail-OPEN
  price token not in catalogue   → ABORT + escalate
  any gate read throws           → ABORT + PENDING  [fail-closed]
```

**Config-only changes, no redeploy, immediate effect:**
- `whatsapp_settings/ab_experiments.aiOnlyEnabled = false` — kills the 10% bucket that bypasses human
  ownership. The kill-switch at `ai-handler.ts:106-114` also releases already-bucketed conversations.
- `whatsapp_settings/distribution.hybridIncludeAi = false` — the AI stops holding a rotation slot.
  It is `true` today only because the field is **absent** and `settings.ts:64` defaults it `?? true`.
- Backfill `experimentBucket: FieldValue.delete()` where `assignedToAi == false`, and clear it in
  `conversations/route.ts:160-162,179-183` and `escalation-service.ts:86-97` alongside `assignedToAi`.

**Hallucination — the LLM must never emit a price digit:**
1. **Slot substitution (primary).** The model writes `{{PRICE_PREMIUM}}` / `{{DEPOSIT_PCT}}`; a
   server-side renderer substitutes from `pricing-config.ts` after generation. Unresolved or unknown
   placeholder = block. Makes an Air-Canada-class misquote (*Moffatt v. Air Canada*, 2024 BCCRT 149 —
   the tribunal held the company liable for its chatbot's statements) structurally impossible.
2. **Numeric allowlist (backstop).** Normalize Arabic-Indic `٠-٩` (U+0660-0669), Extended `۰-۹`
   (U+06F0-06F9), `٫` (U+066B), `٬` (U+066C) → ASCII; extract digit tokens **and Egyptian number
   words** (`تلتميت`, `ميتين`, `خمسميت`, `ألف وخمسميه`, `نص`); block anything not in the catalogue.
   Run **only on the outbound draft** and use `(?<![A-Za-z])\d+(?![A-Za-z])` — in Arabizi the digits
   are letters (`3`=ع, `7`=ح, `5`=خ), so `3ayez a3rf el se3r` false-positives on a naive regex.
3. **Script-consistency check** in `QUALITY_BLOCK_PATTERNS` (`hallucination-guard.ts:49-61`): block
   CJK codepoints and intra-word Arabic/Latin mixing. Live evidence of **both** passing the guard
   clean today: `…التوظيف最终 بيعتمد…` and `بسعر 500 جنيه، شamel headline`.
4. **Suppress the auto-list** when the reply already contains a price, or generate its rows from
   `pricing-config.ts` so there is one ladder.
5. **Rewrite the few-shots** (`whatsapp-ai.ts:524-539`) so the opener asserts nothing about the
   customer; add a hard rule: «ممنوع تنسب لحضرته خبرة/مستوى/مجال لم يذكره».
6. **Delete `client-profile.ts:76-78`** — it labels every unmatched customer `experienced`, which then
   pushes the expensive package.

### 2e. UI — the row and the panel

**Row: 2 lines, ≤3 visual variables, 1 trailing indicator, fixed 72px.** (WhatsApp's own row is 4
slots and nothing else.)

| Keep | Remove / move |
|---|---|
| Avatar with channel glyph in the corner (**one** channel signal, not three) | Coloured left border per channel (`:708`) |
| Name (bold when unread) | Row background tint per tag (`rowTint`, `:706`) |
| Time | Emerald service-window ring (`:717-718`) → chat header |
| Preview, 1 line | Status dot (`:727-731`) — redundant with unread |
| **One** trailing slot: unread pill, else nothing | `assignedModeratorName` (`:789-791`) → render only when it is **not** you |
| — | Brand badge text → collapse into the avatar corner |
| — | 3 tag chips (`:807`) → 1 + `+N` as muted text |
| — | Per-row Radix Popover quick-reply (`:836-854`) → **one** portal-level popover anchored to the hovered row (removes ~12 component instances × 1,452 rows) |

**Filter bar** (`:436-663`, ~20 controls) → a single chip row `الكل · غير مقروء · محادثاتي · [براند]`
with everything else behind a «فلاتر» button opening a sheet + a count badge when active. This is
WhatsApp's own model and Chatwoot's (60+ fields live in a modal; a saved filter becomes a folder).
**Default `myConvsOnly = true` for moderators** — once 2c ships the query is scoped anyway.

**Chat panel** (3,539 lines, 48 `useState`, 515 JSX tags, 33 header buttons):
- Delete lines **1909–2036** — 127 lines the code itself labels *"HIDDEN now, kept for reference"*,
  hidden via `className="hidden"` so React still builds all 21 elements every render.
- Collapse the 12-button desktop action row (`:2038-2358`) to 3 affordances + a kebab reusing the
  existing `moreOpen` sheet (`:3352`).
- Extract `<Composer>` (the `text` state at `:148` re-renders the whole 3,539-line tree per keystroke);
  delete one of the **two** duplicated forced reflows (`:666-671` repeats `:3163-3164`).
- Add `key={`${channel}:${id}`}` to `<ChatPanel>` (`page.tsx:740`) — one line that fixes the
  channel-collision stale-messages bug + the state leak, and lets ~30 lines of manual reset go.
- `loading="lazy" decoding="async"` + intrinsic dimensions in `message-content.tsx` (currently **0**
  occurrences of `loading=|width=|height=` — 40 concurrent full-res fetches on open).

### 2f. Follow-up

```ts
// smart-follow-up-engine.ts:514-524 — replace the whole fetchRecent helper.
// Query the field the gate actually tests. Index (status, serviceWindowExpiresAt) ALREADY EXISTS
// and is deployed — firestore.indexes.json:755-768.
const followable = await db.collection('whatsapp_conversations')
  .where('status','==','active')
  .where('serviceWindowExpiresAt','>', Timestamp.fromMillis(now + SAFETY_BUFFER_MS))
  .limit(300).get();
// then split inbound/outbound/purchased in memory.
```
Scan drops 358 → ~195 reads, coverage 0% → 100%, and `window_closed` becomes **impossible by
construction** (it was 231 of 357 skips in the last run).

Also: skip the purchased query when `settings.segments.post_sale === false` (it is, in production —
100 wasted reads × 24 runs/day for a segment that can never send); write run records to a **dated**
collection and alert when `sent === 0` for N consecutive non-quiet runs; make
`follow-up-stats/route.ts:82-93` return `500` instead of silent zeros (today "broken" and "idle" look
identical); delete the decoy `/api/cron/follow-up` from `vercel.json:3-6` (no follow-up logic since
commit `a052815`); move the hourly trigger into `vercel.json` — the real driver is an **unversioned
cron-job.org job that appears nowhere in the repo**.

---

## 3. Phased migration

| Phase | What | Effort | Risk | Owner action |
|---|---|---|---|---|
| **0 — Instrument** | Listener counter helper logging `docChanges().length`+`fromCache`; webhook timing JSON; `@vercel/otel`; Cloud Monitoring `document/read_ops_count` + `network/snapshot_listeners`; baseline field INP | ½ d | none | none |
| **1 — Quick wins** | §4 table | 1 d | very low | flip 2 settings |
| **2 — Follow-up** | `serviceWindowExpiresAt` query + dated run records + real errors | ½ d | low | confirm cron-job.org job + `CRON_SECRET`; move to `vercel.json` |
| **3 — Render** | `docChanges()`+Map → memo'd row+`useCallback` → memo ChatPanel+`key` → hoist popover → precompute time → virtualize | 3–4 d | medium | none |
| **4 — Assignment** | counters → `assign.ts` → **delete** all 4 legacy pickers → reclaim cron → day-off wiring | 4–5 d | **high** | deploy indexes; fill shift grid; night policy; set `maxOpen` |
| **5 — visibleTo + rules** | dual-write → `inbox_index` → indexes → client query → **then** rules → rollover cron | 5–7 d | **highest** | `firebase deploy --only firestore:indexes,firestore:rules` |
| **6 — UI** | row + filter chips + sheet + header collapse | 3 d | low | approve mockup |
| **7 — AI gating** | ownership field + OCC pre-send + slot substitution + allowlist + few-shot rewrite | 4 d | medium | confirm «وظيفتك علينا» policy |

Phase 4 ships behind `whatsapp_settings/distribution.engineV2 = false` and **shadow-runs for 48 h**
logging what V2 *would* have chosen vs what V1 did, before flipping.

---

## 4. Quick wins — deployable within a day

| # | Change | Where | Expected effect |
|---|---|---|---|
| 1 | Move `validateModeratorMessage` **client-side** (pure sync regex, zero I/O); delete the HTTP call | `chat-panel.tsx:932-944` | Removes 1 serverless RTT (+ possible cold start, ~340 ms marginal) from **100% of sends** |
| 2 | Halt only on `validation.blocking === true`; render 💡 hints as a passive banner **after** sending | `chat-panel.tsx:948-954` | Removes the forced 2nd click + 2nd RTT from most replies >50 chars |
| 3 | `aiOnlyEnabled:false` + `hybridIncludeAi:false` | settings docs, no deploy | Returns **~32% of new conversations** from AI to humans |
| 4 | Precompute `timeLabel` in the snapshot handler; module-level `Intl.DateTimeFormat` | `conversation-list.tsx:154-173` | **−71…−99 ms** per render (74% of measured per-render JS) |
| 5 | Fix the follow-up query | `smart-follow-up-engine.ts:514-524` | `sent` **1 → 20-40/run**; `window_closed` 231 → 0 |
| 6 | Default web `limit(1000)` → `limit(150)` on all four listeners | `page.tsx:231,358,472,533` | Initial doc reads **1,452 → ~370** (−75%). *Pair with #7 — 1,000 docs is only 4.7 days of history at 94 convs/day* |
| 7 | Default `myConvsOnly = true` for moderators + surface the toggle | `page.tsx:82` | Each moderator sees their ~124 threads instead of 8.5% of a firehose |
| 8 | Move the R2 debug `PutObject` into `after()` / gate on `WEBHOOK_DEBUG_LOG` | `webhook/route.ts:65-95` | **−80…−250 ms** warm (−300…−700 cold) off **every** webhook ack |
| 9 | Voice-note poll: `.doc(msg.id).get()` instead of `.where('waMessageId','==',…)` — a field **never written** (0 of 128,391 docs) | `ai-handler.ts:58-74` | Removes a guaranteed **40 s** function hold + 20 wasted reads per voice note (1,201 exist) |
| 10 | `key={`${channel}:${id}`}` on `<ChatPanel>` | `page.tsx:740` | Fixes cross-channel stale messages + state leak |
| 11 | Delete `{ includeMetadataChanges: true }` from the messages listener | `chat-panel.tsx:407` | Halves ChatPanel re-renders (page listeners already dropped this flag for this reason) |
| 12 | `React.memo` on ConversationList + ChatPanel **+ `useCallback`** on the 3 handlers | `page.tsx:620,625,642` | Kills 720 idle re-renders/day. **Both or neither** |
| 13 | Replace `user` with `allowedBrands.join(',')` in the memo deps | `page.tsx:606` | Removes a 1,452-item spread+sort per heartbeat |
| 14 | Delete the dead `:1909-2036` block | `chat-panel.tsx` | −127 lines, −21 elements × ~4 renders/message |
| 15 | Scope the sidebar unread listeners + use `count()` | `sidebar.tsx:190-194,228-232` | Removes 2 permanent unfiltered listeners from **every** page; fixes the badge (today it sums the 50 *smallest* unread counts — implicit ASC on the inequality field) |
| 16 | `initializeFirestore(app,{preferRest:true})` + `serverExternalPackages` | `db.ts`, `next.config.ts` | Cold start 4–5 s → 1–2 s (safe: falls back to gRPC only for `onSnapshot`, unused server-side) |

> **Do NOT ship as a quick win:** switching `distributionMode` to `load_based` / «الأقل شغلاً».
> It is one dropdown click away in `/dashboard/whatsapp/settings:338`, it is literally labelled with
> the owner's own request, and it would (a) return `null` for **every** moderator and (b) add an
> **8,660-document read** to every new conversation. Phase 4 must land first.

---

## 5. Undetermined from code alone

1. **Which "مريم".** مريم عزت محارب (active, ~137 convs) · **مريم هشام سعد (`isActive:false` since 2026-06-17)** · Mariam Samy (inactive). If it's the second, the whole complaint is "her account is deactivated".
2. **Whether "gets no conversations" means no assignments or no work.** Data says assignments land; colleagues answering first is the likelier lived cause (proven on 2 conversations). Ask the moderators.
3. **Three declared-but-undeployed indexes** (`tasks(createdAt,financialPaid,…)`, `employee_attendance(uid,ymd DESC)` from `cde3022`; `tasks(status,createdAt)` uncommitted) return `FAILED_PRECONDITION` in production. Only MCP tools consume them, so impact is nil — but it proves there is **no index deploy gate** in `CLAUDE.md` or CI.
4. **Vercel plan / region.** 8 crons declared but **10 more cron routes exist** with no `vercel.json` entry (`shift-checkin`, `shift-escalation`, `cross-sell`, `presence-sweep`, 3 gateway crons, `attendance-sweep`, `task-due-soon`, `task-start-now`) — all on an external cron-job.org account absent from the repo. `vercel.json` pins **no region**; if Firestore is outside `iad1`, every one of the ~40 serial round-trips per message carries +80–120 ms.
5. **Whether the hourly follow-up cron is alive.** It is today; nothing would tell you if it died (`recordLastRun` stores no caller identity).
6. **Whether `maxDuration` is being hit.** Not declared anywhere, while the AI path deliberately sleeps 18 s (`ai-debounce.ts:15`) + up to 40 s on audio. Stale `pendingAiReplyStamp` from 2026-07-18 is consistent with `after()` being reclaimed mid-flight — inference, not proof.
7. **Render numbers are a lower bound** — Node benchmarks on a fast workstation, excluding React reconciliation and DOM work. Chrome on a mid-range office laptop is typically 2–4× slower.
8. **Per-brand access is inert** — zero of 26 moderator docs have `allowedBrands`, so every brand gate is currently a no-op.

---

## 6. Open questions for the owner

1. **Night shift (00:00–08:00 Cairo)** — nobody rostered = 8h/day (33% of the clock) with zero shift enforcement. (a) roster someone, (b) declare out-of-hours with a queue + auto-reply and **no** live AI selling, (c) AI for out-of-hours only. **Highest-leverage decision in this document** — it decides whether Phase 4 parks or leaks.
2. **When nobody is eligible — park or leak?** Strict answer to request #5 is park + alert admin, AI does not fill in.
3. **Which "مريم"?** May delete an entire workstream.
4. **Messages visibility.** `whatsapp_messages` has no `visibleTo`: denormalize onto **128,391 docs** (write amplification) or route reads through a server API (loses realtime, adds a hop per open)?
5. **How strict is strict?** Shift ends 17:00 mid-conversation: (a) cut instantly, (b) finish the open thread but receive nothing new, (c) hand to the incoming shift. Zendesk does (a); most teams find (b) humane.
6. **«وظيفتك علينا»** — still in `pricing-config.ts:132-133` as `group:'قديمة'` at 2500/3500; a human quoted 2500 today; the AI answered the same question with a different menu anchored at 1490. Sold or retired?
7. **`maxOpen` per moderator** — how many *open* threads at once? (Not `maxDailyTasks`, a designer field that leaked onto moderator docs and reads 5 for Girgis and Silvia.) Owned-queue model suggests 25–40. And: does **one** unopened block a second assignment, or up to N?
8. **Deactivated moderators still own live threads** — 9 of the 200 most recent are assigned to `isActive:false` accounts. Should deactivation release them back to the queue?
9. **Sales / Messenger have no auto-distribution at all**, and the sales route writes `assignedModeratorId` instead of `assignedModerator`, breaking the "my conversations" filter there. Join the unified engine or stay manual?
