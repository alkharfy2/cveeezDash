# Dashboard v2 design system

Reviewer corrections preserve existing shadcn values, Inter/Tajawal fonts, and legacy RTL overrides. New tokens alias existing values: surface → card, surface-muted → muted, text → foreground, text-muted → muted-foreground. Semantic status colors are new; cvteal and ai remain intact. All new components use logical spacing and semantic colors.

## Contrast (WCAG relative luminance)

| Theme | Foreground / background | Ratio |
| --- | --- | --- |
| Light | text / surface | 17.84:1 |
| Light | text-muted / surface | 4.74:1 |
| Light | success / surface | 5.65:1 |
| Light | warning / surface | 6.01:1 |
| Light | danger / surface | 6.78:1 |
| Light | info / surface | 7.11:1 |
| Dark | text / surface | 17.08:1 |
| Dark | text-muted / surface | 7.07:1 |
| Dark | success / surface | 12.16:1 |
| Dark | warning / surface | 12.31:1 |
| Dark | danger / surface | 8.29:1 |
| Dark | info / surface | 9.61:1 |

StatusBadge uses a solid surface background (no transparent tint) so these ratios apply. Status is also expressed in text. Dynamic brand colors are decorative accents; arbitrary user colors cannot guarantee text contrast. Use text/surface for content. getBrandStyles validates 3/6-digit hex and returns HSL --brand, --brand-light (92% lightness), --brand-dark (20%), and --brand-surface.

## Usage

Import blocks from `@/components/ds`. Buttons, fields, dialogs, and sheets retain existing UI primitives and handlers. DataColumn<T> has header, cell(row), and optional key. DataTable provides a sticky header, bounded scroll container, loading announcement, empty state, and optional mobile cards.

```tsx
<PageHeader title="الطلبات" description="طلبات الدورة" actions={<Button>طلب جديد</Button>} />
<Section title="المبيعات"><MoneyText amount={1250} /></Section>
<StatCard label="المحصّل" value="1,250 ج" delta={{ value: 10, label: 'عن الدورة السابقة', isInverse: false }} helpTooltip="المبالغ المؤكدة" />
<FilterBar><Input aria-label="بحث" /></FilterBar>
<DataTable columns={[{ header: 'المبلغ', cell: row => <MoneyText amount={row.amount} /> }]} data={[{ amount: 1250 }]} loading={false} emptyState={<EmptyState icon={Inbox} title="لا توجد طلبات" description="ستظهر الطلبات هنا" />} mobileCardFallback={row => <MoneyText amount={row.amount} />} />
<EmptyState icon={Inbox} title="لا توجد بيانات" description="غيّر الفلاتر" action={<Button>عرض الكل</Button>} />
<StatusBadge label="معتمد" variant="success" />
<MoneyText amount={1250} currency="ج" />
<DurationText seconds={80} compact />
<DurationText seconds={80} />
```

MoneyText produces “1,250 ج” per §6.1, without rounding away monetary fractions. Numbers use 0–9, bdi isolation, and tabular-nums; compact durations preserve the pilot's m:ss rounding (80 → 1:20). Dates retain Arabic labels with nu-latn. The rest of the app's number formatting is unchanged.

The existing Light/Dark/System menu and cveeez-theme storage key are reused. A synchronous head script applies the theme before paint; provider effects wait until the stored preference is read. System changes are observed and unavailable localStorage falls back to system.

Cockpit chart islands use next/dynamic with ssr:false. Each island imports the entire Recharts tree together so chart children retain their type identity. ModeratorDashboard tasks are still required for salary estimates, financial totals, KPIs, due-soon and recent task lists; removal is skipped. Sidebar unread listeners are untouched.

The DS guard scans only components/ds recursively and the four exact pilot page files; sibling routes and existing dialog implementations are outside scope.
