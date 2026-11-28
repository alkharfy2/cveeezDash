/** Legacy real records omit the marker; only an explicit true denotes simulator supply. */
export function jobVisible(job: { synthetic?: unknown } | undefined, includeSynthetic = false): boolean {
  return !!job && (job.synthetic !== true || includeSynthetic);
}

/** Test subscriptions on the gateway still use real supply. Fixtures belong to the simulator only. */
export function simulatorJobScope(scope: string, transport: unknown): boolean {
  return scope === 'test' && transport === 'sim';
}
