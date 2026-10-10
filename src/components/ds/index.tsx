import type { ElementType, Key, ReactNode } from 'react';
import { cn } from '@/lib/utils';

export function PageHeader({ title, description, actions }: { title: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  return <header className="flex flex-wrap items-start justify-between gap-3 text-start text-text"><div><h1 className="text-2xl font-bold">{title}</h1>{description && <p className="mt-1 text-sm text-text-muted">{description}</p>}</div>{actions}</header>;
}

export function Section({ title, children, className }: { title: ReactNode; children: ReactNode; className?: string }) {
  return <section className={cn('space-y-3 rounded-lg border border-border bg-surface p-4 text-start text-text', className)}><h2 className="font-semibold">{title}</h2>{children}</section>;
}

export function StatCard({ value, label, delta, helpTooltip, variant = 'default', icon, footer }: { value: ReactNode; footer?: ReactNode; label: ReactNode; delta?: { value: number; label?: string; isInverse?: boolean }; helpTooltip?: string; variant?: 'violet' | 'emerald' | 'orange' | 'yellow' | 'default'; icon?: ReactNode }) {
  const tones = {
    default: 'border-border bg-surface text-text',
    violet: 'border-violet-100 bg-violet-50 text-violet-900 dark:border-violet-500/20 dark:bg-violet-900/10 dark:text-violet-100',
    emerald: 'border-emerald-100 bg-success/10 text-emerald-900 dark:border-emerald-500/20 dark:bg-success/10 dark:text-emerald-100',
    orange: 'border-orange-100 bg-orange-50 text-orange-900 dark:border-orange-500/20 dark:bg-orange-900/10 dark:text-orange-100',
    yellow: 'border-yellow-100 bg-yellow-50 text-yellow-900 dark:border-yellow-500/20 dark:bg-yellow-900/10 dark:text-yellow-100',
  };
  const positive = delta && (delta.isInverse ? delta.value < 0 : delta.value > 0);
  if (variant === 'default' && !icon) {
    return <div className="rounded-lg border border-border bg-surface p-4 text-start text-text"><p className="text-sm text-text-muted">{label}{helpTooltip && <span className="ms-2 cursor-help" title={helpTooltip} aria-label={helpTooltip}>ⓘ</span>}</p><p className="text-2xl font-semibold tabular-nums"><bdi>{value}</bdi></p>{delta && <p className={delta.value === 0 ? 'text-text-muted' : positive ? 'text-success' : 'text-danger'}><bdi className="tabular-nums">{delta.value > 0 ? '+' : ''}{delta.value}%</bdi> {delta.label}</p>}{footer && <div className="mt-3 text-xs">{footer}</div>}</div>;
  }
  return <div className={cn(variant === 'default' ? 'rounded-lg p-4' : 'group rounded-2xl p-5 shadow-sm transition-all hover:-translate-y-1 hover:shadow-md', 'border text-start', tones[variant])}><div className="flex items-start justify-between gap-2"><p className="text-sm font-bold">{label}{helpTooltip && <span className="ms-2 cursor-help" title={helpTooltip} aria-label={helpTooltip}>ⓘ</span>}</p>{icon && <span className="rounded-xl bg-surface/60 dark:bg-surface/10 p-2" aria-hidden="true">{icon}</span>}</div><p className="mt-2 text-2xl font-semibold tabular-nums"><bdi>{value}</bdi></p>{delta && <p className={cn('mt-3 flex flex-wrap items-center gap-1 text-xs', delta.value === 0 ? 'text-text-muted' : positive ? 'text-success' : 'text-danger')}><bdi className="tabular-nums">{delta.value > 0 ? '+' : ''}{delta.value}%</bdi> {delta.label}</p>}{footer && <div className="mt-3 text-xs">{footer}</div>}</div>;
}

export type DataColumn<T> = { header: ReactNode; cell: (row: T) => ReactNode; key?: string };
export function DataTable<T>({ columns, data, loading, emptyState, mobileCardFallback, rowKey, rowClassName, onRowClick }: { columns: DataColumn<T>[]; data: T[]; loading?: boolean; emptyState?: ReactNode; mobileCardFallback?: (row: T) => ReactNode; rowKey?: (row: T) => Key; rowClassName?: (row: T) => string; onRowClick?: (row: T) => void }) {
  return <div className="text-start text-text" aria-busy={loading || false}>{loading && <p role="status" className="p-4 text-text-muted">جاري التحميل…</p>}{mobileCardFallback && <div className="space-y-3 md:hidden">{data.map((row, i) => <div key={rowKey ? rowKey(row) : i} className={rowClassName?.(row)}>{mobileCardFallback(row)}</div>)}</div>}<div className={cn('max-h-[70vh] overflow-auto rounded-lg border border-border bg-surface [[data-ds-redesign]_&]:rounded-2xl [[data-ds-redesign]_&]:shadow-sm', mobileCardFallback && 'hidden md:block')}><table className="w-full text-start tabular-nums"><thead className="sticky top-0 z-10 bg-surface [[data-ds-redesign]_&]:bg-slate-50 dark:[[data-ds-redesign]_&]:bg-slate-900"><tr>{columns.map((c, i) => <th key={c.key ?? i} scope="col" className="h-9 px-2 text-start text-sm font-medium text-text-muted [[data-ds-redesign]_&]:px-6 [[data-ds-redesign]_&]:py-4 [[data-ds-redesign]_&]:text-xs [[data-ds-redesign]_&]:font-bold">{c.header}</th>)}</tr></thead><tbody>{data.map((row, i) => <tr key={rowKey ? rowKey(row) : i} onClick={onRowClick ? event => { if (!(event.target as HTMLElement).closest('a, button, input, select, textarea')) onRowClick(row); } : undefined} className={cn("h-9 border-t border-border", rowClassName?.(row))}>{columns.map((c, j) => <td key={c.key ?? j} className="px-2 py-1 [[data-ds-redesign]_&]:px-6 [[data-ds-redesign]_&]:py-4">{c.cell(row)}</td>)}</tr>)}</tbody></table></div>{!loading && !data.length && (emptyState ?? <p className="p-4 text-text-muted">لا توجد بيانات</p>)}</div>;
}

export function FilterBar({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-end gap-4 rounded-lg border border-border bg-surface p-4 text-start text-text">{children}</div>;
}

export function EmptyState({ icon: Icon, title, description, action }: { icon: ElementType; title: string; description: string; action?: ReactNode }) {
  return <div className="flex flex-col items-center gap-2 p-4 text-center text-text"><Icon className="h-5 w-5 text-text-muted" aria-hidden="true" /><h3 className="font-semibold">{title}</h3><p className="text-sm text-text-muted">{description}</p>{action}</div>;
}

export function StatusBadge({ label, variant = 'default' }: { label: ReactNode; variant: 'default' | 'success' | 'warning' | 'danger' | 'info' }) {
  const tones = { default: 'bg-muted/20 text-text-muted', success: 'bg-success/10 text-success [[data-ds-redesign]_&]:bg-green-100 [[data-ds-redesign]_&]:text-green-700 dark:[[data-ds-redesign]_&]:bg-green-900/30 dark:[[data-ds-redesign]_&]:text-green-400', warning: 'bg-warning/10 text-warning [[data-ds-redesign]_&]:bg-orange-100 [[data-ds-redesign]_&]:text-orange-700 dark:[[data-ds-redesign]_&]:bg-orange-900/30 dark:[[data-ds-redesign]_&]:text-orange-400', danger: 'bg-danger/10 text-danger [[data-ds-redesign]_&]:bg-red-100 [[data-ds-redesign]_&]:text-red-700 dark:[[data-ds-redesign]_&]:bg-red-900/30 dark:[[data-ds-redesign]_&]:text-red-400', info: 'bg-info/10 text-info [[data-ds-redesign]_&]:bg-blue-100 [[data-ds-redesign]_&]:text-blue-700 dark:[[data-ds-redesign]_&]:bg-blue-900/30 dark:[[data-ds-redesign]_&]:text-blue-400' };
  return <span className={cn('inline-flex rounded-full border border-current bg-surface px-2 py-0.5 text-xs font-medium', tones[variant])}>{label}</span>;
}

export function MoneyText({ amount, currency = 'ج' }: { amount?: number | null; currency?: string }) {
  if (amount == null || Number.isNaN(amount)) return <span className="whitespace-nowrap tabular-nums">—</span>;
  return <span className="whitespace-nowrap tabular-nums"><bdi dir="ltr">{amount.toLocaleString('en-US', { maximumFractionDigits: 20 })}</bdi> {currency}</span>;
}

export function DurationText({ seconds, compact = false }: { seconds?: number | null; compact?: boolean }) {
  if (seconds == null || Number.isNaN(seconds)) return <bdi className="tabular-nums">—</bdi>;
  const value = Math.max(0, Math.round(seconds));
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  const remainder = value % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  // From an hour up: hours + minutes («17 ساعة و27 دقيقة», «17:27:05») instead of «1047 دقيقة و32 ثانية».
  // From two days up: days + hours («189 يوم و7 ساعة») — «4543 ساعة» can't be read at a glance.
  const text = compact
    ? (hours ? hours + ':' + pad(minutes) + ':' + pad(remainder) : minutes + ':' + pad(remainder))
    : hours >= 48 ? Math.floor(hours / 24) + ' يوم و' + (hours % 24) + ' ساعة'
    : (hours ? hours + ' ساعة و' + minutes + ' دقيقة' : minutes + ' دقيقة و' + remainder + ' ثانية');
  return <bdi dir={compact ? 'ltr' : 'rtl'} className="tabular-nums">{text}</bdi>;
}

export { StateViews } from './state-views';

export { TrendSparkline } from './trend-sparkline';
export { EntityDrawer } from './entity-drawer';
export { fmtNumber, fmtMoney, fmtDuration, fmtDate } from './formatters';
