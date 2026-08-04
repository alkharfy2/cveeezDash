# Evening AI Shift — Full Autonomy Plan (16:00 → 08:00 Cairo)

**Date:** 2026-08-04
**Trigger:** the evening-shift moderators quit. The AI must run 16:00→08:00 alone and close sales end-to-end.
**Evidence base:** last 100 WhatsApp conversations / 1,859 messages pulled from Firestore (`whatsapp_conversations` + `whatsapp_messages`, ~1,959 reads), plus a full read of the AI pipeline source.

---

## 0. Owner decisions (locked)

| Decision | Choice |
|---|---|
| Autonomy level | **Close the sale end-to-end** — quote, negotiate, payment link, confirm, open the task |
| Channels | **Official Meta + WAHA gateway**, both from day one |
| Media the AI may send | Sample CV images, price-list image, PDF |
| Voice notes / TTS | **No** — deferred |
| Payment confirmation at night | **AI reads the receipt and confirms if it matches** |
| When the AI is stuck | Send a holding reply, mark the conversation, put it first in the morning queue |

⚠️ **Recorded reservation:** enabling AI auto-send on WAHA (moderators' personal numbers) risks a WhatsApp ban on a personal line. The owner chose both channels from day one. Proceeding — with the mitigations in Phase 5 as non-optional.

---

## 1. Why this matters — the traffic is in the evening

From the 100-conversation export:

| Metric | Value |
|---|---|
| Inbound customer messages landing 16:00–08:00 | **593 / 892 = 66.5%** |
| **New** conversations opened in that window | **70 / 100** |
| Busiest hour of the entire day | **17:00 Cairo — 105 messages** |
| Second busiest | **20:00 Cairo — 88** (higher than any morning hour) |
| Current evening reply split | human **492** vs AI/system **92** (AI = 15.8%) |
| Current evening median response time | **1 minute** (71% under 5 min) |

The shift that lost its staff carries **two thirds of all inbound volume and 70% of new leads**. The humans were answering it in a median of 1 minute — that is the bar the AI has to hold.

**What it already costs:** worst observed delay **34.5 h** (علي ناصر, wrote at 02:xx Cairo). 15/100 conversations end on a customer message nobody answered; 6 of those went silent during the evening shift, including customers who wrote «خلاص» and «ها اي الاخبار في جديد ؟».

---

## 2. What the code actually does today (verified)

### 2.1 The AI is currently *barred* from the evening shift
`src/lib/whatsapp/distribution.ts:138-152` — when no moderator is rostered:
```ts
if (roster.shift === 'night' || roster.shift === null) {
  return { id: 'AI', name: 'AI Assistant', isAi: true };
}
console.error(`[distribution] no moderator rostered for the '${roster.shift}' shift — conversation left unassigned`);
return null;
```
Shift windows (`src/lib/shift-types.ts:13-20`): morning 9–17, **evening 17–24**, night 0–8.

So 17:00–24:00 with an empty roster → **assigned to nobody**. Not the AI, not a human. That is the direct cause of the abandoned evening conversations above. The comment records this as a deliberate *Owner decision (2026-07-25)* — this plan reverses it.

Also note **08:00–09:00 Cairo belongs to no shift** (`night` ends 08, `morning` starts 09) → `shift === null` → already silently handed to the AI.

### 2.2 The AI cannot decide to send media — at all
There is **not one `defineTool` in the repository**. The Genkit output schema (`src/ai/flows/whatsapp-ai.ts:138-171`) has `reply`, `intent`, `confidence`, `shouldAutoSend`, `suggestedAction`, `conversationStage`, `emotionalTone` — **no media field**. Every outbound image is fired by hand-written code (funnel actions, the `VOICE_REPLIES_ENABLED` rule, staff routes).

The media library exists and works (`src/lib/media-library.ts`, `media_library` collection, tags + `brandScope` + `folderId`), but the AI can only **suggest**: `ai-handler.ts:1092-1106` writes `suggestedMediaId/Url/Name`, and the **only** consumer is the dashboard thumbnail at `src/components/whatsapp/chat-panel.tsx:2452-2464`. At night nobody clicks it, so the sample is never sent.

### 2.3 WAHA never auto-sends
`src/lib/gateway/gateway-ai.ts:3` — *"Never auto-sends"*; `saveGatewaySuggestion` hard-codes `shouldAutoSend: false` (`:48`). Gateway AI is suggestion-only by construction.

### 2.4 Payment confirmation is human-only
Funnel: any image while awaiting payment → `createEscalation` + `{ awaitingPaymentReview: true, escalated: true, assignedToAi: false }` (`src/lib/funnel/runtime.ts:1417-1448`). Paid delivery requires a staff login (`src/app/api/funnel/unlock/route.ts:44-50`, `requireOperator`). A Gemini-vision receipt analyser already exists (`src/lib/payment-analyzer.ts`) — it just isn't trusted to confirm.

### 2.5 🔴 A bug that mutes the AI permanently
`ai-handler.ts:587-604` auto-resumes the AI 24 h after an escalation — but it reads `escalatedAt`, and `createEscalation` (`src/lib/escalation-service.ts:86-100`) writes `escalated: true` **without `escalatedAt`**. So every escalation raised by the toxicity / PII / funnel-stall / funnel-interrupt paths sets `escAtMs = 0`, the branch never fires, and the AI is **silenced on that conversation forever** unless a human opens it. With no humans at night, these accumulate.

---

## 3. What the live messages prove about AI quality

### 3.1 The AI promises media it cannot send
`smart-follow-up-engine.ts:288`:
```ts
`{name}، عملتلك نموذج CV من نفس مجالك (${ctx.industry || 'مجالك'}) — تشوفه قبل ما تقرر أي حاجة 📎
الأسعار بتبدأ من ٢٥٠ج للـ ATS، وفيه تعديل مجاني بعد التسليم. أبعتلك النموذج دلوقتي؟`
```
Two defects in one string, both observed live:
1. **Placeholder leak** — customer *ابراهيم* literally received «من نفس مجالك **(مجالك)**» because `ctx.industry` was empty. He never replied again.
2. **It offers a sample the follow-up engine has no code path to send.**

### 3.2 The AI repeats itself verbatim
Customer *Radwa Alaa* received the **identical** follow-up **5 times**. She answered «صباح الخير» each time; the AI never adapted, then she went silent. That is a template loop, not a conversation.

### 3.3 Three different prices coexist
| Source | Price |
|---|---|
| Funnel (`runtime.ts:71`) | `PREVIEW_UNLOCK_PRICE_EGP = 150` |
| Sales prompt (`whatsapp-ai.ts:518-539`) | packages 1490 / 890 / 560 |
| What the AI actually says, and what humans charge | **200–250 EGP** |

### 3.4 Style gap — measured, not guessed

| | avg chars/msg | % messages containing a question |
|---|---|---|
| Mohrael Hany | 94 | 25% |
| Donia Ahmed Attya | 75 | 33% |
| وفاء محمد طارق | 115 | 28% |
| مريم عزت محارب | 49 | 17% |
| **Human average** | **~80** | **10–33%** |
| **AI (all bots)** | **138** | **81%** |

The AI writes **~70% longer** messages and interrogates in **81%** of them vs a human's ~25%. It reads as a form, not a salesperson.

### 3.5 Where the AI is genuinely fine
Asked «التكلفة كام» it answered: *«تكلفة الـ CV بتختلف حسب نوعه يا فندم، ممكن اعرف مجال حضرتك عشان ارشحلك الأنسب؟»* — correct move, correct register. **The reasoning is good; the plumbing is broken.** That is why this is fixable.

---

## 4. The human script the AI must imitate (extracted from real wins)

### 4.1 Price question → qualify first, never quote immediately
Consistent across Donia, وفاء, مريم:
> «اهلا وسهلا معاك دنيا من شركة Cveeez — ممكن اعرف ايه مجالك حضرتك؟ وهتقدم داخل ولا خارج مصر؟»
> «خبرة حضرتك كام سنة يا فندم؟»

Three qualifiers before any number: **field → inside/outside Egypt → years of experience.** Only then a price.

### 4.2 When they do quote, they bundle value
> [Girgis] «CV ATS / بتستلم pdf+word+photo / Cover letter مجاناا / وتعديل لحد ما ينول رضاك — كل دا بـ 250 بس»

### 4.3 Objection «السعر عالي شوية»
> [Donia] «تمام يا فندم هنعمل لحضرتك خصم»

⚠️ This **contradicts** the current prompt rule *«ممنوع تخصم من نفسك… هرجع للإدارة»* (`whatsapp-ai.ts:544`). Owner must decide which stands (see §7).

### 4.4 Payment — full upfront, no 50/50
> «استازنك اسكرين بالتحويل عشان المصمم يبدا»
> «01029010778 (صاحب الحساب: د/ خليفة محمد خليفة محمد) — متاح عليه تحويل انستا باى وفودافون كاش»
> InstaPay: `https://ipn.eg/S/alkharfy/instapay/2VN0Ql`
> «تم تاكيد الدفع»

**Zero instances of a 50/50 deposit in real human practice.** This confirms the funnel's refusal (`runtime.ts:855-867`) and contradicts the sales prompt, which is instructed to offer it (`whatsapp-ai.ts:508, 543, 587`).

### 4.5 Delivery terms they state
24 h from the payment screenshot; Thursday orders 48 h; Friday off.

---

## 5. Implementation phases

### Phase 1 — Stop the bleeding (safe, no behaviour change)
1. Fix the placeholder leak at `smart-follow-up-engine.ts:288` — if `ctx.industry` is missing, drop the parenthetical entirely; never pad.
2. Remove the sample promise from any template that cannot send a sample.
3. Add `escalatedAt: now` in `escalation-service.ts` so the 24 h auto-resume works.
4. Add a repeat guard to the follow-up engine — never send the same template twice to one conversation.

### Phase 2 — Give the AI hands (the core change)
5. Introduce the first **LLM tools** in the codebase:
   - `send_sample_image(industry)` → resolves from `media_library` by tag, brand-scoped
   - `send_price_list()`
   - `send_document(kind)` → PDF
   Wire them into the Genkit flow and let `ai-handler` execute the tool call through the existing `sendImageMessage` / `sendDocumentMessage` / `sendWahaMedia` helpers.
6. Guardrail: a tool call that resolves to no asset must **degrade to text that makes no promise**, never to a promise of a file that won't arrive.

### Phase 3 — Open the evening shift
7. Extend `distribution.ts:142` to hand `evening` to the AI **when the roster is empty**, behind a Firestore flag (`eveningAiEnabled`) you can flip off instantly.
8. Reconcile `aiScheduleEnabled` — its default window (10:00–20:00) would silence the AI during exactly the hours it now owns. Either leave it disabled or widen it; the two must not contradict.
9. Close the 08:00–09:00 no-shift hole explicitly rather than leaving it to `shift === null`.

### Phase 4 — Sell like the humans
10. Rewrite the sales prompt around the extracted script: **qualify (field → in/out Egypt → years) before quoting**, target **≤90 chars** per message, **≤1 question per message**, حضرتك/يا فندم register.
11. Unify the price to a single source of truth. Kill the 150 vs 250 vs 1490 contradiction.
12. Resolve the 50/50 contradiction one way across funnel + prompt + unlock route.

### Phase 5 — Payment autonomy + WAHA (highest risk)
13. Let the receipt analyser confirm automatically **only** on a strong match (amount + wallet + recency). Anything short → hold + queue for morning, per the owner's fallback choice.
14. Enable WAHA auto-send behind a per-brand flag, with **mandatory mitigations**: per-number rate limit, human-like pacing (already in `sendWahaText`), a daily cap, and an automatic halt on any number showing ban signals.

### Phase 6 — Safety net
15. Holding-reply + morning-queue path for every "AI is stuck" branch (low confidence, hallucination guard, repeat guard, toxicity, PII).
16. Night dashboard counter + alert so you can see what the AI did while you slept.

---

## 6. Sequencing

Phases 1 and 2 are prerequisites for everything else — **do not open the evening shift (Phase 3) before the AI can actually send a sample**, or you scale up a bot that promises images it cannot deliver, to 66% of your traffic.

---

## 7. Open decisions for the owner

1. **Discounts** — humans give them on the spot («هنعمل لحضرتك خصم»); the prompt forbids them. Which rule wins at night, when nobody can approve one?
2. **50/50 deposit** — not used by any human in the sample. Retire it from the prompt, or make it real everywhere?
3. **Canonical price** — 250 EGP appears to be the live CV price. Confirm, so the three sources can be collapsed into one.
4. **«وظيفتك علينا»** is still being pitched live by Donia and آيه (with a job-outcome framing), although it was previously retired as a promise. Confirm whether the AI may sell it.

---

## 7.5 Night-sale last mile (added 2026-08-05)

The chain used to break at the final step: a brand-new night customer's receipt matched no
existing task, so the payment sat in "جاري مراجعة الدفعة" until morning — the AI sold and
collected, then dropped the order. `src/lib/night-sale.ts` closes it:

- **Trigger:** high-confidence receipt, EGP, no existing unpaid task, conversation not opted-out
  and NOT in an active funnel (the funnel's 150 unlock has its own human-reviewed path).
- **Amount trust:** must match a price this conversation was actually quoted
  (`lastQuotedAmounts`, captured from every priced AI reply) ±5%, or a 50% deposit of one, or an
  exact official catalog price. Matches nothing → falls back to morning review unchanged.
- **Creates:** the `tasks` doc (priority high, 24h due, financials + `appliedPaymentMessageIds`
  stamped at creation so the analyzer's own apply-transaction can't double-add) + the `sales`
  record + conversation link/tag — all idempotent via a deterministic doc id derived from the
  receipt's wamid (`.create()`, redelivery hits ALREADY_EXISTS and sends nothing).
- **Says:** one confirmation (full or deposit wording with the exact remaining amount) + the
  data-request checklist (with the «البيانات المطلوبة» image when the library has it).
- **Alerts:** admin push + bell notifications ("محتاج تعيين مصمم") + `ai_night_activity` counters.
- **Guards added around it:** the payment prefilter now also fires for conversations quoted in
  the last 48h (a caption-less screenshot from a new customer previously skipped analysis
  entirely), and the generic AI stands down on payment-captioned images so the client hears one
  voice about their money.

## 8. Not done / limits of this analysis

- The sample is the **most recent 100 conversations**, capped at 60 messages each — recency-biased, and long threads are truncated.
- Conversation outcome fields (`purchased`, `saleRegistered`, `amount`) were **empty on all 100 records**, so win-rate could not be computed. Style conclusions rest on engagement and drop-off, not confirmed revenue.
- Live Firestore settings (`whatsapp_settings/ai`, `.../distribution`, `shift_settings/config`) were not read; all defaults quoted here are code defaults.
- The Messenger channel was not audited.
