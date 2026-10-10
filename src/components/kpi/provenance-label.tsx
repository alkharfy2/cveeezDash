import { provenanceLabel, type Provenance } from '@/lib/kpi/provenance';
export function ProvenanceLabel({ source, enteredBy, enteredAt }: Provenance) {
  const label = provenanceLabel(source);
  return label ? <span className="ms-2 text-xs text-text-muted" title={source === 'manual' ? ['أدخلها: ' + (enteredBy ?? 'غير مسجل'), enteredAt ?? 'التاريخ غير مسجل'].join(' — ') : undefined}>{label}</span> : null;
}
