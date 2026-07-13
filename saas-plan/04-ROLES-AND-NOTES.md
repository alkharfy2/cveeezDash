# 04 — Roles, RBAC & Everything Else

> **Scope of this file.** Files 01–03 own the commercial concept, the feature inventory + evolution, and the staged AI build prompt. This file owns the **role model & RBAC matrix**, the **add / keep / remove** verdicts for the port, the **exhaustive "things the owner forgot"** checklist (legal, billing provider, trials, dunning, support/SLA, localization, white-label, data residency/backup, security, tax/VAT, per-tenant cost modeling, mobile, observability, status page), and an **opinionated, prioritized recommendation set** with the MVP cut-line. Where a topic bleeds into *how to build it in what order* (File 03) or *pricing-model / positioning / roadmap* (File 01), this file states the **decision** and points there for the mechanics.
>
> **Standing constraints (owner decisions, treated as fixed):** deliverable language = English; build = clean multi-tenant rebuild that PORTS proven modules; WhatsApp = both official Cloud API/BSP **and** WAHA gateway (per-tenant, plan-gated); product = white-label multi-tenant SaaS with per-tenant seats/limits; **campaigns are excluded** from core scope; plan tiers gate # WhatsApp numbers, # seats, official-vs-gateway channel, and feature-module access.

---

## 1. Current Roles in the Existing cveeez App

The existing app has **exactly one role model** — a 7-value TypeScript union (`src/lib/types/user.ts`) duplicated as string arrays across `src/lib/api-auth.ts`, the `create-user` route's `VALID_ROLES`, the sidebar, and `firestore.rules`. There is **no tenant/org dimension** — a role applies system-wide against one flat `users/{uid}` document. Authorization is enforced in three layers: client UI (sidebar link filtering + per-page redirects), server API guards (`requireOperator`/`requireStaff` verifying the Firebase ID token), and Firestore security rules (role read from the user doc via `getUserData()`).

Two server-side role groups drive everything:
- `OPERATOR_ROLES = [admin, moderator, team_leader, moderator_manager]`
- `STAFF_ROLES = OPERATOR_ROLES + [designer, designer_manager]`

### Current roles and what each can do

| Role | Intended for | Can do (grounded in the code map) |
|---|---|---|
| **admin** | The owner / superuser | Everything. Full Users console (`/dashboard/users`): create/edit/deactivate/delete any user at any role; all accounting/payroll (`/dashboard/accounting`), reports, task financial fields, delivery overrides, WhatsApp/AI settings, shift config, all inboxes and brands. The only role that can write financials and finalize payroll. |
| **team_leader** | Cross-team lead | Operator-level: WhatsApp inbox, tasks, moderator-performance and attendance views, most management pages. Grouped with managers in `isTeamLeader()` (rules) and sidebar `MANAGEMENT`. Not an admin — no user provisioning, no accounting writes. |
| **moderator_manager** | Head of sales/support | Operator-level + moderator-performance analytics, attendance overrides, moderator management surfaces. `managerType` field distinguishes it. Cannot provision users or finalize payroll. |
| **designer_manager** | Head of design/production | Staff-level + designer oversight (assignment, task review). Counts as `isTeamLeader()` in rules. No accounting, no user provisioning. Intentionally excluded from gateway PII (`isGatewayReader()` in `firestore.rules`). |
| **moderator** | Sales/support agent (the "seat") | Core inbox worker: reply, take over from AI, assign leads, manage linked tasks, see own earnings (`/dashboard/my-earnings`). Scoped by `allowedBrands[]` **in the UI only** (empty = all brands). Operator role. |
| **designer** | CV production worker | Sees assigned tasks, client dossier, uploads deliverables — but **cannot** move a task to `submitted`/`to_review`/`done` or write delivery artifacts (blocked in rules; only `/api/tasks/deliver` can). Smart-assignment fields: `isTrainee`, `maxDailyTasks`, `priorityWeight`, `serviceExpertise`. Sees own earnings. |
| **client** | The end customer (buyer) | Public self-registration is hardcoded to this role. Can view their own tasks / limited data; blocked from all delivery/financial writes even as record owner. This is the **buyer**, not a SaaS subscriber. |

### Known problems in the current model (carry these as fixes, not features)

- **Auth bypass in `create-user`:** authorization reads `adminUid` from the **request body** and never verifies an ID token — anyone who learns an admin's uid can mint an arbitrary-role (even admin) account. Must become a proper `requireOperator` token check in the rebuild.
- **No server-side route middleware:** page protection is client-side only; a non-admin who navigates directly to an unlisted admin page renders it (data is only protected by rules/API guards).
- **`allowedBrands` scoping is UI-only** — deliberately *not* enforced in Firestore rules (documented in `firestore.rules` ~L477–482) because a per-doc `brandId in allowedBrands` read rule rejects the unconstrained list query and empties the inbox. Real scoping is deferred and must be done with a matching client query filter (see §2 enforcement).
- **Role is a document lookup, not a claim:** `getUserData()` does a **billed** `get()` on `users/{uid}` on nearly every rule evaluation and API call — a real per-request Firestore cost + latency.
- **Shared super-admin secrets:** `INTERNAL_API_SECRET` / `CRON_SECRET` grant `uid:'system', role:'admin'` globally — a leak is full-app compromise, and would be cross-tenant in a naive port.

---

## 2. New Role Model for the SaaS

