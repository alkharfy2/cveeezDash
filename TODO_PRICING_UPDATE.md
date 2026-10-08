# TODO — Pricing Update 2026 (Step 1 inventory — NO edits made yet)

Branch: `update/pricing-2026`. Search done across `src/**`. Below is every place
prices live, grouped, plus **blocking ambiguities** that need your decision
before any edit (per your "اوقف واسألني عند أي غموض" rule).

## A. Central price source (the real config)
| File | What | Current values |
|---|---|---|
| `src/lib/market-config.ts` (L63-70) | EGP market price RANGES per service (the source of truth the prompts mirror) | ats 150-300 · standard 200-400 · linkedin 150-250 · europass 200-350 · portfolio 300-500 · thousand_jobs 400-600 · cv_edit 100-200 · gulf_cv 200-400 |
| `src/lib/hallucination-guard.ts` (L8-15, 27-28) | Mirrors the same ranges + `ABSOLUTE_MIN_PRICE=100`, `ABSOLUTE_MAX_PRICE=600` (blocks AI replies outside this) | same ranges; absolute cap **600** |

## B. AI prompt files (price text the AI quotes to clients)
- `src/ai/flows/whatsapp-ai.ts` (L276, 358-366, 393-394) — service price list + fallback text
- `src/ai/flows/claude-closing.ts` (L18-25, 28) — price list + anchoring (450ج/250ج)
- `src/ai/flows/copilot-variants.ts` (L26-33, 97-98) — price list + examples
- `src/lib/moderator-copilot.ts` (L241, 340, 419) — suggested replies + range warning text

## C. Sales scripts (hardcoded prices, incl. Arabic numerals ٢٥٠ج)
- `src/lib/objection-playbook.ts` (L23, 93, 112) — ٢٥٠/٢٠٠/١٥٠ج tiers
- `src/lib/smart-follow-up-engine.ts` (L222, 287-288) — "من ١٥٠ج للـ ATS"
- `src/lib/commitment-reply.ts` — price mentions (to verify)

## D. UI / structured data
- `src/components/whatsapp/register-sale-dialog.tsx` (L18-20) — `PACKAGES` array: basic=150, advanced=250, vip=400
- `src/components/whatsapp/list-message-builder.tsx` (L401) — placeholder text only ("ATS — 200ج")

## E. WhatsApp interactive list / templates
- `src/app/api/list-templates/seed/route.ts` (L42-51) — svc_ats 250ج · svc_standard 200ج · svc_gulf 300ج · svc_linkedin 200ج · svc_apply (1000 وظيفة) 500ج
- `src/lib/list-templates.ts` — pricing keyword detection (no hardcoded price; verify)

## F. Tests
- `src/lib/__tests__/smart-follow-up.test.ts` — fixtures referencing prices

## G. OUT OF SCOPE (different product / not service prices) — confirm before touching
- `src/lib/claude-ai-service.ts` (L26-28) — **Prompt-Master BOOK** product: 299/499/999 ج.م/سنة. This is a different product line, NOT the CV services. → leave untouched?
- `src/lib/types/user.ts` (L126-131) — gamification rewards (300/700/2000), NOT prices. → leave untouched.
- `src/app/api/sms-payments/route.ts` — example SMS text "200 EGP" (parser sample), NOT a price. → leave untouched.

---

## 🔴 BLOCKING QUESTIONS (need your answers before editing)

The new official list is **structured by service + language + experience tier**;
the current code uses **flat min/max ranges per service with no language/tier
dimension**. You also said: *"خليك conservative: غيّر بس الأرقام، متغيّر structure"*.
These conflict — so I need decisions:

1. **Ranges vs fixed**: market-config/guard/prompts use a single `min-max` per
   service. New list has 4 prices per CV type (1 lang / 2 lang / diff lang /
   big exp). Do I:
   - (a) set each service range to span its new variants (e.g. CV ATS →
     `min 250, max 500`; Standard → `200-500`), and let the AI prompt list the
     4 variant prices explicitly? **(recommended — keeps structure, accurate)**
   - (b) collapse to the single base price (ATS=250, Standard=200) as min=max?
   - (c) something else?

2. **LinkedIn**: old `150-250` → new **Personal 500 / Company 2000**. Confirm
   the big jump + how to range it (500-2000?).

3. **Portfolio**: old `300-500` → new **Personal 1000 / Company 2000**. Confirm.

4. **"1000 وظيفة" service**: code has `thousand_jobs` / "تقديم 1000 وظيفة" at
   400-600 (seed = 500ج). New list has **"تنسيق وتجهيز 10 مواقع توظيف: 700"**.
   Are these the **same service rebranded** (1000-jobs → 10 job-sites @700), or
   two different services? Keep the old "1000 وظيفة" wording or replace it?

5. **Services NOT in the new list** — `europass` (200-350), `gulf_cv` /
   "سيرة خليجية" (200-400), `cv_edit` / "تعديل سيرة" (100-200). New list omits
   them. Per your rule I won't delete — but do I: keep current prices as-is,
   update them, or remove the service entirely? (need decision per service)

6. **hallucination-guard `ABSOLUTE_MAX_PRICE = 600`**: new legit prices reach
   **1000 / 2000** (Portfolio, LinkedIn Company). With cap 600 the guard will
   **block the AI from quoting the new valid prices**. I must raise it (to
   ~2000) — confirm.

7. **register-sale-dialog PACKAGES** (basic/advanced/vip = 150/250/400): these
   tier names don't map to the new list. Map them how? (e.g. basic→Standard
   200, advanced→ATS 250, vip→? ) — need explicit mapping.

8. **Cover Letter**: new list bundles "CV ATS + Cover Letter". Is Cover Letter
   always included in ATS price now (no separate line), as the new list implies?

**No files will be edited until these are answered.**
