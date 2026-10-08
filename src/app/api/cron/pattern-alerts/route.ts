import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { sendPushToUsers } from '@/lib/push-fcm';

function ensureAdmin() {
  if (getApps().length > 0) return;
  const json = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (json) { initializeApp({ credential: cert(JSON.parse(json)) }); return; }
  let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';
  if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
  privateKey = privateKey.replace(/^["']|["']$/g, '');
  initializeApp({
    credential: cert({
      projectId: process.env.FIREBASE_PROJECT_ID!,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL!,
      privateKey,
    }),
  });
}

const TOPIC_BUCKETS: { topic: string; keywords: string[] }[] = [
  { topic: 'خصم', keywords: ['خصم', 'تخفيض', 'عرض'] },
  { topic: 'سعر مرتفع', keywords: ['غالي', 'مكلف', 'كتير'] },
  { topic: 'تردد', keywords: ['هفكر', 'هشوف', 'لاحقا'] },
  { topic: 'مقارنة', keywords: ['مقارنة', 'حد تاني', 'شركة تانية'] },
  { topic: 'الضمان', keywords: ['ضمان', 'مش راضي', 'استرداد'] },
  { topic: 'وقت التسليم', keywords: ['متأخر', 'بطيء', 'وقت طويل'] },
  { topic: 'طرق دفع', keywords: ['ازاي ادفع', 'فيزا', 'بطاقة', 'حساب بنكي'] },
];

const LOST_THRESHOLD = 5; // 5+ lost convs hitting same topic this week → alert

/**
 * Weekly pattern analysis — finds topics where many clients are getting lost.
 * Sends push to admins with actionable info: "ضاعت 5 مبيعات عند 'هل في خصم'"
 */
export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (process.env.CRON_SECRET && authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    ensureAdmin();
    const db = getFirestore();

    const weekAgo = Timestamp.fromMillis(Date.now() - 7 * 24 * 60 * 60 * 1000);

    // Find conversations that went cold (last activity > 24h ago) without purchase, within last week
    const dayAgo = Timestamp.fromMillis(Date.now() - 24 * 60 * 60 * 1000);
    const snap = await db.collection('whatsapp_conversations')
      .where('lastMessageAt', '>=', weekAgo)
      .where('lastMessageAt', '<=', dayAgo)
      .orderBy('lastMessageAt', 'desc')
      .limit(500)
      .get();

    const lostConvs: string[] = [];
    snap.forEach((d) => {
      const tags = (d.data().tags || []) as string[];
      if (tags.includes('purchased') || tags.includes('completed')) return;
      lostConvs.push(d.id);
    });

    if (lostConvs.length < LOST_THRESHOLD) {
      return NextResponse.json({ ok: true, lostConvs: lostConvs.length, alerts: 0, reason: 'not_enough_lost' });
    }

    // Bucket the lost convs by their last client message topic
    const topicCounts: Record<string, { count: number; sample: string }> = {};
    for (const convId of lostConvs.slice(0, 200)) {
      try {
        const msgsSnap = await db.collection('whatsapp_messages')
          .where('conversationId', '==', convId)
          .where('direction', '==', 'inbound')
          .orderBy('timestamp', 'desc')
          .limit(3)
          .get();
        msgsSnap.forEach((m) => {
          const text = ((m.data().content?.text as string | undefined) || '').toLowerCase();
          if (!text) return;
          for (const bucket of TOPIC_BUCKETS) {
            if (bucket.keywords.some((kw) => text.includes(kw))) {
              if (!topicCounts[bucket.topic]) topicCounts[bucket.topic] = { count: 0, sample: '' };
              topicCounts[bucket.topic].count++;
              if (!topicCounts[bucket.topic].sample) topicCounts[bucket.topic].sample = text.slice(0, 80);
              break;
            }
          }
        });
      } catch { /* skip */ }
    }

    // Find topics over the threshold
    const flagged = Object.entries(topicCounts)
      .filter(([, v]) => v.count >= LOST_THRESHOLD)
      .sort((a, b) => b[1].count - a[1].count);

    if (flagged.length === 0) {
      return NextResponse.json({ ok: true, lostConvs: lostConvs.length, alerts: 0 });
    }

    // Anti-spam: don't alert for same topic if alerted in last 6 days
    const alertsRef = db.collection('pattern_alerts');
    const sixDaysAgo = Timestamp.fromMillis(Date.now() - 6 * 24 * 60 * 60 * 1000);

    let sentAlerts = 0;
    for (const [topic, info] of flagged) {
      const topicKey = encodeURIComponent(topic).replace(/%/g, '_');
      const alertRef = alertsRef.doc(topicKey);
      const recentAlertSnap = await alertRef.get();
      const lastAlertAt = recentAlertSnap.data()?.createdAt as Timestamp | undefined;
      if (lastAlertAt && lastAlertAt.toMillis() >= sixDaysAgo.toMillis()) continue;

      await sendPushToUsers({
        userIds: [],
        title: '📊 نمط فقد مبيعات',
        body: `ضاعت ${info.count} مبيعات الأسبوع ده عند "${topic}" — راجع رد AI`,
        event: 'whatsapp_low_confidence',
        includeAdmins: true,
      });

      await alertRef.set({
        topic,
        count: info.count,
        sample: info.sample,
        createdAt: Timestamp.now(),
      }, { merge: true });
      sentAlerts++;
    }

    return NextResponse.json({
      ok: true,
      lostConvs: lostConvs.length,
      analyzed: Math.min(lostConvs.length, 200),
      flagged: flagged.map(([t, v]) => ({ topic: t, count: v.count })),
      alertsSent: sentAlerts,
    });
  } catch (err) {
    console.error('[pattern-alerts] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
