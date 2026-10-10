export type KpiSource = 'measured' | 'manual' | 'default' | 'na';
export interface Provenance {
  source: KpiSource;
  enteredBy?: string | null;
  enteredAt?: string | null;
}
export function provenanceLabel(source: KpiSource): string {
  return { measured: '', manual: 'يدوي', default: 'افتراضي', na: 'لا ينطبق' }[source];
}
export function evidenceTime(value: unknown): string | null {
  const date = value instanceof Date ? value : typeof value === 'string' || typeof value === 'number'
    ? new Date(value) : value && typeof (value as { toDate?: unknown }).toDate === 'function'
      ? (value as { toDate(): Date }).toDate() : null;
  return date && Number.isFinite(date.getTime()) ? date.toISOString() : null;
}
export function manualProvenance(data: Record<string, any>, field: string): Provenance {
  const entry = data.provenance?.[field];
  // Older scalar inputs have only document-level attribution; preserve that evidence.
  return { source: 'manual', enteredBy: entry?.enteredBy ?? data.updatedBy ?? null, enteredAt: evidenceTime(entry?.enteredAt ?? data.updatedAt) };
}
