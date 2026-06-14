# WhatsApp Campaigns Revamp — Non‑Buyer Targeting Plan

**Status:** Phase 0 + Phase 1 in progress (this branch)
**Owner decisions:** see “Open decisions” at the end — sensible defaults chosen, adjustable later.
**Date:** 2026‑06‑14

---

## 1. The problem (verified by code audit)

The campaigns page (`/dashboard/whatsapp-broadcast`) today can **only** target the `clients`
collection — i.e. people who **already bought** (filtered by `lastTaskDate`, `totalSpent`,
`tier`, and service type from `tasks`). See [getTargetClients()](src/lib/broadcast-service.ts#L175).

It has **zero** concept of conversation funnel state, so it **cannot** target:
- people who chatted but **didn’t buy**
- people who **got a price/details and went silent**
- people who are **still thinking**
- **hot / ready‑to‑buy** leads
- people the **AI follow‑up never reached**

All of those signals already exist — but on `whatsapp_conversations`, not `clients`.

The deleted **re‑engage** page (commit `78dd7de`) used to do a crude version of this
(non‑purchaser conversations grouped by day → marketing template). We are folding that
purpose **into campaigns**, properly, with real behavioral segments.

---

## 2. Real targeting signals available (on `whatsapp_conversations`)

| Signal | Field | Values | Writer (reliability) |
|---|---|---|---|
| Funnel stage history | `funnelStages` (map) | first_message, discovery, pricing_inquiry, objection, commitment, purchased | `trackFunnelEvent()` — reliable |
| Got a quote | `hasReceivedQuote` | bool | set when moderator sends pricing — reliable |
| Tags | `tags[]` | purchased, completed, bad_client, lost, spam, followed_up_no_reply | mixed |
| Lead temperature | `leadLevel` / `leadScore` | cold/warm/hot/on_fire · 0–100 | `persistLeadScore()` — reliable |
| Emotional tone | `lastEmotionalTone` | curious, hesitant, urgent, frustrated, ready_to_buy, neutral | sentiment‑tracker |
| 24h service window | `serviceWindowExpiresAt` | Timestamp | inbound handler |
| CTWA 72h free window | `fepExpiresAt` | Timestamp | inbound handler |
| Opted out | `optedOut` | bool | opt‑out handler |
| AI waiting on reply | `followUpAwaitingReply` | bool | smart‑follow‑up |
| AI follow‑up history | `smartFollowUpHistory`, `lastSmartFollowUpAt` | array / ts | smart‑follow‑up |
| Recency / volume | `lastMessageAt`, `messageCount` | ts / int | every message |
| Phone / name | `clientPhone`, `clientName` | string | inbound |

`SKIP_TAGS = ['completed','bad_client','lost','spam']` and `purchased` always exclude.

---

## 3. WhatsApp policy & pricing facts (web research, 2025–2026)

- **Per‑message pricing** since Jul 1 2025 (no more per‑conversation). Billed by **category + country**.
- **Egypt marketing template ≈ 3.18 EGP/msg** from Jan 1 2026 (down ~40% from 5.31).
  > ⚠️ Code currently uses `COST_PER_MESSAGE_EGP = 0.85`. **Flagged for owner** — see open decisions.
- **Inside the 24h window:** free‑form text & utility are **free**. **Outside it:** only approved
  **templates** are deliverable (marketing = billable).
- **CTWA** (click‑to‑WhatsApp) reply within 24h opens a **72h free entry point** (any message free).
- Best practice: re‑engage **quote‑sent‑not‑paid first** (hottest); cap **1–2 marketing/week**;
  3‑touch drip (reminder → incentive day 2–3 → last chance day 5–7); send **9–11:30am or 6:30–9pm Cairo**.
- Deliverability: respect opt‑out, warm up numbers, rotate templates (yellow/red quality → throttle), per‑user marketing cap (Meta silently drops over‑sends).

---

## 4. Design — non‑buyer segments

All segments exclude: `purchased`, SKIP_TAGS, `optedOut` (conversation **and** `broadcast_optouts`),
no/invalid phone, and the **recently‑messaged frequency cap** (14d, reused).

| Key | Arabic | Who | Window | Send mode |
|---|---|---|---|---|
| `still_thinking` | لسه بيفكر (واقف على السعر) | `hasReceivedQuote` & not bought | out‑of‑window | template |
| `price_ghost` | سأل عن السعر واختفى | reached pricing_inquiry/objection, no quote, silent | mixed → out only (P1) | template |
| `ai_never_messaged` | الـAI لسه مكلمهوش | no `smartFollowUpHistory`/`lastSmartFollowUpAt` | out‑of‑window | template |
| `hot_ready_to_buy` | جاهز للشراء 🔥 | `leadLevel` hot/on_fire or tone ready_to_buy | mixed | handoff list + gated template |
| `went_cold` | بَرَد / اختفى | silent 7–90 days, ≥2 msgs | out‑of‑window | template |
| `never_engaged_one_msg` | رسالة واحدة وسكت | ≤3 msgs, never reached pricing | mixed → out only (P1) | template |

**AI‑territory guard (mandatory):** never message a conversation that is **in‑window AND**
`lastMessageAt` within `READ_LOOKBACK_DAYS (4)` **or** `followUpAwaitingReply === true` — the
smart‑follow‑up engine owns those. In Phase 1 we send **only to out‑of‑window** recipients,
which structurally avoids overlap (the engine skips `window_closed`).

---

## 5. Merge decisions (minimal & safe)

- **KEEP & EXPAND** `whatsapp-broadcast` as the single campaigns hub. Add conversation‑based
  segments **alongside** the existing client audiences (audience‑source toggle). No new page.
- **FOLD** the deleted re‑engage purpose into these segments (done — no page recreated).
- **LEAVE UNTOUCHED** `/dashboard/campaigns` (task‑welcome config, a different `campaigns`
  collection) — unrelated. Optionally relabel later to avoid name confusion.
- **DO NOT MERGE** (now): AI smart‑follow‑up settings (engine territory), WhatsApp inbox,
  queue, analytics, `follow-up` leads pipeline. Linking later is fine; merging risks double‑messaging.
- `whatsapp-sales` is a pure redirect — safe to delete later (optional).
- **REUSE** `getOptouts()`, `getRecentlyMessagedPhones()`, batching, auto‑pause‑on‑block, and
  the template send path unchanged.

---

## 6. Architecture changes

- `types/whatsapp.ts`: add `BroadcastAudienceSource = 'clients' | 'conversations'`,
  add the 6 segment keys, add `source?` to `BroadcastTargetAudience`, add optional non‑buyer
  fields to `WhatsAppConversation`.
- `broadcast-service.ts`: add `CONVERSATION_SEGMENTS` + `getTargetConversations(segment, opts)`
  (queries `whatsapp_conversations`, computes window, applies AI guard) +
  `previewConversationSegment(segment, opts)` (returns eligible/in‑window‑excluded/ai‑excluded/cost).
  Centralize SKIP_TAGS / window math (mirror of engine).
- `broadcast/route.ts`: `preview` and `create` branch on `source === 'conversations'`.
  Send loop **unchanged** (template). Phase 1 recipients = **out‑of‑window only**.
- `whatsapp-broadcast/page.tsx`: audience‑source toggle + segment picker + richer preview
  (billable out‑of‑window count, in‑window/AI‑excluded count, cost). Template flow unchanged.

No new Firestore composite index needed (single `lastMessageAt` range + JS post‑filter; `leadLevel` `in` is single‑field).

---

## 7. Phased rollout

- **Phase 0 — foundation (read‑only, no sends):** `getTargetConversations` + conversations
  `preview`. Wizard shows segment counts + window split. Lets owner validate sizes on real data.
- **Phase 1 — out‑of‑window win‑back (templates):** enable sending for the out‑of‑window
  segments via the existing template path (opt‑out + freq‑cap + batching + auto‑pause). = re‑engage, segment‑driven.
- **Phase 2 — ~~free‑text in‑window~~ — DROPPED (owner decision Jun‑14):** the AI smart‑follow‑up
  engine **already** sends free messages inside the 24h window. Building free‑text in‑window
  campaigns would duplicate it (same mistake as re‑engage). The AI engine stays the sole owner of
  in‑window messaging; campaigns only do out‑of‑window templates + handoff.
- **Phase 3 — hot‑lead handoff (DONE via existing Queue page):** `hot_ready_to_buy` is handoff‑only —
  the wizard links to `/dashboard/whatsapp/queue` (which already ranks leads by temperature) instead
  of bulk‑sending. Server blocks create for handoff‑only segments.
- **Phase 4 — analytics & safety (future):** per‑segment reply‑rate, recommended daily ceiling/warm‑up, overlap report.

**Phases 0 + 1 + hot‑handoff shipped together** (commit `8042a7c` + follow‑up). Phase 2 cancelled.

---

## 8. Risks & mitigations

- **Double‑messaging the AI engine** → AI‑territory guard + out‑of‑window‑only sends in P1.
- **Firestore read cost** (cost‑sensitive project) → mandatory recency cutoff + `.limit(2000)`; no all‑time scan.
- **Stale window between create & send** → P1 only sends templates (valid out‑of‑window); P2 re‑checks window per recipient.
- **Marketing per‑user cap / quality throttle** → reuse 14d freq‑cap, batch + auto‑pause on >5% block, recommend daily ceiling.
- **Opt‑out in two places** → exclude `conversation.optedOut` AND `broadcast_optouts` set.

---

## 9. Decisions (owner‑confirmed Jun‑14‑2026)

1. ✅ **Cost constant** → `COST_PER_MESSAGE_EGP = 3.18` (Egypt marketing rate, 2026). **DONE.**
2. ✅ **hot_ready_to_buy** → **handoff to a human via Queue page**, never bulk‑sent. **DONE.**
3. ✅ **Phase 2 (free‑text in‑window)** → **dropped** (AI engine already does in‑window free messages). **DONE.**
4. **Recency windows** (defaults, adjustable): still_thinking/price_ghost/ai_never_messaged = 30d, went_cold = 7–90d, never_engaged = ≤14d.
5. **Frequency cap**: keep 14‑day exclusion. *(Default — revisit vs web’s 1–2/week if needed.)*
6. **`/dashboard/campaigns`**: left as‑is (task‑welcome config, unrelated).
