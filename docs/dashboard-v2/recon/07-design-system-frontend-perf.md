> Recon report (read-only code audit, 2026-10-08). Source model: Gemini. Claims were spot-checked by Claude; treat unchecked items as leads, not facts.

# Design-System & Front-End Performance Audit

---

## 1. Current State & Concrete Inconsistencies

### 1.1 Token System, Variables, & Dark Mode
* **Incomplete Semantic Mapping:** In [globals.css](file:///src/app/globals.css#L98-L180), `:root` defines Shadcn base tokens (`--primary`, `--secondary`, `--accent`, `--destructive`), but completely omits status tokens (`success`, `warning`, `info`). In [tailwind.config.ts](file:///tailwind.config.ts#L28-L70), the team introduced an isolated `cvteal` scale (`--teal-50` to `--teal-950`) and `--ai` accent, while leaving common dashboard status colors undefined. Developers have consequently fallen back to arbitrary raw Tailwind utilities.
* **Flawed Dark Mode Inversion:** In [globals.css](file:///src/app/globals.css#L106-L108) vs [globals.css](file:///src/app/globals.css#L152-L154), `--primary` is hardcoded to `160 84% 39%` in **both** light and dark themes. An emerald hue with 39% lightness produces poor contrast against dark backgrounds (`222.2 47.4% 11.2%`). Furthermore, the teal scale note in [globals.css](file:///src/app/globals.css#L121-L125) states that teal ramp values are deliberately *not* inverted for dark mode, leading to manual dark variants like `dark:bg-cvteal-950/20` scattered across components.
* **Runtime Dynamic Purging Vulnerabilities:** [tailwind.config.ts](file:///tailwind.config.ts#L7-L12) scans `./src/lib/**/*.{js,ts,jsx,tsx,mdx}` because brand classes are concatenated dynamically via `cn()`. Scanning code logic libraries for Tailwind classes is an anti-pattern that bloats the compiled CSS and risks broken styles if class strings are dynamically constructed.

### 1.2 Typography & RTL Handling
* **Dual Font Stack Mismatch:** [layout.tsx](file:///src/app/layout.tsx#L11-L23) loads `Inter` as `--font-body` and `Tajawal` as `--font-arabic`. Because `Inter` precedes `Tajawal` in [tailwind.config.ts](file:///tailwind.config.ts#L19-L23), all Latin characters, punctuation, and digits are rendered in `Inter`, while Arabic glyphs fall back to `Tajawal`. This creates jarring baseline shifts, mismatched x-heights, and inconsistent character densities.
* **Primitive RTL Directional Overrides:** [globals.css](file:///src/app/globals.css#L88-L95) uses crude physical selector hacks:
  ```css
  [dir="rtl"] .mr-2 { margin-right: 0; margin-left: 0.5rem; }
  [dir="rtl"] .ml-2 { margin-left: 0; margin-right: 0.5rem; }
  ```
  This conflicts directly with Tailwind’s native logical utilities (`ms-*`, `me-*`, `ps-*`, `pe-*`, `start-*`, `end-*`). Furthermore, [table.tsx](file:///src/components/ui/table.tsx#L82) hardcodes `text-left` on `TableHead`, which overrides RTL text alignment unless manually countered. In [sidebar.tsx](file:///src/components/dashboard/sidebar.tsx#L442-L446), chevron directions are flipped through runtime ternary operators (`dir === 'rtl' ? <ChevronsLeft /> : <ChevronsRight />`) rather than CSS logical transforms.

### 1.3 Desktop Density & Spacing
* **Mobile-First Bloat on a Dedicated Desktop App:** The codebase is inundated with mobile-first constraints despite the target audience being 7 desktop-bound users. [globals.css](file:///src/app/globals.css#L7-L20) defines `--touch-target-size: 44px` and mobile safe areas. [button.tsx](file:///src/components/ui/button.tsx#L19-L24) enforces default heights of `h-11` (44px) and `sm: h-10` (40px). In [dashboard/layout.tsx](file:///src/app/dashboard/layout.tsx#L99), a `<BottomNavigation />` mobile component is mounted in the root layout.
* **Loose Elevation & Radius:** [card.tsx](file:///src/components/ui/card.tsx#L18) and [card.tsx](file:///src/components/ui/card.tsx#L48) enforce `p-4 sm:p-6` padding, consuming excessive screen real estate and pushing tabular KPI metrics below the fold.

### 1.4 Concrete Inconsistencies Table

| Category | File & Line Reference | Current Pattern | Problem / Violation |
| :--- | :--- | :--- | :--- |
| **Hard-coded Colors** | [admin-dashboard.tsx](file:///src/components/dashboard/admin-dashboard.tsx#L235-L243) | `bg-teal-100 text-teal-800`, `bg-amber-100`, `bg-emerald-100`, `bg-green-100` | Raw utility colors bypass CSS theme tokens; unreadable in dark mode without `dark:` overrides. |
| **Hard-coded Colors** | [sidebar.tsx](file:///src/components/dashboard/sidebar.tsx#L248-L257) | `bg-red-500/10 text-red-600`, `bg-indigo-500/10 text-indigo-600`, etc. | Hardcoded role badge tints detached from design-system semantic roles. |
| **Hard-coded Hex** | [cockpit-tabs.tsx](file:///src/app/dashboard/moderator-performance/_components/cockpit-tabs.tsx#L31) | `C = { pos: '#10b981', neg: '#f43f5e', vol: '#0ea5e9', warn: '#f59e0b' }` | Hardcoded SVG chart hex values ignore CSS variables and dark-mode adjustments. |
| **Hard-coded Hex** | [globals.css](file:///src/app/globals.css#L347-L353) | `#efeae2`, `#0b141a` | Raw hex colors for WhatsApp wallpapers in global CSS. |
| **Gradients** | [sidebar.tsx](file:///src/components/dashboard/sidebar.tsx#L276-L279) | `bg-gradient-to-r from-emerald-400 to-teal-500 blur` | One-off decorative brand gradients causing visual clutter. |
| **Gradients** | [sidebar.tsx](file:///src/components/dashboard/sidebar.tsx#L327) | `bg-gradient-to-l from-amber-500/10 to-emerald-500/10` | Disconnected two-tone gradient on "Quick Create" button. |
| **Duplicated KPIs** | [kpi-card.tsx](file:///src/components/dashboard/kpi-card.tsx#L10-L22) vs [financial-card.tsx](file:///src/components/dashboard/financial-card.tsx#L17-L43) vs [admin-dashboard.tsx](file:///src/components/dashboard/admin-dashboard.tsx#L50-L75) | `KpiCard`, `FinancialCard`, `StatCard`, `TrendCard`, `Kpi` in `cockpit-tabs.tsx` | 5+ divergent implementations of simple KPI metric cards with inconsistent headers, padding, and icons. |
| **Mixed Icon Sizes** | [sidebar.tsx](file:///src/components/dashboard/sidebar.tsx#L330-L370) vs [admin-dashboard.tsx](file:///src/components/dashboard/admin-dashboard.tsx#L68) | `w-3.5 h-3.5`, `w-4 h-4`, `w-5 h-5`, `h-6 sm:h-6` | No uniform icon sizing hierarchy across tiles, buttons, and navigation. |
| **Currency Formats** | [admin-dashboard.tsx](file:///src/components/dashboard/admin-dashboard.tsx#L343), [admin-dashboard.tsx](file:///src/components/dashboard/admin-dashboard.tsx#L415), [moderator-dashboard.tsx](file:///src/components/dashboard/moderator-dashboard.tsx#L228), [cockpit-tabs.tsx](file:///src/app/dashboard/moderator-performance/_components/cockpit-tabs.tsx#L34) | `${val} ج` vs `${val} جنيه` vs `EGP ${val}` vs `\u200E${val}\u200E\u00A0ج` | 4 different currency notations; Latin `EGP` leaks into Arabic UI. |
| **English Leftovers** | [admin-dashboard.tsx](file:///src/components/dashboard/admin-dashboard.tsx#L368), [financial-card.tsx](file:///src/components/dashboard/financial-card.tsx#L36-L40), [dashboard/page.tsx](file:///src/app/dashboard/page.tsx#L29-L37) | `ROI`, `Target: EGP`, `Financials`, `Key Performance Indicators`, `Loading...` | Mixed English terminology in an Arabic-only internal dashboard. |

---

## 2. Performance Red Flags

### 2.1 Pervasive Client Component Leaks
* **Root Layout Pushed to Client:** [dashboard/layout.tsx](file:///src/app/dashboard/layout.tsx#L1) is marked `'use client'`. This forces the entire layout tree (Header, Sidebar, User status, Presence, Shell) into the client JS bundle, disabling React Server Component (RSC) streaming and parallel data fetching.
* **Role Dashboard Router on Client:** [dashboard/page.tsx](file:///src/app/dashboard/page.tsx#L1-L15) is a client component that dynamically imports dashboards via `next/dynamic({ ssr: false })`. It renders a client-side skeleton while awaiting user profile resolution, introducing perceptible layout shifts (CLS) on initial load.

### 2.2 Unbounded Firestore Client Listeners & Aggregations
* **Massive Unbounded Task Listener:** In [moderator-dashboard.tsx](file:///src/components/dashboard/moderator-dashboard.tsx#L63-L68), `useCollection` listens directly to `tasks` filtered only by `moderatorId`. This query contains **no date bounds, no pagination, and no limit**. For a tenured moderator with 1,500+ tasks, the browser downloads and subscribes to every document over WebSockets.
* **Client-Side Heavy Computation:** In [moderator-dashboard.tsx](file:///src/components/dashboard/moderator-dashboard.tsx#L118-L208), financial sums, completion intervals, and date operations (`isWithinInterval`, `subDays`) execute inside client `useMemo` hooks over thousands of objects, blocking the main UI thread during tab interaction.
* **Redundant Sidebar Polling:** In [sidebar.tsx](file:///src/components/dashboard/sidebar.tsx#L160-L218), **two separate live Firestore listeners** run continuously on `whatsapp_conversations` and `sales_whatsapp_conversations` with `limit(50)` just to compute an unread badge number.

### 2.3 Heavy Dependencies Loaded in Main Bundle
According to [package.json](file:///package.json#L35-L85):
* Heavy server/export dependencies are imported into the general client dependency pool: `docx` (9.7.1), `jspdf` (3.0.4) & `jspdf-autotable`, `html2canvas` (1.4.1), `xlsx` (0.18.5), `pdf-parse`, `pdf2json`, and `puppeteer-core`.
* Mobile container packages (`@capacitor/*` core, android, preferences, push-notifications, splash-screen, status-bar) are compiled alongside a desktop dashboard.
* Dynamic imports in [admin-dashboard.tsx](file:///src/components/dashboard/admin-dashboard.tsx#L38-L41) split Recharts charts, but [cockpit-tabs.tsx](file:///src/app/dashboard/moderator-performance/_components/cockpit-tabs.tsx#L9-L12) imports `ResponsiveContainer`, `BarChart`, `Bar`, and axes synchronously.

### 2.4 Data Fetching Inefficiencies & Layout Shift
* **Uncoordinated Polling:** [admin-dashboard.tsx](file:///src/components/dashboard/admin-dashboard.tsx#L137-L144) sets a client `setInterval` polling every 5 minutes and refetches whenever `visibilitychange` fires. This bypasses Next.js 15 tag-based caching and SWR deduplication.
* **Skeleton / Layout Mismatch:** The skeleton in [dashboard/page.tsx](file:///src/app/dashboard/page.tsx#L17-L45) renders a 4-column KPI grid and 2-column chart layout, but role dashboards (e.g., [admin-dashboard.tsx](file:///src/components/dashboard/admin-dashboard.tsx#L309-L380)) render target progress cards, alert bars, and 6-column sub-metric grids. This structural discrepancy triggers jarring layout shifts when data resolves.

---

## 3. Design System Specification

### 3.1 Semantic Tokens & Dynamic Multi-Brand Theming

Tokens are defined in HSL channels to support Tailwind opacity modifiers (`hsl(var(--token) / 0.15)`).

```css
/* src/app/globals.css */
@layer base {
  :root {
    /* Base Surfaces */
    --background: 210 20% 98%;
    --foreground: 222 47% 11%;
    --surface: 0 0% 100%;
    --surface-foreground: 222 47% 11%;
    --surface-muted: 210 20% 96%;
    --muted-foreground: 215 16% 47%;
    --border: 214 32% 91%;
    --border-subtle: 214 32% 95%;

    /* Brand Primary (Navy/Teal Precision) */
    --primary: 200 98% 39%;
    --primary-foreground: 0 0% 100%;

    /* Status Semantics */
    --success: 158 64% 40%;
    --success-foreground: 0 0% 100%;
    --success-surface: 152 76% 96%;

    --warning: 38 92% 50%;
    --warning-foreground: 0 0% 100%;
    --warning-surface: 48 96% 96%;

    --danger: 350 89% 60%;
    --danger-foreground: 0 0% 100%;
    --danger-surface: 355 100% 97%;

    --info: 217 91% 60%;
    --info-foreground: 0 0% 100%;
    --info-surface: 214 100% 97%;

    /* Radius & Spacing */
    --radius: 0.375rem; /* 6px compact desktop radius */
  }

  .dark {
    --background: 224 71% 4%;
    --foreground: 213 31% 96%;
    --surface: 222 47% 7%;
    --surface-foreground: 213 31% 96%;
    --surface-muted: 223 47% 11%;
    --muted-foreground: 215 20% 65%;
    --border: 216 34% 17%;
    --border-subtle: 216 34% 12%;

    --primary: 199 89% 48%;
    --primary-foreground: 0 0% 100%;

    --success: 156 72% 43%;
    --success-foreground: 0 0% 100%;
    --success-surface: 160 84% 10%;

    --warning: 41 96% 56%;
    --warning-foreground: 24 10% 10%;
    --warning-surface: 40 90% 10%;

    --danger: 351 95% 68%;
    --danger-foreground: 0 0% 100%;
    --danger-surface: 356 70% 12%;

    --info: 213 94% 68%;
    --info-foreground: 0 0% 100%;
    --info-surface: 217 80% 12%;
  }
}
```

#### Safe Multi-Brand Runtime Application
Brands use custom admin-defined hex codes. Injecting raw hex directly into text or backgrounds creates unreadable contrast in dark mode. 
**Solution:** Use an algorithmic contrast helper that converts admin hex to HSL, derives accessible light/dark surfaces, and injects inline CSS variables:

```ts
// src/lib/brand-theme.ts
export function getBrandStyles(brandHex: string) {
  const { h, s, l } = hexToHsl(brandHex);
  return {
    '--brand-color': `${h} ${s}% ${l}%`,
    '--brand-light': `${h} ${s}% 94%`,
    '--brand-dark': `${h} ${Math.min(s, 60)}% 15%`,
  } as React.CSSProperties;
}
```
Components apply brand tags safely using:
`bg-[hsl(var(--brand-light))] text-[hsl(var(--brand-color))] dark:bg-[hsl(var(--brand-dark))] dark:text-[hsl(var(--brand-color))]`.

---

### 3.2 Typography & Digits Spec

* **Selected Typeface:** **IBM Plex Sans Arabic** (`next/font/google`).
  * *Rationale:* 
    * **Tajawal** lacks optical weight balance at small sizes (11–13px) and possesses wide glyph tracking that wastes desktop table width.
    * **Cairo** has disproportionate ascender/descender metrics, resulting in vertically off-center text within compact buttons and badges.
    * **IBM Plex Sans Arabic** offers clear letter-form distinction (critical for Arabic abbreviations and names), neutral geometric terminals, and balanced vertical metrics.
* **Numeral System:** **Western Arabic Digits (0–9)** (`font-variant-numeric: tabular-nums`).
  * *Justification:* 
    1. Prevents bidirectional cursor and layout hopping when mixing decimals, phone numbers, and currency signs (`.` and `ج.م`).
    2. Aligns correctly in monospace/tabular accounting columns.
    3. Matches physical desktop numeric keypad inputs used by sales operators.
* **Type Hierarchy Scale:**
  * `text-2xl font-bold` (24px, 32px line-height): Page titles.
  * `text-lg font-semibold` (18px, 24px line-height): Card headers / Section titles.
  * `text-sm font-medium` (14px, 20px line-height): Body text, form labels, table headers.
  * `text-xs font-normal` (12px, 16px line-height): Table data, secondary captions.
  * `text-[11px] font-medium tabular-nums`: Trend deltas, micro metadata.

---

### 3.3 Density, Spacing, & Iconography
* **Grid Base:** 4px spacing unit (`gap-3` = 12px, `gap-4` = 16px, `p-3` = 12px, `p-4` = 16px).
* **Desktop Density:** Standard input and button heights reduced to **32px (`h-8`)** for compact toolbars and **36px (`h-9`)** for primary dialog actions. Table rows set to **36px** height with `py-1.5 px-3` cell padding.
* **Elevation & Borders:** Flat, border-first hierarchy. Use `border border-border/80 bg-surface shadow-xs`. Reserve `shadow-md` strictly for popovers and dropdowns.
* **Iconography:** Standardize on `lucide-react` with rigid dimensional rules:
  * Micro / Inline status: `size-3.5` (14px).
  * Buttons / Table actions: `size-4` (16px).
  * Section Headers / KPI icons: `size-5` (20px).

---

### 3.4 Shared Component Inventory

```ts
// 1. PageHeader
interface PageHeaderProps {
  title: string;
  description?: string;
  breadcrumbs?: { label: string; href?: string }[];
  actions?: React.ReactNode;
}

// 2. KpiTile
interface KpiTileProps {
  title: string;
  value: React.ReactNode;
  subtitle?: string;
  icon: LucideIcon;
  variant?: 'default' | 'success' | 'warning' | 'danger' | 'info';
  delta?: { value: number; period: string; isInverse?: boolean }; // isInverse: true means lower is better
  loading?: boolean;
}

// 3. TrendSparkline
interface TrendSparklineProps {
  data: number[];
  color?: string; // HSL variable string
  height?: number; // default 32px
  direction?: 'ltr' | 'rtl';
}

// 4. DataTable (Server-paginated)
interface DataTableProps<T> {
  columns: ColumnDef<T>[];
  data: T[];
  totalRows: number;
  pageSize: number;
  pageIndex: number;
  onPageChange: (newPage: number) => void;
  onSortChange?: (column: string, direction: 'asc' | 'desc') => void;
  loading?: boolean;
  emptyState?: React.ReactNode;
}

// 5. FilterBar
interface FilterBarProps {
  searchQuery?: string;
  onSearchChange: (q: string) => void;
  brandFilter?: { options: { id: string; name: string; color: string }[]; selected: string[]; onChange: (ids: string[]) => void };
  dateRange?: { from: Date; to: Date; onChange: (range: { from: Date; to: Date }) => void };
  actions?: React.ReactNode;
}

// 6. StatusBadge
interface StatusBadgeProps {
  status: 'new' | 'in_progress' | 'submitted' | 'to_review' | 'done' | 'cancelled';
  label: string;
  size?: 'sm' | 'md';
}

// 7. BrandTag
interface BrandTagProps {
  name: string;
  colorHex: string;
  size?: 'sm' | 'md';
}

// 8. MoneyText
interface MoneyTextProps {
  amount: number;
  currency?: string; // defaults to 'ج.م'
  showSign?: boolean;
  className?: string;
}

// 9. DurationText
interface DurationTextProps {
  seconds: number;
  compact?: boolean;
}

// 10. EntityDrawer (Slide-out sheet for quick review)
interface EntityDrawerProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  size?: 'md' | 'lg' | 'xl';
}

// 11. ConfirmDialog
interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  variant?: 'danger' | 'primary';
  onConfirm: () => void;
  onCancel: () => void;
  loading?: boolean;
}

// 12. FormBuilderRenderer (Dynamic schema renderer)
interface FormBuilderRendererProps {
  schema: ZodObject<any> | JsonSchemaField[];
  defaultValues?: Record<string, any>;
  onSubmit: (values: Record<string, any>) => void;
  readOnly?: boolean;
}

// 13. EmptyState & ErrorState
interface StateDisplayProps {
  title: string;
  description: string;
  icon?: LucideIcon;
  action?: { label: string; onClick: () => void };
}
```

---

### 3.5 Navigation Information Architecture (Sidebar)

Reorganize 25+ scattered links into **7 distinct functional groups** strictly tailored for an owner running a multi-brand sales unit:

```text
├── 1. الرئيسية والرقابة (Overview)
│   ├── لوحة التحكم العامة (/dashboard)
│   └── النبض الحي للمشرفين (/dashboard/moderators-live)
│
├── 2. صندوق المحادثات الموحد (Omnichannel Inbox)
│   ├── محادثات واتساب العامة (/dashboard/whatsapp)
│   ├── طابور الانتظار والفرز (/dashboard/whatsapp/queue)
│   └── رسائل البث الإعلاني (/dashboard/whatsapp-broadcast)
│
├── 3. الطلبات والمهام (Operations & Tasks)
│   ├── قائمة المهام والطلبات (/dashboard/tasks)
│   ├── مهامي الحالية (/dashboard/my-tasks)
│   ├── جدول المتابعة اليومية (/dashboard/follow-up)
│   └── إنشاء مهمة سريعة (Modal Trigger)
│
├── 4. فريق العمل والأداء (Team & Performance)
│   ├── مقصورة أداء المودريتورز (/dashboard/moderator-performance)
│   ├── معايير الجودة والتقييم (/dashboard/quality)
│   ├── سجل حضور وانصراف الفريق (/dashboard/attendance)
│   └── تقويم الحضور والإجازات (/dashboard/attendance/month)
│
├── 5. المالية والرواتب (Finance & Revenue)
│   ├── الإيرادات والمحاسبة العامة (/dashboard/accounting)
│   ├── تأكيد المدفوعات والتحويلات (/dashboard/payment-verification)
│   ├── الفواتير والمديونيات (/dashboard/invoices & /dashboard/receivables)
│   └── كشوفات المرتبات (/dashboard/salary)
│
├── 6. العلامات التجارية والنماذج (Brands & Forms)
│   ├── إدارة العلامات التجارية والقنوات (/dashboard/brands)
│   ├── منشئ نماذج الطلبات (/dashboard/brand-forms)
│   └── قوالب الردود الجاهزة (/dashboard/templates)
│
└── 7. إعدادات النظام (System Configuration)
    ├── إدارة المستخدمين والصلاحيات (/dashboard/users)
    ├── إعدادات مسار البيع والقمع (/dashboard/settings/funnel)
    └── إعدادات القنوات والـ AI (/dashboard/whatsapp/settings)
```

---

### 3.6 Chart Conventions
* **Metric-to-Chart Matching:**
  * **Leaderboards & Comparative Performance:** Horizontal Bar Chart (`BarChart layout="vertical"`).
  * **Revenue Trends & Month-over-Month:** Area Chart with subtle gradient fill (`opacity: 0.2`).
  * **Status Distribution:** Compact Donut Chart (`innerRadius={60}`, `outerRadius={80}`).
* **RTL Coordinate Handling:**
  SVG rendering engines calculate text anchors and coordinates in absolute LTR space. Setting `dir="rtl"` on Recharts containers causes clipped axis labels and misaligned tooltips.
  * **Convention:** Always enclose charts within a `<div dir="ltr" className="w-full">` wrapper.
  * For horizontal bars in RTL, keep data labels right-aligned inside bars and format tooltip text with Arabic directionality internally using Unicode isolation characters (`\u200E` around numerical values).
* **Color Usage:** Strictly prohibit hardcoded hex codes. Map chart fills directly to CSS tokens via HSL string helpers: `fill="hsl(var(--primary))"`, `fill="hsl(var(--success))"`, `fill="hsl(var(--danger))"`.

---

## 4. Migration Path (Non-Breaking)

```mermaid
flowchart LR
    Phase1["Phase 1: Token & Font Foundation"] --> Phase2["Phase 2: Core Components & ESLint Gate"]
    Phase2 --> Phase3["Phase 3: Shell & Navigation Migration"]
    Phase3 --> Phase4["Phase 4: Page-by-Page Conversion"]
```

### Step 1: Token & Font Foundation (Zero UI Breakage)
1. Update [layout.tsx](file:///src/app/layout.tsx) to load `IBM Plex Sans Arabic` as `--font-body`, replacing `Inter` and `Tajawal`. Configure font features with `tabular-nums`.
2. Add semantic tokens (`--success`, `--warning`, `--danger`, `--info`, `--surface`) to [globals.css](file:///src/app/globals.css).
3. In [tailwind.config.ts](file:///tailwind.config.ts), establish color aliases linking legacy names to semantic tokens so existing views render without disruption:
   ```ts
   colors: {
     // Backward-compatibility aliases
     cvteal: { 500: 'hsl(var(--primary))', 600: 'hsl(var(--primary))', /* ... */ },
     emerald: { 500: 'hsl(var(--success))', 600: 'hsl(var(--success))' },
     // New semantic tokens
     surface: 'hsl(var(--surface))',
     success: { DEFAULT: 'hsl(var(--success))', foreground: 'hsl(var(--success-foreground))' },
     warning: { DEFAULT: 'hsl(var(--warning))', foreground: 'hsl(var(--warning-foreground))' },
     danger: { DEFAULT: 'hsl(var(--danger))', foreground: 'hsl(var(--danger-foreground))' },
     info: { DEFAULT: 'hsl(var(--info))', foreground: 'hsl(var(--info-foreground))' },
   }
   ```

### Step 2: Enforcement Gates (Block Regression)
Install and configure `eslint-plugin-tailwindcss` to flag hardcoded colors, combined with `.eslintrc.json` restricted syntax rules:
```json
{
  "rules": {
    "no-restricted-syntax": [
      "error",
      {
        "selector": "JSXAttribute[name.name='className'][value.value=/bg-(emerald|teal|green|slate|blue|gray)-(100|200|500|800)/]",
        "message": "Direct palette colors are banned. Use semantic tokens (bg-surface, bg-success/10, text-foreground, etc.)."
      },
      {
        "selector": "JSXAttribute[name.name='className'][value.value=/(mr-|ml-|pr-|pl-)/]",
        "message": "Physical directional classes are banned. Use logical properties (ms-*, me-*, ps-*, pe-*)."
      }
    ]
  }
}
```

### Step 3: Codemods for Directional Classes
Run project-wide regex replacements to swap physical utility classes for logical equivalents:
* `mr-` $\to$ `me-`
* `ml-` $\to$ `ms-`
* `pr-` $\to$ `pe-`
* `pl-` $\to$ `ps-`
* `text-left` $\to$ `text-start`
* `text-right` $\to$ `text-end`

Remove physical directional overrides in [globals.css](file:///src/app/globals.css#L88-L95).

### Step 4: Component Consolidation
* Deprecate [financial-card.tsx](file:///src/components/dashboard/financial-card.tsx), [kpi-card.tsx](file:///src/components/dashboard/kpi-card.tsx), and inline `StatCard` definitions in favor of the unified `KpiTile`.
* Standardize [button.tsx](file:///src/components/ui/button.tsx) default sizing: transition desktop defaults from `h-11` (44px) to `h-9` (36px), with `sm: h-8` (32px).
* Remove the mobile navigation mounting in [dashboard/layout.tsx](file:///src/app/dashboard/layout.tsx#L99).

### Step 5: Page-by-Page Migration Sequence

1. **Sprint 1: Shell & Core Navigation**
   * Convert [dashboard/layout.tsx](file:///src/app/dashboard/layout.tsx) into a Server Component.
   * Restructure [sidebar.tsx](file:///src/components/dashboard/sidebar.tsx) to implement the 7 clean functional groups; eliminate the two unbounded Firestore unread listeners in favor of a cached server route (`/api/inbox/unread-counts`).
2. **Sprint 2: High-Traffic Moderator Cockpit**
   * Refactor [moderator-performance/page.tsx](file:///src/app/dashboard/moderator-performance/page.tsx) and [cockpit-tabs.tsx](file:///src/app/dashboard/moderator-performance/_components/cockpit-tabs.tsx).
   * Replace hardcoded SVG hex constants `C = { ... }` with CSS variable getters.
   * Standardize all table cells using compact desktop density (`h-9` rows, tabular numerals).
3. **Sprint 3: Root Dashboard & Moderator Dashboard**
   * Refactor [moderator-dashboard.tsx](file:///src/components/dashboard/moderator-dashboard.tsx): eliminate the unbounded client-side `tasks` listener. Point data collection to `/api/dashboard/moderator-overview?month=YYYY-MM`.
   * Standardize KPI blocks to `KpiTile` and replace all divergent currency strings with `<MoneyText />`.
4. **Sprint 4: Multi-Brand System Foundation**
   * Implement the `getBrandStyles` dynamic contrast utility.
   * Build the Brand Tag system and Form Builder schema renderer ahead of the upcoming orders module.


