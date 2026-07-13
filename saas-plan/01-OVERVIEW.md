# 01 — OVERVIEW: The Master Concept & Execution Plan

> **Working codename:** **Radd** (رد — "reply") — a white-label, Arabic-first, multi-tenant WhatsApp sales-operations SaaS. Final brand name locked in Phase 0.
> **Document purpose:** the single source of truth for the commercial concept, business model, target architecture, and phased execution plan to turn the proven single-tenant **cveeez** dashboard into a subscription SaaS. Feature-level detail lives in `02-FEATURES.md`; the AI build prompt in `03-BUILD-PROMPT.md`; roles, compliance, and gaps in `04-ROLES-AND-NOTES.md`.

---

## 1. Executive Summary

**Radd is an Arabic-first, white-label, multi-tenant SaaS that lets any Egyptian or Arab-world business run its entire WhatsApp sales operation from one subscription.** Each customer signs up, gets an admin login, customizes the product for their own brand, connects one or more WhatsApp numbers (official Cloud API **or** an unofficial WAHA gateway — their choice, gated by plan), switches on an AI that replies and sells like a real human moderator, and creates employee/agent seats with their own usernames and passwords — all bounded by their subscription plan.

The product is **not a chatbot builder and not "just an inbox."** It is a bundled operating system for a service business's front line:

- **WhatsApp shared inbox** — one unified inbox across multiple numbers/brands, real-time, with assignment, tagging, internal notes, and per-brand access control.
- **AI auto-reply engine** — an Egyptian/Gulf-dialect closer (not a generic bot) with a hardened guard stack (opt-out, toxicity, PII, hallucination, dedup, human-handoff), multi-provider failover, and per-tenant persona/pricing/knowledge.
- **CRM** — clients, leads pipeline, lead scoring, conversion funnel, and a customer-360 dossier.
- **Accounting** — payment ingestion (SMS/card/screenshot), auto-matching, invoicing, receivables, and a payment-gated delivery workflow.
- **Team management** — seats/roles, presence, attendance, shift scheduling, agent performance analytics, and an AI training academy.

**Monetization is a pure software subscription**, sold and paid in **EGP** through local rails (Paymob/Kashier/Fawry) with a global Merchant-of-Record path (Paddle) for international customers. **WhatsApp message fees are NOT resold or fronted by the platform** — under the Meta **Tech Provider** model each tenant brings its own WhatsApp Business Account (WABA) and Meta bills the tenant directly, so Radd charges only a platform fee plus metered AI. This removes message-spend liability and FX float on message costs (see §3.1, §6.3).

The strategic decision is a **clean multi-tenant rebuild** of a new SaaS product that **ports the proven cveeez modules** (inbox, AI reply engine, CRM, accounting, gateway media library, per-brand access) — not a retrofit of the single-tenant app, which has zero tenancy primitives, committed live secrets, ~60 flat global Firestore collections, and credentials wired through process-global env vars. **Marketing "campaigns" are explicitly excluded** from core scope (future optional add-on only).

The wedge: **nobody in MENA sells an Arabic-native, dual-channel (official + personal-number) WhatsApp inbox bundled with CRM + accounting + team management, priced and paid in EGP, with an AI that sells like a human.** Global tools are English-first with message markups; the Arabic incumbents are enterprise chatbot/CPaaS vendors, not self-serve SMB suites.

---

## 2. Vision & Value Proposition

### 2.1 Vision

**Give every Arab service business the sales machine that only a well-run agency can afford today** — a WhatsApp front line where AI never sleeps, every payment is tracked, every agent is measured, and the owner sees the whole operation in Arabic, on one screen, for a price paid in EGP.

### 2.2 Value proposition (the one-liner)

> *"Run your entire WhatsApp business — reply, sell, collect, and manage your team — in Arabic, from one dashboard, from ~1,500 EGP/month."*

### 2.3 Why customers buy (jobs-to-be-done)

| Pain today | What Radd replaces | Value delivered |
|---|---|---|
| Agents miss/slow-reply on WhatsApp; leads go cold | Manual phone-juggling | AI replies in seconds 24/7; speed-to-lead lift |
| No record of who said what / who sold | WhatsApp on personal phones | Unified inbox + CRM + per-agent attribution |
| Payments in DMs, screenshots, no reconciliation | Manual bookkeeping | Auto-matched payments + invoicing + receivables |
| No visibility into team output | Guesswork / spreadsheets | Presence, attendance, performance, payroll math |
| Stitching 3–4 foreign tools billed in USD | Wati + a CRM + a spreadsheet | One bundle, one EGP invoice |
| Foreign tools don't "speak Egyptian" | Generic English bots | Dialect AI that sells like a human moderator |

### 2.4 Ideal Customer Profiles (ICP)

**Beachhead market: Egypt.** Expansion: KSA, UAE, then wider Gulf/Levant (higher willingness-to-pay, Arabic still underserved by self-serve products).

