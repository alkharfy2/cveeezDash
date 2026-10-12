import type { DocumentData, Firestore, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { Timestamp } from 'firebase-admin/firestore';
import { hashPhone } from '../facebook-conversions';
import { safeNormalizePhone } from '../phone';
import { businessStartOfDayMsForYmd } from '../tz';
import { CLASSIFIED_SOURCES } from '../whatsapp/pipeline-stage';

/**
 * Monthly exclusion audience per brand (owner decision Oct-11 2026): people Meta should stop spending on.
 *   - «خسران»: a moderator classified the customer lost during the month.
 *   - «سؤال واحد ومردّش»: the customer wrote once (one burst, first 15 minutes), was answered, and never wrote again
 *     for 7+ days. Threads we started (campaigns) and buyers are never in it.
 * Only hashed phones leave the server (Meta's PHONE_SHA256), for the CSV and for the audience upload.
 */
export type ExclusionReason = 'lost' | 'one_question' | 'unqualified';
export interface ExclusionEntry {
  conversationId: string; channel: 'gateway' | 'official'; name: string; phoneLast4: string; phoneHash: string;
  at: number; reason: ExclusionReason; detail: string | null;
}
export interface ExclusionReport { brandId: string; month: string; lost: ExclusionEntry[]; oneQuestion: ExclusionEntry[]; unqualified: ExclusionEntry[]; scanned: number; checkedThreads: number; truncated: boolean }

const SILENT_MS = 7 * 86_400_000;
const FIRST_BURST_MS = 15 * 60_000;
/** Threads whose messages are read per report (each costs a few reads) — bounded so one click never spikes. */
const MAX_CANDIDATES = 1200;
const READ_BATCH = 25;
const SOURCES = [
  { channel: 'gateway' as const, conversations: 'gateway_conversations', messages: 'gateway_messages' },
  { channel: 'official' as const, conversations: 'whatsapp_conversations', messages: 'whatsapp_messages' },
];

const ms = (v: unknown): number => typeof v === 'number' ? v
  : v && typeof (v as { toMillis?: unknown }).toMillis === 'function' ? (v as { toMillis(): number }).toMillis() : 0;

export function monthBounds(month: string): [number, number] {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new RangeError('الشهر بالشكل YYYY-MM');
  const [y, m] = month.split('-').map(Number);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  return [businessStartOfDayMsForYmd(month + '-01'), businessStartOfDayMsForYmd(next + '-01')];
}

function entry(doc: QueryDocumentSnapshot, channel: ExclusionEntry['channel'], reason: ExclusionReason, at: number, detail: string | null): ExclusionEntry | null {
  const c = doc.data();
  const e164 = safeNormalizePhone(typeof c.clientPhone === 'string' ? c.clientPhone : undefined);
  if (!e164) return null; // a hidden-number (lid / username) customer cannot be matched by Meta
  const name = typeof c.clientName === 'string' && !/^[+\d\s()-]+$/.test(c.clientName) ? c.clientName.slice(0, 60) : '';
  return { conversationId: doc.id, channel, name, phoneLast4: e164.slice(-4), phoneHash: hashPhone(e164), at, reason, detail };
}

/** The official line belongs to cveeez; gateway threads carry their brand. */
const belongs = (c: DocumentData, channel: ExclusionEntry['channel'], brandId: string) =>
  channel === 'official' ? brandId === 'cveeez' : c.brandId === brandId;

/** Wrote once, got an answer, then silence — decided from the thread's own messages. */
export function isOneQuestion(messages: { direction?: unknown; timestamp?: unknown }[]): boolean {
  const sorted = messages.map(m => ({ dir: m.direction, at: ms(m.timestamp) })).filter(m => m.at > 0).sort((a, b) => a.at - b.at);
  if (!sorted.length || sorted[0].dir !== 'inbound') return false; // we started it (campaign / outreach)
  const firstAt = sorted[0].at;
  const inbound = sorted.filter(m => m.dir === 'inbound');
  if (inbound.some(m => m.at - firstAt > FIRST_BURST_MS)) return false; // came back later = a real conversation
  return sorted.some(m => m.dir === 'outbound' && m.at >= inbound[inbound.length - 1].at);
}

export async function buildExclusionReport(db: Firestore, brandId: string, month: string, now = Date.now()): Promise<ExclusionReport> {
  const [start, end] = monthBounds(month);
  const report: ExclusionReport = { brandId, month, lost: [], oneQuestion: [], unqualified: [], scanned: 0, checkedThreads: 0, truncated: false };
  const seen = new Set<string>();
  const add = (list: ExclusionEntry[], e: ExclusionEntry | null) => { if (e && !seen.has(e.phoneHash)) { seen.add(e.phoneHash); list.push(e); } };

  for (const src of SOURCES) {
    if (src.channel === 'official' && brandId !== 'cveeez') continue;
    // «خسران» — the moderator's call (the old migration's values carry no source and are not used).
    const lost = await db.collection(src.conversations).where('stageOverride', '==', 'lost').get();
    for (const doc of lost.docs) {
      const c = doc.data();
      const at = ms(c.stageOverrideAt);
      if (c.stageSource !== 'moderator' || !belongs(c, src.channel, brandId) || at < start || at >= end) continue;
      add(report.lost, entry(doc, src.channel, 'lost', at, typeof c.lostReason === 'string' ? c.lostReason : null));
    }
  }
  // «غير مهم» — the AI's call after the brand's hours with no moderator classification (ai-stage-decide.ts). Gateway only:
  // that is where the AI decides. Never sent to Meta as an event (owner choice أ) — the exclusion audience only.
  // `leadUnqualifiedAt` is written only on that verdict, so the month's range reads exactly those threads.
  const weak = await db.collection('gateway_conversations')
    .where('leadUnqualifiedAt', '>=', Timestamp.fromMillis(start)).where('leadUnqualifiedAt', '<', Timestamp.fromMillis(end)).get();
  for (const doc of weak.docs) {
    const c = doc.data();
    const at = ms(c.leadUnqualifiedAt);
    const tags = Array.isArray(c.tags) ? c.tags : [];
    // A buyer, or anyone a moderator classified since, is never excluded.
    if (c.leadQuality !== 'unqualified' || c.brandId !== brandId || c.stageSource || c.ownerLocked === true || tags.includes('purchased') || tags.includes('completed')) continue;
    add(report.unqualified, entry(doc, 'gateway', 'unqualified', at, typeof c.leadQualityReason === 'string' ? c.leadQualityReason : null));
  }
  for (const src of SOURCES) {
    if (src.channel === 'official' && brandId !== 'cveeez') continue;
    const snap = await db.collection(src.conversations)
      .where('firstMessageAt', '>=', Timestamp.fromMillis(start)).where('firstMessageAt', '<', Timestamp.fromMillis(end)).get();
    report.scanned += snap.size;
    const all = snap.docs.filter(doc => {
      const c = doc.data();
      const tags = Array.isArray(c.tags) ? c.tags : [];
      return belongs(c, src.channel, brandId) && c.lastMessageDirection === 'outbound' && now - ms(c.lastMessageAt) >= SILENT_MS
        && c.ownerLocked !== true && !tags.includes('purchased') && !tags.includes('completed')
        && !(CLASSIFIED_SOURCES.includes(String(c.stageSource)) && c.stageOverride === 'thinking')
        // ≥2: a question and an answer. A campaign nobody answered is a single outbound message (1,427 of September's
        // 1,847 gateway threads) and is never worth reading.
        && (Number(c.messageCount) || 0) >= 2 && (Number(c.messageCount) || 0) <= 12
        && !!safeNormalizePhone(typeof c.clientPhone === 'string' ? c.clientPhone : undefined);
    });
    if (all.length > MAX_CANDIDATES - report.checkedThreads) report.truncated = true;
    const candidates = all.slice(0, Math.max(0, MAX_CANDIDATES - report.checkedThreads));
    report.checkedThreads += candidates.length;
    // Read in parallel batches: one query per thread, a few documents each.
    for (let i = 0; i < candidates.length; i += READ_BATCH) {
      const batch = candidates.slice(i, i + READ_BATCH);
      const threads = await Promise.all(batch.map(doc => db.collection(src.messages).where('conversationId', '==', doc.id).select('direction', 'timestamp').limit(13).get()));
      threads.forEach((msgs, j) => {
        const doc = batch[j];
        if (isOneQuestion(msgs.docs.map(m => m.data()))) add(report.oneQuestion, entry(doc, src.channel, 'one_question', ms(doc.data().firstMessageAt), null));
      });
    }
  }
  report.lost.sort((a, b) => b.at - a.at);
  report.oneQuestion.sort((a, b) => b.at - a.at);
  report.unqualified.sort((a, b) => b.at - a.at);
  return report;
}

/** Meta's customer-list file: one SHA-256 phone per row under the `phone` header. */
export function exclusionCsv(report: ExclusionReport): string {
  return ['phone', ...[...report.lost, ...report.oneQuestion, ...report.unqualified].map(e => e.phoneHash)].join('\n') + '\n';
}
