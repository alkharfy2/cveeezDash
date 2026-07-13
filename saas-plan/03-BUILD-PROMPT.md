# 03 — BUILD PROMPT: Staged Instructions for the AI Coding Agent

> **Deliverable:** A copy‑paste‑ready, staged build prompt for an AI coding agent (Claude Code / Cursor). Hand it the **Engineering Constitution** once, then paste **one stage at a time**. Each stage is self‑contained and ends with acceptance criteria you can verify before moving on.
>
> **Companion files:** the commercial concept, pricing tiers, and roadmap live in **FILE 1 (01‑OVERVIEW.md)**; the feature inventory, per‑feature evolution notes, and the **feature→plan matrix** live in **FILE 2 (02‑FEATURES.md)**; the full **RBAC matrix**, add/keep/remove decisions, and the operational gaps (legal, billing provider, trials/dunning, tax/VAT, localization, data residency) live in **FILE 4 (04‑ROLES‑AND‑NOTES.md)**. This file (FILE 3) does not re‑derive those decisions — it consumes them as fixed inputs and tells the agent how to build.

---

## How to use this prompt

1. **Read the Constitution into the agent's memory first.** Save the "Engineering Constitution" section below as `CONSTITUTION.md` (or the project's `AGENTS.md` / `CLAUDE.md`) at the repo root. It is the non‑negotiable ruleset that governs every stage. Start every new agent session by telling it: *"Load and obey CONSTITUTION.md. It overrides your defaults."*
2. **Work stage by stage.** Do not paste multiple stages at once. Each stage is scoped to be independently testable and to leave `main` green and releasable. Finish a stage — including its acceptance criteria — before starting the next.
3. **The spec is the source of truth.** Before the agent writes code for a stage, have it restate the stage as a short spec (WHAT + acceptance criteria), then a plan (HOW), then a task list. Reject any code that drifts from the pasted stage.
4. **Port, don't retrofit.** This is a **clean multi‑tenant rebuild**. Where a stage says "port from cveeez," it means *extract the proven algorithm/logic from the referenced file(s) and re‑implement it tenant‑scoped in the new codebase* — never copy the single‑tenant wiring (global `process.env` credentials, flat global collections, hardcoded brand/pricing) verbatim.
5. **Tenant isolation is sacred.** If any stage's output could let one tenant read or write another tenant's data — in Firestore, in Cloud Storage, or via a `collectionGroup` query — that stage FAILS regardless of feature completeness. This is the one rule that is never traded for velocity.
6. **Guardrails are hard stops.** Every stage has a "Do NOT" list. Treat each item as a blocking constraint, not a suggestion.

**Product summary (context the agent should keep in mind across all stages):** A white‑label, multi‑tenant SaaS. A customer subscribes, gets an admin login, brands the workspace, connects one or more WhatsApp numbers (official Cloud API **or** WAHA gateway, per plan), turns on the AI auto‑reply, and provisions employee/moderator seats — all bounded by their subscription plan (limits on WhatsApp numbers, seats, channel type, and feature modules; the concrete matrix is **defined in FILE 2**). Feature scope: **WhatsApp inbox + AI reply engine + CRM + accounting + customer follow‑up + team management.** **Campaigns/marketing broadcast are explicitly OUT of scope** (see FILE 4). Deliverable language and all code/comments: **English**. Arabic appears only as end‑user‑facing content/locale data, never as the working language of the codebase.

---

## Engineering Constitution (global, applies to every stage)

**Paste this once, at the top of the agent's context, and keep it loaded for the whole build.**

### 1. Tech stack decision (fixed — do not deviate without an ADR)

