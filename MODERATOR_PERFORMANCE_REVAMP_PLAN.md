# Moderator Performance — Comparison & Analytics Revamp

**Status:** ✅ ALL phases (0–6) shipped. **Date:** 2026-06-15.
**Owner decisions (confirmed):** cost = team-accurate + per-moderator estimate (flagged تقديري); excellent = rating 5/'ممتاز', coverage = rated ÷ all conversations; late = reply > **30 min**; feature ALL metric groups in top cards.

---

## 1. Goal
Turn `/dashboard/moderator-performance` into a powerful **comparison + analytics** dashboard: pick one/many/all moderators, any period (daily/weekly/monthly/custom), compare moderators against each other and against the team average, with strong exportable charts and decision-grade detail (messages, cost, conversion, speed, ratings, sales).

## 2. Metric matrix (all data EXISTS — verified)
| Metric | Formula | Source | Status |
|---|---|---|---|
| Messages replied | count `whatsapp_messages` outbound where `sentBy == mod.uid` in range (AI senders excluded naturally — not mod uids) | whatsapp_messages.sentBy/direction/timestamp | ready (cost: scan) |
| Response speed | **median** `responseTimeSeconds` per mod | whatsapp_conversations | ready |
| Response delay | count/% convs where `responseTimeSeconds > 1800` (30 min) | whatsapp_conversations | ready |
| Clients acquired | `leads` stage=sold ÷ all leads (conversion) | leads.assignedModerator/stage | ready |
| Clients who bought | `tasks` moderatorId, status=done, financialPaid>0 | tasks | ready |
| Excellent / no-rating | excellent = feedback rating 5 / 'ممتاز'; coverage = rated ÷ conversations | whatsapp_feedback.assignedModerator/ratingLabel | ready |
| Upselling | tasks financialTotal>250 ÷ tasks | tasks | ready |
| Revenue | Σ tasks.financialTotal | tasks | ready |
| Active / pipeline | convs status=active; leads new/in_conversation/thinking | conversations/leads | ready |
| **Avg message cost** | team: adSpend(day)×1.18 ÷ outboundMsgs(day). per-mod: blended rate × mod msgs (**تقديري**) | getAdSpendByDateRange + msgs | approximation |
| **CPA** | adSpend(range) ÷ converted (team accurate; per-mod تقديري) | adSpend + leads/tasks | approximation |

**Cost honesty:** Facebook spend is account-level (no per-message attribution). Per-moderator cost is a blended allocation, flagged **تقديري**. Team-level cost/CPA is accurate. Don't naively spread one day's spend (leads convert later) — show as estimate, reconcile against actual sales.

## 3. Architecture
- **NEW server endpoint** `GET /api/moderator-performance?start&end` (Admin SDK + `requireOperator`): does ALL heavy aggregation server-side, date-scoped. Returns `{ range, moderators:[{uid,name, tasks, revenue, buyers, upsellingRate, pipeline, converted, conversionRate, medianResponseSec, lateCount, lateRate, activeConvs, msgsReplied, ratingExcellent, ratingTotal, ratingCoverage}], team:{...}, daily:[{date, per-mod msgs/revenue/tasks}] }`.
  - Replaces the current client-side unbounded reads (all tasks/leads/convs) → cheaper + safer.
- **Page** calls the endpoint for the selected range; calls `getAdSpendByDateRange` **client-side** (it needs `window`) for cost, and computes blended per-moderator cost + team CPA.
- **Cost guard:** cap custom range (≤ 92 days); single-field timestamp queries (no new composite index for v1). **Phase 6:** nightly cron writes `moderator_daily_stats` rollups so custom ranges read small daily docs instead of scanning `whatsapp_messages` (the biggest collection — see MEMORY firestore-cost-fixes).

