import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { requireStaff } from '@/lib/api-auth';

export const maxDuration = 30;

const DAY_NAMES_AR = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

function getDb() {
  if (getApps().length > 0) return getFirestore(getApps()[0]);
  const sa = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (sa) {
    const cred = JSON.parse(sa);
    const app = initializeApp({ credential: cert(cred) });
    return getFirestore(app);
  }
  throw new Error('Firebase Admin credentials not configured');
}

export async function GET(request: NextRequest) {
  const staff = await requireStaff(request);
  if (staff instanceof NextResponse) return staff;

  try {
    const db = getDb();

    const period = request.nextUrl.searchParams.get('period') || 'month';

    // Calculate date range
    const now = new Date();
    let startDate: Date;
    switch (period) {
      case 'week':
        startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        break;
      case '3months':
        startDate = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
        break;
      case 'month':
      default:
        startDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        break;
    }

    const startTs = Timestamp.fromDate(startDate);

    // Query messages within the period (filter direction in-memory to avoid composite index)
    const messagesSnap = await db
      .collection('whatsapp_messages')
      .where('timestamp', '>=', startTs)
      .orderBy('timestamp', 'desc')
      .limit(10000)
      .get();

    // Initialize counters
    const hourlyCount = new Array(24).fill(0);
    const dailyCount = new Array(7).fill(0);
    const heatmap: number[][] = Array.from({ length: 7 }, () => new Array(24).fill(0));
    let totalMessages = 0;

    messagesSnap.docs.forEach(doc => {
      const data = doc.data();
      if (data.direction !== 'inbound') return;
      const ts = data.timestamp;
      if (!ts) return;

      // Convert to Egypt time (UTC+2)
      const date = new Date(ts.toMillis());
      const egyptOffset = 2 * 60 * 60 * 1000;
      const egyptDate = new Date(date.getTime() + egyptOffset);

      const hour = egyptDate.getUTCHours();
      const day = egyptDate.getUTCDay();

      hourlyCount[hour]++;
      dailyCount[day]++;
      heatmap[day][hour]++;
      totalMessages++;
    });

    // Build hourly distribution
    const hourlyDistribution = hourlyCount.map((count, hour) => ({
      hour,
      count,
      percentage: totalMessages > 0 ? Math.round((count / totalMessages) * 100) : 0,
    }));

    // Build daily distribution
    const dailyDistribution = dailyCount.map((count, day) => ({
      day: DAY_NAMES_AR[day],
      dayIndex: day,
      count,
      percentage: totalMessages > 0 ? Math.round((count / totalMessages) * 100) : 0,
    }));

    // Build heatmap data
    const heatmapData = [];
    for (let day = 0; day < 7; day++) {
      for (let hour = 0; hour < 24; hour++) {
        if (heatmap[day][hour] > 0) {
          heatmapData.push({ day, dayName: DAY_NAMES_AR[day], hour, count: heatmap[day][hour] });
        }
      }
    }

    // Find peak hours (top 3)
    const sortedHours = [...hourlyDistribution].sort((a, b) => b.count - a.count);
    const peakHours = sortedHours.slice(0, 3).map(h => h.hour);

    // Find peak days (top 2)
    const sortedDays = [...dailyDistribution].sort((a, b) => b.count - a.count);
    const peakDays = sortedDays.slice(0, 2).map(d => d.day);

    // Find quietest hour
    const quietestHour = sortedHours[sortedHours.length - 1]?.hour || 0;

    // Format hour to Arabic style
    const formatHour = (h: number) => {
      const period = h < 12 ? 'ص' : 'م';
      const h12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
      return `${h12}:00 ${period}`;
    };

    const avgPerHour = totalMessages > 0 ? Math.round(totalMessages / 24) : 0;

    const insights = {
      busiestHour: `${formatHour(peakHours[0])} - ${formatHour(peakHours[0] + 1)}`,
      busiestDay: peakDays[0] || 'لا بيانات',
      quietestHour: `${formatHour(quietestHour)} - ${formatHour(quietestHour + 1)}`,
      averageMessagesPerHour: avgPerHour,
      totalMessages,
      recommendation: peakHours.length > 0
        ? `يُنصح بتغطية مشرف إضافي من ${formatHour(peakHours[0])} إلى ${formatHour(Math.min(peakHours[0] + 4, 23))}`
        : 'لا توجد بيانات كافية',
    };

    return NextResponse.json({
      hourlyDistribution,
      dailyDistribution,
      heatmap: heatmapData,
      peakHours,
      peakDays,
      insights,
    });
  } catch (error) {
    console.error('Peak hours analytics error:', error);
    return NextResponse.json({ error: 'فشل في تحميل بيانات أوقات الذروة' }, { status: 500 });
  }
}
