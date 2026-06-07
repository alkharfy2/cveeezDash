import { NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';

/**
 * GET /api/whatsapp/follow-up-stats
 * Small stats feed for the follow-up dashboard:
 *  - messagesSent     : total follow-up messages sent (counter)
 *  - peopleFollowedUp : distinct leads that got at least one follow-up
 *  - peopleReplied    : leads that replied after a follow-up
 *  - peopleNoReply    : followed up but never replied
 *  - awaiting         : leads currently classified "followed up & no reply yet"
 */
export async function GET(request: Request) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;

  try {
    const db = getAdminDb();
    const convs = db.collection('whatsapp_conversations');

    const [statsDoc, lastRunDoc, followedUpAgg, repliedAgg, awaitingSnap] = await Promise.all([
      db.collection('whatsapp_stats').doc('follow_up').get(),
      db.collection('whatsapp_stats').doc('follow_up_last_run').get(),
      convs.where('followUpEverSent', '==', true).count().get(),
      convs.where('followUpReplied', '==', true).count().get(),
      convs.where('followUpAwaitingReply', '==', true).limit(30).get(),
    ]);

    const statsData = statsDoc.data() || {};
    const messagesSent = (statsData.messagesSent as number) || 0;
    const peopleFollowedUp = followedUpAgg.data().count;
    const peopleReplied = repliedAgg.data().count;

    // Per-segment reply rate — which message/offer actually gets replies (approximate:
    // sent counts messages, replied counts people, but the ratio is a solid steer for copy).
    const segSent = (statsData.segmentsSent as Record<string, number>) || {};
    const segReplied = (statsData.segmentsReplied as Record<string, number>) || {};
    const segmentKeys = Array.from(new Set([...Object.keys(segSent), ...Object.keys(segReplied)]));
    const bySegment = segmentKeys.map((key) => {
      const sent = segSent[key] || 0;
      const replied = segReplied[key] || 0;
      return { segment: key, sent, replied, replyRate: sent > 0 ? Math.round((replied / sent) * 100) : 0 };
    }).sort((a, b) => b.sent - a.sent);

    // Last cron-run snapshot — shows WHY the engine sent (or didn't) on its most recent run.
    const lr = lastRunDoc.data();
    const lastRun = lr
      ? {
          scanned: (lr.scanned as number) ?? 0,
          sent: (lr.sent as number) ?? 0,
          skipped: (lr.skipped as number) ?? 0,
          errors: (lr.errors as number) ?? 0,
          shortCircuit: (lr.shortCircuit as string) ?? null,
          skipReasons: (lr.skipReasons as Record<string, number>) ?? {},
          ranAt: lr.ranAt?.toMillis?.() ?? null,
        }
      : null;

    const awaiting = awaitingSnap.docs
      .map((d) => {
        const x = d.data();
        return {
          id: d.id,
          clientName: (x.clientName as string) || '',
          clientPhone: (x.clientPhone as string) || '',
          segment: (x.lastFollowUpSegment as string) || '',
          sentAt: x.lastFollowUpSentAt?.toMillis?.() || null,
        };
      })
      .sort((a, b) => (b.sentAt || 0) - (a.sentAt || 0));

    return NextResponse.json({
      messagesSent,
      peopleFollowedUp,
      peopleReplied,
      peopleNoReply: Math.max(0, peopleFollowedUp - peopleReplied),
      awaiting,
      lastRun,
      bySegment,
    });
  } catch (err) {
    console.error('[follow-up-stats] error', err);
    return NextResponse.json({
      messagesSent: 0,
      peopleFollowedUp: 0,
      peopleReplied: 0,
      peopleNoReply: 0,
      awaiting: [],
      lastRun: null,
      bySegment: [],
    });
  }
}
