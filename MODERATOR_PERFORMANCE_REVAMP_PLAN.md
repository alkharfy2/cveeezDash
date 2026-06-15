# Moderator Performance — Comparison & Analytics Revamp

**Status:** Phase 0+1 in progress. **Date:** 2026-06-15.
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
- **Phase 3:** per-moderator drill modal + response-time distribution (median + p90).
- **Phase 4:** export (PDF of view + per-chart PNG + CSV).
- **Phase 5:** small-multiples auto-switch for >5 moderators / ALL.
- **Phase 6 (scale):** nightly `moderator_daily_stats` rollup cron + (sentBy,timestamp) index → cheap custom ranges; add `time_increment=1` to facebook-ads route for a daily spend series.

## 7. Risks
- `whatsapp_messages` scan cost → date-scoped + range cap now, rollup cron later.
- Ad-spend account-level → per-mod cost is تقديري (labeled); team-level accurate.
- Ratings volume may be sparse if feedback flow isn't firing — chart degrades gracefully (shows "بدون تقييم").
- Facebook API not configured / no permission → cost cards show "—" (graceful).