1. **Primary ICP — Service SMBs that sell over WhatsApp (5–30 staff).** CV-writing, clinics/dental, tutoring/e-learning, real-estate brokers, travel agencies, cosmetic/beauty clinics, home services, e-commerce D2C sellers. High DM-to-sale motion, deposits/installments common, WhatsApp is the primary channel.
2. **Secondary ICP — Marketing/design agencies running many client brands.** They need per-brand access control, multi-brand routing, moderator work-window logging, and commission/performance analytics — a segment **no competitor is purpose-built for**. Strong white-label/reseller angle. **Tenancy model: one agency = one organization (org) holding many brands** via the ported per-brand access control; multi-org membership is reserved for reseller staff who log into several distinct client orgs (see §6.2).
3. **Tertiary ICP — Solo operators & micro-teams (1–3 people).** Enter on the low tier / gateway channel; upgrade as they hire agents.

**Anti-ICP (not now):** large regulated enterprises (banks/telecom) — served by Unifonic/Cequens; pure marketing-blast buyers — served by AiSensy/Interakt and outside our excluded "campaigns" scope.

---

## 3. Business Model

### 3.1 Model shape (decided)

- **Pure software subscription**, billed monthly or annually. **Annual = 2 months free = 16.7% off** (single, decisive figure — not a 20–25% claim).
- **Plan tiers gate four levers:** (1) number of WhatsApp numbers, (2) number of employee/agent seats, (3) official-vs-gateway channel access, (4) which feature modules unlock.
- **WhatsApp message monetization — Tech Provider, no platform wallet.** Radd enrolls in Meta's **Tech Provider** program and uses **Embedded Signup** so each tenant connects **its own WABA + number + payment method**; **Meta bills the tenant directly** for template/message fees (Egypt marketing ≈ **3.18 EGP** from Jan 2026; service replies inside the 24h window are free). The platform **never fronts or resells** Meta message spend — this eliminates message-spend liability and EGP→USD float on message costs. Reselling messages (a credit line + markup + a prepaid message wallet) requires **Solution Partner (BSP)** status and is a **deliberate future option at scale**, not a launch feature.
- **AI is the only metered cost the platform carries.** A monthly **AI-reply credit** allowance is included per tier; overage is sold in bundles, or the tenant can **bring its own AI keys (BYOK)** on higher tiers to zero out the AI COGS. AI-vendor costs are USD-denominated, so BYOK also transfers the only remaining FX exposure to the tenant.

**FX assumption (pinned):** prices are **set in EGP**; USD equivalents shown at **50 EGP/USD as of July 2026** and **re-pegged quarterly**. EGP is expected to weaken before launch, so USD figures are indicative only; EGP list prices are the contract.

### 3.2 Subscription tiers (module-level gating)

Four named tiers. Working Arabic names are illustrative branding. Prices are **platform/software fees in EGP** (primary), USD indicative at 50 EGP/USD. WhatsApp message spend is billed by Meta to the tenant, separately. Sub-feature granularity (which CRM/accounting capabilities appear at each tier) lives in `02-FEATURES.md`; this table gates at the **module** level.

| | **Bidaya** (بداية / Starter) | **Numuw** (نمو / Growth) | **A'mal** (أعمال / Business) | **Wukala** (وكالة / Agency & Enterprise) |
|---|---|---|---|---|
| **Monthly price** | **1,499 EGP** (~$30) | **4,499 EGP** (~$90) | **9,900 EGP** (~$199) | **Custom** (from ~20,000 EGP / ~$400) |
| **Annual (2 mo free, 16.7% off)** | 14,990 EGP/yr | 44,990 EGP/yr | 99,000 EGP/yr | Custom |
| **WhatsApp numbers** | **1** | **2** | **5** | **Unlimited** (fair-use) |
| **Agent/employee seats** | **2** | **5** | **15** | **Unlimited** (fair-use) |
| **Channel: WAHA gateway** | ✅ | ✅ | ✅ | ✅ |
| **Channel: Official Cloud API** | ❌ (add-on) | ✅ | ✅ | ✅ |
| **Included AI reply credits/mo** | 1,000 | 5,000 | 20,000 | Custom / BYOK |
| **Unified inbox module** | ✅ | ✅ | ✅ | ✅ |
| **AI auto-reply module** | ✅ | ✅ | ✅ | ✅ |
| **CRM module** | ✅ | ✅ | ✅ | ✅ |
| **Accounting module** | ❌ | ✅ | ✅ | ✅ |
| **Team-management module** | ❌ | ❌ | ✅ | ✅ |
| **Per-brand access / multi-brand routing** | ❌ | ❌ | ✅ | ✅ |
| **AI Training Academy** | ❌ | ❌ | ➖ add-on | ✅ |
| **White-label (own domain, logo, no "Radd" branding)** | ❌ | ❌ | ➖ add-on | ✅ |
| **BYO AI keys (BYOK)** | ❌ | ❌ | ✅ | ✅ |
| **Support** | Email/chat | Email/chat, 24h SLA | Priority, 8h SLA | Dedicated CSM |

Legend: ✅ included · ➖ partial/add-on · ❌ not available.

