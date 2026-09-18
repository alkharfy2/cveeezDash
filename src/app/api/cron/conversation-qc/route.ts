import { NextRequest, NextResponse } from 'next/server';
import { Timestamp } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { scoreConversation } from '@/ai/flows/conversation-score';
import { computeTotal, mergeWeights, SCORE_CRITERIA, type ConversationScoreDoc } from '@/lib/quality/score-model';

/**
 * Conversation scoring (v2) — every finished sales conversation gets a
 * coached, evidence-backed score; moderators see their own.
 *
 * ── History ──────────────────────────────────────────────────────────────────
 * v1 (Aug-2026) scored 6 checklist criteria and fed payroll. It never read a
 * conversation: the prompt interpolated an array, so the model saw
 * "[object Object]" and answered 3/6 for 42 of the last 49. It also covered
 * ~11% of conversations (25 per 3-hourly run). v2 fixes the rendering, scores
 * on five 0–20 criteria with quoted evidence (src/ai/flows/conversation-score.ts),
 * covers every conversation, and writes to `conversation_scores`. The v1
 * collection `conversation_quality` — the one payroll reads — is left alone
 * (no new rows), so pay is untouched until the owner finishes calibrating.
 *
 * ── Selection ────────────────────────────────────────────────────────────────
 * A conversation is "finished" when QUIET_HOURS passed since its last message
 * (`lastMessageAt`, single-field index). Skip AI-owned / unowned threads (no
 * moderator to coach) and threads with fewer than MIN_MESSAGES text messages
 * (nothing to judge — marked so they don't clog the queue).
 *
 * Schedule: hourly (cveeez-dash.cron). ~100 new conversations/day → ~100 model
 * calls/day on the Flash ladder.
 */
export const maxDuration = 300;

