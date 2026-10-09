# Today dashboard

GET /api/today authorizes kpi.viewOwn from the verified token. Team visibility uses
performance.viewTeam; personal KPI and statement queries always use that token's uid.
Decision counters each require their own capability. Request uid/scope parameters
cannot expand access. The in-memory cache shares in-flight requests for 60 seconds,
separates personal users and decision permissions, and evicts rejected loads.

The existing dashboards remain below the Today section. Collection totals reuse the
statement source calculations and cross-source duplicate rules. Team task money is an
aggregate sum over tasks created in the period (the admin-overview aggregate shape, so
it rides the already-deployed createdAt+financial index at any volume), minus cancelled
tasks and task/order duplicates (candidates fetched by the order customers' phone
variants). Personal money reads the moderator's own cycle tasks. The team cycle figure
is slightly BELOW the legacy «الإيرادات الشهرية» because the legacy card counts
cancelled tasks and duplicates (Oct-9 check: 9,488 vs 9,790; today 300 = 300). Tasks use the existing
statement convention (financialPaid on tasks created in the period); orders use
verified payments[].verifiedAt. This is the existing statement basis, not a new
bank settlement calculation. Money events have no pending-verification field in this
repository, so pending decisions use task verification fields. PR approvals live in
pr_contacts, not pr_entities. Scores use current-cycle statement snapshots and are
labelled as the last cycle statement. No kpi_cycle producer exists here.

The heatmap shows activity minutes from kpi_daily.activeIntervals, in Cairo time.
Team counter-only rows are excluded. Missing metrics appear as a dash. Query caps
are checked using an extra sentinel row; capped money sources suppress totals and
progress rather than displaying partial values. Capped KPI data is explicitly marked
as partial and suppresses first-reply means. A full legacy dashboard remains reachable.

## Cold-read estimate

- Last seven days of KPI summaries: at most 71 documents.
- Cycle money: 2 task aggregates + at most 151 orders + 151 cancelled tasks + duplicate
  candidates (personal: at most 151 own tasks). Over a cap → «—», never a partial sum.
- Current cycle statements: at most 16 documents.
- Oldest waiting conversation: at most 1 per channel, 4 total.
- Yesterday's reconciliation: at most 1 document.
- Uncached identity lookup: at most 1 document.

Typical cold billing for an admin is well under 200 reads (the cancelled/order/duplicate
sets are small); the worst-case cap sum is about 400. Each count/aggregate is billed at
least one read, then ceil(index entries / 1000).
A strict billing ceiling independent of index cardinality cannot be promised by
count(). Cached rollups perform zero source reads; identity may add one read when
its independent cache expires. There are no message queries or database writes.

Required composite index definitions are included in firestore.indexes.json.
They were not deployed or checked against a live service (offline implementation).
«Waiting now» counts inbound conversations whose last message is within 24 hours;
older unanswered threads are history, not today's queue. Waiting ownership uses active inbound conversations with assignedToAi=false for humans;
AI-held conversations use assignedToAi=true, and unassigned null owners are counted
separately. Legacy rows missing those ownership fields need normalization by the
existing ownership lifecycle before they can contribute to these indexed counters.

## Validation

npx tsc --noEmit passed. npm test was attempted, but the Windows sandbox blocks
esbuild child-process creation with spawn EPERM before suites execute. All 81 suites,
including Today DI tests and existing statement-source tests, passed when transpiled
with the installed TypeScript compiler and launched directly from PowerShell.
scripts/run-tests.mjs and dependencies were unchanged.