### 3.3 Add-ons (à la carte)

| Add-on | Price (EGP/mo) | Notes |
|---|---|---|
| Extra agent seat | 300 EGP (~$6) | Per seat beyond tier cap |
| Extra WhatsApp number | 700 EGP (~$14) | Matches unofficial-gateway flat-rate expectation ($6–29/number) |
| Official Cloud API on Bidaya | 500 EGP | Unlocks 1 official (Embedded-Signup) number |
| AI credit bundle (+5,000 replies) | 750 EGP | Overage; or BYOK to zero out |
| White-label pack | 1,500 EGP | Own domain + full rebrand |
| AI Training Academy | 1,200 EGP | Team certification module |

> **No message-fee wallet.** Because the platform runs on the Tech Provider model, there is **no platform-run prepaid message wallet** — Meta bills each tenant directly. A prepaid/marked-up message wallet would only exist under a future Solution-Partner (BSP) offering.

### 3.4 Free-trial strategy

- **14-day time-boxed free trial** (not freemium — freemium bleeds real Meta per-message money on every send).
- **Trial runs on the WAHA gateway channel only** + a capped AI credit allowance (300 replies) → **zero Meta message cost during trial**, instant QR onboarding, no Meta verification wait.
- **No credit card required to start.** MENA SMB buyers are card-averse and no-card trials maximize top-of-funnel volume; a card (local card via Paymob/Kashier or wallet/Fawry) is captured **at conversion**, and we win on volume rather than on a high per-trial conversion rate.
- **Activation goal:** connect a number + get first AI reply within **10 minutes**.
- **Conversion target (realistic for a no-card trial): 12–15% trial→paid**, compensated by high trial volume and concierge-assisted conversion on Business/Agency tiers. (A card-required variant is A/B-tested in GTM; card-required trials convert higher per-trial but suppress signups.)

### 3.5 Unit economics (per-tier COGS → margin, and the growth gates)

All figures are **per tenant per month, in EGP**, at the FX peg above. AI reply cost assumes a blended **~$0.0015–0.002 per reply** on Gemini-class models at cost; WAHA host share is the amortized cost of one always-on session on the container host (§6.3); payment processing ≈ 2.5% of the plan fee.

| Cost line (EGP/mo) | Bidaya (1,499) | Numuw (4,499) | A'mal (9,900) | Wukala (~20,000) |
|---|---|---|---|---|
| Included AI credits at cost | ~100 | ~500 | ~1,500 | BYOK / passed through |
| WAHA + infra host share | ~150 | ~250 | ~500 | ~800 |
| Firestore reads/writes + Vercel | ~100 | ~250 | ~600 | ~1,200 |
| Payment processing (~2.5%) | ~37 | ~112 | ~248 | ~500 |
| **Est. COGS** | **~390** | **~1,110** | **~2,850** | **~3,300** |
| **Gross margin** | **~74%** | **~75%** | **~71%** | **~83%** |

