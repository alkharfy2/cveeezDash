import type { Firestore } from 'firebase-admin/firestore';
import { SANAD_CONVERSATIONS_COLLECTION, SANAD_FUNNEL_EVENTS_COLLECTION } from './store';
import type { FunnelEventName, TransportId } from './types';

export const FUNNEL_REPORT_STEPS = [
  'started', 'ad_lead', 'routed_job', 'routed_cv', 'consent_granted', 'consent_refused', 'cv_received',
  'card_shown', 'card_confirmed', 'preview_shown', 'preview_none', 'preview_used_before',
  'subscribe_requested', 'activated', 'renewed', 'expired', 'onboarding_done', 'interview_answer_failed', 'erased', 'stopped',
] as const satisfies readonly FunnelEventName[];
type ReportEvent = { convId: string; name: FunnelEventName; atMs: number; transport?: TransportId; test?: boolean };
export interface FunnelSummary {
  counts: Record<(typeof FUNNEL_REPORT_STEPS)[number], number>;
  mediansMs: {
    consentToCv: number | null; cvToCard: number | null; cardToPreview: number | null;
    previewToSubscribe: number | null; subscribeToActivation: number | null;
  };
  previewWithin5Min: number | null;
  cvRouteShare: number | null;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

export function summarizeFunnel(events: ReportEvent[]): FunnelSummary {
  const conversations = new Map<string, Partial<Record<FunnelEventName, number>>>();
  for (const event of events) {
    const first = conversations.get(event.convId) ?? {};
    first[event.name] = Math.min(first[event.name] ?? Infinity, event.atMs);
    conversations.set(event.convId, first);
  }
  const counts = Object.fromEntries(FUNNEL_REPORT_STEPS.map(name => [name, 0])) as FunnelSummary['counts'];
  const gaps: Record<keyof FunnelSummary['mediansMs'], number[]> = {
    consentToCv: [], cvToCard: [], cardToPreview: [], previewToSubscribe: [], subscribeToActivation: [],
  };
  let within = 0;
  for (const first of conversations.values()) {
    for (const name of FUNNEL_REPORT_STEPS) if (first[name] !== undefined) counts[name]++;
    const preview = Math.min(first.preview_shown ?? Infinity, first.preview_none ?? Infinity);
    const pair = (key: keyof typeof gaps, start: number | undefined, end: number | undefined) => {
      // A CV can arrive before consent; such a pair has no forward gap on this clock.
      if (start !== undefined && end !== undefined && Number.isFinite(end) && end >= start) gaps[key].push(end - start);
    };
    pair('consentToCv', first.consent_granted, first.cv_received);
    pair('cvToCard', first.cv_received, first.card_shown);
    pair('cardToPreview', first.card_confirmed, preview);
    pair('previewToSubscribe', first.preview_shown, first.subscribe_requested);
    pair('subscribeToActivation', first.subscribe_requested, first.activated);
    if (first.card_confirmed !== undefined && preview >= first.card_confirmed && preview - first.card_confirmed <= 300_000) within++;
  }
  return { counts, mediansMs: {
    consentToCv: median(gaps.consentToCv), cvToCard: median(gaps.cvToCard), cardToPreview: median(gaps.cardToPreview),
    previewToSubscribe: median(gaps.previewToSubscribe), subscribeToActivation: median(gaps.subscribeToActivation),
  }, previewWithin5Min: counts.card_confirmed ? within / counts.card_confirmed : null,
  cvRouteShare: counts.started ? counts.routed_cv / counts.started : null };
}

export async function loadFunnelEvents(db: Firestore, fromMs: number, toMs: number, limit = 5000,
  scope?: 'live' | 'test'): Promise<ReportEvent[]> {
  const snap = await db.collection(SANAD_FUNNEL_EVENTS_COLLECTION).where('atMs', '>=', fromMs).where('atMs', '<', toMs)
    .select('convId', 'name', 'atMs', 'transport', 'test').limit(limit).get();
  const events = snap.docs.map(doc => doc.data() as ReportEvent);
  if (!scope) return events;
  // Events carry transport; older events can use the conversation. Gateway staff tests also carry a
  // subscription.test marker, including expired tests. Never infer live traffic from an unknown transport.
  const ids = [...new Set(events.map(e => e.convId))], scopes = new Map<string, { transport?: TransportId; test: boolean }>();
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const rows = await db.getAll(...chunk.flatMap(id => [db.doc(`${SANAD_CONVERSATIONS_COLLECTION}/${id}`), db.doc(`sanad_subscriptions/${id}`)]),
      { fieldMask: ['transport', 'test', 'state.synthetic'] });
    chunk.forEach((id, n) => {
      const conv = rows[n * 2].data(), sub = rows[n * 2 + 1].data();
      scopes.set(id, { transport: conv?.transport, test: conv?.test === true || conv?.state?.synthetic === true || sub?.test === true });
    });
  }
  return events.filter(event => {
    const conv = scopes.get(event.convId)!;
    const test = event.transport === 'sim' || conv.transport === 'sim' || event.test === true || conv.test;
    return scope === 'test' ? test : !test && (event.transport === 'gateway' || conv.transport === 'gateway');
  });
}