| Concern | Choice | Rationale |
|---|---|---|
| App framework | **Next.js 15 (App Router) + React 18, TypeScript strict** | Ports the proven cveeez skeleton; Server Components for dashboards, Route Handlers for tenant‑scoped logic. |
| Language mode | **TypeScript `strict: true`**, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes` | No `any` in committed code; no `@ts-ignore` without a written reason. |
| Primary datastore | **Firestore (single database, org‑anchored paths)** for pooled tenants; **Firestore Multiple Databases (GA)** or a dedicated GCP project for enterprise/isolated tenants (provisioned in Stage 8) | The app is already deep on Firestore/Firebase Auth/GCP. Multi‑tenancy is added **on** Firestore; a Postgres migration is a deliberate future trigger (read‑cost/relational pain), not a prerequisite. |
| Object storage | **Firebase Storage / GCS, org‑anchored object paths** (`organizations/{orgId}/...`) governed by a **separate `storage.rules` ruleset** | WhatsApp media, payment screenshots, CV files, branding assets. Storage rules are a DISTINCT enforcement surface from Firestore rules and must gate on the same `orgId` claim. |
| Identity | **Firebase Authentication + custom claims** carrying a compact **`{ activeOrgId, role }`** (one active org + its coarse role) | The active org + coarse role travel in the JWT so rules evaluate with **zero extra document reads**, and the claim stays tiny no matter how many orgs the user belongs to. Multi‑org users switch the active org via `/api/org/switch` (re‑mint + forced refresh); every membership is listed in a `users/{uid}.memberships` index. |
| Authorization boundary | **Firestore Security Rules + Storage Security Rules** (hard isolation) + server‑side API guards (`requireOrgMember`/`requireOrgOwner`) + UI gating (experience only) | Three enforced layers; the two rules layers are the ones that must never leak across tenants. |
| Per‑tenant secrets | **Google Cloud KMS envelope encryption** (per‑tenant KEK, per‑secret DEK, `orgId` bound into KMS encryption context); ciphertext stored in Firestore | Never plaintext WhatsApp tokens / AI keys / gateway keys / VAPID keys in Firestore. Decrypt server‑side only. |
| Exact caps (seats, numbers) | **Firestore transactions** on `organizations/{orgId}/counters/*` — the source of truth, no drift | Low‑frequency, must be exact, must fail CLOSED. Do not push exact caps through an eventually‑reconciled cache. |
| High‑frequency metering (AI, messages) | **Upstash Redis** atomic read‑and‑reserve (Lua/`INCR`‑then‑compare) with nightly Firestore reconciliation | Approximate‑but‑fast counters where a small reconciliation window is acceptable. |
| Background jobs / async | **Durable queue (Google Cloud Tasks or Upstash QStash)** for webhook fan‑out + **`CRON_SECRET`‑authenticated cron endpoints** with a per‑tenant fan‑out helper | `after()` alone is best‑effort and dies with the serverless invocation — inadequate for reliable AI/persistence under webhook load. |
| Transactional email | A single `sendTransactionalEmail()` port behind a provider chosen in **FILE 4** (e.g. Resend / Postmark / SES) | Invites, password reset, welcome, dunning. Provider selection is FILE 4's; the code seam is established here. |
| Localization | **`next-intl` (or equivalent) message catalogs + per‑tenant locale**; provider/strategy per **FILE 4** | The UI is fully i18n from Stage 0 (LTR/RTL); tenants pick a locale; end‑user AI content is per‑tenant. No hardcoded UI strings. |
| SaaS billing | The provider(s) selected in **FILE 1/FILE 4** — a Merchant‑of‑Record for global cards plus local MENA rails — behind one `billing` port | Billing is for **SaaS subscribers**, distinct from the tenant's own customer‑payment (Kashier/SMS) module built in Stage 6. Do not re‑argue provider choice here; consume it. |
| WhatsApp connectivity model | **Meta Tech Provider + Embedded Signup** (default): the tenant owns their WABA/number and **Meta bills the tenant directly** for messages. **WAHA gateway** = internal, reply‑first, opt‑in, plan‑gated. | Consequence for billing (see §9): the SaaS meters/charges the subscription + AI usage only; there is **no WhatsApp message‑cost pass‑through** in v1. Reselling messages (Solution Partner/BSP) is a future ADR, not this build. |
| AI | **Genkit + Gemini** primary with multi‑provider fallback (**Groq → NVIDIA → MiniMax → Zen → Claude last‑resort**), **per‑tenant key resolution + per‑tenant circuit state + metering** | Port cveeez's rotation/fallback resilience; replace the global key pool + module‑global breakers with a tenant‑scoped resolver + usage accounting. Claude remains only a paid last‑resort fallback (not a dedicated closing flow). |
| Test tooling | **Vitest** (unit/integration), **`@firebase/rules-unit-testing`** against the Firebase emulator (rules + cross‑tenant isolation), **Playwright** (thin E2E), **Firebase Emulator Suite** in CI | Named so the agent scaffolds the exact harness in Stage 0. |
| Monorepo | **Turborepo + pnpm workspaces** | JS/TS team, <20 packages; free remote caching. |
| CI/CD | **GitHub Actions**, trunk‑based, feature‑flagged, preview environments | Merge small to `main` daily behind flags; deploy ≠ release. |
| Hosting | **Vercel** (single, chosen deploy target — resolve the cveeez Vercel‑vs‑App‑Hosting ambiguity to Vercel) with production‑like staging | One deploy target, env‑only difference between environments. |

### 2. Tenant isolation is sacred (the prime directive)

- Every tenant‑owned document lives under an **org‑anchored path**: `organizations/{orgId}/...`. The `orgId` is **derived from the verified Auth token's `activeOrgId` claim**, never from a request body, query param, or hidden field.
- Every Firestore Security Rule gates on the token's active org — `request.auth.token.activeOrgId == orgId` and, where a role is required, `request.auth.token.role in [...]` — with **no `get()`/`exists()`** for tenant/role checks (those are billed reads, capped at 10/20 per request, and slow).
- **`collectionGroup` queries are a known Firestore isolation footgun:** a `collectionGroup` rule matches by collection ID across **every** path in the database, ignoring the ancestor org path. Therefore any subcollection that will be queried via `collectionGroup` must **denormalize an `orgId` field onto each document**, and the `collectionGroup` rule must re‑verify `resource.data.orgId == request.auth.token.activeOrgId`. Never assume the org path protects a `collectionGroup` read.
- **Cloud Storage is a separate ruleset.** Every tenant object lives under `organizations/{orgId}/...` in Storage; `storage.rules` gates on the same `request.auth.token.activeOrgId`; signed URLs are minted server‑side and scoped to a single org object. A correct Firestore rule does **not** protect Storage — they are independent surfaces and both are tested.
- Every server API route resolves tenant context from the verified token, confirms membership + role + org `status`, and rejects any request whose target path `orgId` ≠ the caller's `activeOrgId`.
- Every composite index has `orgId` (or the org‑anchored path) as its leading dimension.
- A missing tenant scope is a **catastrophic** bug. Cross‑tenant isolation tests (Firestore rules, Storage rules, and `collectionGroup`) run in CI and block merge.

### 3. Quality gates (CI blocks merge on any red)

- `pnpm typecheck` (`tsc --noEmit`) — zero errors.
- `pnpm lint` (ESLint + Prettier) — zero errors.
- Unit + integration tests pass (**Vitest**). Testing Trophy shape: static types at the base, integration as the widest confidence layer, thin **Playwright** E2E on critical journeys.
- **Rules unit tests** (`@firebase/rules-unit-testing` against the Firebase emulator) pass — including explicit cross‑tenant leak tests for Firestore, Storage, and `collectionGroup`.
- Secret scanning (gitleaks/trufflehog) + dependency scan (SCA) pass; SBOM generated per build.
- Every PR is single‑concern, ≤ ~400 LOC, behind a feature flag if incomplete.

### 4. Migrations & schema evolution

- All schema/shape changes ship as **versioned, reversible migrations** using **expand → migrate → contract** (additive first; drop old shape only after new code is verified). Never rename a field in place — add new, dual‑write, backfill in batches, then remove.
- Firestore has no DDL, so treat "migrations" as idempotent, resumable, **tenant‑aware** backfill scripts checked into `migrations/`, each with a rollback note, a dry‑run mode, and per‑org failure isolation (one org failing must not abort the rest).

### 5. Secrets & config (12‑factor)

- **No secrets in code or repo, ever.** All config via per‑deploy env vars; all platform secrets in a secrets manager (Vercel encrypted env / GCP Secret Manager); all **per‑tenant** secrets KMS‑encrypted in Firestore.
- Commit `.env.example` with **no real values**. Pre‑commit hook runs secret scanning.
- **The cveeez repo committed live secrets** (`.env.local`, `.env.vercel`, `cron-secret-temp.txt`, `vapid-temp.txt`). The new repo must never do this; any secret that ever touched the old repo is treated as compromised and rotated before reuse.

### 6. Commits, branches, reviews

- **Conventional Commits** (`feat:`, `fix:`, `chore:`, `refactor:`, `test:`, `docs:`). Scope where useful (`feat(inbox): ...`).
- Trunk‑based: short‑lived branches merged to `main` daily behind flags. No long‑lived feature branches.
- Every significant architectural decision gets an **ADR** in `docs/adr/NNNN-*.md`.

### 7. Observability & security baseline (applies from Stage 4 onward)

- **OpenTelemetry** traces/metrics/logs correlated by `trace_id`; structured JSON logs carrying `orgId` (never PII or secrets in log bodies). Error tracking (Sentry) with alerting.
- **OWASP Top 10 (2025)** discipline throughout: server‑side deny‑by‑default access control (A01, incl. SSRF), hardened defaults/headers (A02), supply‑chain scanning (A03), safe error handling / no fail‑open (A10).
- Public/webhook endpoints are rate‑limited (token bucket; return `429` + `Retry-After`). Non‑idempotent writes require an `Idempotency-Key`.

### 8. Reuse discipline

- Before writing a helper, search the ported `packages/lib/` for an existing one (the cveeez memory rule "never duplicate existing helpers in `src/lib/`" carries over). Prefer extending over duplicating.
- Barrel exports for types (`packages/types/index.ts`), matching the cveeez convention.

### 9. Billing model commitment (single source of truth for money flows)

- **The platform is a Meta Tech Provider.** Each tenant onboards their own WABA + phone number via Embedded Signup and adds their own payment method; **Meta bills the tenant directly** for WhatsApp messages. WAHA numbers carry no Meta message cost at all.
- **Therefore the SaaS meters and charges only:** (1) the subscription (per‑number/WABA base + per‑seat add‑ons + feature tiers, structured per FILE 1) and (2) **AI usage** — the platform's real variable cost. **There is no WhatsApp message‑cost pass‑through anywhere in the product.**
- The tenant's **own** customer‑payment module (Stage 6: Kashier/SMS/screenshot ingestion, invoicing, payroll) is a completely separate concern from SaaS subscription billing (Stage 8). They must not share collections or code paths.

---

## Cross‑cutting infrastructure the agent must establish early (built in Stage 0, consumed everywhere)

These are foundational and are called out here so no stage silently re‑invents them:

- **Background jobs & durable queue.** A `packages/lib/jobs.ts` module exposing: (a) `enqueue(taskName, payload, { idempotencyKey })` backed by Cloud Tasks/QStash for async webhook fan‑out; (b) a `runPerTenant(handler)` helper that iterates orgs with **per‑org `try/catch`, a resumable cursor, and an idempotency key per (org, run)** so one org's failure neither aborts the batch nor double‑processes on resume; (c) `CRON_SECRET`‑authenticated cron route wrappers. Webhook handlers ack fast and enqueue; they never rely on `after()` alone for anything that must not be lost.
- **Transactional email port.** `sendTransactionalEmail({ to, template, locale, vars })` — one seam, provider per FILE 4. Localized via the i18n catalogs.
- **i18n.** `next-intl` message catalogs, per‑tenant `locale`, direction‑aware layout. No literal UI strings in components.
- **KMS secret vault** (`packages/lib/secrets.ts`), **entitlement resolver** (`packages/lib/entitlements.ts`), and **payroll formula** (`packages/lib/payroll.ts`) are single‑source modules introduced in their owning stages (3, 2, 6) and imported everywhere — never duplicated.

---

## Stage 0 — Project scaffold, tooling, CI/CD, design system, background‑job & test harness

**Paste to the agent:**

> Build the empty, deployable foundation for a multi‑tenant SaaS. No product features yet — a walking skeleton that proves the system can be built, tested, and deployed end‑to‑end, plus the shared infrastructure (queue, i18n, email seam, test harness) that later stages depend on.

### Objective
Stand up the monorepo, toolchain, CI/CD, environments, a token‑driven i18n/direction‑aware design system, the background‑job/queue plumbing, and the test harness — with a trivial request flowing end‑to‑end to a deployed environment.

### Context / inputs
- Constitution (loaded). Target stack fixed there.
- Port **structure only** from cveeez: the App Router + provider layering (`src/app/layout.tsx` → context providers → Firebase client provider → dashboard shell) is a good skeleton; recreate it clean, without the hardcoded Arabic/RTL `<html>` and the "Cveeez" branding.

### Deliverables
- Turborepo + pnpm workspace: `apps/web` (Next.js 15), `packages/ui` (design system), `packages/config` (eslint/tsconfig/tailwind presets), `packages/lib` (shared domain logic), `packages/types` (barrel‑exported types).
- Strict `tsconfig` base; ESLint + Prettier; Husky pre‑commit (lint‑staged + secret scan).
- **Test harness named and wired:** Vitest (unit/integration) with a shared config; `@firebase/rules-unit-testing` bound to the Firebase Emulator Suite (Auth + Firestore + **Storage**) for rules tests; Playwright for E2E. `pnpm test`, `pnpm rules-test`, `pnpm e2e` scripts exist and run in CI.
- GitHub Actions pipeline: `install → typecheck → lint → test → rules-test → build → deploy-preview`; blocks merge on red; Vercel preview per PR; production deploy on merge to `main`.
- **Firebase project(s)**: one dev, one staging, one prod (separate GCP projects). Emulator suite (Auth + Firestore + Storage) wired for local dev and CI.
- **i18n foundation:** `next-intl` (or equivalent) with a base `en` catalog and a stub `ar` catalog; a `LocaleProvider`; direction (LTR/RTL) derived from locale. No literal UI strings anywhere — everything through `t()`.
- **Background‑job & queue plumbing** (`packages/lib/jobs.ts`): `enqueue()` (Cloud Tasks/QStash), `runPerTenant()` (per‑org `try/catch` + resumable cursor + idempotency), and a `CRON_SECRET`‑guarded cron route wrapper. A trivial demo cron proves per‑org fan‑out with failure isolation.
- **Transactional‑email seam** (`packages/lib/email.ts`): `sendTransactionalEmail()` with a no‑op/dev provider stub (real provider wired in Stage 8 per FILE 4).
- Design tokens in three layers (primitive → semantic → component); core atoms (Button, Input, Form, Modal, Table, Toast, Badge) built on shadcn/ui + Radix + Tailwind, documented in Storybook. **Theme‑ and direction‑aware** (light/dark, LTR/RTL) from the start.
- `.env.example` (no real values) enumerating every env var the platform reads (Firebase, KMS, Redis/Upstash, Cloud Tasks/QStash, `CRON_SECRET`, `INTERNAL_API_SECRET`, email, billing).
- DORA instrumentation emitting (deploy frequency, lead time, change‑fail rate, restore time).

### Data model additions
None (no product collections yet). Establish the **path convention** in `docs/adr/0001-tenant-anchored-paths.md`: all tenant data under `organizations/{orgId}/...` (Firestore) and `organizations/{orgId}/...` (Storage); platform‑global data under top‑level collections (`organizations`, `plans`, `platformAdmins`, and reverse‑index collections like `slugIndex`, `channelIndex`).

### Security / tenant‑isolation requirements
- Firestore rules AND Storage rules start **deny‑all** (`allow read, write: if false`) except an explicitly whitelisted health‑check doc/object. Isolation is opened up per‑stage, never wide‑open "for now."
- CI runs rules unit tests (Firestore + Storage) against the emulator; the job fails if any rule ever allows unauthenticated access.
- Cron endpoints reject any request without a valid `CRON_SECRET`; the queue consumer verifies its own signed token.

### Guardrails — do NOT
- Do NOT hardcode any brand name, locale, timezone, currency, or phone number in the app shell or in any component string (use i18n catalogs).
- Do NOT commit any real credential; `.env.example` values must be placeholders.
- Do NOT skip the walking skeleton to "save time" — the E2E deploy path must exist before any feature.
- Do NOT configure two competing deploy targets (Vercel + Firebase App Hosting). Choose **Vercel** and delete the other.
- Do NOT build async work that relies solely on `after()`; anything that must survive the request uses the queue.

### Acceptance criteria
- A trivial authenticated request flows browser → Route Handler → Firestore emulator → response, deployed to a preview URL.
- `pnpm typecheck && pnpm lint && pnpm test && pnpm rules-test && pnpm build` all pass locally and in CI; a red check blocks merge.
- Storybook renders the core atoms in light/dark and LTR/RTL; components consume tokens and i18n (no hardcoded colors or strings).
- The demo per‑tenant cron completes all orgs even when one org's handler throws (failure isolation proven by test).
- Merging to `main` auto‑deploys to production; a documented one‑command rollback works.

---

## Stage 1 — Auth + multi‑tenancy foundation (org model, users, multi‑org roles, isolation, rules)

**Paste to the agent:**

> Implement the tenant (organization) model, membership‑based RBAC with genuine multi‑org support, Firebase custom claims, and the org‑anchored data isolation that every later stage depends on. This is the most important stage — get isolation provably correct.

### Objective
Every user belongs to one or more organizations, each with a role; the Auth token carries a single **`{ activeOrgId, role }`** claim; all data is org‑anchored; security rules enforce isolation from the token with zero reads; a multi‑org user switches the active org via a re‑minted claim.

### Context / inputs
- **Port from cveeez:** the three‑layer enforcement pattern (UI filter → API token guard → DB rules) from `src/lib/api-auth.ts` (`requireOperator`/`requireStaff`), the users mirror‑doc + live `onSnapshot` lockout from `src/firebase/auth/use-user.tsx` + `src/app/dashboard/layout.tsx`, and the two‑layer deactivation (`isActive` mirror + Auth `disabled` + `revokeRefreshTokens`) from `src/app/api/admin/set-user-active/route.ts`.
- **Fix the known cveeez auth bug on the way in:** `src/app/api/admin/create-user/route.ts` trusted an `adminUid` from the **request body** instead of verifying the ID token. In the rebuild, **all** privileged routes verify the Bearer ID token and derive identity from it — never from the body.

### Multi‑org model (single active org — decisive choice for v1; matches FILE 1 §6.3 and FILE 4 §2)
- Custom claims carry exactly **`{ activeOrgId, role }`** — one active org + its coarse role. The claim stays tiny (well under the 1000‑byte cap) no matter how many orgs the user belongs to, and rules stay trivial (`activeOrgId == orgId`).
- **All memberships live in data, not the token:** a `members/{uid}` doc under each org (role per org) plus a global `users/{uid}.memberships` index listing every membership for the org‑picker UI.
- **Org switching is a privileged re‑mint, not a silent client change** — `POST /api/org/switch`: verify the caller is an active member of the target org → re‑mint the `{ activeOrgId, role }` claim → **force a client token refresh**. Until the refresh lands the old claim stands and the client blocks cross‑org reads during the swap. Role/membership/suspension changes trigger the same re‑mint + `revokeRefreshTokens`.
- **Why single‑active beats a membership map:** the dominant ICP is an agency = **one org, many brands** (per‑brand access, FILE 1 §6.2) — one active org is all a single agency user needs; true multi‑org is only the rare reseller‑consultant, fully served by the switch endpoint. Both models require forced revocation on role/suspension change anyway, so a map buys only switch‑latency for an edge case while enlarging and complicating the claim. Single‑active is simpler, cheaper, and strictly bounded. Record the decision in an ADR.

### Deliverables
- `organizations/{orgId}` document: `name`, `slug` (subdomain), `status` (`trialing|active|past_due|suspended|cancelled`), `planId`, `createdAt`, `ownerUid`, branding stub, `locale`/`currency`/`timezone`.
- `organizations/{orgId}/members/{uid}` document: `role`, fine‑grained `permissions[]`, `isActive`, `allowedBrands[]` (empty = all brands in the org), employee profile fields, denormalized `orgId` (for `collectionGroup` safety).
- Global `users/{uid}` document: identity + `memberships: { [orgId]: role }` index for fast "which orgs am I in."
- **Custom‑claims service** (Admin SDK): on membership create/change/revoke — and on active‑org switch — re‑mint the `{ activeOrgId, role }` claim and force token refresh. Coarse role only in claims; fine‑grained permissions stay in the member doc.
- **Org context resolution:** Next.js middleware resolves the active org from subdomain (`{slug}.app.com`) or an `X-Org-Id` header, verifies it matches the caller's `activeOrgId` claim (a mismatch means the client must call `/api/org/switch` first), and injects `orgId` + role into request context.
- Server guards `requireOrgMember(role...)` / `requireOrgOwner()` — verify token, confirm the target org equals the token's `activeOrgId` with an adequate role + member `isActive`, reject suspended orgs.
- Auth flows: login, org‑scoped invite acceptance (via a signed invite emailed through `sendTransactionalEmail`), password reset (transactional email), account‑disabled live lockout screen. **Public self‑signup creates a NEW org + owner** (see Stage 8), not a floating `client`.
- **In‑app notification primitive:** create `organizations/{orgId}/notifications/{id}` and a server `emitNotification(orgId, targetUid, payload)` helper (bell feed only for now; FCM/web‑push delivery + prefs land in Stage 7). Later stages (escalation in 4, payment in 6) emit through this helper.
- Firestore Security Rules v2: helpers `isActiveOrg(orgId)` = `request.auth.token.activeOrgId == orgId`; `hasRole(roles)` = `request.auth.token.role in roles`; every `organizations/{orgId}/**` rule requires `isActiveOrg(orgId)`. Any `collectionGroup`‑queried subcollection additionally checks `resource.data.orgId == request.auth.token.activeOrgId`.

### Data model additions

| Collection / path | Key | Purpose |
|---|---|---|
| `organizations/{orgId}` | orgId (uuid) | Tenant root. |
| `organizations/{orgId}/members/{uid}` | user uid | Membership, role, permissions, `isActive`, `allowedBrands[]`, denormalized `orgId`. |
| `users/{uid}` | Auth uid | Global identity + `memberships` map. |
| `organizations/{orgId}/notifications/{id}` | auto | In‑app bell feed (delivery expanded in Stage 7). |
| `organizations/{orgId}/auditLog/{id}` | auto | Tenant‑scoped security/audit events. |

**Baseline roles** (functional set for this stage; the **full RBAC matrix is owned by FILE 4**): `owner`, `admin`, `manager` (team/moderator/designer manager unified with a `managerScope`), `agent` (moderator/employee), `member`. Platform‑level `super_admin` is added in Stage 2. Roles are **per‑org** (a user can be `owner` of org A and `agent` in org B).

### Security / tenant‑isolation requirements
- `orgId` is read from `request.auth.token.activeOrgId`, never from client input. Reject any request whose target path `orgId` ≠ the caller's `activeOrgId`.
- Rules perform **no** `get()`/`exists()` for tenant/role checks — everything from claims.
- **The LIST‑vs‑per‑doc trap** (documented in cveeez gateway rules): a per‑doc rule that filters by `orgId` will reject unconstrained `list` queries. Every client query MUST include the org‑anchored path/filter; enforce a matching rule and document this.
- **`collectionGroup` rules** re‑verify `resource.data.orgId == request.auth.token.activeOrgId` (never trust the ancestor path).
- Suspended org → all its members are effectively locked out (mirror the live `onSnapshot` lockout at the org level).

### Guardrails — do NOT
- Do NOT trust `orgId`, `role`, `adminUid`, or any identity field from a request body/query.
- Do NOT put fine‑grained permissions or PII into custom claims (1000‑byte cap + propagation lag) — only `{ activeOrgId, role }`.
- Do NOT create a flat global collection for any tenant‑owned entity. If it belongs to a tenant, it lives under `organizations/{orgId}/`.
- Do NOT use a shared default password anywhere (cveeez's `Cveeez@2026` fallback is banned).
- Do NOT let `get()`/`exists()` creep into rules for role checks.
- Do NOT rely on the org path to secure a `collectionGroup` query — denormalize + check `orgId`.

### Acceptance criteria
- Rules unit tests prove: member of org A **cannot** read/write any doc under org B (read, list, create, update, delete) — the suite fails the build if any passes.
- A `collectionGroup` query as an org‑A member returns only org‑A documents and is denied org‑B documents (dedicated test).
- **Multi‑org test:** a user who is `owner` of org A and `agent` in org B calls `/api/org/switch`, receives a re‑minted `{ activeOrgId, role }` claim + forced refresh, then sees exactly the right data + role for the now‑active org, with no cross‑org access at any point.
- Creating a membership sets the correct claim map; the user gains access only after token refresh; revoking it (+ `revokeRefreshTokens`) locks the user out live, mid‑session.
- A direct API call with a valid token but a target `orgId` not in the map returns 403.
- Deactivating a member disables their Auth account and flips the live lockout screen within one snapshot.
- No `get()`/`exists()` appears in any tenant/role rule (grep‑verified in CI).

---

## Stage 2 — Subscriptions, plans, quota & seat enforcement, platform super‑admin

**Paste to the agent:**

> Build the entitlement layer: a data‑driven plan catalog, per‑org entitlements, exact‑vs‑approximate quota enforcement, and a platform super‑admin console that operates ABOVE all tenants.

### Objective
Every plan limit is data, resolved per request, enforced before side effects, and invalidated immediately on plan change. Exact caps (seats, WhatsApp numbers) use Firestore transactions; high‑frequency metering (AI/messages) uses Redis. A separate super‑admin can manage tenants without being a tenant member.

### Context / inputs
- cveeez has **zero** billing/plan/quota machinery — this is net‑new. The only reusable primitive is the `allowedBrands[]` scoping shape (generalize the "resolve capability from a record" pattern).
- Research: model entitlements as data; resolve → cache (short TTL) → **reserve → gate → execute**; invalidate cache on webhook, not TTL alone; fail **closed** on hard caps.
- **The concrete feature→plan matrix is owned by FILE 2.** This stage builds the entitlement *schema and enforcement mechanism*; the plan documents seed their values from FILE 2.

### Deliverables
- **Plan catalog** `plans/{planId}` (platform‑global): the *shape* is limits as `number | null` (null = unlimited) and features as booleans. The **entitlement schema** (representative dimensions the mechanism must support — actual values defined in FILE 2):

| Dimension (schema) | Type | Enforced at |
|---|---|---|
| `maxWhatsappNumbers` | number | Stage 3 connect flow |
| `maxSeats` | number | member invite (Stage 7) |
| `officialChannel` / `gatewayChannel` | boolean | channel connect |
| `aiAutoReply` | boolean | AI engine (Stage 4) |
| `crm` / `accounting` / `followUp` / `teamManagement` | boolean | module unlock |
| `monthlyAiRepliesIncluded` | number | AI metering |
| `whiteLabel` | boolean | branding depth (Stage 8) |

- `organizations/{orgId}/entitlements` doc — the resolved, authoritative snapshot of the org's plan limits + feature flags, updated by billing webhooks (Stage 8).
- **Entitlement resolver** (`packages/lib/entitlements.ts`): loads entitlements with a ~60s request/edge cache; a single `assertEntitled(orgId, feature)` and `assertWithinLimit(orgId, dimension)` API used at every gated call site. **No scattered `if (plan === 'pro')`.**
- **Exact caps via Firestore transactions:** `reserveSeat(orgId)` and `reserveWhatsappNumber(orgId)` do a transactional read‑modify‑write on `organizations/{orgId}/counters/{seats|numbers}` against the plan limit — the counter IS the source of truth, so there is no drift and no reconciliation window; releases decrement transactionally. These **fail CLOSED** if the transaction cannot complete.
- **Approximate metering via Redis:** `reserveAiReply(orgId)` (and future message metering) uses Upstash atomic `INCR`/Lua reserve **before** the billable action; the period total is reconciled against the Firestore `usage/{period}` source of truth nightly. Acceptable because AI metering is high‑frequency and a small over/under window is tolerable (unlike seats).
- **Platform super‑admin** area (`/platform`, separate route tree): `platformAdmins/{uid}` collection + `super_admin` claim; list/search all orgs, view plan/usage/health, suspend/reactivate an org, impersonate‑read for support (audited), manually change an org's plan. Cross‑tenant reads use **`collectionGroup` queries executed via the Admin SDK server‑side** (which bypasses rules) — never a client‑side cross‑org query. Super‑admin identity is **disjoint** from org membership.
- Feature‑flag + entitlement gating helpers for both server (route guards) and client (hide/disable UI).

### Data model additions

| Collection / path | Purpose |
|---|---|
| `plans/{planId}` | Data‑driven plan catalog (schema per above; values per FILE 2). |
| `organizations/{orgId}/entitlements` | Resolved per‑org entitlement snapshot. |
| `organizations/{orgId}/counters/{seats\|numbers}` | Transactional exact‑cap counters. |
| `organizations/{orgId}/usage/{period}` | Metered usage counters (AI replies, messages) for the period. |
| `platformAdmins/{uid}` | Platform operators (not tenant members). |
| `platformAuditLog/{id}` | Cross‑tenant super‑admin actions. |

### Security / tenant‑isolation requirements
- `plans/*` are readable by any authenticated user (for pricing UI) but writable only by `super_admin`.
- `entitlements`/`usage`/`counters` are readable by the org's members, writable only server‑side (Admin SDK / webhooks / transactions) — `allow write: if false` in rules.
- Super‑admin routes require the `super_admin` claim AND log every cross‑tenant action to `platformAuditLog`. Impersonation is read‑only and time‑boxed. Super‑admin `collectionGroup` reads run server‑side only.
- Entitlement checks are an **independent axis from RBAC**: a user may have the role to do X but the plan may not entitle X (and vice‑versa). Both must pass.

### Guardrails — do NOT
- Do NOT hardcode plan limits in code — they are data in `plans/{planId}`, seeded from FILE 2.
- Do NOT put exact caps (seats, numbers) in Redis with nightly reconciliation — use a Firestore transaction so the cap is exact and fails closed.
- Do NOT check a limit AFTER the side effect; reserve first.
- Do NOT fail OPEN if the counter/entitlement source is unreachable on a hard cap — fail CLOSED.
- Do NOT let a super‑admin silently write tenant business data; support actions are read/impersonate + audited plan changes only.
- Do NOT rely on cache TTL alone to reflect a downgrade — webhooks must invalidate immediately (wired in Stage 8).

### Acceptance criteria
- With `maxSeats: 3`, inviting a 4th active member is rejected with a clear "seat limit reached / upgrade" error; downgrading below current usage is handled per the policy defined in FILE 4 (block new / keep existing / flagged).
- **Concurrent seat reservations cannot exceed the cap** (race test with parallel invites hitting the Firestore transaction — no over‑allocation).
- Toggling a plan feature flag hides the module in the UI **and** rejects its API within one webhook/refresh cycle.
- A super‑admin can suspend an org; all its members hit the lockout screen; every super‑admin action appears in `platformAuditLog`; a super‑admin cross‑tenant `collectionGroup` read works server‑side and is impossible from a client token.
- Entitlement resolver is called at every gated call site (lint rule or code‑review checklist enforces it).

---

## Stage 3 — Per‑tenant WhatsApp connectivity (Official Cloud API + WAHA gateway)

**Paste to the agent:**

> Let each tenant connect their own WhatsApp number(s) — official Cloud API via Meta Embedded Signup, and (plan‑permitting) the WAHA unofficial gateway — with credentials encrypted per tenant and inbound webhooks routed to the correct org by phone_number_id/session.

### Objective
Replace cveeez's single global WhatsApp number (env‑var creds) with per‑tenant, self‑serve number onboarding; store all tenant credentials KMS‑encrypted; route every inbound event to the right org. Per §9, the platform is a **Tech Provider**: the tenant owns the WABA and Meta bills the tenant directly — the SaaS bears no message cost.

### Context / inputs
- **Port from cveeez:** the webhook ingestion shape (HMAC verify → dedup by `wamid` → fast‑path save → async processing) from `src/app/api/whatsapp/webhook/route.ts` + `handlers/fast-path.ts`; the Cloud API send client from `src/lib/whatsapp-api.ts`; and the **entire WAHA subsystem** (`src/lib/gateway/*`, `src/app/api/waha/sessions/route.ts`, `gateway_sessions`) — cveeez's WAHA "one connected number = one brand, QR/pairing self‑serve" is the closest existing thing to per‑tenant onboarding; generalize brand→org.
- Research: default to **Meta Tech Provider + Embedded Signup** (tenant brings own WABA/number, Meta bills tenant directly). WAHA is **reply‑first, opt‑in, human‑supervised**, gated behind `plan.gatewayChannel`, with explicit at‑your‑own‑risk disclaimers — never the headline channel.

### Deliverables
- **Embedded Signup flow** (`officialChannel` plan): Meta‑hosted OAuth popup; on completion, capture the tenant's WABA id + phone_number_id + a system‑user access token; store KMS‑encrypted; register the platform webhook and subscribe the WABA.
- **WAHA connect flow** (`gatewayChannel` plan): create a per‑org WAHA session, show QR/pairing, persist session metadata; per‑session webhook with per‑org HMAC.
- **Per‑tenant credential vault** (`packages/lib/secrets.ts`): envelope encryption via Cloud KMS (per‑org KEK, per‑secret DEK, `orgId` in encryption context); `getWhatsappCreds(orgId, channelId)` decrypts server‑side only.
- **Channel registry as data** (generalize cveeez's static `src/lib/channel-config.ts`): `organizations/{orgId}/channels/{channelId}` describing each connected number (transport `official|gateway`, phone_number_id/session, display name, brand, AI on/off).
- **Webhook router:** a single platform webhook endpoint that reads `metadata.phone_number_id` (official) or session id (gateway) from the payload, looks up the owning org + channel via the reverse index, verifies **that org's** HMAC secret, **acks fast, and enqueues** downstream processing to the durable queue. **Number → org resolution is the crux.**
- Send path resolves creds per (org, channel) at request time; enforces `maxWhatsappNumbers` via the Stage‑2 transactional reservation on connect.
- **Inbound media to Storage:** WhatsApp media downloaded from Meta is stored under `organizations/{orgId}/whatsapp-media/...` (Storage), never a shared bucket path; the message doc references the org‑scoped object.
- Number‑management dashboard page (per‑tenant): connect/disconnect, QR, health/quality status.

### Data model additions

| Collection / path | Purpose |
|---|---|
| `organizations/{orgId}/channels/{channelId}` | A connected number (official or gateway), metadata + brand + AI flag. |
| `organizations/{orgId}/secrets/{secretId}` | KMS‑encrypted credentials (ciphertext + wrapped DEK only). |
| `channelIndex/{phone_number_id}` → `{ orgId, channelId }` | Platform‑global reverse index for webhook routing (no secrets). |
| `organizations/{orgId}/gatewaySessions/{sessionId}` | WAHA session state (ported from `gateway_sessions`). |
| Storage: `organizations/{orgId}/whatsapp-media/{...}` | Inbound/outbound media objects, org‑anchored. |

### Security / tenant‑isolation requirements
- Credentials are **never** stored plaintext and never sent to the client. `secrets/*` is `allow read, write: if false` (server‑only).
- Each org's webhook HMAC secret is per‑org; the router verifies the signature with the **owning org's** secret after reverse‑lookup, before trusting the payload.
- The reverse index (`channelIndex`) holds only routing pointers (no secrets) and is written server‑side only.
- **Storage isolation:** media objects live under the org path; `storage.rules` gate on the token `activeOrgId`; signed URLs (for the dashboard media viewer) are minted server‑side per object and scoped to one org.
- Ownership of the WABA/number remains the tenant's; store that the tenant can revoke access from Meta at any time and handle it gracefully.

### Guardrails — do NOT
- Do NOT read WhatsApp creds from `process.env` for message sending — resolve per (org, channel).
- Do NOT market/sell the WAHA gateway as the primary channel; gate it behind `plan.gatewayChannel`, default it to reply‑only, and surface the ToS/ban‑risk disclaimer on connect.
- Do NOT do heavy synchronous work (media download, multi‑doc writes) before returning 200 to Meta — ack fast, enqueue to the durable queue (webhook timeouts cause redelivery storms).
- Do NOT reuse one HMAC secret across tenants.
- Do NOT store media in a shared/global bucket path — always `organizations/{orgId}/...`.
- Do NOT let a tenant exceed `maxWhatsappNumbers` (reserve on connect, release on disconnect).
- Do NOT introduce any WhatsApp message‑cost pass‑through — Meta bills the tenant (per §9).

### Acceptance criteria
- Two different test orgs connect two different numbers; an inbound message to each is routed to the correct org and to no other (integration test hitting the router with two payloads).
- Credentials round‑trip through KMS: encrypt on connect, decrypt on send; ciphertext in Firestore is unreadable without the org's KEK/context; a cross‑org decrypt attempt fails.
- Inbound media lands under the correct org's Storage path; an org‑A member cannot read org‑B's media object or list org‑B's media folder (Storage rules test).
- Connecting a number when at the plan limit is rejected; disconnecting frees a slot.
- Webhook responds `200` in < 500 ms under load; media/persistence/AI happen asynchronously via the queue.
- Gateway connect is unavailable on a plan without `gatewayChannel` and shows the risk disclaimer when available.

---

## Stage 4 — Unified inbox + AI reply engine (ported, tenant‑scoped)

**Paste to the agent:**

> Build the multi‑channel unified inbox and port cveeez's AI sales‑and‑support reply engine — its guard stack, rotation/fallback, and follow‑up — as a per‑tenant, per‑brand configurable service.

### Objective
A single inbox that merges a tenant's channels (official WhatsApp + gateway + optional Messenger later), with an AI auto‑reply/co‑pilot whose persona, pricing, knowledge, and settings are per‑tenant config — not hardcoded.

### Context / inputs
- **Port from cveeez (this is the crown‑jewel reuse):**
  - Inbox shell + client‑side merge/sort of channel listeners: `src/app/dashboard/whatsapp/page.tsx` (but make listeners **org‑anchored and paginated**, not 4× unbounded global listeners).
  - Conversation/message model + ops: `src/lib/types/whatsapp.ts`, `src/lib/whatsapp/conversations.ts` (assign, markRead, aiPause, tags, notes).
  - AI pipeline: `src/app/api/whatsapp/webhook/handlers/ai-handler.ts` (assignment, escalation, debounce, context build, send gating) and `src/ai/flows/whatsapp-ai.ts` (`generateAutoReply`, `runFallbackChain`).
  - **The guard stack** — the single most valuable reusable asset — largely tenant‑neutral: opt‑out (`src/lib/whatsapp/opt-out.ts`), toxicity filter, PII protection, hallucination guard, ai‑skip rules, FAQ cache, debounce, repeat‑loop/human‑handoff guards.
  - Resilience: `src/ai/gemini-rotation.ts`, `src/ai/genkit.ts`, `src/lib/gemini-keys.ts`, `src/lib/ai-fallback.ts` — **but replace the global key pool + module‑global circuit breakers with per‑tenant key resolution + per‑tenant circuit state + usage metering.**
  - Follow‑up: `src/lib/smart-follow-up-engine.ts`, `src/lib/follow-up-ai.ts` (in‑window, stage‑aware, quiet‑hours gated). **Consolidate cveeez's two overlapping follow‑up systems into one**, driven by the Stage‑0 per‑tenant cron.
- **Claude note (corrected):** the dedicated Claude *closing flow* (`src/ai/flows/claude-closing.ts`) was removed and must **not** be ported as a tiered closing model. However, **Claude remains a live last‑resort fallback provider** in the chain (`whatsapp-ai.ts` describes the full `Zen → Groq → Claude` chain and a paid Claude call). Port the fallback chain **including** the Claude last‑resort tier, with per‑tenant keys and metering; do not resurrect a separate Claude closing stage.

### Deliverables
- Org‑scoped unified inbox: channel/assignee/brand filters, live updates, **pagination (no unbounded listeners)**, mobile‑friendly.
- Per‑(org, brand) AI config document: persona/tone, pricing block, payment methods, custom "AI memory" instructions, auto‑send toggle, confidence threshold, schedule/quiet‑hours, distribution mode — generalize cveeez's global `whatsapp_settings/*` singletons to `organizations/{orgId}/settings/*`.
- Ported guard stack, tenant‑scoped, with the pricing/brand phrases inside the hallucination guard sourced from the org's AI config.
- AI send pipeline: assignment → guards → debounce → context (history, starred replies, RAG examples, objection playbook, field knowledge) → generate → auto‑send gate → pre‑send re‑validation → send; per‑message `wamid` dedup preserved; downstream work driven off the Stage‑3 queue, not `after()` alone.
- **Per‑tenant AI metering:** every generation increments `usage`; enforce `monthlyAiRepliesIncluded` and the overage policy (block/throttle/bill per FILE 1/4) via the Stage‑2 Redis reserve.
- **Escalation notifications:** on escalation/human‑handoff, emit via the Stage‑1 `emitNotification` helper to the org's assigned moderators.
- One consolidated in‑window follow‑up engine (cron‑driven, quiet‑hours + service‑window gated), tenant‑scoped.
- Inbound media referenced from Stage‑3 org‑scoped Storage; the composer's outbound media also writes to the org Storage path.

### Data model additions

| Collection / path | Purpose |
|---|---|
| `organizations/{orgId}/conversations/{convId}` | Unified thread (channel‑tagged), assignment, tags, funnel/lead fields, service‑window timestamps, denormalized `orgId`. |
| `organizations/{orgId}/conversations/{convId}/messages/{msgId}` | Messages (id = `wamid` for dedup), denormalized `orgId` for `collectionGroup` search. |
| `organizations/{orgId}/aiSuggestions/{id}` | Co‑pilot drafts. |
| `organizations/{orgId}/settings/{ai\|distribution\|followUp\|templates}` | Per‑tenant runtime config (ported from `whatsapp_settings/*`). |
| `organizations/{orgId}/knowledge/{starredReplies\|examples\|objections}` | Per‑tenant AI knowledge base. |

### Security / tenant‑isolation requirements
- Conversations/messages readable by org members honoring `allowedBrands[]` — enforce brand scope in **rules**, not just UI (cveeez deferred this and it leaked at the DB layer; do NOT repeat).
- Any cross‑conversation message search uses a `collectionGroup` query gated on the denormalized `orgId` (per Stage 1 rule).
- AI config, knowledge, and suggestions are per‑org; no shared brand voice can bleed across tenants.
- Per‑tenant AI keys resolved via the Stage‑3 vault; **circuit‑breaker state keyed by org** so one tenant's quota exhaustion cannot trip another's.
- All inbox listeners carry the org path filter (LIST‑vs‑per‑doc rule).

### Guardrails — do NOT
- Do NOT port the global Gemini key pool or module‑global circuit breakers — those cause cross‑tenant shared‑fate; make them per‑tenant.
- Do NOT auto‑send from low‑quality fallback providers unless explicitly enabled (preserve cveeez's suggestion‑only gating for non‑Gemini providers).
- Do NOT hardcode any pricing, wallet number, company name, persona, or Cairo timezone — all from the org's AI config/locale.
- Do NOT implement marketing **campaigns/broadcast** here (out of scope; see FILE 4). Follow‑up is 1:1, in‑window, service/quiet‑hours gated — not bulk outbound.
- Do NOT create unbounded global `onSnapshot` listeners; paginate and scope by org.

### Acceptance criteria
- Two orgs with different personas/pricing produce different AI replies for the same inbound text; neither can see the other's conversations, settings, knowledge, or media (rules test + Storage rules test + integration test).
- The full guard stack triggers correctly (opt‑out → confirmation + no AI; toxicity/PII → human handoff/escalation + notification; repeat‑loop → handoff) tenant‑scoped.
- AI usage increments per org; hitting `monthlyAiRepliesIncluded` applies the configured overage policy.
- Exhausting one org's Gemini keys does not degrade another org's AI (per‑tenant circuit breaker verified); the fallback chain reaches the Claude last‑resort tier only on genuine exhaustion.
- Duplicate `wamid` never double‑sends; pre‑send re‑validation still fires after debounce.

---

## Stage 5 — CRM (clients, leads, funnel, dossier)

**Paste to the agent:**

> Port the CRM: buyer/client records, the lead pipeline, lead scoring, funnel tracking, and the customer‑360 dossier — all tenant‑scoped and configurable, with the two known cveeez CRM bugs fixed.

### Objective
Each org has its own client book, sales pipeline, and analytics, with conversation↔client linking and configurable stages/tiers.

### Context / inputs
- **Port from cveeez:** client CRUD + tier ladder (`src/lib/clients-service.ts`, `src/lib/types/task.ts` `calculateClientTier`); lead pipeline (`src/lib/whatsapp/pipeline.ts`, `/api/whatsapp/lead-status`, `Lead`/`LeadStage`); lead scoring (`src/lib/lead-scoring.ts`); funnel tracking (`src/lib/funnel-tracker.ts`); customer‑360 (`src/lib/client-dossier.ts`); phone‑normalization/reconciliation helpers.
- **Fix cveeez CRM bugs on port:** (a) the lead‑stage label mismatch — pipeline stages are `new/in_conversation/thinking/sold/lost` but `client-info-panel.tsx` rendered a different set; use ONE canonical, configurable stage list. (b) `notes`/`client-info` channel→collection maps only covered `cveeez`/`promptmaster`, silently misfiling other channels — route by the Stage‑3 data‑driven channel registry instead.

### Deliverables
- `organizations/{orgId}/clients/{clientId}` (phone/identifier‑keyed) with denormalized stats; configurable **tier thresholds** per org.
- `organizations/{orgId}/leads/{leadId}` with a **per‑org configurable stage list** (default provided) + assignment + follow‑up count + linked conversation.
- Lead scoring with the keyword/signal dictionary **externalized to per‑org config** (cveeez hardcoded Egyptian‑Arabic keywords).
- Funnel tracker (idempotent conversion events) + funnel stats, tenant‑scoped.
- Customer‑360 dossier aggregation (client + tasks + attachments + completeness), org‑scoped; attachments resolved from org‑anchored Storage paths.
- Conversation↔client linking that works across all of the org's channels (no hardcoded channel map).

### Data model additions

| Collection / path | Purpose |
|---|---|
| `organizations/{orgId}/clients/{clientId}` | Buyer record, stats, tier, tags. |
| `organizations/{orgId}/leads/{leadId}` | Pipeline lead (configurable stage). |
| `organizations/{orgId}/conversionEvents/{id}` | Idempotent funnel events. |
| `organizations/{orgId}/crmConfig` | Per‑org tiers, stages, scoring dictionary. |

### Security / tenant‑isolation requirements
- All CRM reads/writes org‑anchored; no `allow read: if isAuthenticated()` broad reads (cveeez leaked `clients`/`tasks`/`activities` to any authenticated user — do NOT repeat).
- Every CRM list query carries the org filter; composite indexes lead with the org path.

### Guardrails — do NOT
- Do NOT hardcode tier thresholds, stage names, currency, or the Egyptian phone format — make them per‑org locale/config.
- Do NOT ship the label mismatch or the incomplete channel maps from cveeez.
- Do NOT load "all clients + all tasks + all users into memory" (cveeez's `getClientsWithTasks` N+1 full scan) — paginate/aggregate server‑side.
- Do NOT build campaign/segmented‑broadcast targeting here (out of scope; see FILE 4).

### Acceptance criteria
- Two orgs' client books and pipelines are fully isolated (rules + integration tests).
- Lead stages and tier thresholds are driven by `crmConfig`; changing them re‑labels the UI consistently everywhere (no mismatched badges).
- A conversation on any connected channel links to the correct client; PSID/identifier‑only threads degrade gracefully.
- Funnel events are idempotent (re‑ingesting the same stage does not double‑count).
- CRM list pages paginate; no full‑collection in‑memory scans.

---

## Stage 6 — Accounting, payments, payroll (ported, tenant‑scoped, multi‑currency‑ready)

**Paste to the agent:**

> Port the accounting subsystem — the payment ingestion fan‑in + auto‑matcher, the delivery‑payment gate, invoicing, and the payroll/profit‑split engine — as per‑tenant, configurable finance. Per §9 this is the tenant's OWN customer‑billing/ERP, strictly separate from the platform's SaaS subscription billing (Stage 8).

### Objective
Each org records its customers' payments, matches them to tasks/orders, gates delivery on payment, issues invoices with collision‑free numbers, and runs its own payroll — with tax rate, currency, split formula, wallet/gateway credentials, and delivery threshold all per‑org config.

### Context / inputs
- **Port from cveeez:** the "anchor + evidence + gate" auto‑matcher (`src/lib/server/payment-matcher.ts`); multi‑source ingestion fan‑in (SMS `src/app/api/sms-payments/route.ts`, Kashier webhook `src/app/api/kashier/webhook/route.ts`, WhatsApp screenshot analyzer `src/lib/payment-analyzer.ts`) all normalizing into one payments collection; the **delivery gate** (`src/app/api/tasks/deliver/route.ts`, paid‑ratio enforced server‑side + admin override + audit); invoicing (`src/lib/invoice-service.ts`); and the **single‑source payroll formula module** (`src/lib/payroll.ts`, versioned model) + `/api/my-earnings` self‑service.
- **Fix cveeez finance issues on port:** unify the two divergent ledgers (task financial fields vs `invoices`) or explicitly reconcile them; make revenue recognition explicit (payment‑date vs task‑create‑date); apply a **consistent hard‑signal gate** to the WhatsApp screenshot auto‑apply (cveeez's ±5% no‑hard‑signal path was weaker than the SMS matcher); and **fix invoice numbering** (see below).
- **Invoice numbering (confirmed bug):** cveeez `generateInvoiceNumber` queries the current max then increments — racy even within one company, and globally sequenced. The rebuild must use a **per‑org atomic counter** via a Firestore transaction (`organizations/{orgId}/counters/invoice`), so two concurrent invoices in the same org can never collide, and numbers never leak/collide across orgs.

### Deliverables
- `organizations/{orgId}/payments/{paymentId}` — unified payment records from all sources, with idempotency keys (reference / message id / deterministic webhook id).
- Per‑org auto‑matcher with **configurable** scoring weights, tolerance, and `confirmMinScore`; auto‑confirm only on a hard signal + single hard candidate; else "claimed" for human approval. Matcher query is **org‑scoped and indexed** (never a global open‑task scan).
- Delivery gate: server‑authoritative paid‑ratio check with **per‑org threshold** (`deliveryMinPaidRatio`, default 0.5), free (total=0) allowance, admin override with append‑only audit.
- **Transactional per‑org invoice numbering** (`INV-{year}-NNN` from `counters/invoice`), plus per‑org currency, locale, and tax rate.
- Payroll engine: reuse the single‑source `packages/lib/payroll.ts` with **per‑org configurable** split percentages, VAT rate, model‑version cutoffs, rating bonus rules — no hardcoded 30/20/50, 18% VAT, Cairo tz, or named employees.
- Self‑service "your earnings" endpoint/page recomputing the caller's own pay with the org's formula (derived from the token, returns only the caller's numbers).
- Reports/receivables/daily‑profit views reading the org's authoritative sources (paid tasks/payments), with revenue = collected − ad×(1+orgVAT) − costs (formula generalized per org config).
- **Payment screenshots to Storage:** uploaded screenshots stored under `organizations/{orgId}/payment-proofs/...`; the SSRF‑guarded analyzer reads only from that org's object.
- Per‑org payment‑gateway credentials (Kashier/SMS key) stored in the Stage‑3 KMS vault.

### Data model additions

| Collection / path | Purpose |
|---|---|
| `organizations/{orgId}/payments/{id}` | Unified payment ingestion + match status. |
| `organizations/{orgId}/tasks/{id}` | Orders/work items with financial ledger fields + delivery gate, denormalized `orgId`. |
| `organizations/{orgId}/invoices/{id}` | Per‑org invoicing. |
| `organizations/{orgId}/counters/invoice` | Transactional invoice sequence (atomic). |
| `organizations/{orgId}/salaries/{YYYY-MM}` | Per‑org monthly payroll snapshot (consider per‑employee sub‑docs at scale). |
| `organizations/{orgId}/payrollEntries/{id}` | Advances/penalties/bonuses. |
| `organizations/{orgId}/financeConfig` | Currency, tax, split %, delivery ratio, matcher weights, timezone. |
| Storage: `organizations/{orgId}/payment-proofs/{...}` | Payment screenshots, org‑anchored. |

### Security / tenant‑isolation requirements
- Financial fields, delivery fields, payments, salaries, invoice counters are **Admin‑SDK/server‑only** writes (`allow write: if false` in rules) — enforce the delivery gate and payment application server‑side, never client‑side.
- Payroll/salary docs contain PII — readable only by org owner/admin; the self‑service endpoint returns only the caller's own numbers, derived from the token.
- Payment‑proof Storage objects are org‑anchored; the analyzer's URL fetch is SSRF‑guarded (A01:2025) and restricted to the org's own object.
- Per‑org payment‑gateway credentials via KMS, never env.

### Guardrails — do NOT
- Do NOT hardcode VAT (0.18), currency (EGP), the 30/20/50 split, the ×1.18 multiplier, Cairo timezone, wallet numbers, or any employee name — all per‑org config/locale.
- Do NOT use a global or query‑max invoice sequence — use a per‑org atomic transactional counter.
- Do NOT auto‑apply a WhatsApp‑screenshot payment without a hard‑signal gate consistent with the SMS matcher.
- Do NOT let the SaaS subscription billing (Stage 8) and the tenant's own customer‑payment module share code paths or collections (§9).
- Do NOT scan all open tasks globally per payment — scope the matcher query to the org (indexed).

### Acceptance criteria
- A payment ingested via SMS/Kashier/screenshot matches to the correct task within the org and never to another org's task; idempotent re‑ingestion does not double‑apply.
- **N concurrent invoice creations in one org yield N distinct sequential numbers** (race test on the transactional counter); numbers never collide across orgs.
- Delivery is blocked below the org's paid‑ratio and allowed after payment or admin override (audited); the client task page handles the `402 PAYMENT_REQUIRED`.
- Two orgs with different VAT/currency/split produce correct, independent payroll and invoice numbers.
- `your-earnings` returns only the caller's figures and equals the admin‑saved computation.
- All financial writes are rejected from the client SDK (rules test); payment‑proof Storage objects are cross‑tenant isolated (Storage rules test).

---

## Stage 7 — Team management, employee credentials, per‑brand access, presence/attendance, notifications delivery

**Paste to the agent:**

> Port team operations: seat‑bounded employee provisioning with per‑employee credentials, per‑brand access scoping, moderator presence, attendance reconstruction, shifts, task assignment, performance analytics, and the full notification delivery subsystem — tenant‑scoped and seat‑enforced.

### Objective
An org admin creates employee/moderator seats (each with its own username/password), scopes them to brands, schedules shifts, assigns work, sees live presence + attendance + performance, and staff receive per‑tenant in‑app + push notifications — all within the plan's seat limit.

### Context / inputs
- **Port from cveeez:** Admin‑SDK user provisioning without disturbing the admin's session (`src/app/api/admin/create-user/route.ts` — but **verify the token**, fixing the auth‑bypass bug); per‑brand access (`src/lib/whatsapp/brand-access.ts`, `allowedBrands[]`); presence heartbeat (`/api/moderator/heartbeat`, `moderator-presence-utils.ts`); attendance reconstruction (`attendance-daily.ts`, `attendance-compute.ts`, `attendance-snapshot.ts`); shifts (`shift-service.ts`, `shift-types.ts`); coverage/late alerts (`moderator-alerts.ts`); smart task assignment (`task-assignment.ts`); performance aggregation with nightly rollups (`src/lib/server/moderator-stats.ts`, `/api/cron/moderator-daily-rollup`).
- **Port the notifications subsystem:** `notifications.ts`, `notification-prefs.ts`, `fcm-service.ts`, `push-fcm.ts`, `native/push.ts` — driving in‑app bell + FCM/web‑push for assignment, escalation, task, and attendance alerts. Multi‑tenant it: per‑tenant sender/VAPID identity, per‑user prefs.
- **Optional / plan‑gated:** the Moderator Academy training/certification subsystem (`src/lib/academy/*`) is a strong reusable asset but domain‑specific; port it only if a plan includes "training," and make all content (question bank, hard‑fail rules, personas) per‑org config. Note its certification thresholds are PROVISIONAL — surface that.

### Deliverables
- Seat‑bounded member provisioning: create employee → **reserve seat via the Stage‑2 Firestore transaction** → Admin‑SDK create Auth user + `members/{uid}` doc + claim‑map update; deactivate → release seat + disable Auth + revoke tokens.
- Per‑employee credentials (org admin sets initial password; force reset on first login; no shared defaults).
- Per‑brand access scoping enforced in **rules + API + UI** (fix cveeez's rules‑layer gap).
- Presence heartbeat + live wallboard (server‑aggregated, cached), attendance reconstruction with durable snapshots + manager overrides, shift editor, coverage/late alerts.
- Smart task assignment engine (skill/load/quality/speed/priority) with **configurable** skill tags and rules (generalize cveeez's ATS/CV specifics).
- Moderator performance analytics with a **nightly rollup cron running through the Stage‑0 per‑tenant fan‑out** (per‑org failure isolation); **fix cveeez's Cairo‑vs‑UTC attendance timezone inconsistency** by using the org timezone consistently everywhere.
- **Notification delivery subsystem:** expand the Stage‑1 `organizations/{orgId}/notifications` bell into full FCM/web‑push delivery — per‑tenant sender/VAPID config resolved via the Stage‑3 KMS vault, per‑user `notificationPrefs`, device‑token registration. Emitters from Stages 4 (escalation) and 6 (payment) plug into it.

### Data model additions

| Collection / path | Purpose |
|---|---|
| `organizations/{orgId}/members/{uid}` | (extended) shift schedule, skills, `allowedBrands[]`, trainee flags. |
| `organizations/{orgId}/presence/{uid}` | Heartbeat/presence. |
| `organizations/{orgId}/attendanceDaily/{YYYY-MM-DD}` | Attendance snapshots + overrides. |
| `organizations/{orgId}/shiftConfig` | Per‑org shift windows + timezone. |
| `organizations/{orgId}/moderatorDailyStats/{day}` | Nightly performance rollup. |
| `organizations/{orgId}/activities/{id}` | Staff engagement event feed (attendance source). |
| `organizations/{orgId}/notificationPrefs/{uid}` | Per‑user notification preferences. |
| `organizations/{orgId}/deviceTokens/{tokenId}` | FCM/web‑push tokens (KMS‑backed VAPID). |

### Security / tenant‑isolation requirements
- Provisioning verifies the caller's token + org‑admin role (never a body‑supplied uid). New members get the correct claim‑map entry.
- Brand scoping enforced at the rules layer so a scoped agent cannot read out‑of‑brand conversations at the DB level.
- Presence/attendance/performance all org‑anchored; crons operate per org (no global cron that mixes tenants) via the Stage‑0 fan‑out.
- **Notifications never leak across orgs:** device tokens and sends are org‑scoped; a notification is delivered only to members of the target org; VAPID/sender keys are per‑tenant via KMS.
- **Ensure the cveeez missing `activities` rule** (which silently blocked all activity logging) is present and org‑scoped.

### Guardrails — do NOT
- Do NOT provision a member beyond `maxSeats`; reserve via the Firestore transaction first, fail closed.
- Do NOT trust any identity field from the request body.
- Do NOT hardcode Cairo timezone or CV/ATS assignment rules — per‑org config.
- Do NOT enforce brand scope in the UI only — enforce it in rules + API.
- Do NOT run a single global cron that iterates all tenants without per‑org isolation of failures.
- Do NOT deliver a notification to any user outside the target org, or reuse one org's VAPID/sender identity for another.

### Acceptance criteria
- Creating employees up to the seat limit works; the next is blocked (transactional cap); deactivation frees a seat.
- A brand‑scoped agent cannot read another brand's conversations even via a direct query (rules test).
- Presence/attendance/performance for two orgs are fully isolated; attendance day boundaries use each org's timezone consistently (no Cairo/UTC drift).
- Task auto‑assignment respects configurable skills/caps; the recommendation is deterministic and explainable.
- Nightly rollup produces per‑org stats via the fan‑out; one org failing does not abort the others; long‑range analytics rebuild from rollups, not full message scans.
- A notification for org A reaches only org‑A members and never org‑B (isolation test); prefs suppress opted‑out channels.

---

## Stage 8 — Tenant onboarding, subscription billing UI, white‑labeling, isolated‑DB provisioning

**Paste to the agent:**

> Build self‑serve tenant signup, the idempotent provisioning orchestrator, the subscription/billing UI wired to the payment providers, white‑label branding, and the enterprise isolated‑database provisioning branch — bounded by plan entitlements.

### Objective
A customer signs up, an org is provisioned end‑to‑end idempotently, they pick a plan and pay (trial → active per the states/policy in FILE 1/4), and they brand their workspace within their plan's white‑label depth. Enterprise‑tier tenants are provisioned into an isolated Firestore database/project.

### Context / inputs
- Net‑new (cveeez has none). Research: one server‑side **idempotent onboarding orchestrator** (generate orgId → org + owner membership + claims → seed plan/config/defaults → create billing customer/subscription → provision KMS KEK → optional subdomain → welcome email), each step tracked and retry‑safe.
- Billing provider(s), trial length, pricing structure, and dunning policy are **defined in FILE 1/FILE 4** — implement to those specs behind the `billing` port; do not re‑decide them here. Constraint reminder (from FILE 4): an Egyptian entity cannot use direct Stripe; use the MoR + local rails selected there. Per §9, the platform bills subscription + AI only (no message pass‑through).

### Deliverables
- Self‑serve signup → creates a **new org + owner** (not a floating client), starts the trial state defined in FILE 1/4.
- **Provisioning orchestrator** (`packages/lib/provisioning.ts`) with tracked, idempotent, resumable steps and visible progress; half‑completed provisioning never leaves orphaned tenants. Steps: orgId → org doc + owner member + claim map → seed defaults (locale/timezone/config, default plan) → create billing customer/subscription → provision per‑org KMS KEK → optional subdomain (`slugIndex`) → welcome email. Each step recorded in `provisioning/{stepId}` and safe to retry.
- **Enterprise isolated‑DB branch:** if the selected plan is flagged `isolatedDatabase`, the orchestrator provisions a **dedicated Firestore database (Multiple Databases) or a dedicated GCP project** for that tenant, deploys its own rules, and routes that org's data access to the isolated connection. Pooled tenants keep using the shared DB. The org record stores which datastore backs it, and the data‑access layer resolves the connection per org.
- Billing integration: checkout, `customer.subscription.*` (or provider‑equivalent) webhooks → update `entitlements` + `usage` + org `status`; **webhook‑driven entitlement cache invalidation** (downgrades take effect immediately). Seat quantity synced to the authoritative member count (the Stage‑2/7 counter).
- Dunning/trial state machine (`trialing → active → past_due → suspended → cancelled`) wired to the Stage‑1/2 suspension + live lockout; grace periods per FILE 4.
- Plan selection/upgrade/downgrade UI honoring current usage (block downgrade below usage or apply the FILE‑4 policy).
- **White‑labeling** (depth gated by `plan.whiteLabel`): per‑org logo, colors, workspace name, favicon, optional custom subdomain (`{slug}.app.com` via Vercel wildcard + middleware), email sender name, and AI disclosure text — all from `organizations/{orgId}/branding`. Branding assets stored under `organizations/{orgId}/branding/...` in Storage.

### Data model additions

| Collection / path | Purpose |
|---|---|
| `organizations/{orgId}/billing` | Provider customer/subscription ids, status, seat quantity. |
| `organizations/{orgId}/branding` | Logo, colors, slug, sender identity, disclosure text. |
| `organizations/{orgId}/provisioning/{stepId}` | Idempotent onboarding step state. |
| `organizations/{orgId}` (fields) | `datastore` = `pooled` \| `{ isolated project/db ref }`. |
| `slugIndex/{slug}` → `{ orgId }` | Subdomain resolution (platform‑global). |
| Storage: `organizations/{orgId}/branding/{...}` | Logo/favicon assets, org‑anchored. |

### Security / tenant‑isolation requirements
- Billing webhooks verify provider signatures; billing docs are server‑only writes. `orgId` derived from the provider customer mapping, never client input. Webhook endpoint is rate‑limited + idempotent.
- Branding assets stored under an org‑prefixed Storage path; `storage.rules` deny cross‑tenant asset access.
- Subdomain → org resolution is server‑side (middleware) and re‑checks membership.
- Isolated‑DB tenants: their data physically resides in the dedicated DB/project; the pooled DB must contain none of it. Rules deploy to the isolated DB independently.

### Guardrails — do NOT
- Do NOT restate or re‑decide the pricing model, trial length, or dunning policy here — implement the states/policy from FILE 1/4.
- Do NOT design billing around direct Stripe from an Egyptian entity — use the providers selected in FILE 4.
- Do NOT introduce any WhatsApp message‑cost pass‑through (§9).
- Do NOT make onboarding steps non‑idempotent; each must be safe to retry.
- Do NOT let branding/white‑label exceed the plan's `whiteLabel` depth.
- Do NOT let a downgrade keep premium access past the webhook (invalidate the entitlement cache on the event).
- Do NOT leave the isolated‑DB path as a stub — either implement it or, if descoped, remove `isolatedDatabase` from the Constitution and plan catalog (no unbuilt capability).

### Acceptance criteria
- A fresh signup provisions a complete, working org (org + owner + claims + defaults + billing customer + KEK + optional subdomain + welcome email); re‑running a failed step completes without duplicates/orphans.
- Trial → paid → past‑due → suspended transitions drive access correctly (suspension locks all members live).
- A plan change reflects in entitlements/UI/API within one webhook cycle; seat quantity matches active members.
- A tenant brands its workspace within its plan depth; a non‑white‑label plan cannot remove platform branding or set a custom domain; branding assets are cross‑tenant isolated (Storage rules test).
- An **enterprise tenant's data physically lives outside the pooled DB** (verified by asserting the pooled DB contains none of its collections), with its own rules deployed.
- Billing webhook signature verification rejects forged events.

---

## Stage 9 — Testing, security, observability, launch hardening

**Paste to the agent:**

> Harden the platform for production: comprehensive tests (especially cross‑tenant isolation across Firestore, Storage, and collectionGroup), OWASP‑2025 security pass, OpenTelemetry observability, load/staging validation, and a go‑live checklist.

### Objective
Prove the system is correct, isolated, secure, observable, and operable under real load before launch.

### Context / inputs
- Research: Testing Trophy; OWASP Top 10 (2025) + ASVS 5.0; OpenTelemetry correlated signals; production‑like staging + load tests to SLOs; progressive delivery (canary/blue‑green); on‑call + runbooks + rollback.
- Tooling is already named in the Constitution: **Vitest**, **`@firebase/rules-unit-testing`** + Firebase Emulator Suite, **Playwright**.

### Deliverables
- **Test suite:** static/type gate; Vitest integration tests across key API flows against emulated Firestore/Storage + real provider sandboxes; a thin Playwright E2E band over top journeys (signup→provision, connect number→inbound→AI reply, payment→delivery gate, invite employee→seat enforcement). **A dedicated cross‑tenant isolation test module** that, as an org‑A member, attempts every read/list/create/update/delete of org B — for **every** collection (Firestore), **every** object path (Storage), **and** a cross‑tenant `collectionGroup` query — and asserts denial/exclusion in all cases.
- **Security pass:** OWASP Top 10 (2025) checklist with fixes (A01 broken access control incl. SSRF on any URL fetch like the payment‑screenshot analyzer; A02 hardened headers/defaults; A03 SBOM + SCA + pinned deps; A10 no fail‑open); SAST/DAST/secret‑scan gating CI; per‑endpoint rate limiting (`429` + `Retry-After`); idempotency keys on all non‑idempotent writes; verify all committed‑secret hygiene (the old repo's leaked secrets are rotated and never imported).
- **Observability:** OpenTelemetry traces/metrics/logs correlated by `trace_id`, every log line carrying `orgId` (no PII/secret bodies); RED/USE dashboards; Sentry error tracking + alerts; per‑tenant AI/message usage dashboards for support.
- **Staging + load:** production‑like staging (env‑only differences); load test to latency/error SLOs at projected peak (webhook fan‑in + queue consumer are the hot paths); auto‑scaling validated; SLOs + error budget + burn‑rate alerts defined.
- **Launch readiness:** go‑live checklist (smoke tests, readiness/liveness probes, monitoring, rehearsed rollback), on‑call rotation, runbooks (WhatsApp number desync, WAHA ban, billing webhook failure, quota exhaustion, KMS outage, queue backlog), incident playbook, and a 20–50 real‑user beta.

### Data model additions
None new; add `organizations/{orgId}/usage/*` dashboards/queries and any indexes surfaced by load testing (each org‑anchored, `orgId`/path leading).

### Security / tenant‑isolation requirements
- The cross‑tenant isolation test suite (Firestore + Storage + `collectionGroup`) is a **merge blocker** — if any org‑A→org‑B access succeeds, the build fails.
- Rate limiting and idempotency verified on all webhooks (WhatsApp router, billing) and all POST/PATCH writes.
- Log/trace bodies never contain secrets or raw PII; `orgId` present for tenant attribution.

### Guardrails — do NOT
- Do NOT chase a blanket coverage % — weight toward integration + isolation tests that resemble real usage.
- Do NOT test third‑party integrations first in production — validate in staging.
- Do NOT launch big‑bang — use canary/blue‑green with a rehearsed rollback and defined SLOs.
- Do NOT ship siloed logs/metrics/traces — correlate by `trace_id`.
- Do NOT treat any secret that ever touched the old cveeez repo as safe — rotate before use.

### Acceptance criteria
- The cross‑tenant isolation suite passes across Firestore, Storage, and `collectionGroup` (all org‑B access as org‑A denied/excluded) and blocks merge on regression.
- OWASP Top‑10 (2025) checklist reviewed with fixes; SAST/DAST/SCA/secret‑scan gate CI; SBOM produced per build; rate limits + idempotency verified.
- Every request carries a propagated `trace_id` visible across its logs and traces; RED/USE dashboards + error alerting live; per‑tenant usage visible to support.
- Load test meets latency/error SLOs at projected peak; auto‑scaling verified; the webhook path stays under Meta's timeout under load and the queue drains without loss.
- Go‑live checklist 100% green (smoke tests + probes + monitoring + rehearsed rollback); on‑call + runbooks + incident playbook in place; a 20–50‑user beta completed with critical bugs resolved.

---

## Appendix A — cveeez module → new‑product port map (build‑time deltas only)

> Stage‑ordered reference of which cveeez modules to extract. The **feature‑evolution rationale (why/how each capability changes for the SaaS) is owned by FILE 2** — this column lists only the concrete build‑time deltas the agent applies during the port.

| New stage | Port from cveeez (extract logic, re‑implement tenant‑scoped) | Build‑time delta |
|---|---|---|
| 1 Auth/tenancy | `api-auth.ts`, `use-user.tsx`, `dashboard/layout.tsx`, `set-user-active/route.ts` | Add `{ activeOrgId, role }` claim + org‑anchored paths; fix `create-user` body‑trust auth bypass; add `collectionGroup` orgId denormalization. |
| 3 WhatsApp | `whatsapp/webhook/route.ts`, `whatsapp-api.ts`, `gateway/*`, `waha/sessions/route.ts`, `channel-config.ts` | Per‑tenant creds via KMS; number→org webhook routing; channel registry as data; media → org Storage; ack‑fast + enqueue. |
| 4 Inbox/AI | `whatsapp/page.tsx`, `ai-handler.ts`, `whatsapp-ai.ts`, guard stack (`opt-out.ts`, toxicity/PII/hallucination guards, FAQ cache, debounce), `gemini-rotation.ts`, `ai-fallback.ts`, `smart-follow-up-engine.ts` | Per‑tenant keys/circuit‑breakers/metering; per‑org persona/pricing/knowledge; consolidate follow‑up; port the fallback chain **including Claude last‑resort**; do NOT resurrect a Claude closing flow. |
| 5 CRM | `clients-service.ts`, `pipeline.ts`, `lead-scoring.ts`, `funnel-tracker.ts`, `client-dossier.ts` | Fix stage‑label mismatch + incomplete channel maps; externalize tiers/stages/keywords; paginate (kill N+1 full scans). |
| 6 Accounting | `server/payment-matcher.ts`, `sms-payments/route.ts`, `kashier/webhook/route.ts`, `payment-analyzer.ts`, `tasks/deliver/route.ts`, `invoice-service.ts`, `payroll.ts`, `my-earnings/route.ts` | Per‑org tax/currency/split/threshold; **transactional per‑org invoice counter**; unify ledgers; hard‑signal gate on screenshot auto‑apply; screenshots → org Storage. |
| 7 Team + notifications | `create-user/route.ts`, `brand-access.ts`, `moderator/heartbeat`, `attendance-*.ts`, `shift-service.ts`, `moderator-alerts.ts`, `task-assignment.ts`, `server/moderator-stats.ts`, `notifications.ts`/`fcm-service.ts`/`push-fcm.ts`/`notification-prefs.ts`, `academy/*` (optional) | Transactional seat enforcement; brand scope in rules; org timezone (fix Cairo/UTC drift); configurable skills; add missing `activities` rule; per‑tenant VAPID/sender via KMS + per‑user prefs. |

## Appendix B — Explicitly excluded from scope

- **Marketing campaigns / bulk broadcast** (cveeez `broadcast-service.ts`, campaigns pages) and cveeez‑internal specifics (hardcoded owner wallet/IBAN, personal names, Airtable single‑base sync, dual Vercel/App‑Hosting ambiguity, committed secrets) are **out of scope** — see **FILE 4** for the decision and rationale. Do not build them; do not port them.

## Appendix C — Standing per‑stage checklist (agent self‑verifies before declaring a stage done)

- [ ] `pnpm typecheck && pnpm lint && pnpm test && pnpm rules-test && pnpm build` all green.
- [ ] Cross‑tenant isolation tests for any new collection **and** any new Storage path **and** any new `collectionGroup` query added and passing.
- [ ] No secret in code/repo; `.env.example` updated with placeholders only.
- [ ] Every new tenant collection/object is org‑anchored; every new query carries the org filter; every `collectionGroup`‑queried doc carries a denormalized `orgId`; every new composite index leads with the org path.
- [ ] Exact caps use Firestore transactions (fail closed); high‑frequency metering uses Redis + nightly reconcile.
- [ ] Async work that must not be lost goes through the durable queue (not `after()` alone); crons run per‑tenant with failure isolation + `CRON_SECRET`.
- [ ] Entitlement + RBAC checks applied independently at every new gated call site.
- [ ] No hardcoded strings/brand/locale/timezone/currency — i18n catalogs + per‑org config only.
- [ ] Conventional‑commit PR, single‑concern, ≤ ~400 LOC, flag‑gated if incomplete, ADR added for any architectural decision.
- [ ] Stage acceptance criteria demonstrably met (with the command/test that proves each).