- **Blended target gross margin ≥ 72%.** A'mal is the margin floor because its 20,000 included AI credits are the largest at-cost line; **BYOK adopters push A'mal ≥ 80%**, which most Business/Agency tenants choose.
- **Blended ARPA target ≈ 4,000 EGP/mo (~$80)** on an entry-weighted mix (≈45% Bidaya / 35% Numuw / 15% A'mal / 5% Wukala).
- **Target CAC ≤ 3 months' ARPA ≈ 12,000 EGP (~$240).**
- **CAC payback on gross profit** = 12,000 / (4,000 × 0.72) ≈ **4.2 months (< 6-month gate).**
- **LTV** at <5%/mo logo churn (~20-month lifetime) ≈ 4,000 × 0.72 × 20 ≈ **~57,000 EGP**, extended by NRR > 100%.
- **LTV:CAC ≈ 4.5–5 (≥ 3 gate cleared).** Overage AI billing and add-ons (seats/numbers) are pure expansion on top of these figures.
- **Fail-safe economics:** AI cost per tenant is **metered and hard-capped per plan** — overage is billed or throttled, **never fail-open** — so a runaway tenant cannot erase the margin.

---

## 4. Competitive Positioning (Summary)

Full competitor catalog, pricing, and per-differentiator analysis live in **`02-FEATURES.md`**. Headline landscape:

- **Global English-first tools** (Wati, Respond.io, Gallabox, Interakt, AiSensy, DoubleTick, Freshchat, Zoho, Bitrix24, HubSpot): strong inboxes/bots, but **English-first**, several add **~20% message markups** or MAC-based pricing, and **none bundle Arabic-native CRM + accounting + team ops**.
- **Arabic incumbents** (WideBot, Arabot, Unifonic, Cequens, Bevatel): Arabic-strong but **enterprise chatbot/CPaaS, quote-based, not self-serve SMB suites**.
- **Local EGP resellers & unofficial gateways** (Quali-D, WhatsTeam; Ultramsg, Whapi, WAHA, Green API): cheap but **thin** or **ToS-risky**, no CRM/accounting depth.

### Our 6 differentiators (headlines — detail in FILE 2)

1. **Arabic-first, Egyptian-built** — not bolt-on Arabic.
2. **Dual-channel in one governed product** — official BSP number **and** personal (WAHA) numbers, human-in-the-loop.
3. **The full operating system, not an inbox** — WhatsApp + CRM + accounting + team management + AI in one bundle.
4. **AI that sells like your best human moderator** — low-pressure Egyptian-dialect closing, not a generic "AI Agent."
5. **Agency superpowers** — per-brand access, multi-brand routing, work-window logging, performance/commission.
6. **Honest EGP pricing, local rails, zero message markup** — no +20% markup, no MAC penalty.

---

## 5. Build Strategy: Clean Multi-Tenant Rebuild + Port Proven Modules

### 5.1 The decision

**Do NOT retrofit the existing cveeez app. Build a clean multi-tenant SaaS and PORT the proven, load-bearing modules into it.**

### 5.2 Why a retrofit fails (summary — full security findings in FILE 4)

The existing app is single-tenant to the bone: **zero tenancy primitives** (no `tenants` collection, no `tenantId` on any of ~60 flat global Firestore collections, no tenant claim on users; `firestore.rules` authorize on **role only**, so a shared DB would leak every tenant's data); **credentials are process-global env singletons** re-inlined across ~40 route/lib files; it carries **committed live secrets**, a **known `create-user` auth-bypass**, **client-side-only page protection**, and **hardcoded brand/market** (owner's real payment numbers baked into AI prompts, brand literal `'cveeez'` in ~10 places, a second brand implemented by file copy-paste). Threading tenancy through all of that in place is slower and riskier than starting clean — and it would carry the security debt forward. **The enumerated findings and their remediation belong to `04-ROLES-AND-NOTES.md`.**

### 5.3 Why porting the modules wins

The *business logic* is genuinely valuable, hard to reproduce, and mostly tenant-neutral. The rebuild inherits a proven skeleton and a battle-tested guard stack while getting a correct isolation model, clean secrets, and config-driven branding from day one.

### 5.4 Exact modules to reuse (port list + reuse verdict)

Per-module "how to evolve for multi-tenancy" (externalize dictionaries, add `tenantId`, per-tenant VAT/currency, etc.) is **FILE 2's** remit; this is the reuse decision only.

| Module (source) | Reuse verdict |
|---|---|
| **App Router + provider shell** (`layout` → providers → `FirebaseClientProvider` → dashboard gate) | **Port structurally** |
| **Three-layer auth** (`api-auth.ts` `requireOperator/requireStaff` + rules + UI gating) | **Port pattern** |
| **Two-layer deactivation/lockout** (`isActive` mirror + Auth disable + `revokeRefreshTokens` + live `onSnapshot` lockout) | **Port verbatim** |
| **WhatsApp webhook pipeline** (HMAC verify → dedup by `wamid` → fast-path → `after()` AI) | **Port** |
| **AI guard stack** (opt-out, toxicity, PII, hallucination-guard, dedup, debounce, repeat-loop/human-handoff) | **Port — highest-value asset** |
| **AI provider failover** (Gemini rotation → OpenCode Zen → Groq → NVIDIA → MiniMax → DiffusionGemma) | **Port** |
| **WAHA gateway** (`waha-client`, `gateway_sessions`, per-session webhook + HMAC, media library, catalog folders) | **Port — closest existing multi-tenancy** |
| **Per-brand access** (`allowedBrands[]`, `canAccessBrand`) | **Port & generalize** |
| **CRM** (Client/Lead types, tier ladder, lead-scoring, funnel-tracker, client-dossier) | **Port** |
| **Accounting** (payment fan-in, "anchor+evidence+gate" auto-matcher, delivery gate, invoicing, `payroll.ts`) | **Port** |
| **Team ops** (presence, attendance reconstruction, shift service, performance rollups, Academy) | **Port** |
| **`channel-config.ts` / `market-config.ts` / settings singletons** | **Port as templates** (convert hardcoded maps → per-tenant Firestore config docs) |

**Do not port:** committed secrets, the `create-user` body-auth path, hardcoded owner payment numbers, hardcoded brand literals, the Airtable nightly reconcile (cveeez-internal), the dual/ambiguous deploy config. **Exclude entirely:** marketing campaigns/broadcast as a core module.

---

## 6. High-Level Target Architecture

### 6.1 Principles

1. **Tenant is the anchor of everything.** Every document lives under an org-anchored path; every rule, query, and index leads with the tenant.
2. **Isolation enforced at the database layer**, not just app code — because the client reads Firestore directly via `onSnapshot`.
3. **Authorization from the JWT, zero extra reads.** `activeOrgId` + coarse role in **Firebase custom claims** → rules evaluate from the token (avoids billed `get()` reads — critical given this codebase's standing quota-cost sensitivity).
4. **Secrets never in plaintext.** Per-tenant envelope encryption via Google Cloud KMS; decrypt server-side only.
5. **Config is data.** Brand, persona, pricing, channels, and entitlements are per-tenant Firestore docs, not source constants.

### 6.2 Tenant, data model, and the agency case

- **Model:** pooled/shared single Firestore DB (the common SaaS default) with all tenant data under **`/organizations/{orgId}/…`**. Graduate enterprise/agency tenants to **Firestore Multiple Databases (GA)** or a dedicated project for stronger isolation + per-DB cost tracking.
- **Agency = one org, many brands.** An agency is a **single organization** whose many client brands are separated by the ported **per-brand access control** (`allowedBrands[]`, now enforced in rules, not UI-only). This keeps one bill, one white-label domain, and one seat pool per agency.
- **Multi-org membership is the exception, for reseller staff only.** A user *can* belong to multiple orgs (e.g., a reseller consultant who logs into several distinct client orgs), but that is not how a single agency models its own brands. Each membership is a `/organizations/{orgId}/members/{uid}` doc holding role + fine-grained permissions.
- **Data region / residency (decided).** Launch Firestore location = **`me-central2` (Dammam, KSA)** for low MENA latency and a Gulf-data-residency posture that serves Egypt + KSA + UAE. Enterprise KSA/UAE tenants with strict PDPL/residency needs graduate to a **dedicated regional database** via Firestore Multiple Databases. (Firebase Auth identity data is global; media in tenant-prefixed buckets.) Deep compliance treatment is in `04-ROLES-AND-NOTES.md`.

### 6.3 Auth, active-org claims, billing, connectivity, AI

- **Auth + active-org claims:** Firebase Auth with a compact custom claim **`{ activeOrgId, role }`** (kept well under the **~1,000-byte** claim limit — no permission lists in the token). Fine-grained permissions live in the member doc and are enforced server-side. **Rules gate only the currently-active org.** Because claims refresh only on token renewal, an **org-switch endpoint** re-mints the claim (sets `activeOrgId` to the target org) and **forces a token refresh**; role/membership changes do the same. Server middleware resolves subdomain/org **before** app code; deny-by-default; MFA available; the ported two-layer lockout drives suspension.
- **Billing:** Stripe Billing *as the model* (plan catalog as data, Meters for AI usage, per-seat quantity) driving a per-tenant `entitlements` doc; **money is collected via Paymob/Kashier/Fawry (EGP) locally and Paddle MoR globally.** Entitlement cache invalidated on webhook (not TTL alone) so downgrades take effect immediately. Atomic **reserve-before-side-effect** on hot counters (Upstash/Redis) with **fail-closed** overage. Entitlements (plan) and permissions (RBAC) are checked **independently**.
- **Dual WhatsApp connectivity:**
  - *Official:* Meta **Tech Provider** program + **Embedded Signup** — each tenant brings its own WABA + number + payment method; **Meta bills the tenant directly**; the inbound webhook routes by `metadata.phone_number_id` → the tenant's envelope-decrypted credentials.
  - *Unofficial:* **WAHA gateway**, QR self-serve, one connected number = one isolated tenant session; **reply-first, human-in-the-loop**, explicit at-your-own-risk disclosure. **This is a stateful, always-on service and cannot run on Vercel's serverless runtime** — see the WAHA host below.
- **WAHA hosting tier (explicit).** WAHA runs on a **persistent container host (Railway or Fly.io — cveeez already runs WAHA on Railway)**, **one engine session per connected number, isolated per tenant**, behind an autoscaling worker pool with a **health/reconnect + quarantine cron**. Because the **entry tier and the trial are gateway-only**, WAHA reliability is load-bearing for the funnel; mitigations are per-session isolation, active monitoring, and steering scale/broadcast traffic to the official channel.
- **AI keys per tenant:** a request-time **tenant-scoped key resolver** — platform shared pool (metered, per-tenant quota accounting) by default; **BYOK** (tenant's own keys, envelope-encrypted) on Business/Agency. Circuit breakers are **partitioned per tenant** so one tenant's quota exhaustion can't trip others.

### 6.4 Deployment topology (two targets, not one)

- **App tier:** Next.js 15 on **Vercel** (single region-agnostic edge/serverless deploy).
- **WAHA tier:** **persistent containers on Railway/Fly.io** (always-on, stateful).
- **Data:** Firestore (`me-central2`) + Cloud KMS + tenant-prefixed R2/Storage + Upstash/Redis counters.

### 6.5 ASCII architecture diagram

```
                         ┌─────────────────────────────────────────────┐
   Customer / Agent ───▶ │  Next.js 15 (App Router)  ·  tenant.radd.app │  (Vercel)
   (browser / mobile)    │  Middleware: subdomain/JWT → activeOrg ctx   │
                         └───────────────┬─────────────────────────────┘
                                         │  Firebase Auth (claims: activeOrgId + role; ~1KB)
                                         │  org-switch endpoint re-mints claim + refresh
                 ┌───────────────────────┼───────────────────────────────┐
                 ▼                       ▼                               ▼
        ┌────────────────┐     ┌──────────────────┐          ┌────────────────────┐
        │ Client onSnap  │     │  API Route        │          │  Webhooks (in)      │
        │ (rules-gated)  │     │  Handlers         │          │  official / WAHA    │
        └───────┬────────┘     │  requireOperator( │          │  route by number →  │
                │              │   activeOrgId,role)│          │  tenant creds       │
                ▼              └────────┬──────────┘          └─────────┬──────────┘
        ┌────────────────────────────────────────────────────────────────────────┐
        │   FIRESTORE (me-central2)  —  /organizations/{orgId}/…  (tenant-anchored)│
        │  members · brands · conversations · messages · clients · leads · tasks  │
        │  sales · invoices · payments · payroll · settings · entitlements · gw_* │
        │  Rules: request.auth.token.activeOrgId == orgId && hasRole(...) (0 reads)│
        └───────┬───────────────────┬───────────────────┬───────────────┬────────┘
                │                   │                   │               │
                ▼                   ▼                   ▼               ▼
     ┌─────────────────┐  ┌────────────────────┐ ┌──────────────────┐ ┌──────────────────┐
     │ Google Cloud KMS│  │  AI key resolver    │ │ Billing/Entitle. │ │ Usage counters    │
     │ per-tenant KEK  │  │  shared pool(meter) │ │ Stripe model +   │ │ (Upstash/Redis):  │
     │ envelope-encrypt│  │  OR tenant BYOK     │ │ Meters           │ │ reserve-before-   │
     │ WA tokens, keys │  │  per-tenant breaker │ │ Paymob/Kashier/  │ │ send (fail-closed)│
     └─────────────────┘  └─────────┬──────────┘ │ Fawry (EGP)      │ └──────────────────┘
                                    │            │ Paddle MoR       │
                                    ▼            └────────┬─────────┘ webhook → entitlements
                      ┌──────────────────────────┐       │
                      │ Gemini rotation → Zen →   │       ▼
                      │ Groq → NVIDIA → MiniMax → │  (invalidate entitlement cache)
                      │ DiffusionGemma failover   │
                      └──────────────────────────┘

   OUTBOUND WhatsApp:
     Official  → Meta Cloud API (Tech Provider, Embedded Signup, tenant's own WABA; Meta bills tenant)
     Unofficial→ ┌───────────────────────────────────────────────────────────────┐
                 │  WAHA HOST (Railway/Fly — persistent, NOT Vercel)              │
                 │  one engine session per number · per-tenant isolation ·        │
                 │  autoscale · health/reconnect + quarantine cron · reply-first  │
                 └───────────────────────────────────────────────────────────────┘
   MEDIA/FILES: tenant-prefixed R2/Storage paths
   DEPLOY: App → Vercel  ·  WAHA → Railway/Fly  ·  Data → Firestore me-central2 + KMS + Redis
```

---

## 7. Phased Execution Roadmap

Total: **~31 weeks (~7 months) to public launch** (the build completes ~week 26; public launch happens inside Phase 5, weeks 27–31). Trunk-based development, walking skeleton + CI/CD from day one, spec-driven (`/specify → /plan → /tasks`), modular monolith. Every phase ships behind feature flags with acceptance criteria (detailed in `03-BUILD-PROMPT.md`).

### Phase 0 — Discovery & Foundations (Weeks 1–3)

- **Goals:** validate the problem with real buyers; lock scope, pricing, brand, and legal/billing path.
- **Deliverables:** 5+ ICP customer interviews; signed PRD with testable acceptance criteria; final tier/price validation; brand name + domain; Meta **Tech Provider** application started; billing-provider decision (Paymob + Paddle); **rotate & remove all committed cveeez secrets**; repo scaffold (Turborepo + pnpm, `.env.example`, secret scanning, ADRs including data-region = `me-central2` and the WAHA host choice).
- **Timeline:** 3 weeks.
- **Team:** Founder/PM, 1 senior full-stack (architecture/ADRs), part-time legal/finance advisor, part-time designer (brand).

### Phase 1 — Foundation & Multi-Tenancy (Weeks 4–9)

- **Goals:** the tenant spine — isolation, auth, provisioning, a deployed walking skeleton, and the plan to onboard cveeez as tenant zero.
- **Deliverables:** org-anchored Firestore model + rules with **CI rules unit tests proving cross-tenant isolation**; custom-claims (`activeOrgId`+role) auth + **org-switch/token-refresh endpoint**; server middleware (subdomain→org); ported three-layer guards + two-layer lockout, now tenant-aware; **Cloud KMS envelope-encryption for per-tenant secrets**; **WAHA persistent-host provisioning** (Railway/Fly, per-session isolation); idempotent onboarding orchestrator (org → claims → seed config → KMS KEK → subdomain → welcome email); CI/CD + preview envs + DORA instrumentation. **Kick off the cveeez-tenant-zero data-migration spec** (map ~60 flat collections → `/organizations/org_cveeez/…`).
- **Timeline:** 6 weeks.
- **Team:** 2 full-stack, 1 backend/security, part-time DevOps.

### Phase 2 — Core Inbox + AI (Weeks 10–16)

- **Goals:** the product's beating heart — multi-number inbox + dialect AI, both channels — and go-live of **cveeez as tenant zero (dogfood)**.
- **Deliverables:** unified inbox (assignment, notes, tags, per-brand access enforced **in rules**); **WAHA gateway self-serve QR onboarding**; **official Cloud API via Embedded Signup** with per-number webhook routing; ported AI reply engine + full guard stack + per-tenant key resolver/metering/circuit breakers; per-tenant persona/pricing/knowledge config; in-window follow-up; AI credit counters (reserve-before-send). **Migrate the live cveeez operation onto the platform as `org_cveeez`** — its real numbers, clients, and historical Firestore data — behind an explicit **go/no-go cutover gate**; run cveeez in parallel before switching production traffic.
- **Timeline:** 7 weeks.
- **Team:** 2 full-stack, 1 AI/backend, 1 frontend, part-time QA.

### Phase 3 — CRM + Accounting + Team Management (Weeks 17–22)

- **Goals:** the "operating system" bundle that justifies the price.
- **Deliverables:** CRM (clients, leads pipeline, scoring, funnel, dossier); accounting (payment fan-in, auto-matcher with per-tenant tolerance, **payment-gated delivery**, invoicing with per-tenant VAT/currency, receivables); team management (presence, attendance, shifts, performance rollups); optional Academy module. All tenant-scoped with composite indexes leading on `orgId`. Validate against cveeez-tenant-zero's real historical data.
- **Timeline:** 6 weeks.
- **Team:** 2 full-stack, 1 frontend, part-time QA.

### Phase 4 — Billing, Plans & Entitlements (Weeks 23–26)

- **Goals:** turn it into a business — self-serve signup, plan gating, real money.
- **Deliverables:** plan catalog as data + per-tenant `entitlements`; seat/number/feature gating enforced server-side (entitlements ≠ permissions, both checked); usage metering + overage policy (block/throttle/bill, **fail-closed**); **Paymob/Kashier recurring (EGP) + Fawry + Paddle MoR**; 14-day trial (gateway-only) + dunning; white-label pack (domain/logo). Egyptian 14% VAT + ETA e-invoicing on locally collected revenue.
- **Timeline:** 4 weeks.
- **Team:** 2 full-stack (1 billing-focused), part-time finance/tax.

### Phase 5 — Beta, Launch & GTM (Weeks 27–31)

- **Goals:** staging-hardened, load-tested, 20–50 real beta tenants, controlled launch.
- **Deliverables:** production-like staging; load test to SLOs; OWASP Top-10 2025 + supply-chain (SBOM/SCA/secret-scan) hardening; observability (OTel traces/metrics/logs correlated by `trace_id`) + SLOs + error budget; onboarding docs + Arabic help center; support/on-call runbooks; GTM assets; canary/blue-green launch with **cveeez-tenant-zero as the anchor reference customer**.
- **Timeline:** 4–5 weeks (overlaps beta).
- **Team:** Full team + GTM/marketing + first support hire.

**Core team (steady state):** 1 PM/founder · 2–3 full-stack · 1 AI/backend · 1 frontend/design · part-time DevOps · part-time QA · GTM/marketing · 1 support. **~6–8 people.**

---

## 8. Go-To-Market

### 8.1 Acquisition channels (MENA-specific)

1. **Founder-led sales into the beachhead ICP** — CV/education/clinic/agency owners already in the cveeez network; warm intros; WhatsApp-first outreach (dogfood the product). **cveeez itself is the flagship case study** (running live on Radd as tenant zero).
2. **Agency reseller/white-label channel** — recruit 5–10 Egyptian agencies to run client brands on Radd; revenue-share/white-label. High LTV, low CAC, built-in expansion.
3. **Arabic content + SEO** — dialect-native guides ("رد أوتوماتيك على واتساب"), WhatsApp pricing explainers, comparison pages vs Wati/Respond/local resellers.
4. **Click-to-WhatsApp ads** on Meta — the exact motion our own customers use; land on a WhatsApp demo of the dialect AI closing a sale.
5. **Community & marketplaces** — Egyptian SMB/founder groups, Salla/Zid ecosystems (Gulf e-commerce), local BSP partner referrals.
6. **Product-led loops** — the AI's first-message disclosure and inbox footer carry a subtle "Powered by Radd" (removable on white-label) → organic reach.

### 8.2 Onboarding (activation)

- **Self-serve in <10 minutes:** sign up → scan WAHA QR (trial) → pick a persona template (industry preset) → send a test message → watch the AI reply in dialect.
- **Guided setup checklist** with progress; industry-preset persona/pricing so tenants inherit sensible defaults.
- **Concierge onboarding** for Business/Agency tiers (import contacts, connect official number via Embedded Signup, train the AI on their winning chats).

### 8.3 Support & SLA

- Tiered SLA (email/chat → 8h priority → dedicated CSM), Arabic-first help center + short dialect video guides, in-app chat (dogfooded). On-call + runbooks from launch.

### 8.4 Pricing experiments

- A/B the entry price (1,299 vs 1,499 EGP) and trial length (7 vs 14 days).
- Test **no-card vs card-required trial** (volume vs per-trial conversion).
- Test **annual-prepay incentive** strength (2 months free vs a limited 2.5-month promo) against cash-flow/churn.
- Test **BYOK vs included-credits** framing on higher tiers.

---

## 9. Risks & Mitigations

| Risk | Severity | Mitigation |
|---|---|---|
| **WhatsApp bans on the gateway channel** (proactive outreach bans 15–30%/yr; reply-only <2%/yr) — and the trial/entry tier are gateway-only, concentrating this risk | High | Position gateway as **reply-first, human-in-the-loop**, at-your-own-risk; hard-limit proactive sends; per-session isolation + quarantine cron; steer scale/broadcast to official; never make it the sole paid promise. |
| **Meta approval / verification friction** (Tech Provider, business verification, display-name, Tier-0 250-contact cap) | High | Start Tech Provider + verification in Phase 0; Embedded Signup so tenants bring their own verified WABA; ship gateway-first so trials don't wait on Meta. |
| **Cross-tenant data leak** (the catastrophic failure mode) | Critical | Tenant anchored in path; authorize from JWT claims (`activeOrgId`); **rules unit tests in CI on every change**; never trust client-supplied tenantId; deny-by-default. |
| **WAHA host outage / reconnect storms** (stateful, always-on, funnel-critical) | High | Persistent container host with per-tenant session isolation, autoscale, health/reconnect + quarantine cron, active monitoring; official channel as the reliable escalation path. |
| **AI cost overrun / abuse** (shared key pool) | High | Per-tenant metering + reserve-before-send + hard caps (**fail-closed**); per-tenant circuit breakers; BYOK on high tiers; overage billed. |
| **Committed secrets / security debt inherited** | High | Rotate & purge all cveeez secrets in Phase 0; KMS envelope encryption; SAST/DAST/secret-scan gate CI; server-side authz only. |
| **cveeez tenant-zero migration risk** (live numbers, real customers, historical data) | Med-High | Explicit migration spec (Phase 1) + parallel run + **go/no-go cutover gate** (Phase 2); rollback path; migrate historical Firestore before switching production traffic. |
| **Churn** (SMBs are volatile) | Med-High | Bundle depth (accounting/team) raises switching cost; annual prepay; activation-focused onboarding; NRR via seats/numbers expansion. |
| **Billing in Egypt** (no direct Stripe; FX; VAT/e-invoicing as merchant of record) | Med | Paymob/Kashier/Fawry locally + Paddle MoR globally; Egyptian 14% VAT + ETA e-invoicing for local revenue; Tech Provider keeps Meta message fees off our books (no message-cost FX float). |
| **Firestore cost at read-heavy scale** (3–5x Postgres possible) | Med | Claims-based rules (no billed reads), rollup docs, tenant-scoped queries; track per-DB cost early; Postgres/Supabase migration is a **future data-driven trigger**, not a prerequisite. |
| **Data residency (KSA PDPL / UAE)** | Med | Launch in `me-central2` (Dammam); dedicated regional databases for enterprise Gulf tenants; deep compliance in FILE 4. |

---

## 10. Success Metrics / KPIs

**North Star:** *Weekly active paying tenants with ≥1 connected number and AI enabled.*

### Activation & growth
- Time-to-first-AI-reply: **< 10 min** (target); trial signup → activated: **≥ 60%**.
- **Trial → paid conversion: ≥ 12–15%** (no-card trial; win on volume).
- MRR growth: **≥ 15% MoM** in first 12 months post-launch.

### Retention & expansion
- Monthly **logo churn < 5%**; **Net Revenue Retention > 100%** (seats/numbers expansion).
- **CAC ≤ 3 months' ARPA (~12,000 EGP)**; **CAC payback < 6 months** (~4.2 mo on gross profit); **LTV:CAC ≥ 3** (~4.5 target).

### Product / AI health
- AI reply auto-send rate & confidence; **hallucination-guard catch rate**; escalation-to-human rate.
- **Blended gross margin ≥ 72%**; AI cost per active tenant within plan caps.
- Speed-to-lead / first-response time improvement vs pre-Radd baseline.

### Reliability & safety
- WhatsApp **quality rating green** across tenants; **gateway ban rate < 2%/yr**; WAHA session uptime SLO.
- **Zero cross-tenant data-leak incidents** (hard gate); DORA: deploy frequency, lead time, change-fail rate, MTTR.
- Uptime/SLO adherence with error-budget burn alerts.

### Commercial
- Blended ARPA trending up from **~4,000 EGP** (tier mix + add-ons); % on annual prepay; agency/white-label tenants as a share of MRR.

---

*End of FILE 1 — 01-OVERVIEW.md. See `02-FEATURES.md` (feature inventory, competitor detail & per-feature evolution), `03-BUILD-PROMPT.md` (staged AI build prompt), and `04-ROLES-AND-NOTES.md` (RBAC, security findings, compliance, and everything else).*