## 4. UX (best-practice, from research)
- **Top control bar:** multi-select moderator picker + "كل المودريتور" toggle; period Tabs (يومي/أسبوعي/شهري/مخصص) + custom range (Popover+Calendar); "vs الفترة السابقة" toggle → delta badges.
- **Color discipline:** each moderator gets ONE stable color (MODERATOR_COLORS) reused across EVERY chart; **gray** = team-average/benchmark series.
- **Charts:** trend over time = LINE (overlaid ≤4 mods, auto **small-multiples** when >5 / ALL) with a gray team-avg reference line; per-moderator ranking = ordered horizontal BAR; ratings = 100%-stacked BAR (ممتاز/جيد/ضعيف/بدون); cost vs revenue = DUAL-AXIS (bars spend, line revenue) team-level, ≤4 series.
- **Detail:** ~6 KPI cards on top + comparison table; click a moderator → drill (daily breakdown, response distribution, recent ratings).
- **Export:** reuse `ExportPDFButton` + `downloadPDFFromHTML` (PDF) + per-chart PNG; CSV of the table.
- RTL Arabic throughout; **تقديري** badge + tooltip on cost metrics.

## 5. Reuse
`getAdSpendByDateRange` (facebook-ads-service), `requireOperator` (api-auth), recharts + existing chart components, `MODERATOR_COLORS` + `formatResponseTime`, daily-profits custom-range Popover+Calendar, `ExportPDFButton`/`pdf-export-v2`, `whatsapp_feedback` (ratings), UI primitives (checkbox/tabs/popover/calendar/table).

## 6. Phased rollout
- **Phase 0 (foundation):** `/api/moderator-performance` endpoint (all ready metrics + messages + ratings, server-side, date-scoped). *(this commit)*
- **Phase 1 (comparison core):** rebuild page — multi-select + ALL, period tabs + custom range, KPI cards (all metrics), comparison table, stable colors, ranking bar + trend line, team cost cards (client-side ad spend). *(this commit)*
- **Phase 2 (DONE — this commit):** ratings stacked bar (ممتاز/جيد/ضعيف/بدون) + cost-vs-revenue dual-axis (daily, via new `daily=1` / `time_increment=1` on /api/facebook-ads + `getAdSpendDailyByDateRange`) + "vs الفترة السابقة" Switch with delta badges on team KPI cards.
- **Phase 3 (DONE):** click any table row → per-moderator drill `Dialog` (stat strip, ratings chips, response-time **distribution histogram** + median & **p90**, daily msgs+revenue ComposedChart). All derived from already-loaded endpoint data (no extra fetch). Endpoint now returns `p90ResponseSec`, `respCount`, `respBuckets[6]`.
- **Phase 4 (DONE):** export — **PDF of the whole view** (`createPDFFromElement` via dynamic import, landscape) + **per-chart PNG** (html2canvas dynamic import, download icon on each chart) + CSV (already). Theme is Tailwind v3 HSL (no oklch) so html2canvas screenshots are safe.
- **Phase 5 (DONE):** when >5 moderators selected (or ALL with >5), the overlaid trend auto-switches to a **small-multiples grid** (one mini line per moderator + gray dashed team-average reference). Overlaid view (≤5) also gains the gray team-avg line.
- **Phase 6 (DONE — scale):** nightly **`moderator_daily_stats` rollup** cron (`/api/cron/moderator-daily-rollup`, daily `30 2 * * *` in vercel.json) writes one compact UTC-day doc via the shared aggregator `src/lib/server/moderator-stats.ts`. Endpoint gains opt-in `?rollup=1` (page sends it for **custom ranges > 31 days**) that rebuilds the range from those tiny docs instead of re-scanning `whatsapp_messages` — with **auto-fallback to live** if any past day lacks a rollup (so it's correct from day one, cheap once the cron has run). Today is always live-aggregated and merged. Rollup-mode percentiles are bucket-approximate (UI shows a "بيانات مجمّعة" badge). Rollup docs are Admin-SDK read/write → **no firestore.rules / index needed**. No `(sentBy,timestamp)` index added — the rollup makes it unnecessary (docs read by id).

**Owner step (P6 activation):** the daily Vercel cron auto-runs after deploy (auth via `CRON_SECRET`). To seed history immediately, hit `GET /api/cron/moderator-daily-rollup?days=60` once with `Authorization: Bearer $CRON_SECRET`.

## 7. Risks
- `whatsapp_messages` scan cost → date-scoped + range cap now, rollup cron later.
- Ad-spend account-level → per-mod cost is تقديري (labeled); team-level accurate.
- Ratings volume may be sparse if feedback flow isn't firing — chart degrades gracefully (shows "بدون تقييم").
- Facebook API not configured / no permission → cost cards show "—" (graceful).