The rebuild introduces a **tenant (organization) entity** and splits today's single "admin" into distinct concerns that are currently conflated: **the platform operator (you)**, **the subscribing company's owner**, **the company's day-to-day manager**, and **whoever pays the subscription bill**. Membership is per-tenant: a user's role is their role *within a specific organization*, stored in a `members/{uid}` doc under that org and mirrored as a coarse `role + orgId` custom claim in the Firebase Auth JWT.

### The roles

| Role | Who | One-line definition |
|---|---|---|
| **Platform Super-Admin (SA)** | You / the SaaS operator | Cross-tenant control via a **separate console** (its own route tree + auth realm). Manages tenants, plans, feature flags, platform billing/usage, incident tooling. **Never a member of a tenant.** Reaches tenant *content* only through audited, time-boxed impersonation (see below) — it has no standing read on conversations/CRM/finance. |
| **Tenant Owner** | The subscribing company's founder | The security root of one organization. Exactly one (transferable). Manages members and roles, connects WhatsApp numbers, white-label branding, all tenant settings, and can delete the org. May also act as Billing Admin. |
| **Billing Admin** | Finance/procurement person for the *subscription* | Can change the plan, payment method, and seat quantity and view **platform invoices** for the subscription — but has **no inbox, no member management, and no tenant business data** (no CRM, no conversations, no accounting). This is the person who pays *your* bill, distinct from the Accountant who runs the tenant's *own* books. Owner-assigned. |
| **Tenant Manager** | The company's operations lead | Runs the org day-to-day: manage members **at or below Manager**, configure AI/inbox/shifts, view all inboxes/CRM/reports. Cannot change the subscription/billing or delete the org. (Maps to today's `team_leader` + `*_manager`, unified.) |
| **Accountant** | The tenant's finance/bookkeeping person | Read/write on the tenant's **own** accounting: their customers' payments, invoices they issue, payroll, financial reports. **No inbox, no member management, no subscription control.** New role; today this is fused into `admin`. |
| **Agent / Moderator (seat)** | Sales/support rep | The billable seat. Works the inbox, replies, manages own leads/tasks, sees own performance & earnings. Scoped to assigned brand(s)/number(s). (Maps to today's `moderator`; the production `designer` becomes an **optional module role** — see §4.) |
| **Viewer (optional)** | Read-only stakeholder | Read-only dashboards, reports, inbox transcripts. No writes, no sends. For a client's manager, an investor, or a QA lead. Plan-gated (higher tiers). |
| **Customer / Client** | The tenant's end customer | The person on the other end of WhatsApp. **Not a login by default.** An optional self-service portal add-on (view order/invoice/pay, submit a DSAR) can grant a strictly row-scoped login. Never sees other tenants. |

> **Entitlements ≠ permissions.** A Manager may have the *RBAC right* to enable AI auto-send, but if the tenant's *plan* doesn't include AI, the action is still blocked. Both checks must pass **independently** — merging them is a classic security/billing bug. The matrix below is **permissions**; plan-gating is layered on top (plan→feature map lives in Files 01/02).

### Multi-org membership and the org-switch mechanism (the central design decision)

Agencies and resellers are the sharpest ICP (§6.4), so a user **must** be able to belong to more than one organization. But a Firebase custom-claims JWT carries **exactly one active `orgId` at a time** — you cannot be authenticated into two orgs off one token. Resolve the tension explicitly:

- `members/{uid}` docs exist under **each** org the user belongs to (role per org). A lightweight `userOrgs/{uid}` index lists their memberships for the org-picker UI.
- The JWT holds **one active `orgId` + coarse role**. Switching orgs goes through a privileged server endpoint: **`POST /api/org/switch`** → verify the caller is an active member of the target org → re-mint custom claims (`orgId` + coarse role for that org) → **force a token refresh** on the client. Until the refresh completes, the old org's claim stands; the client blocks cross-org reads during the swap.
- All tenant reads/writes derive `orgId` from the **verified token**, never from a request body or query param (client-supplied tenant id is the #1 cross-tenant-leak vector).

### Claims are a COST optimization, not a freshness or race fix

Moving the coarse role into the JWT removes the **billed `get()` on `users/{uid}`** from the coarse role/org gate on nearly every rule evaluation and API call — that is the real, large win (this app already fights Firestore cost). Be precise about the trade-offs, because the naive framing is backwards:

- A **live `users/{uid}` doc read reflects a role/plan change instantly.** A **custom claim is cached in the JWT** and does not update until the token is re-issued (up to ~1 hour on natural refresh). Claims are therefore **staler, not fresher** — they do not "close the role-change race," they *introduce a staleness window*.
- Therefore **demotion, role change, suspension, and deactivation MUST force token revocation** (`revokeRefreshTokens`) so the stale claim can't outlive the change. The codebase already has the exact pattern to reuse: the two-layer deactivation (`isActive` mirror + `adminAuth.updateUser({disabled:true})` + `revokeRefreshTokens`). Apply it to every privilege *downgrade*, not just deactivation.
- **"Zero extra reads" applies only to the coarse role/org gate.** Fine-grained scoping (the ◐ cells below) and module toggles live in `members/{uid}` and are enforced **server-side**, which still reads the member doc on those requests. That's an acceptable, bounded cost — but it is not zero.

### RBAC Permission Matrix

Legend: **✅** full · **◐** scoped (own/assigned rows only) · **👁** read-only · **🔒** only via audited, time-boxed impersonation (no standing access) · **—** none.

> The entire **Customer** column is **conditional on the optional self-service portal add-on being enabled**. By default Customer is not a login and has *no* cells.

| Capability | SA | Owner | Billing | Manager | Acct | Agent | Viewer | Cust |
|---|:--:|:--:|:--:|:--:|:--:|:--:|:--:|:--:|
| **Platform / cross-tenant** | | | | | | | | |
| Create / suspend / delete tenants | ✅ | — | — | — | — | — | — | — |
| Manage plans, feature flags, quotas | ✅ | — | — | — | — | — | — | — |
| View platform-wide billing & usage | ✅ | — | — | — | — | — | — | — |
| Impersonate a tenant user (audited, time-boxed) | ✅ | — | — | — | — | — | — | — |
| **Subscription & billing (own tenant)** | | | | | | | | |
| Change plan / seats / payment method | — | ✅ | ✅ | — | — | — | — | — |
| View subscription invoices & history | 👁 | ✅ | ✅ | 👁 | 👁 | — | — | — |
| Cancel / delete organization | — | ✅ | — | — | — | — | — | — |
| **Members & access** | | | | | | | | |
| Invite / provision users | — | ✅ | — | ✅¹ | — | — | — | — |
| Assign / change roles | — | ✅ | — | ✅¹ | — | — | — | — |
| Deactivate / remove members | — | ✅ | — | ✅¹ | — | — | — | — |
| Set per-agent brand/number scope | — | ✅ | — | ✅ | — | — | — | — |
| **Channels & connectivity** | | | | | | | | |
| Connect WhatsApp official (Embedded Signup) | — | ✅ | — | ◐² | — | — | — | — |
| Connect WAHA gateway number (QR) | — | ✅ | — | ◐² | — | — | — | — |
| Manage brands / channel config / templates | — | ✅ | — | ✅ | — | — | — | — |
| **Inbox & conversations** | | | | | | | | |
| View all conversations | 🔒 | ✅ | — | ✅ | — | — | 👁 | — |
| View assigned / own conversations | 🔒 | ✅ | — | ✅ | — | ◐ | 👁 | ◐ |
| Send / reply | — | ✅ | — | ✅ | — | ◐ | — | — |
| Assign / reassign / take over from AI | 🔒 | ✅ | — | ✅ | — | ◐ | — | — |
| Escalate / pause AI on a conversation | 🔒 | ✅ | — | ✅ | — | ◐ | — | — |
| **AI configuration** | | | | | | | | |
| Toggle AI, auto-send, schedule, persona | — | ✅ | — | ✅ | — | — | — | — |
| Edit knowledge base / objection playbook | — | ✅ | — | ✅ | — | ◐³ | — | — |
| **CRM** | | | | | | | | |
| View clients / leads | 🔒 | ✅ | — | ✅ | 👁 | ◐ | 👁 | ◐ |
| Create/edit clients, move lead stages | — | ✅ | — | ✅ | — | ◐ | — | — |
| **Tasks / work orders (optional module)** | | | | | | | | |
| Create / assign tasks | — | ✅ | — | ✅ | — | ◐ | — | — |
| Deliver / mark done (payment-gated) | — | ✅ | — | ✅ | — | ◐⁴ | — | — |
| **Accounting & finance (tenant's own books)** | | | | | | | | |
| Record / match payments | — | ✅ | — | 👁 | ✅ | — | — | — |
| Manage customer invoices | — | ✅ | — | 👁 | ✅ | — | — | — |
| Run / finalize payroll | — | ✅ | — | — | ✅ | — | — | — |
| View own earnings only | — | ✅ | — | ✅ | ✅ | ◐ | — | — |
| **Team ops** | | | | | | | | |
| Configure shifts | 🔒 | ✅ | — | ✅ | — | — | — | — |
| View attendance / performance (all) | 🔒 | ✅ | — | ✅ | 👁 | — | 👁 | — |
| Override attendance | 🔒 | ✅ | — | ✅ | — | — | — | — |
| **Settings & branding** | | | | | | | | |
| White-label (logo, domain, sender identity) | — | ✅ | — | ◐² | — | — | — | — |
| View audit log | ✅ | ✅ | 👁 | ✅ | 👁 | — | — | — |
| Export / delete tenant data (GDPR) | 🔒 | ✅ | — | — | — | — | — | ◐⁵ |

¹ Manager can manage members **at or below Manager**; only the **Owner** can change another Owner, assign/remove the **Billing Admin**, or alter subscription-level access.
² Manager may operate the connect/white-label flow, but sensitive credential storage and domain verification remain **Owner-gated or Owner-approved**.
³ Agents may *suggest* starred replies / knowledge; publishing to the tenant knowledge base is Manager+.
⁴ Delivery obeys the server-side payment gate (`/api/tasks/deliver`, paid/total ≥ ratio) regardless of role; Owner/Admin override is audited.
⁵ Customer can request export/erasure of **their own** data (DSAR); the tenant fulfills it. Column active only with the self-service portal add-on.

### Enforcement model (how the matrix is actually applied)

1. **Custom claims** carry `orgId` + coarse role → Firestore rules and API guards read the **coarse** gate from the token with zero document reads (kills the current per-request `get()` cost). Pair with **forced token revocation** on any downgrade (above).
2. **Rules are the hard isolation boundary.** Every doc is **org-anchored in the path** (`/organizations/{orgId}/…`) and every rule checks `request.auth.token.orgId == orgId` + role. Path-segment matching **works with list/query listeners** because it isn't a per-document predicate. A rules mistake = cross-tenant leak, so this is **unit-tested in CI against the emulator** on every change.
3. **Brand sub-scope (within a tenant) is NOT "just add it to rules."** The codebase already documents why (`firestore.rules` ~L477–482): Firestore evaluates LIST rules against **query constraints, not per-document**, so a `resource.data.brandId in allowedBrands` read rule rejects an unconstrained inbox listener wholesale. Two valid patterns, pick per case:
   - **Rule + mandated client query filter** — keep a rule that permits the brand set, and *require* the client listener to carry `where('brandId','in', allowedBrands)`. The rule is only safe alongside the enforced filter.
   - **Brand-in-path** — encode brand as a path segment (`/organizations/{orgId}/brands/{brandId}/conversations/…`) so it becomes a segment match like tenant isolation. Cleaner for hard multi-brand separation; heavier to port.
   *Tenant = the hard boundary (path). Brand = an optional sub-partition inside a tenant.*
4. **Fine-grained permissions** (the ◐ scoping, module toggles) live in `members/{uid}` and are enforced **server-side** in route handlers — never trusted from the client.
5. **UI gating** (sidebar, page guards) is experience-only. Add real **server-side route middleware** so direct navigation to an out-of-role page is blocked, not merely hidden.

---

## 3. What to ADD (net-new for the SaaS)

None of these exist in the current codebase. Grounding the "no tenant primitive" claim in the **code** (not the now-populated `saas-plan/` folder): the `users/{uid}` collection is flat and global, config lives in global singletons (`whatsapp_settings/{ai,distribution,…}`, a single `shift_settings/config`), and **no collection carries an `orgId`/`tenantId` field** — a grep finds only Facebook `accountId`. The following must be built:

- **Tenant / Organization entity.** A first-class `organizations/{orgId}` record (name, status, plan, created, owner uid, branding, locale, timezone, connected-channel refs). All ~60 collections become org-anchored and every composite index gets `orgId` as its leading field. This is the single largest structural change.
- **Membership model.** `members/{uid}` per org (role + fine-grained perms + brand/number scope + status) plus a `userOrgs/{uid}` index, replacing the flat global `users` collection. A user can be a member of more than one org.
- **Org-switch endpoint.** `POST /api/org/switch` re-mints claims + forces token refresh (design in §2). This is the piece that makes multi-org + single-active-orgId-claim coherent.
- **Tenant onboarding orchestrator.** One idempotent, retry-safe server flow: mint `orgId` → create org + owner membership + set claims → seed default config/plan (trial) → create billing customer + subscription → provision per-tenant KMS key → optional subdomain → welcome/verify email. Each step tracked so a half-provisioned tenant never orphans.
- **Platform Super-Admin console** — separate route tree + separate auth realm (reuse the isolated-auth pattern already proven by the `/academy` cookie auth). Tenant list/search, suspend/resume, plan/quota overrides, feature flags, usage & billing dashboards, secret rotation, incident tooling, and **impersonation** as its **only** path to tenant content (see §5.9).
- **Billing Admin role + billing subsystem.** No subscription/plan/quota/seat machinery exists today (all "payment" code bills the company's *end customers*). Add: a **Billing Admin** role (§2), a plan catalog as data (limits as numbers-or-null, features as booleans), an entitlements doc per tenant, seat counting reconciled to the billing provider, usage metering with atomic read-and-reserve counters, and webhook-driven entitlement invalidation.
- **Plan / seat / quota enforcement layer.** Middleware that, per request: resolve tenant → load entitlements (short-TTL cache, webhook-invalidated) → atomically reserve quota → apply plan gate → execute. Fail **closed** on seat/hard caps.
- **Per-tenant credential vault + dynamic webhook routing.** Move every credential (WhatsApp tokens, WAHA key, AI keys, R2 prefix, Meta app secret) out of process-wide `process.env` into per-tenant **envelope-encrypted** records (per-tenant KEK in Cloud KMS, tenantId bound into the encryption context). Route inbound webhooks by `phone_number_id` / page id / WAHA session → tenant, instead of assuming one number.
- **Generalize brand-scoping → tenant-scoping.** The existing `allowedBrands[]` + `canAccessBrand()` primitive is the right *shape*. Promote it to: **tenant = hard boundary (path-anchored)**, **brand = optional sub-partition** enforced via rule-plus-query-filter or brand-in-path (§2 point 3) — *not* a naive per-doc rule.
- **Self-serve signup + invite flow + anti-fraud.** Public registration today is hardwired to `client` for one org. Add tenant self-signup (creates org + owner), email verification, per-org invite links binding a new member to a specific org + role, and signup-fraud controls (§5.3).
- **Per-tenant AI metering & quotas.** Replace the global shared key pool + module-level circuit breakers with per-tenant key resolution (or a metered shared pool with per-tenant accounting), so one tenant's quota exhaustion can't trip cooldowns for everyone and AI spend is attributable and cap-able.
- **Per-tenant config docs.** The global `whatsapp_settings/*` singletons and the single global `shift_settings/config` must become per-tenant, or one tenant's settings apply to all.

---

## 4. What to KEEP vs REMOVE / Exclude

> This section is the **verdict** (keep / remove / add-on). The *mechanics of how to evolve each kept module* belong to File 02.

### Keep (port, adding the tenant dimension)

- **WhatsApp/Messenger unified inbox** and the 4-channel `channel-config` abstraction — closest existing thing to multi-channel/multi-brand.
- **AI reply engine + guard stack** (opt-out, toxicity, PII, hallucination-guard, dedup-by-wamid, debounce, repeat-loop/human-handoff guards, FAQ cache, multi-provider fallback). The single most valuable reusable asset; only pricing/persona strings become per-tenant config.
- **WAHA gateway subsystem** (QR sessions, per-session webhook + HMAC, brand metadata) — the backbone for gateway onboarding.
- **CRM core** (conversation/message schema, leads pipeline, lead-scoring, funnel tracker, client dossier, client tiers).
- **Accounting essentials** — the payment fan-in matcher ("anchor + evidence + gate"), the payment-gated delivery primitive, invoice service, receivables aging, reports cockpit.
- **Team-ops engines** — presence heartbeat, attendance reconstruction, shift scheduling, coverage/late alerts, moderator performance rollups.
- **Three-layer auth + two-layer deactivation** (`isActive` mirror + Auth disable + revoke tokens) — production-grade; reuse verbatim for privilege downgrades too.
- **Capacitor mobile wrapper + native auth bridge** — reuse; make tenant/white-label aware (and fix the credential-at-rest risk, §5.12).

### Remove / Exclude outright

- **Campaigns / broadcast** — **excluded per owner.** Drop from core scope (`broadcasts`, `broadcast_optouts`, broadcast-service UI, WhatsApp-broadcast pages). May return later strictly as an **optional paid add-on**. (Opt-out *detection* stays — it's a compliance guard, not a campaign feature.)
- **Committed live secrets** (`.env.local`/`.env.vercel`, `cron-secret-temp.txt`, `vapid-temp.txt`, the checked-in `.apk`, the xlsx export) — rotate and purge from git history before any commercial work. Non-negotiable.
- **Hardcoded owner PII** — `pricing-config.ts` real InstaPay/Vodafone Cash/bank IBAN/owner name/live Kashier link, wallet numbers in `constants.ts`, the named employee (`سارة ناصر`) in the payroll comment. All become per-tenant config with empty defaults.
- **Dual/ambiguous deploy** (Vercel + Firebase App Hosting both configured) — pick one before productionizing.
- **The second-brand-by-copy-paste fork** (`sales-ai-service.ts`, `whatsapp-sales-api.ts`, `sales_whatsapp_*` duplicated for PromptMaster) — collapse into the single config-driven engine; do not port the fork.

### Make optional (add-on modules, off by default) — cveeez-internal specifics

| Module | Verdict | Rationale (verdict only — evolution "how" is File 02) |
|---|---|---|
| **Airtable sync** | **Drop from product; optional integration later** | A cveeez ops backup to one hardcoded base. Replace with standard CSV/data export; offer Airtable/Sheets/Zapier as a connector if demanded. |
| **Facebook Ads / CAPI / attribution** | **Optional add-on (marketing pack), off by default** | Tied to one ad account/pixel and edges toward the excluded "campaigns" space. Keep ad-spend-into-profit as a manual field for everyone; auto-pull only for tenants who connect their own account. |
| **The specific payroll formula** (30/20/50 split, 18% ad-VAT, June-2026 model cutoff, rating bonus) | **Keep the engine, drop the hardcoded constants** | `payroll.ts` is a clean versioned module. Split/VAT/currency/rating become per-tenant config; gate the whole payroll feature behind a plan. |
| **CV-production designer workflow** (task assignment, designer roles, trainee ATS rule, dossier, delivery gate) | **Optional "work orders / fulfillment" module** | cveeez's specific service-delivery pipeline. Ship as an add-on for agencies that fulfill orders; a pure inbox+CRM tenant needs no designers. |
| **Moderator Academy** (train → AI sim → exam → certify → provision) | **Premium add-on; do NOT ship in MVP** | Differentiated and already isolated (separate auth realm), but high-effort, its Stage-3 certification is explicitly *provisional/uncalibrated*, and content is cveeez-domain-specific. Park as a paid "Team Training" module for a later phase. |
| **Kashier / SMS-forwarder payment ingestion** | **Keep as one connector among several** | Egypt-specific. Keep the unified-payments fan-in; make gateways pluggable (Paymob/Kashier/Fawry/Stripe-via-MoR). Don't hardcode one merchant. |

---

## 5. Everything the Owner Forgot (Exhaustive)

The "you'll get burned if you skip it" list, grouped, each with the decision to make.

### 5.1 Legal & Compliance
- **Terms of Service + Acceptable Use Policy** — explicitly forbid spam/prohibited content and state that WhatsApp/Meta usage is subject to Meta's policies (protects you when a tenant gets their own number banned).
- **Privacy Policy + cookie notice** — you process end-customers' PII on behalf of tenants → you are a **data processor**, tenants are controllers.
- **Data Processing Agreement (DPA)** — offer a standard DPA to every tenant (GDPR Art. 28; needed to sell to Gulf/EU-facing businesses). Include the **sub-processor list** (Meta, Firebase/GCP, AI vendors, R2, billing provider) — and note that Super-Admin impersonation is a logged, consented access path, not silent DB access.
- **WhatsApp/Meta policy adherence** — Commerce & Business Messaging policies, opt-in requirements, 24-hour service window, template rules. **The unofficial WAHA path violates WhatsApp ToS** — do not *sell* it as the core product; isolate it as an opt-in, human-supervised "personal-number mirror" with an explicit at-your-own-risk disclaimer, and steer scale to the official rail.
- **Data-subject rights (DSAR)** — access, export, rectification, erasure for end-customers; per-tenant tooling so a tenant can fulfill a customer's request.
- **AI disclosure** — keep the existing first-message "AI" disclosure; make it configurable per locale/tenant (some jurisdictions now require bot disclosure).
- **Age/consent, retention, lawful-basis** documentation per tenant.
- **Entity & contracts** — Egyptian entity for local billing; consider a US/UK entity for global card acceptance (§5.2). Contractor/employee agreements for your own team.

### 5.2 Payment / Billing Provider & Recurring Billing
> Provider choice and Tech-Provider-vs-BSP posture live here; the **message-cost pricing model** (pass-through vs prepaid credit bundles, plan ladder) is a pricing-model decision owned by **File 01**.

- **Direct Stripe is not available to Egyptian sellers** — designing billing around it will fail. Two-rail approach:
  - **Local rail (EGP, you are merchant of record):** Paymob or Kashier for tokenized recurring card billing (Meeza/mada, wallets) + Fawry for cash/kiosk. You owe **Egyptian 14% VAT + ETA e-invoicing** yourself.
  - **Global rail (Merchant of Record):** Paddle or Lemon Squeezy (~5% + $0.50/txn) offloads EU/UK/GCC VAT, US sales tax, dunning, and chargebacks for international tenants. Stripe is a **processor, not a MoR** — tax stays your problem if you use it directly.
- **Recurring subscription engine** — plan catalog, proration on plan/seat change, seat quantity synced to active members, usage metering for message/AI overages. (Stripe's legacy usage-records API is gone — metered prices now require Meters; if you use a MoR, use their metering.)
- **Tech Provider vs BSP** — start as **Meta Tech Provider** (customer pays Meta directly via Embedded Signup; you charge a platform fee, no message-spend liability, no credit line). Become a **Solution Partner/BSP** only later, if volume justifies holding a credit line and marking up messages.

### 5.3 Trials, Signup Fraud, Dunning, Refunds, Seat Lifecycle
- **Free trial, not freemium** — 7–14 day time-boxed trial. Freemium bleeds real money because every template message is billed by Meta. (Pricing shape → File 01.)
- **Signup / trial-abuse controls** — email verification **plus** disposable-domain blocking, repeat-free-trial detection (device/card/fingerprint), and card-testing rate limits at provisioning. A Meta-connected product with open signup is a spam/fraud + Meta-standing risk; gate WhatsApp connect behind verification and a trial-fraud check.
- **Dunning / failed payments** — smart retry schedule, pre-dunning reminder emails, grace period, then **suspend (read-only)** rather than hard-delete. Define exactly what a past-due tenant can/can't do (inbox read-only, AI stops).
- **Refund policy** — written (e.g., pro-rated on annual, none on monthly); Super-Admin issues. MoR handles chargebacks on the global rail.
- **Downgrade handling** — what happens when a tenant drops below their current seat/number count (block until they reduce, or auto-disable oldest). **Entitlement cache must invalidate on the billing webhook** so downgrades take effect immediately, not after TTL.
- **Seat lifecycle mid-cycle** — decide the model: **named seats** (a seat is tied to a member; deactivating frees it) vs **concurrent seats** (a pool). Decide proration on mid-cycle deactivation: **credit/prorate down** vs **forfeit until renewal** (simplest: seat stays paid through the cycle, freed at renewal). Keep the authoritative seat count in your own members store and reconcile to the provider on every membership change so the invoice quantity always matches active seats.

### 5.4 Support & SLA
- **Support channels** — in-app help, email, and (dogfood) a WhatsApp support line. Tier by plan.
- **SLAs** — response/uptime commitments per tier. **Do not promise SLA on the WAHA gateway path** (ban risk is outside your control). Publish what you commit to.
- **Onboarding support** — guided setup checklist, sample data, and a "connect your WhatsApp" wizard. Time-to-value is your competitive weapon vs enterprise incumbents.
- **Internal runbooks + on-call + incident process** — before launch, not after the first outage.

### 5.5 Onboarding / Self-Serve Provisioning (incl. official-WhatsApp landmines)
Structurally covered in §3; the **product** pieces the owner forgot:
- A **setup wizard** (brand → connect number → invite team → configure AI persona → go live), sample/seed content, retry-safe progress tracking.
- **Embedded Signup** for official WhatsApp; **Coexistence** flow for tenants already on the WhatsApp Business app.
- **Meta Business Verification is a hard prerequisite** for the official rail and a common signup drop-off point — surface it as an explicit onboarding step with status tracking, not a silent dependency.
- **Messaging-tier limits** (unverified/Tier 0 = 250 unique contacts/24h → 1K → 10K → 100K → unlimited) and **quality-rating throttling** (green/yellow/red) directly bound what a tenant can send and are an **SLA/support hazard** — display the tenant's current tier + quality in-product and in support tooling. Note: since Oct 2025 limits are **shared across all numbers in one Business Portfolio**, which caps multi-brand scaling.
- **Display-name review** for each number (approval latency the tenant must plan for).
- **Per-tenant WhatsApp template management** — even with campaigns excluded, tenants need **template submission/approval** for any **out-of-24h-window service notification** (order updates, delivery notices). Build per-tenant template create/submit/status; do not assume the single hardcoded template set.

### 5.6 Localization (Arabic RTL + English)
- Current app is **Arabic-only, hardcoded RTL** (`<html lang=ar dir=rtl>`), Egyptian phone normalization, Cairo timezone, EGP, week-starts-Saturday. For SaaS: proper **i18n** (English + Arabic, per-tenant + per-user), **RTL/LTR switching**, per-tenant **timezone / currency / locale / phone-format**, and localized AI persona per market. The AI's dialect selling (حضرتك/يا فندم, one-question, 50/50 deposit) is a *feature* — expose it as a **selectable, editable persona**, not a hardcode.
- The lead-scoring/funnel keyword dictionaries are Egyptian-Arabic hardcodes → per-tenant/per-locale config.

### 5.7 White-Labeling
- **Custom domain** per tenant (`app.theirbrand.com` via wildcard domain + middleware subdomain→org resolution), **logo/colors/theme tokens**, **sender identity** (their WhatsApp display name, their "from" email), and **removing "Cveeez"** from every brand-named cache key (`cveeez_auth_*`, `cveeez_user_cache_v1`, `cveeez-sidebar-collapsed`), template name, metadata, and prompt. Plan-gate white-label to higher tiers.

### 5.8 Data Residency, Backups, Export/Delete
- **Residency** — Gulf buyers (Saudi/UAE) increasingly require in-region data. Pooled Firestore (single multi-region) is fine for most; offer **Firestore Multiple Databases** or a dedicated project/region for enterprise/compliance tenants.
- **Backups** — automated scheduled Firestore exports + **tested restore** procedure (there's a documented history of a quota-block scare and a cancelled migration — backup hygiene is currently weak).
- **Tenant data export** — self-serve full export (JSON/CSV) of a tenant's data.
- **Tenant deletion** — hard-delete on request with a retention/grace window; cascade across all org-anchored collections + KMS key + storage prefix.

### 5.9 Security
- **Secret management** — envelope encryption (per-tenant KEK in KMS), no plaintext secrets in Firestore, server-side decryption only. Rotate and purge the currently-committed secrets first.
- **Rate limiting** — per-tenant + per-endpoint token-bucket; 429 + Retry-After. Caps one tenant's abuse and AI/message cost.
- **Audit logs** — per-tenant, append-only: logins, role changes (with forced revocation), member add/remove, channel connects, delivery overrides, payroll finalize, and **Super-Admin impersonation**. Model on the existing `activities` feed + `academy_audit`.
- **Impersonation guardrails** — impersonation is the SA's **only** path to tenant content (reconciled with the matrix: SA has 🔒, not standing 👁, on conversations/CRM/finance). Make it **time-boxed** (short-lived scoped token), **audited** (who/when/why, logged to the tenant's audit trail), and governed by **tenant consent/notice** per your DPA (support-access clause). No direct DB browsing of tenant content.
- **Fix the known holes** — the `create-user` body-uid auth bypass, missing server-side route middleware, rules-layer brand/tenant enforcement (§2 point 3), and `exchange-token` not checking disabled/inactive.
- **Rules unit tests in CI** — prove cross-tenant isolation on every change (a rules mistake leaking across tenants is the catastrophic failure mode).
- **Pen-test + SAST/DAST/SCA/secret-scanning** in CI, SBOM per build, before public launch.
- **MFA** for tenant Owners/Admins/Billing Admins (stops ~99.9% of account-takeover).

### 5.10 Tax / VAT Invoicing
- **Egyptian 14% VAT + ETA e-invoicing** on locally-collected subscription revenue (you're MoR on the local rail). MoR platforms (Paddle/Lemon Squeezy) handle tax on the global rail — Stripe does **not**.
- **Tenant-side invoicing** — the product's own invoice module must support per-tenant tax config (rate, tax ID, company header). Fix the current `INV-{year}-NNN` scheme in `invoice-service.ts`, which is not only **globally sequential** (cross-tenant collision) but also **non-atomic** — it queries the last invoice then increments with no transaction, so it already **races under concurrency**. The redesign must be a **per-tenant transactional counter** (a `counters/{orgId}` doc incremented in a Firestore transaction), not merely a tenant prefix on the racy query.

### 5.11 Cost Modeling — AI + Infra per Tenant
- **Model per-tenant unit economics** so a plan can't lose money: AI tokens (per message, including the fallback-chain cost), WhatsApp per-message (Meta), Firestore reads/writes (this app is read-heavy — one inbox view spins up multiple `onSnapshot` listeners; the AI pipeline does dozens of reads/writes per inbound message), R2 storage, WAHA hosting.
- **Meter and cap** AI + messages per tenant; alert at thresholds; enforce hard caps that **fail closed**.
- **Watch Firestore cost** — the project has a documented quota-exhaustion history. Instrument **per-tenant Firestore cost from day one** (or graduate heavy tenants to a dedicated database) so the Postgres-migration decision is data-driven, not a surprise.

### 5.12 Mobile App
- **Capacitor is already present** (Android wrapper + native auth bridge). Decision: keep it as a **thin PWA/wrapper for agents** (inbox on the go), make it tenant/white-label aware, and fix the current risk — passwords stored in device Preferences → move to **secure token storage**. iOS build + store presence is a later phase.

### 5.13 Analytics / Observability
- **Product analytics** — activation, feature adoption, funnel per tenant (drives your own growth decisions).
- **Observability** — structured logs + traces correlated by request/trace id, error tracking (Sentry), SLOs + error-budget burn alerts. The current app has essentially none.
- **Per-tenant usage dashboards** — for the Super-Admin console and for tenants to see their own consumption vs plan limits.

### 5.14 Status Page
- **Public status page** (Statuspage/Instatus/self-host) with incident history + subscribe. Table-stakes trust signal for a messaging product businesses depend on.

### 5.15 Also Forgotten (grab-bag)
- **Email infrastructure** (transactional: verify, invite, dunning, receipts) — pick a provider, warm the domain, set SPF/DKIM/DMARC.
- **Notification system for tenants** (in-app bell + FCM already exist — make per-tenant).
- **Feature flags** per tenant (staged rollouts + enterprise toggles).
- **API + webhooks for tenants** (integrations story; a public API is a differentiator and a future revenue line).
- **Migration/import tooling** (contacts, conversation history) so tenants can switch from a competitor.
- **Content moderation / abuse response** at the platform level (a tenant sending spam damages your Meta standing).
- **Reseller/agency multi-org** — one login, many client orgs; the membership + org-switch model (§2) must support it from day one.

---

## 6. Recommendations & Prioritized Suggestions (Opinionated)

### 6.1 The MVP cut-line — scope decision only

**Goal of MVP:** a tenant can subscribe, connect one WhatsApp number, turn on AI auto-reply, add a couple of agent seats, and run their sales conversations — billed and isolated.

> The **build order / sequencing** of these items is owned by File 03 (staged build prompt) and File 01 (execution roadmap). This section is the **in-scope vs out-of-scope** cut only.

**In MVP (scope):**
- Tenant + membership + org-anchored data model + claims-based rules (+ `POST /api/org/switch`).
- Self-serve signup → onboarding wizard → **Embedded Signup** (official WhatsApp) for one number, plus **one** WAHA gateway number as an opt-in, clearly-disclaimed option.
- Unified inbox (official + gateway) + the ported **AI reply engine with the full guard stack** — the crown jewel and the reason people buy.
- Roles: **Owner, Billing Admin, Manager, Agent, Accountant** (Viewer + Customer portal later). Server-side route middleware.
- Billing: trial → paid, per-tenant, seat + one plan-tier ladder, on the dual rail (Paymob/Kashier local + Paddle/Lemon Squeezy global). Basic dunning + suspend-read-only + signup-fraud controls.
- Per-tenant secrets in KMS, per-tenant AI metering + hard caps, rate limiting, audit log (incl. impersonation).
- Basic CRM (clients, leads pipeline, conversation linking) + per-tenant settings/branding + English/Arabic i18n with RTL.
- Minimal Super-Admin console (list/suspend tenants, view usage, impersonate-with-audit).

**Explicitly NOT in MVP (Phase 2+):** payroll, the CV/work-order/designer module, the Academy, Facebook Ads/CAPI, Airtable, tenant invoicing-as-a-feature, custom domains/full white-label, mobile store apps, public API, and **anything campaign-shaped** (excluded).

### 6.2 Quick wins (cheap, high-leverage)

- **Rotate & purge committed secrets + fix the `create-user` auth bypass** — week one, regardless of anything else; it's a live liability.
- **Move the coarse role → custom claims** — removes a billed Firestore read from nearly every request. It is a **cost** win (not a security/race win); ship it **together with forced token revocation on downgrade/deactivation** so the JWT staleness window can't be exploited.
- **Externalize the hardcoded persona/pricing/wallet strings into a per-tenant config doc** — turns cveeez-specific code into a product with almost no logic change.
- **Delete campaigns/broadcast surfaces early** — less code to port, less to secure, aligns with owner's scope.
- **Reuse the isolated-auth-realm pattern** (proven by the Academy's non-Firebase cookie auth) for the Super-Admin console — don't reinvent isolation.
- **Make the invoice counter transactional + per-tenant now** — the current query-then-increment already races; fixing it during the port is nearly free.

### 6.3 Phased hiring (WHO to hire)

> Roles only — the phase **timeline/roadmap** framing is owned by File 01; cross-reference it for *when*.

- **1 senior full-stack** (Next.js/Firebase) owning multi-tenancy, org-anchored rules, and the claims/org-switch layer — the highest-risk surface.
- **1 full-stack/AI engineer** owning the ported inbox + AI reply engine + guard stack.
- **1 DevOps/security engineer** (can be fractional at first) for secrets/KMS, CI, observability, rules-isolation tests, pen-test prep.
- **1 customer success / support hire** (dogfooding on WhatsApp) — support and time-to-value are the wedge, so this is a product function, not overhead.
- **Later:** billing/finance ops (VAT/e-invoicing, dunning) and a second backend engineer for the work-order/payroll/integration modules and the agency go-to-market. The AI coding agent (File 03) does the grunt work under tight specs, so keep the team small and senior.

### 6.4 Opinionated calls

- **Stay on Firestore for multi-tenancy** (org-anchored paths + claims + rules; graduate enterprise tenants to Multiple Databases). Do **not** rip-and-replace to Postgres now — but **instrument per-tenant Firestore cost from day one** so any future migration is data-driven, not a crisis.
- **Nail the org-switch model before anything else** — multi-org membership with a single-active-orgId claim is the load-bearing multi-tenancy decision; agencies are the sharpest ICP, so `POST /api/org/switch` + forced refresh is foundational, not a nice-to-have.
- **Treat the WAHA gateway as a supervised feature, never the headline** — the legal/ban reality makes it a "warm personal-number assist," gated to higher-risk-tolerance tenants, with the official rail as the default and the compliance story for Gulf enterprise buyers.
- **Build the entitlements layer as data, enforced independently of RBAC** — conflating "is this user allowed?" with "does this plan include it?" is the biggest silent-bug risk in a plan-gated SaaS. Keep them separate from line one.
- **Make agencies (multi-org) a first-class case in the data model now** — retrofitting one-login-many-orgs later is painful.
- **Positioning** (AI-that-sells-like-a-human + Arabic-first + dual-channel = the unoccupied lane) is argued in **Files 01/02**; the role/permission/tenancy plumbing in this file is the table-stakes that lets you sell it *safely*.
