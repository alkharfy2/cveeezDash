import { classifyActor } from './kpi/actor';

export interface ExportEpisode {
  startMs: number;
  firstInboundMs: number;
  clockStartMs: number;
  replyAtMs?: number;
  replierUid?: string;
  collection: string;
  conversationId: string;
  superseded?: boolean;
}
/** Clock start is for KPI latency, not the beginning of the customer context. */
export function episodeExportBounds(event: ExportEpisode, fromMs: number, toMs: number): [number, number] | null {
  if (event.superseded || !Number.isFinite(event.firstInboundMs) || !Number.isFinite(event.replyAtMs)) return null;
  const from = Math.max(fromMs, event.firstInboundMs);
  const to = Math.min(toMs, event.replyAtMs!);
  return from <= to ? [from, to] : null;
}
export function exportSender(message: Record<string, unknown>, names: ReadonlyMap<string, string>): { actorKind: string; sentBy: string; sentByName: string } {
  const sentBy = String(message.sentBy || (message.metadata as { sentBy?: string })?.sentBy || '');
  const actorKind = classifyActor({ direction: String(message.direction || ''), sentBy, automated: message.automated === true });
  const sentByName = message.direction === 'inbound' ? 'العميل'
    : String(message.sentByName || names.get(sentBy) || sentBy || 'غير منسوب');
  return { actorKind, sentBy, sentByName };
}
export function csvRow(values: readonly unknown[]): string {
  return values.map(value => {
    let text = String(value ?? '');
    // Prevent spreadsheet formulas while retaining the original stored data.
    if (/^[=+@-]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  }).join(',') + '\r\n';
}
