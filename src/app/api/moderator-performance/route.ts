import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { requireOperator } from '@/lib/api-auth';

export const maxDuration = 60;

// Moderator performance aggregation — all heavy reads server-side, date-scoped.
// See MODERATOR_PERFORMANCE_REVAMP_PLAN.md. Owner-confirmed: late reply = >30min;
// excellent rating = 5 / 'ممتاز'; coverage = rated ÷ conversations.

const LATE_THRESHOLD_SEC = 30 * 60; // 30 minutes
const UPSELL_THRESHOLD = 250;       // ATS base price proxy
const MAX_RANGE_DAYS = 92;          // cost guard — cap custom ranges

function getDb() {
  const apps = getApps();
  if (apps.length > 0) return getFirestore(apps[0]);
  const sa = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (sa) return getFirestore(initializeApp({ credential: cert(JSON.parse(sa)) }));
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';
  if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
  privateKey = privateKey.replace(/^["']|["']$/g, '');
  const app = initializeApp({ credential: cert({ projectId: projectId!, clientEmail: clientEmail!, privateKey }) });
  return getFirestore(app);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toMs(v: any): number {
  if (!v) return 0;
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (typeof v._seconds === 'number') return v._seconds * 1000;
  if (typeof v.seconds === 'number') return v.seconds * 1000;
  if (v instanceof Date) return v.getTime();
  return 0;
}

function dayKey(ms: number): string {
  return new Date(ms).toISOString().split('T')[0];
}

function median(arr: number[]): number {
  if (arr.length === 0) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

interface ModAgg {
  uid: string;
  name: string;
  tasks: number;
  revenue: number;
  buyers: number;
  upsellTasks: number;
  pipeline: number;
  converted: number;
  responseTimes: number[];
  lateCount: number;
  conversations: number;
  activeConvs: number;
  msgsReplied: number;
  ratingExcellent: number;
  ratingGood: number;
  ratingPoor: number;
  ratingTotal: number;
}

export async function GET(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;

    const sp = request.nextUrl.searchParams;
    const startStr = sp.get('start');
    const endStr = sp.get('end');
    if (!startStr || !endStr) {
      return NextResponse.json({ error: 'start و end مطلوبين' }, { status: 400 });
    }
    const startDate = new Date(startStr);
    const endDate = new Date(endStr);
    if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
      return NextResponse.json({ error: 'تاريخ غير صالح' }, { status: 400 });
    }
    // Cost guard
    const rangeDays = (endDate.getTime() - startDate.getTime()) / 86400000;
    if (rangeDays > MAX_RANGE_DAYS) {
      return NextResponse.json({ error: `الحد الأقصى للفترة ${MAX_RANGE_DAYS} يوم` }, { status: 400 });
    }
    const startTs = Timestamp.fromDate(startDate);
    const endTs = Timestamp.fromDate(endDate);
    const startMs = startDate.getTime();
    const endMs = endDate.getTime();

    const db = getDb();

    // 1) Active moderators
    const modSnap = await db.collection('users')
      .where('role', '==', 'moderator')
      .where('isActive', '==', true)
      .get();

    const mods = new Map<string, ModAgg>();
    for (const d of modSnap.docs) {
      const data = d.data();
      const uid = (data.uid as string) || d.id;
      mods.set(uid, {
        uid,
        name: (data.name as string) || (data.email as string) || uid,
        tasks: 0, revenue: 0, buyers: 0, upsellTasks: 0,
        pipeline: 0, converted: 0,
        responseTimes: [], lateCount: 0, conversations: 0, activeConvs: 0,
        msgsReplied: 0, ratingExcellent: 0, ratingGood: 0, ratingPoor: 0, ratingTotal: 0,
      });
    }
    const modUids = new Set(mods.keys());

    // daily[date] = { [uid]: { msgs, revenue, tasks, converted } }
    const daily: Record<string, Record<string, { msgs: number; revenue: number; tasks: number; converted: number }>> = {};
    const touchDaily = (dateKey: string, uid: string) => {
      if (!daily[dateKey]) daily[dateKey] = {};
      if (!daily[dateKey][uid]) daily[dateKey][uid] = { msgs: 0, revenue: 0, tasks: 0, converted: 0 };
      return daily[dateKey][uid];
    };

    // 2) Tasks in range
    const tasksSnap = await db.collection('tasks')
      .where('createdAt', '>=', startTs).where('createdAt', '<=', endTs)
      .get();
    for (const d of tasksSnap.docs) {
      const t = d.data();
      const uid = (t.moderatorId as string) || (t.createdBy as string);
      const agg = uid ? mods.get(uid) : undefined;
      if (!agg) continue;
      const total = Number(t.financialTotal) || 0;
      const paid = Number(t.financialPaid) || 0;
      agg.tasks++;
      agg.revenue += total;
      if (total > UPSELL_THRESHOLD) agg.upsellTasks++;
      if (t.status === 'done' && paid > 0) agg.buyers++;
      const dk = dayKey(toMs(t.createdAt));
      const cell = touchDaily(dk, uid);
      cell.tasks++;
      cell.revenue += total;
    }

    // 3) Leads in range
    const leadsSnap = await db.collection('leads')
      .where('createdAt', '>=', startTs).where('createdAt', '<=', endTs)
      .get()
      .catch(() => ({ docs: [] as FirebaseFirestore.QueryDocumentSnapshot[] }));
    for (const d of leadsSnap.docs) {
      const l = d.data();
      const uid = l.assignedModerator as string;
      const agg = uid ? mods.get(uid) : undefined;
      if (!agg) continue;
      agg.pipeline++;
      if (l.stage === 'sold') {
        agg.converted++;
        const dk = dayKey(toMs(l.createdAt));
        touchDaily(dk, uid).converted++;
      }
    }

    // 4) Conversations in range (response time / late / active)
    const convSnap = await db.collection('whatsapp_conversations')
      .where('firstMessageAt', '>=', startTs).where('firstMessageAt', '<=', endTs)
      .get()
      .catch(() => ({ docs: [] as FirebaseFirestore.QueryDocumentSnapshot[] }));
    for (const d of convSnap.docs) {
      const c = d.data();
      const uid = c.assignedModerator as string;
      const agg = uid ? mods.get(uid) : undefined;
      if (!agg) continue;
      agg.conversations++;
      if (c.status === 'active') agg.activeConvs++;
      const rt = Number(c.responseTimeSeconds) || 0;
      if (rt > 0) {
        agg.responseTimes.push(rt);
        if (rt > LATE_THRESHOLD_SEC) agg.lateCount++;
      }
    }

    // 5) Outbound messages in range -> per-moderator reply count (AI senders excluded:
    //    they aren't moderator uids). Bounded by date range (cost guard).
    const msgSnap = await db.collection('whatsapp_messages')
      .where('timestamp', '>=', startTs).where('timestamp', '<=', endTs)
      .get()
      .catch(() => ({ docs: [] as FirebaseFirestore.QueryDocumentSnapshot[] }));
    for (const d of msgSnap.docs) {
      const m = d.data();
      if (m.direction !== 'outbound') continue;
      const uid = m.sentBy as string;
      if (!uid || !modUids.has(uid)) continue; // only human moderator replies
      const agg = mods.get(uid)!;
      agg.msgsReplied++;
      touchDaily(dayKey(toMs(m.timestamp)), uid).msgs++;
    }

    // 6) Feedback ratings in range
    const fbSnap = await db.collection('whatsapp_feedback')
      .where('createdAt', '>=', startTs).where('createdAt', '<=', endTs)
      .get()
      .catch(() => ({ docs: [] as FirebaseFirestore.QueryDocumentSnapshot[] }));
    for (const d of fbSnap.docs) {
      const f = d.data();
      const uid = f.assignedModerator as string;
      const agg = uid ? mods.get(uid) : undefined;
      if (!agg) continue;
      agg.ratingTotal++;
      const rating = Number(f.rating) || 0;
      const label = (f.ratingLabel as string) || '';
      if (rating >= 5 || label === 'ممتاز') agg.ratingExcellent++;
      else if (label === 'ضعيف' || (rating > 0 && rating <= 2)) agg.ratingPoor++;
      else agg.ratingGood++; // جيد (3-4 / 'جيد' / unlabeled rated)
    }

    // Build response
    const moderators = Array.from(mods.values()).map(a => {
      const medianResponseSec = median(a.responseTimes);
      const respCount = a.responseTimes.length;
      return {
        uid: a.uid,
        name: a.name,
        tasks: a.tasks,
        revenue: a.revenue,
        avgTaskValue: a.tasks > 0 ? Math.round(a.revenue / a.tasks) : 0,
        buyers: a.buyers,
        upsellingRate: a.tasks > 0 ? Math.round((a.upsellTasks / a.tasks) * 100) : 0,
        pipeline: a.pipeline,
        converted: a.converted,
        conversionRate: a.pipeline > 0 ? Math.round((a.converted / a.pipeline) * 100) : 0,
        medianResponseSec,
        lateCount: a.lateCount,
        lateRate: respCount > 0 ? Math.round((a.lateCount / respCount) * 100) : 0,
        conversations: a.conversations,
        activeConvs: a.activeConvs,
        msgsReplied: a.msgsReplied,
        ratingExcellent: a.ratingExcellent,
        ratingGood: a.ratingGood,
        ratingPoor: a.ratingPoor,
        noRating: Math.max(0, a.conversations - a.ratingTotal),
        ratingTotal: a.ratingTotal,
        ratingCoverage: a.conversations > 0 ? Math.round((a.ratingTotal / a.conversations) * 100) : 0,
      };
    }).sort((x, y) => y.revenue - x.revenue);

    const team = {
      tasks: moderators.reduce((s, m) => s + m.tasks, 0),
      revenue: moderators.reduce((s, m) => s + m.revenue, 0),
      buyers: moderators.reduce((s, m) => s + m.buyers, 0),
      converted: moderators.reduce((s, m) => s + m.converted, 0),
      pipeline: moderators.reduce((s, m) => s + m.pipeline, 0),
      msgsReplied: moderators.reduce((s, m) => s + m.msgsReplied, 0),
      ratingExcellent: moderators.reduce((s, m) => s + m.ratingExcellent, 0),
      ratingTotal: moderators.reduce((s, m) => s + m.ratingTotal, 0),
      conversations: moderators.reduce((s, m) => s + m.conversations, 0),
      activeModerators: moderators.length,
    };

    const dailySeries = Object.keys(daily).sort().map(date => ({ date, mods: daily[date] }));

    return NextResponse.json({
      range: { start: startMs, end: endMs },
      moderators,
      team,
      daily: dailySeries,
    });
  } catch (error) {
    console.error('moderator-performance error:', error);
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
