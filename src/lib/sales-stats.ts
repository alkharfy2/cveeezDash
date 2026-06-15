import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { getApps } from 'firebase-admin/app';

interface RecentReview {
  clientFirstName: string;
  rating: number;
  hoursAgo: number;
}

interface SalesStats {
  clientsThisMonth: number;
  successfulCvs: number;
  averageRating: number;
  // Real-time signals (refreshed every 15 min)
  todayDeliveries: number;
  todayPaidCount: number;
  recentFiveStarReview: RecentReview | null;
  hourLast: number; // last 60 min count of new pricing inquiries (live activity)
}

let cached: { data: SalesStats; at: number } | null = null;
const CACHE_MS = 15 * 60 * 1000; // 15 min — real-time-ish without hammering Firestore

// Honest defaults: when the DB is unavailable we emit NO social proof rather than a
// fabricated number. Every figure shown to a client must trace back to a live count or
// a real review (see pickSocialProofLine). The old fallback (1200 clients/month, 95%
// hired, 4.8/500) was unverifiable and read as pushy — removed.
const FALLBACK: SalesStats = {
  clientsThisMonth: 0,
  successfulCvs: 0,
  averageRating: 0,
  todayDeliveries: 0,
  todayPaidCount: 0,
  recentFiveStarReview: null,
  hourLast: 0,
};

/**
 * Returns real-time social-proof stats. Cached 15 min for balance between freshness and cost.
 */
export async function getSalesStats(): Promise<SalesStats> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.data;
  if (getApps().length === 0) return FALLBACK;

  try {
    const db = getFirestore();
    const now = Date.now();
    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);
    const monthTs = Timestamp.fromDate(startOfMonth);

    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const todayTs = Timestamp.fromDate(startOfToday);

    const hourAgoTs = Timestamp.fromMillis(now - 60 * 60 * 1000);

    // Run queries in parallel for speed
    const [monthSnap, todayPaidSnap, todayCompletedSnap, recentReviewsSnap, hourActivitySnap] = await Promise.all([
      db.collection('whatsapp_conversations')
        .where('lastMessageAt', '>=', monthTs)
        .where('tags', 'array-contains', 'purchased')
        .limit(2000)
        .get()
        .catch(() => null),
      db.collection('whatsapp_conversations')
        .where('lastMessageAt', '>=', todayTs)
        .where('tags', 'array-contains', 'purchased')
        .limit(500)
        .get()
        .catch(() => null),
      db.collection('whatsapp_conversations')
        .where('lastMessageAt', '>=', todayTs)
        .where('tags', 'array-contains', 'completed')
        .limit(500)
        .get()
        .catch(() => null),
      db.collection('whatsapp_conversations')
        .where('feedbackRating', '>=', 5)
        .orderBy('feedbackRating', 'desc')
        .orderBy('lastMessageAt', 'desc')
        .limit(20)
        .get()
        .catch(() => null), // index might not exist
      db.collection('whatsapp_conversations')
        .where('lastMessageAt', '>=', hourAgoTs)
        .limit(200)
        .get()
        .catch(() => null),
    ]);

    let recentFiveStarReview: RecentReview | null = null;
    if (recentReviewsSnap && !recentReviewsSnap.empty) {
      const top = recentReviewsSnap.docs[0].data();
      const ts = top.lastMessageAt as Timestamp | undefined;
      const hoursAgo = ts ? Math.max(1, Math.floor((now - ts.toMillis()) / (60 * 60 * 1000))) : 0;
      recentFiveStarReview = {
        clientFirstName: ((top.clientName as string) || '').split(/\s+/)[0] || 'عميل',
        rating: top.feedbackRating as number,
        hoursAgo,
      };
    }

    const data: SalesStats = {
      // Real count only — no flooring to a fabricated minimum.
      clientsThisMonth: monthSnap?.size || 0,
      successfulCvs: FALLBACK.successfulCvs,
      averageRating: FALLBACK.averageRating,
      todayDeliveries: todayCompletedSnap?.size || 0,
      todayPaidCount: todayPaidSnap?.size || 0,
      recentFiveStarReview,
      hourLast: hourActivitySnap?.size || 0,
    };

    cached = { data, at: now };
    return data;
  } catch {
    return FALLBACK;
  }
}

// Owner decision (Jun 2026): NO social proof at all in client-facing replies — not
// even real live counts. The real winning moderators never quote stats; we trust the
// work quality + refund guarantee + unlimited free edits to speak for themselves.
// Flip this to true to re-enable the real-only logic below.
const ENABLE_SOCIAL_PROOF = false;

/**
 * Returns a REAL-ONLY social-proof line (or '' when disabled / no verifiable signal).
 *
 * Every line here is backed by a live count or an actual review — we never fabricate
 * percentages or inflate monthly numbers. Currently disabled per owner decision.
 */
export function pickSocialProofLine(stats: SalesStats): string {
  if (!ENABLE_SOCIAL_PROOF) return '';
  const options: string[] = [];

  if (stats.todayDeliveries > 0) {
    options.push(`✅ سلّمنا ${stats.todayDeliveries} سيرة ذاتية النهاردة`);
  }
  if (stats.todayPaidCount > 0) {
    options.push(`💼 ${stats.todayPaidCount} عميل بدأ معانا النهاردة`);
  }
  if (stats.recentFiveStarReview) {
    const rev = stats.recentFiveStarReview;
    const timeText = rev.hoursAgo === 1 ? 'قبل ساعة' : rev.hoursAgo < 6 ? `قبل ${rev.hoursAgo} ساعات` : 'النهاردة';
    options.push(`⭐⭐⭐⭐⭐ آخر تقييم من ${rev.clientFirstName} ${timeText}`);
  }
  if (stats.hourLast >= 5) {
    options.push(`🔥 ${stats.hourLast}+ شخص بيكلمنا في آخر ساعة`);
  }
  // Steady-state: ONLY the real monthly purchased count, and only when it is a
  // meaningful verified number. No fabricated percentages or "+500 reviews".
  if (stats.clientsThisMonth >= 20) {
    options.push(`خدمنا ${stats.clientsThisMonth}+ عميل الشهر ده`);
  }

  if (options.length === 0) return ''; // no real signal → no social proof
  // Vary the line so the same proof isn't repeated every reply.
  return options[Math.floor(Math.random() * options.length)];
}
