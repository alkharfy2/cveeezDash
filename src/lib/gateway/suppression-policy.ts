export const SUPPRESSION_CODE = 'recipient_suppressed';
export const SUPPRESSION_REASON_AR = 'العميل طلب إيقاف الرسائل، ومينفعش تبعتله إلا لو كتب تاني';
export interface Suppression { suppressed: boolean; sinceMs: number | null; reasons: string[] }
export function suppressionMillis(value: unknown): number | null {
  let ms: unknown = value;
  if (value instanceof Date) ms = value.getTime();
  else if (value && typeof value === 'object') {
    const t = value as { toMillis?: () => number; seconds?: number; _seconds?: number };
    const seconds = t.seconds ?? t._seconds;
    ms = typeof t.toMillis === 'function' ? t.toMillis() : typeof seconds === 'number' ? seconds * 1000 : null;
  }
  return typeof ms === 'number' && Number.isFinite(ms) ? ms : null;
}
/** Missing opt-out clocks are strict: no finite inbound can prove it came later. */
export function evaluateSuppression(conversation: Record<string, unknown>, phoneRecords: Record<string, unknown>[] = [],
  campaign = false): Suppression {
  const reasons: string[] = [], clocks: number[] = [];
  const add = (reason: string, clock: unknown) => { reasons.push(reason); clocks.push(suppressionMillis(clock) ?? Number.MAX_SAFE_INTEGER); };
  const s = conversation.sanad as Record<string, unknown> | undefined;
  if (s?.stopInboundAtMs != null || s?.stopRequestedAtMs != null || s?.stopped === true || s?.stage === 'stopped') {
    add('sanad_stop', s.stopInboundAtMs ?? s.stopRequestedAtMs);
  }
  if (conversation.campaignOptedOut === true) add('campaign_opt_out', conversation.campaignOptedOutAt);
  if (conversation.optedOut === true) add('opted_out', conversation.optedOutAt);
  for (const record of phoneRecords) add('broadcast_opt_out', record.optedOutAt);
  const sinceMs = clocks.length ? Math.max(...clocks) : null;
  // Official lines persist the provider inbound clock as the service-window expiry minus 24h.
  const inbound = suppressionMillis(conversation.lastInboundAt)
    ?? ((suppressionMillis(conversation.serviceWindowExpiresAt) ?? 86_400_000) - 86_400_000);
  return { suppressed: sinceMs !== null && (campaign || inbound <= sinceMs), sinceMs, reasons: [...new Set(reasons)] };
}

