import { NextRequest, NextResponse } from 'next/server';
import { Timestamp } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { requireStaff } from '@/lib/api-auth';
import { SCORE_CRITERIA, mergeWeights, weakestCriterion, type ConversationScoreDoc, type ScoreCriterion } from '@/lib/quality/score-model';

/**
 * GET /api/quality/scores?days=14[&moderator=<uid>]
 *
 * Conversation scores (v2) with a per-moderator rollup. Admins / team leaders
 * see everyone; a moderator sees only themselves (any `moderator=` they pass is
 * ignored — the score is theirs to learn from, not to compare across the team).
 * Reads are bounded by the window (≤ ~1,400 docs for 14 days) and served with
 * `select()`-free reads because the criteria map is what the page renders.
 */
export const dynamic = 'force-dynamic';

const CAN_SEE_ALL = new Set(['admin', 'team_leader', 'moderator_manager']);

interface Rollup {
  moderatorId: string;
  moderatorName: string;
  count: number;
  avg: number;
  sold: number;
  criteriaAvg: Record<ScoreCriterion, number>;
  weakest: ScoreCriterion | null;
  /** average of the last 7 days minus the 7 before, when both exist */
  trend: number | null;
}

export async function GET(request: NextRequest) {
  const op = await requireStaff(request);
  if (op instanceof NextResponse) return op;
  const { searchParams } = new URL(request.url);
  const days = Math.min(90, Math.max(1, Number(searchParams.get('days')) || 14));
  const seeAll = CAN_SEE_ALL.has(op.role);
  const moderator = seeAll ? (searchParams.get('moderator') || '') : op.uid;
  if (!seeAll && op.role !== 'moderator') return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  const db = getAdminDb();
  const since = Timestamp.fromMillis(Date.now() - days * 86400e3);
  let q: FirebaseFirestore.Query = db.collection('conversation_scores').where('createdAt', '>=', since);
  if (moderator) q = q.where('moderatorId', '==', moderator);
  q = q.orderBy('createdAt', 'desc').limit(2000);
  const snap = await q.get();
  const docs = snap.docs.map((d) => ({ id: d.id, ...(d.data() as ConversationScoreDoc) }));

  // rollup per moderator
  const byMod = new Map<string, Array<(typeof docs)[number]>>();
  for (const d of docs) { const arr = byMod.get(d.moderatorId) || []; arr.push(d); byMod.set(d.moderatorId, arr); }
  const midpoint = Date.now() - 7 * 86400e3;
  const ms = (x: unknown) => (x as { toMillis?: () => number })?.toMillis?.() ?? 0;
  const rollups: Rollup[] = [...byMod.entries()].map(([moderatorId, arr]) => {
    const avg = (xs: typeof arr) => xs.length ? Math.round(xs.reduce((s, d) => s + d.total, 0) / xs.length) : 0;
    const recent = arr.filter((d) => ms(d.createdAt) >= midpoint), older = arr.filter((d) => ms(d.createdAt) < midpoint);
    const criteriaAvg = Object.fromEntries(SCORE_CRITERIA.map((k) => [k, Math.round((arr.reduce((s, d) => s + (d.criteria?.[k]?.score ?? 0), 0) / arr.length) * 10) / 10])) as Record<ScoreCriterion, number>;
    return {
      moderatorId,
      moderatorName: arr[0].moderatorName,
      count: arr.length,
      avg: avg(arr),
      sold: arr.filter((d) => d.sold).length,
      criteriaAvg,
      weakest: weakestCriterion(arr),
      trend: recent.length && older.length ? avg(recent) - avg(older) : null,
    };
  }).sort((a, b) => b.avg - a.avg);

  const weights = mergeWeights((await db.collection('conversation_score_settings').doc('config').get()).data());
  return NextResponse.json({
    days,
    scope: seeAll ? (moderator ? 'moderator' : 'all') : 'self',
    weights,
    rollups,
    // Per-conversation rows: newest first, capped for the page.
    scores: docs.slice(0, 400).map((d) => ({
      id: d.id, conversationId: d.conversationId, moderatorId: d.moderatorId, moderatorName: d.moderatorName,
      total: d.total, sold: d.sold, clientIntent: d.clientIntent, summary: d.summary, criteria: d.criteria,
      medianReplyMinutes: d.medianReplyMinutes, messageCount: d.messageCount, createdAt: ms(d.createdAt),
    })),
  });
}
