'use client';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, Cell, ReferenceLine, LabelList } from 'recharts';
import { isMeasuredNumber } from '@/lib/moderator-metric-display';
import type { ModeratorCockpitRow } from '@/lib/server/moderator-cockpit';
const C = { pos: 'hsl(var(--success))', neg: 'hsl(var(--danger))', vol: 'hsl(var(--primary))', warn: 'hsl(var(--warning))', muted: 'hsl(var(--text-muted))', grid: 'hsl(var(--border) / 0.4)' };
const egp = (n: number) => (Number.isFinite(n) ? '\u200E' + Math.round(n).toLocaleString('en-US') + '\u200E\u00A0ج' : '—');
const num = (n: number) => (Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '—');
function ChartTip({ active, payload, label, fmt }: { active?: boolean; payload?: Array<{ name: string; value: number | null; color?: string }>; label?: string; fmt: (v: number, name: string) => string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-border/60 bg-popover text-text px-3 py-2 text-xs shadow-md" dir="rtl">
      <div className="mb-1 font-semibold">{label}</div>
      {payload.flatMap((p) => isMeasuredNumber(p.value) ? [<div key={p.name} className="flex items-center gap-2 tabular-nums"><span className="h-2 w-2 rounded-full" style={{ background: p.color }} />{p.name}: {fmt(p.value, p.name)}</div>] : [])}
    </div>
  );
}

const axisTick = { fontSize: 11, fill: C.muted };
// أسماء المودريتورز على المحور: لون النص الأساسي (مش الرمادي الباهت) + قصّ الطويل
const nameTick = { fontSize: 12, fill: 'currentColor' };
const shortName = (v: unknown) => { const t = String(v ?? ''); return t.length > 16 ? `${t.slice(0, 15)}…` : t; };
type ChartClick = { activePayload?: Array<{ payload: { uid?: string } }> } | null | undefined;
const pickFromChart = (s: unknown, onPick: (uid: string) => void) => { const uid = (s as ChartClick)?.activePayload?.[0]?.payload?.uid; if (uid) onPick(uid); };

export function CompanyChart({ chartRows, onPick, netKey }: { chartRows: {uid: string; name: string; revenue: number; net: number}[]; onPick: (uid: string) => void; netKey: string }) {
  return (<ResponsiveContainer width="100%" height={Math.max(220, chartRows.length * 44)}>
              <BarChart data={chartRows} layout="vertical" margin={{ left: 24, right: 8, top: 4, bottom: 4 }} barGap={2} barCategoryGap="28%" onClick={(s) => pickFromChart(s, onPick)}>
                <CartesianGrid horizontal={false} strokeDasharray="3 3" stroke={C.grid} />
                <XAxis type="number" reversed domain={[(min: number) => Math.min(0, min), (max: number) => Math.max(0, max)]} tick={axisTick} tickFormatter={(v) => `${Math.round(Number(v) / 1000)}k`} axisLine={false} tickLine={false} />
                <YAxis dataKey="name" type="category" orientation="right" tick={nameTick} tickFormatter={shortName} width={140} axisLine={false} tickLine={false} />
                <Tooltip cursor={{ fill: 'hsl(var(--muted) / 0.2)' }} content={<ChartTip fmt={(v) => egp(v)} />} />
                <ReferenceLine x={0} stroke={C.muted} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="revenue" name="الإيراد" fill={C.vol} radius={[4, 0, 0, 4]} className="cursor-pointer" />
                <Bar dataKey="net" name={netKey} fill={C.pos} radius={[4, 0, 0, 4]} className="cursor-pointer">
                  {chartRows.map((r) => <Cell key={r.uid} fill={r.net >= 0 ? C.pos : C.neg} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>);
}

export function CompareChart({ dataset, onPick, metric, barFill }: { dataset: {uid: string; name: string; v: number}[]; onPick: (uid: string) => void; metric: { key: string; label: string; fmt: (v: number) => string }; barFill: (v: number, i: number) => string }) {
  return (<ResponsiveContainer width="100%" height={Math.max(200, dataset.length * 36)}>
              <BarChart data={dataset} layout="vertical" margin={{ left: 88, right: 8, top: 4, bottom: 4 }} barCategoryGap="30%" onClick={(s) => pickFromChart(s, onPick)}>
                <CartesianGrid horizontal={false} strokeDasharray="3 3" stroke={C.grid} />
                <XAxis type="number" reversed tick={axisTick} axisLine={false} tickLine={false} />
                <YAxis dataKey="name" type="category" orientation="right" tick={nameTick} tickFormatter={shortName} width={140} axisLine={false} tickLine={false} />
                <Tooltip cursor={{ fill: 'hsl(var(--muted) / 0.2)' }} content={<ChartTip fmt={(v) => metric.fmt(v)} />} />
                {metric.key === 'net' && <ReferenceLine x={0} stroke={C.muted} />}
                <Bar dataKey="v" name={metric.label} radius={[4, 0, 0, 4]} className="cursor-pointer">
                  {dataset.map((d, i) => <Cell key={d.uid} fill={barFill(d.v, i)} />)}
                  <LabelList dataKey="v" position="right" formatter={(v: number) => (v ? metric.fmt(v) : '')} style={{ fontSize: 11, fill: 'currentColor' }} />
                </Bar>
              </BarChart>
            </ResponsiveContainer>);
}

export function OneChart({ m, conv, teamConv, ownResponseMinutes, teamRespMin, avg }: { m: ModeratorCockpitRow; conv: number | null; teamConv: number | null; ownResponseMinutes: number | null; teamRespMin: number | null; avg: (get: (r: ModeratorCockpitRow) => number) => number }) {
  return (<ResponsiveContainer width="100%" height={240}>
              <BarChart data={[
                { k: 'التحويل %', هو: conv, الفريق: teamConv },
                { k: 'الرد (د)', هو: ownResponseMinutes, الفريق: teamRespMin },
                { k: 'مهام', هو: m.tasks.count, الفريق: Math.round(avg((r) => r.tasks.count)) },
                { k: 'ساعات شاشة', هو: Math.round(m.attendance.onScreenHours), الفريق: Math.round(avg((r) => r.attendance.onScreenHours)) },
                { k: 'الإيراد (÷100)', هو: Math.round(m.tasks.revenue / 100), الفريق: Math.round(avg((r) => r.tasks.revenue) / 100) },
              ]} margin={{ left: 0, right: 8, top: 8 }} barCategoryGap="25%">
                <CartesianGrid vertical={false} strokeDasharray="3 3" stroke={C.grid} />
                <XAxis dataKey="k" tick={{ fontSize: 11, fill: 'currentColor' }} axisLine={false} tickLine={false} />
                <YAxis tick={axisTick} axisLine={false} tickLine={false} width={32} />
                <Tooltip cursor={{ fill: 'hsl(var(--muted) / 0.2)' }} content={<ChartTip fmt={(v) => v > 0 && v < 1 ? v.toFixed(2) : num(v)} />} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="هو" fill={C.vol} radius={[4, 4, 0, 0]} />
                <Bar dataKey="الفريق" fill={C.muted} fillOpacity={0.5} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>);
}
