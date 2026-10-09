export function TrendSparkline({ values, label }: { values: (number | null)[]; label: string }) {
  const max = Math.max(1, ...values.map(v => v ?? 0));
  return <div role="img" aria-label={label + ': ' + values.map(v => v ?? '—').join('، ')} className="flex h-10 items-end gap-1">
    {values.map((v, i) => <span key={i} title={v === null ? 'لا توجد بيانات' : String(v)} className="w-3 rounded-t bg-primary" style={{ height: v === null ? 0 : Math.max(2, v / max * 100) + '%' }} />)}
  </div>;
}
