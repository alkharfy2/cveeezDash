// Small helpers for the academy simulation (server-side).
export interface SimTurn { role: 'customer' | 'trainee'; text: string; at: number; latencyMs?: number; }

export function formatHistory(turns: { role: string; text: string }[]): string {
  return turns.map((t) => `${t.role === 'customer' ? 'العميل' : 'المودريتور'}: ${t.text}`).join('\n');
}

export function avgLatency(turns: { role: string; latencyMs?: number }[]): number {
  const lats = turns
    .filter((t) => t.role === 'trainee' && typeof t.latencyMs === 'number')
    .map((t) => t.latencyMs as number);
  return lats.length ? Math.round(lats.reduce((a, b) => a + b, 0) / lats.length) : 0;
}
