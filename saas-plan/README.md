# Radd — SaaS Commercialization Plan (index)

> **What this is.** The complete plan to turn the single‑tenant **cveeez** dashboard into a **white‑label, multi‑tenant WhatsApp sales‑operations SaaS** (working codename **Radd** — رد) sold by subscription to SMBs and agencies in Egypt and the wider Arab world. These documents were produced from a deep read of the actual codebase plus market/engineering research, and they are written to be executed — not just read.

---

## The four documents (read in this order)

| # | File | What it answers | Read it when |
|---|------|-----------------|--------------|
| 1 | [01-OVERVIEW.md](01-OVERVIEW.md) | **The idea, the money, the plan.** Concept, value prop, ICPs, subscription tiers + EGP pricing, unit economics, target architecture (with diagram), 31‑week phased roadmap, GTM, risks, KPIs. | Start here. This is the master document. |
| 2 | [02-FEATURES.md](02-FEATURES.md) | **What we already have and how it becomes multi‑tenant.** 13 feature groups grounded in real files, per‑feature evolution + implementation notes, feature→plan matrix, and the 10 differentiators vs competitors. | To understand scope and our edge. |
| 3 | [03-BUILD-PROMPT.md](03-BUILD-PROMPT.md) | **How to build it.** A copy‑paste, staged prompt (Engineering Constitution + Stage 0→9) for an AI coding agent (Claude Code / Cursor), with per‑stage acceptance criteria and guardrails. | When you're ready to start building. |
| 4 | [04-ROLES-AND-NOTES.md](04-ROLES-AND-NOTES.md) | **Roles + everything else.** Current vs new roles, full RBAC matrix, add/keep/remove decisions, and the exhaustive "things you forgot" list (legal, billing, dunning, localization, data residency, security, tax/VAT) + prioritized recommendations. | For governance, compliance, and the MVP cut‑line. |

---

## Locked decisions (constraints every document obeys)

1. **Language:** all deliverables + all code/comments in **English**; Arabic only as end‑user content/locale data.
2. **Build strategy:** a **clean multi‑tenant rebuild** that **ports the proven cveeez modules** (WhatsApp inbox, AI reply engine + guard stack, CRM, accounting, WAHA gateway + media library, per‑brand access) — **not** a retrofit of the single‑tenant app.
3. **WhatsApp connectivity — both channels:** official **Meta Cloud API** via the **Tech Provider + Embedded Signup** model (tenant brings its own WABA; **Meta bills the tenant directly** — no message‑cost pass‑through) **and** the unofficial **WAHA gateway** (reply‑first, human‑in‑the‑loop, plan‑gated).
4. **Scope:** WhatsApp inbox + AI reply + **CRM + accounting + follow‑up + team management**. **Marketing campaigns/broadcast are excluded** from core scope (future optional add‑on only).
5. **Tenancy identity model (reconciled across all files):** a single **active‑org custom claim `{ activeOrgId, role }`** + a `users/{uid}.memberships` index + a privileged **`POST /api/org/switch`** that re‑mints the claim and forces a token refresh. Chosen over a full membership map because the dominant ICP is *one agency = one org, many brands* (per‑brand access), the claim stays tiny, and rules stay trivial (`activeOrgId == orgId`). Role/suspension changes force `revokeRefreshTokens`.

---

## How to use the build prompt (File 3)

1. Save the **Engineering Constitution** section as `CONSTITUTION.md` / `AGENTS.md` at the new repo root and tell the agent to load and obey it.
2. Paste **one stage at a time** (Stage 0 → Stage 9). Do not batch stages.
3. Before code, make the agent restate the stage as a short spec + plan + task list; reject drift.
4. A stage is not "done" until its **acceptance criteria** pass — especially the **cross‑tenant isolation** tests (Firestore rules, Storage rules, and `collectionGroup`). Isolation failures are blocking regardless of feature completeness.

---

## 30‑second business snapshot

- **Pricing (software fee, EGP/mo):** Bidaya **1,499** · Numuw **4,499** · A'mal **9,900** · Wukala **custom (~20,000+)**. Tiers gate: # WhatsApp numbers, # seats, official‑vs‑gateway channel, feature modules. Target gross margin **≥ 72%**, LTV:CAC **~4.5**.
- **Trial:** 14‑day, gateway‑only, no card required (zero Meta message cost during trial).
- **Top competitors:** global English‑first tools (Wati, Respond.io, Gallabox, Interakt, AiSensy) with message markups and no Arabic CRM/accounting; Arabic enterprise CPaaS/chatbot vendors (WideBot, Arabot, Unifonic, Cequens, Bevatel) that aren't self‑serve SMB suites; and thin/ToS‑risky local gateways (Ultramsg, Whapi, WAHA resellers).
- **Our wedge (unoccupied):** Arabic‑native, **dual‑channel** (official + personal WAHA numbers, governed), **full operating system** (inbox + CRM + accounting + team) with an **AI that sells like a top human moderator**, priced and paid in **EGP** with **zero message markup**.

---

## Open items before/at kickoff (from Files 1 & 4)

- **Phase 0 legal/finance:** start the Meta **Tech Provider** application + business verification; pick the billing stack (Paymob/Kashier/Fawry for EGP + Paddle MoR global); Egyptian **14% VAT + ETA e‑invoicing** on locally collected revenue.
- **Security debt (do NOT carry forward):** rotate & purge all committed cveeez secrets; fix the `create-user` body‑trust auth bypass in the rebuild; enforce `allowedBrands[]` in **rules**, not UI‑only.
- **cveeez as tenant zero:** plan the migration of ~60 flat collections into `organizations/org_cveeez/…`, run in parallel, cut over behind a go/no‑go gate, and use cveeez as the flagship reference customer.

---

*Generated 2026‑07‑13 from a 25‑agent codebase‑exploration + market‑research workflow. Figures in EGP at a 50 EGP/USD peg (re‑peg quarterly).*