const QUIET_HOURS = 12;
const LOOKBACK_DAYS = 7;
const MAX_PER_RUN = 60;
const MIN_MESSAGES = 4;

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (process.env.CRON_SECRET && authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    const db = getAdminDb();
    const now = Date.now();
    const quietBefore = Timestamp.fromMillis(now - QUIET_HOURS * 3600_000);
    const lookbackFrom = Timestamp.fromMillis(now - LOOKBACK_DAYS * 24 * 3600_000);
    const weights = mergeWeights((await db.collection('conversation_score_settings').doc('config').get()).data());

    const snap = await db.collection('whatsapp_conversations')
      .where('lastMessageAt', '>=', lookbackFrom)
      .where('lastMessageAt', '<=', quietBefore)
      .orderBy('lastMessageAt', 'desc')
      .limit(MAX_PER_RUN * 6)
      .get();

    const pending = snap.docs.filter((d) => {
      const c = d.data();
      // v2 marker. A thread scored by v1 (qcChecked) but never by v2 is scored again.
      if (c.scoreV2At) return false;
      const owner = c.assignedModerator as string | undefined;
      return !!owner && owner !== 'AI';
    }).slice(0, MAX_PER_RUN);

    let scored = 0, skipped = 0, failed = 0;
    for (const d of pending) {
      try {
        const r = await scoreOne(db, d.id, d.data(), weights);
        if (r === 'scored') scored++; else skipped++;
      } catch (e) {
        failed++;
        console.error(`[conversation-score] ${d.id} failed`, e);
      }
    }

    return NextResponse.json({
      ok: true,
      candidates: pending.length,
      scored,
      skipped,
      failed,
      remaining: Math.max(0, snap.docs.filter((d) => !d.data().scoreV2At && d.data().assignedModerator && d.data().assignedModerator !== 'AI').length - pending.length),
    });
  } catch (err) {
    console.error('[conversation-score] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}

/** One line per message; the model gets text, never objects. */
function renderTranscript(msgs: Array<{ direction: 'inbound' | 'outbound'; text: string; at: Date }>): string {
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
  return msgs
    .map((m) => `[${fmt.format(m.at)}] ${m.direction === 'inbound' ? 'العميل' : 'المودريتور'}: ${m.text.replace(/\s+/g, ' ').slice(0, 600)}`)
    .join('\n');
}

/** Median minutes from a client message to the next moderator message (≤ 6h gaps only). */
function medianReplyMinutes(msgs: Array<{ direction: 'inbound' | 'outbound'; at: Date }>): number | null {
  const lat: number[] = [];
  for (let i = 0; i < msgs.length; i++) {
    if (msgs[i].direction !== 'inbound') continue;
    if (i > 0 && msgs[i - 1].direction === 'inbound') continue;
    const next = msgs.slice(i + 1).find((m) => m.direction === 'outbound');
    if (next) {
      const mins = (next.at.getTime() - msgs[i].at.getTime()) / 60000;
      if (mins >= 0 && mins <= 360) lat.push(mins);
    }
  }
  if (!lat.length) return null;
  lat.sort((a, b) => a - b);
  return Math.round(lat[Math.floor(lat.length / 2)] * 10) / 10;
}

async function scoreOne(
  db: FirebaseFirestore.Firestore,
  conversationId: string,
  conv: FirebaseFirestore.DocumentData,
  weights: ReturnType<typeof mergeWeights>,
): Promise<'scored' | 'skipped'> {
  const now = Timestamp.now();
  const moderatorId = (conv.assignedModerator as string) || '';
  const moderatorName = (conv.assignedModeratorName as string) || 'غير معيّن';

  const msgsSnap = await db.collection('whatsapp_messages')
    .where('conversationId', '==', conversationId)
    .orderBy('timestamp', 'asc')
    .limit(150)
    .get();

  const messages = msgsSnap.docs
    .map((doc) => {
      const m = doc.data();
      const c = (m.content || {}) as { text?: string; caption?: string; transcription?: string };
      const text = c.text || c.transcription || c.caption || '';
      if (!text.trim()) return null;
      // Automated sends (follow-ups, templates, system) are not the moderator's
      // conversation skill — keep only human and client lines.
      const sentBy = String(m.sentBy || '');
      if (m.direction === 'outbound' && /^(ai-|smart-follow-up|task-status|feedback-system|optout-system|escalation-system|payment-system|broadcast|scheduled|system)/.test(sentBy)) return null;
      const ts = m.timestamp as FirebaseFirestore.Timestamp | undefined;
      return { direction: (m.direction === 'inbound' ? 'inbound' : 'outbound') as 'inbound' | 'outbound', text, at: ts?.toDate?.() || new Date() };
    })
    .filter((m): m is NonNullable<typeof m> => m !== null);

  const convRef = db.collection('whatsapp_conversations').doc(conversationId);
  const hasModeratorLine = messages.some((m) => m.direction === 'outbound');
  if (messages.length < MIN_MESSAGES || !hasModeratorLine) {
    await convRef.update({ scoreV2At: now, scoreV2Skipped: messages.length < MIN_MESSAGES ? 'too_short' : 'no_moderator_reply' });
    return 'skipped';
  }

  const sold = conv.ownerLocked === true || (conv.tags as string[] | undefined)?.includes('completed') === true;
  const median = medianReplyMinutes(messages);
  const out = await scoreConversation({
    transcript: renderTranscript(messages),
    moderatorName,
    medianReplyMinutes: median ?? undefined,
    sold,
  });

  const criteria = Object.fromEntries(SCORE_CRITERIA.map((k) => {
    const c = out[k];
    return [k, { score: Math.round(Math.min(20, Math.max(0, Number(c.score) || 0))), evidence: String(c.evidence || '—').slice(0, 200), note: String(c.note || '').slice(0, 300) }];
  })) as ConversationScoreDoc['criteria'];
  const total = computeTotal(criteria, sold, weights);

  const doc: ConversationScoreDoc = {
    conversationId,
    moderatorId,
    moderatorName,
    channel: 'official',
    criteria,
    sold,
    clientIntent: out.clientIntent,
    summary: String(out.summary || '').slice(0, 600),
    medianReplyMinutes: median,
    messageCount: messages.length,
    total,
    weights,
    version: 2,
    createdAt: now,
    conversationLastMessageAt: conv.lastMessageAt ?? now,
  };
  await db.collection('conversation_scores').doc(conversationId).set(doc);
  await convRef.update({ scoreV2At: now, scoreV2: total, scoreV2Skipped: null });
  return 'scored';
}
