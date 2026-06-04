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

    const [statsDoc, followedUpAgg, repliedAgg, awaitingSnap] = await Promise.all([
      db.collection('whatsapp_stats').doc('follow_up').get(),
      convs.where('followUpEverSent', '==', true).count().get(),
      convs.where('followUpReplied', '==', true).count().get(),
      convs.where('followUpAwaitingReply', '==', true).limit(30).get(),
    ]);

    const messagesSent = (statsDoc.data()?.messagesSent as number) || 0;
    const peopleFollowedUp = followedUpAgg.data().count;
    const peopleReplied = repliedAgg.data().count;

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
    });
  } catch (err) {
    console.error('[follow-up-stats] error', err);
    return NextResponse.json({
      messagesSent: 0,
      peopleFollowedUp: 0,
      peopleReplied: 0,
      peopleNoReply: 0,
      awaiting: [],
    });
  }
}
