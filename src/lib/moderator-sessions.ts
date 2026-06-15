// Reconstructs a moderator's working day from their engagement activity log
// (conversation_opened / moderator_reply_sent / ai_reply_observed). Pure +
// timezone-agnostic — callers pass already-resolved epoch-ms timestamps.
//
// A "work session" is a contiguous run of activity: consecutive events less
// than SESSION_GAP_MS apart belong to the same session, a bigger gap starts a
// new one. This yields the human-readable "logged in 09:05 → 11:40, then
// 13:10 → 17:00" windows the live board shows.

/** Engagement events that count toward attendance/sessions. */
export const ENGAGEMENT_TYPES = new Set([
  'conversation_opened',
  'moderator_reply_sent',
  'ai_reply_observed',
  'ai_reply_intervened',
]);

export interface SessionActivity {
  type: string;
  entityId?: string;
  ts: number; // epoch ms
}

export interface WorkSession {
  startMs: number;
  endMs: number;
  durationMin: number;
  replies: number;
  conversationsOpened: number;
  distinctClients: number;
}

export interface ModeratorDaySummary {
  firstSeenMs: number | null;
  lastSeenMs: number | null;
  activeMinutes: number;
  replies: number;
  conversationsOpened: number;
  aiObserved: number;
  distinctClients: number;
  totalEvents: number;
  sessions: WorkSession[];
}

// A gap larger than this ends the current work window and starts a new one.
const SESSION_GAP_MS = 30 * 60_000;

const EMPTY: ModeratorDaySummary = {
  firstSeenMs: null,
  lastSeenMs: null,
  activeMinutes: 0,
  replies: 0,
  conversationsOpened: 0,
  aiObserved: 0,
  distinctClients: 0,
  totalEvents: 0,
  sessions: [],
};

export function computeModeratorDay(activities: SessionActivity[]): ModeratorDaySummary {
  const acts = activities.filter((a) => a.ts > 0).sort((a, b) => a.ts - b.ts);
  if (acts.length === 0) return { ...EMPTY };

  const dayClients = new Set<string>();
  const sessions: WorkSession[] = [];

  let curStart = acts[0].ts;
  let curEnd = acts[0].ts;
  let curReplies = 0;
  let curOpened = 0;
  let curClients = new Set<string>();

  const closeSession = () => {
    sessions.push({
      startMs: curStart,
      endMs: curEnd,
      // A lone event still represents ~1 minute of presence.
      durationMin: Math.max(1, Math.round((curEnd - curStart) / 60_000)),
      replies: curReplies,
      conversationsOpened: curOpened,
      distinctClients: curClients.size,
    });
  };

  const tally = (a: SessionActivity) => {
    if (a.type === 'moderator_reply_sent') curReplies += 1;
    if (a.type === 'conversation_opened') curOpened += 1;
    if (a.entityId) { curClients.add(a.entityId); dayClients.add(a.entityId); }
  };

  tally(acts[0]);

  for (let i = 1; i < acts.length; i++) {
    const a = acts[i];
    if (a.ts - curEnd > SESSION_GAP_MS) {
      closeSession();
      curStart = a.ts;
      curReplies = 0;
      curOpened = 0;
      curClients = new Set<string>();
    }
    curEnd = a.ts;
    tally(a);
  }
  closeSession();

  return {
    firstSeenMs: acts[0].ts,
    lastSeenMs: acts[acts.length - 1].ts,
    activeMinutes: sessions.reduce((s, x) => s + x.durationMin, 0),
    replies: acts.filter((a) => a.type === 'moderator_reply_sent').length,
    conversationsOpened: acts.filter((a) => a.type === 'conversation_opened').length,
    // Both AI-engagement types (observed + moderator-intervened) count here so
    // every ENGAGEMENT_TYPES event lands in exactly one named bucket.
    aiObserved: acts.filter((a) => a.type === 'ai_reply_observed' || a.type === 'ai_reply_intervened').length,
    distinctClients: dayClients.size,
    totalEvents: acts.length,
    sessions,
  };
}
