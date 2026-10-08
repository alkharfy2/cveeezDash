import { NextRequest, NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { requireStaff } from '@/lib/api-auth';
import { businessStartOfDayMs, businessStartOfDayMsForYmd, businessYmd } from '@/lib/tz';
import { createQualityReviewStore } from '@/lib/server/quality-review-store';
import { buildQualityResponse } from '@/lib/quality/review-summary';
import { isFirestoreQuotaError, FIRESTORE_QUOTA_MESSAGE } from '@/lib/firestore-errors';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 30;
const CAN_SEE_ALL = new Set(['admin', 'team_leader', 'moderator_manager']);
let store: { day: number; value: ReturnType<typeof createQualityReviewStore> } | null = null;

function daysBefore(day: number, days: number) {
  const ymd = businessYmd(day);
  const [year, month, date] = ymd.split('-').map(Number);
  return businessStartOfDayMsForYmd(new Date(Date.UTC(year, month - 1, date - days)).toISOString().slice(0, 10));
}
function boundedInteger(value: string | null, fallback: number, maximum: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(maximum, Math.max(1, Math.floor(parsed))) : fallback;
}

/** Inventory, rather than completed grades, defines coverage. Every channel/outcome remains visible. */
export async function GET(request: NextRequest) {
  const actor = await requireStaff(request);
  if (actor instanceof NextResponse) return actor;
  const seeAll = CAN_SEE_ALL.has(actor.role);
  if (!seeAll && actor.role !== 'moderator') return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const params = request.nextUrl.searchParams;
  const days = boundedInteger(params.get('days'), 14, 90);
  const page = boundedInteger(params.get('page'), 1, 1_000_000);
  const pageSize = boundedInteger(params.get('pageSize'), 50, 100);
  const moderator = seeAll ? (params.get('moderator') || '') : actor.uid;
  if (moderator.length > 200) return NextResponse.json({ error: 'invalid_moderator' }, { status: 400 });
  try {
    const now = Date.now();
    const day = businessStartOfDayMs(now);
    const end = businessStartOfDayMs(day + 36 * 60 * 60_000) - 1;
    if (store?.day !== day) {
      store?.value.dispose();
      store = { day, value: createQualityReviewStore(getAdminDb(), daysBefore(day, 89), end) };
    }
    const snapshot = await store.value.read();
    return NextResponse.json(buildQualityResponse(snapshot, { days, page, pageSize, moderator,
      scope: seeAll ? (moderator ? 'moderator' : 'all') : 'self', now,
      range: { start: daysBefore(day, days - 1), end: Math.min(now, end) },
    }), { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('[quality/scores] source read failed', error);
    return NextResponse.json({ error: isFirestoreQuotaError(error) ? FIRESTORE_QUOTA_MESSAGE : 'تعذّر قراءة مصادر المحادثات؛ الأرقام غير متاحة الآن.' }, { status: 503 });
  }
}
