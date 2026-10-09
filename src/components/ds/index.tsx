import type { ElementType, Key, ReactNode } from 'react';
import { cn } from '@/lib/utils';

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return <header className="flex flex-wrap items-start justify-between gap-3 text-start text-text"><div><h1 className="text-2xl font-bold">{title}</h1>{description && <p className="mt-1 text-sm text-text-muted">{description}</p>}</div>{actions}</header>;
}

export function Section({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return <section className={cn('space-y-3 rounded-lg border border-border bg-surface p-4 text-start text-text', className)}><h2 className="font-semibold">{title}</h2>{children}</section>;
}

export function StatCard({ value, label, delta, helpTooltip }: { value: string | number; label: string; delta?: { value: number; label?: string; isInverse?: boolean }; helpTooltip?: string }) {
  const positive = delta && (delta.isInverse ? delta.value < 0 : delta.value > 0);
  return <div className="rounded-lg border border-border bg-surface p-4 text-start text-text"><p className="text-sm text-text-muted">{label}{helpTooltip && <span className="ms-2 cursor-help" title={helpTooltip} aria-label={helpTooltip}>ⓘ</span>}</p><p className="text-2xl font-semibold tabular-nums"><bdi>{value}</bdi></p>{delta && <p className={delta.value === 0 ? 'text-text-muted' : positive ? 'text-success' : 'text-danger'}><bdi className="tabular-nums">{delta.value > 0 ? '+' : ''}{delta.value}%</bdi> {delta.label}</p>}</div>;
}

export type DataColumn<T> = { header: ReactNode; cell: (row: T) => ReactNode; key?: string };
export function DataTable<T>({ columns, data, loading, emptyState, mobileCardFallback, rowKey, rowClassName, onRowClick }: { columns: DataColumn<T>[]; data: T[]; loading?: boolean; emptyState?: ReactNode; mobileCardFallback?: (row: T) => ReactNode; rowKey?: (row: T) => Key; rowClassName?: (row: T) => string; onRowClick?: (row: T) => void }) {
  return <div className="text-start text-text" aria-busy={loading || false}>{loading && <p role="status" className="p-4 text-text-muted">جاري التحميل…</p>}{mobileCardFallback && <div className="space-y-3 md:hidden">{data.map((row, i) => <div key={rowKey ? rowKey(row) : i} className={rowClassName?.(row)}>{mobileCardFallback(row)}</div>)}</div>}<div className={cn('max-h-[70vh] overflow-auto rounded-lg border border-border bg-surface', mobileCardFallback && 'hidden md:block')}><table className="w-full text-start tabular-nums"><thead className="sticky top-0 z-10 bg-surface"><tr>{columns.map((c, i) => <th key={c.key ?? i} scope="col" className="h-9 px-2 text-start text-sm font-medium text-text-muted">{c.header}</th>)}</tr></thead><tbody>{data.map((row, i) => <tr key={rowKey ? rowKey(row) : i} onClick={onRowClick ? event => { if (!(event.target as HTMLElement).closest('a, button, input, select, textarea')) onRowClick(row); } : undefined} className={cn("h-9 border-t border-border", rowClassName?.(row))}>{columns.map((c, j) => <td key={c.key ?? j} className="px-2 py-1">{c.cell(row)}</td>)}</tr>)}</tbody></table></div>{!loading && !data.length && (emptyState ?? <p className="p-4 text-text-muted">لا توجد بيانات</p>)}</div>;
}

export function FilterBar({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-end gap-4 rounded-lg border border-border bg-surface p-4 text-start text-text">{children}</div>;
}

export function EmptyState({ icon: Icon, title, description, action }: { icon: ElementType; title: string; description: string; action?: ReactNode }) {
  return <div className="flex flex-col items-center gap-2 p-4 text-center text-text"><Icon className="h-5 w-5 text-text-muted" aria-hidden="true" /><h3 className="font-semibold">{title}</h3><p className="text-sm text-text-muted">{description}</p>{action}</div>;
}

export function StatusBadge({ label, variant = 'default' }: { label: string; variant: 'default' | 'success' | 'warning' | 'danger' | 'info' }) {
  const tones = { default: 'text-text-muted', success: 'text-success', warning: 'text-warning', danger: 'text-danger', info: 'text-info' };
  return <span className={cn('inline-flex rounded-full border border-current bg-surface px-2 py-0.5 text-xs font-medium', tones[variant])}>{label}</span>;
}

export function MoneyText({ amount, currency = 'ج' }: { amount?: number | null; currency?: string }) {
  if (amount == null || Number.isNaN(amount)) return <span className="whitespace-nowrap tabular-nums">—</span>;
  return <span className="whitespace-nowrap tabular-nums"><bdi dir="ltr">{amount.toLocaleString('en-US', { maximumFractionDigits: 20 })}</bdi> {currency}</span>;
}

export function DurationText({ seconds, compact = false }: { seconds?: number | null; compact?: boolean }) {
  if (seconds == null || Number.isNaN(seconds)) return <bdi className="tabular-nums">—</bdi>;
  const value = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(value / 60);
  const remainder = value % 60;
  return <bdi dir={compact ? 'ltr' : 'rtl'} className="tabular-nums">{compact ? minutes + ':' + String(remainder).padStart(2, '0') : minutes + ' دقيقة و' + remainder + ' ثانية'}</bdi>;
}

export { StateViews } from './state-views';

export { TrendSparkline } from './trend-sparkline';
export { EntityDrawer } from './entity-drawer';
