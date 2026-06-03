# In-Window AI Follow-Up — Setup & Operations

Rebuild of the WhatsApp follow-up system (June 2026). Follow-ups are now **free-form AI
messages sent only while the client is still inside the 24h reply window** — zero Meta
templates, zero per-message cost.

## What changed

- **Pricing knowledge** is centralized in `src/lib/pricing-config.ts` (`PRICING_BLOCK`) and
  synced to the official 2026 guide (Landing Page, bundles, rush, "وظيفتك علينا", 20% offers).
- **Engine** (`src/lib/smart-follow-up-engine.ts`):
  - Now also targets **outbound-last** conversations (clients who went silent *after* we replied).
  - Hard **in-window gate**: only messages leads whose 24h (or 72h CTWA) window is still open.
  - **Zero templates** — always free-form text; the old template fallback was removed.
  - **3 segments** (`classifyFollowUpSegment`) → each gets a tailored **live-AI** message
    (`src/lib/follow-up-ai.ts`, Claude Haiku, falls back to rule-based on any failure):
    - `cold_silent` — messaged once, we replied, went silent.
    - `price_ghost` — asked about price then ghosted.
    - `details_no_buy` — we sent a price/details, they didn't buy (uses `hasReceivedQuote`).
  - **Quiet hours** (Cairo) + **master/per-segment toggles** from the dashboard.
- **Quote signal**: `src/app/api/whatsapp/webhook/handlers/ai-handler.ts` now sets
  `hasReceivedQuote` on a conversation whenever the bot auto-sends a reply containing a price.
- **Template nudges cron disabled** (`/api/cron/follow-up-nudges`) — zero-template policy.

## ⚙️ REQUIRED manual step — hourly cron

The follow-up windows are short (closing 2h … discovery 18h) and the free window closes at 24h,
so the engine **must run hourly**. Vercel `vercel.json` only schedules it **daily** (Hobby tier),
which is too slow. Add an hourly job on **cron-job.org** (already used for other crons here):

- **URL:** `https://cveeez-dashboard.vercel.app/api/cron/smart-follow-up`
- **Method:** GET
- **Header:** `Authorization: Bearer <CRON_SECRET>`  (same secret as the other crons)
- **Schedule:** every hour (e.g. `0 * * * *`)

The route is idempotent (per-lead throttle 1h + sequence caps), so an hourly cadence is safe.

## Dashboard

`/dashboard/whatsapp/follow-up-settings` → "المتابعة الذكية داخل النافذة":
master enable, per-segment toggles, and quiet-hours (Cairo). Stored in
`whatsapp_settings/smart_follow_up`.

## Env flags

- `ENABLE_FOLLOWUP_NUDGES=true` — re-enable the (paid, template-based) out-of-window nudges
  cron. Off by default under the zero-template policy.
- `ANTHROPIC_API_KEY` — used by the live AI follow-up writer; if missing, the engine falls back
  to the built-in rule-based templates automatically.

## Maintenance scripts

- `scripts/fix-list-template-prices.mjs <sa.json> [--apply]` — refresh the Firestore
  `list_templates` price docs (the seed route skips already-existing names). Dry-run by default.
- `scripts/_dump-list-templates.mjs <sa.json>` — read-only dump of all list templates.
