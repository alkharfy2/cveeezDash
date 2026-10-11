import type { Actor } from './actor';

export interface ShiftWindow {
  startMs: number;
  endMs: number;
}
export interface EpisodeMessage {
  id: string;
  direction: string;
  atMs: number;
  seenMs?: number;
  actor: Actor;
  uid?: string;
  textLength: number;
  text?: string;
  contentType: string;
  assignedAtMs?: number;
  assigneeUid?: string;
}
export interface Episode {
  episodeId: string;
  startMs: number;
  firstInboundMs: number;
  clockStartMs: number;
  replyAtMs?: number;
  replierUid?: string;
  waitSec?: number;
  excluded?: 'ai_first_off_shift' | 'unattributed';
  unanswered: boolean;
  placeholders: number;
  aiReplied: boolean;
  assigneeUid?: string;
  placeholderUids: Record<string, number>;
}
export const DEFAULT_PLACEHOLDER_PHRASES = ['ثواني', 'لحظة', 'لحظات', 'ثانية واحدة', 'حاضر ثواني'];
export function normalizeArabic(s: string): string {
  return s.trim().replace(/[\u064B-\u065F\u0670ـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(
    /[.!،؟?]/g,
    ''
  ).replace(
    /\s+/g,
    ' '
  ).toLowerCase();
}
export function computeEpisodes(messages: EpisodeMessage[], shiftWindowFor: (uid: string, atMs: number) => ShiftWindow | null, opts: {
  episodeGapMs?: number;
  placeholderMaxLen?: number;
  placeholderPhrases?: string[];
  /** §5.4: when the conversation reached `uid` between `fromMs` and `toMs` (a transfer), if known. */
  assignedAtFor?: (uid: string, fromMs: number, toMs: number) => number | undefined;
  /**
   * §5 indicator 6 («داخل شيفتها بس»): for a reply sent OUTSIDE her shift, the on-shift part of the wait and where it
   * starts (see `lastShiftWait`). `undefined` = she has no schedule at all, so the wall-clock wait is kept.
   */
  offShiftWait?: (uid: string, fromMs: number, toMs: number) => { ms: number; firstMs: number | null } | undefined;
} = {}): Episode[] {
  const out: Episode[] = [];
  let current: Episode | undefined;
  let firstSeenMs = 0;
  let previous: number | undefined;
  const phrases = (opts.placeholderPhrases ?? DEFAULT_PLACEHOLDER_PHRASES).map(normalizeArabic);
  for (const m of messages) {
    // ق44: inactivity is measured since ANY preceding message, not just inbound.
    if (m.direction === 'inbound'
      && (!current || previous === undefined || m.atMs - previous >= (opts.episodeGapMs ?? 86400000))) {
      current
        = {
        episodeId: String(m.atMs),
        startMs: m.atMs,
        firstInboundMs: m.atMs,
        clockStartMs: m.seenMs ?? m.atMs,
        unanswered: true,
        placeholders: 0,
        aiReplied: false,
        placeholderUids: {},
        ...(m.assigneeUid ? { assigneeUid: m.assigneeUid } : {})
      };
      firstSeenMs = m.seenMs ?? m.atMs;
      out.push(current);
    }
    previous = m.atMs;
    if (!current || !current.unanswered || m.direction !== 'outbound') {
      continue;
    }
    if (m.actor === 'ai' || m.actor === 'system') {
      current.aiReplied = true;
      continue;
    }
    // ج9/ق48: media is substantive; waiting phrases and short text never stop the clock.
    const media = ['image', 'document', 'audio', 'video'].includes(m.contentType);
    const len = m.text === undefined ? m.textLength : m.text.trim().length;
    if (!media && (len < (opts.placeholderMaxLen ?? 15) || phrases.includes(normalizeArabic(m.text ?? '')))) {
      if (m.actor !== 'human' || !m.uid) {
        continue;
      }
      current.placeholders++;
      current.placeholderUids[m.uid] = (current.placeholderUids[m.uid] ?? 0) + 1;
      continue;
    }
    // §4.3: substantive phone/unknown replies close without moderator credit.
    if (m.actor === 'phone' || m.actor === 'unknown') {
      current.unanswered = false;
      current.excluded = 'unattributed';
      current.replyAtMs = m.atMs;
      continue;
    }
    if (!m.uid) {
      continue;
    }
    const w = shiftWindowFor(m.uid, m.atMs);
    // §5.4: after a transfer, her clock starts when the conversation reached her.
    const assignedAtMs = m.assignedAtMs ?? opts.assignedAtFor?.(m.uid, current.startMs, m.atMs);
    // The plan counts the wait «داخل شيفتها بس». An in-shift reply is clipped to her current shift; a reply sent
    // outside her shift (before it opens, or on her day off) used to fall back to the arrival time, so a midnight
    // message answered at 09:42 cost ten hours. It now counts only the on-shift part of the wait.
    const offShift = w ? undefined : opts.offShiftWait?.(m.uid, Math.max(firstSeenMs, assignedAtMs ?? firstSeenMs), m.atMs);
    current.clockStartMs = offShift
      ? offShift.firstMs ?? m.atMs
      : Math.max(firstSeenMs, w?.startMs ?? firstSeenMs, assignedAtMs ?? firstSeenMs);
    current.replyAtMs = m.atMs;
    current.replierUid = m.uid;
    current.waitSec = offShift ? offShift.ms / 1000 : Math.max(0, (m.atMs - current.clockStartMs) / 1000);
    current.unanswered = false;
    // §4.6: AI only excludes off-shift arrivals; credit belongs to the actual replier (ق10).
    const inboundWindow = shiftWindowFor(m.uid, current.firstInboundMs);
    if (current.aiReplied && !inboundWindow) {
      current.excluded = 'ai_first_off_shift';
    }
  }
  return out;
}
// ق45: five minutes grace per counted first reply.
export function replyDelayMinutes(e: Episode): number {
  return e.unanswered || e.excluded ? 0 : Math.max(0, (e.waitSec ?? 0) - 300) / 60;
}

