import { NextRequest, NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { requireOperator } from '@/lib/api-auth';
import { businessYmd } from '@/lib/tz';
import {
  buildModeratorCockpit, loadCockpitSettings, COCKPIT_SETTINGS_PATH, DEFAULT_COCKPIT_SETTINGS,
} from '@/lib/server/moderator-cockpit';

export const maxDuration = 60;

// لوحة المودريتورز — إدارة بس. المودريتور نفسه بيشوف مرتبه من /dashboard/salary.
const VIEWER_ROLES = new Set(['admin', 'team_leader', 'moderator_manager']);
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export async function GET(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (!VIEWER_ROLES.has(op.role)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  const month = request.nextUrl.searchParams.get('month') || businessYmd().slice(0, 7);
  if (!MONTH_RE.test(month)) return NextResponse.json({ error: 'bad_month' }, { status: 400 });
  // مفيش داعي نطلع أبعد من 24 شهر لورا — الـ rollups نفسها ما بتغطيش أقدم من كده.
  const [y, m] = month.split('-').map(Number);
  const nowYm = businessYmd().slice(0, 7);
  const [ny, nm] = nowYm.split('-').map(Number);
  const monthsBack = (ny - y) * 12 + (nm - m);
  if (monthsBack < 0 || monthsBack > 24) return NextResponse.json({ error: 'month_out_of_range' }, { status: 400 });

  try {
    const data = await buildModeratorCockpit(getAdminDb(), month);
    return NextResponse.json(data);
  } catch (error) {
    console.error('[moderators/cockpit]', error);
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

/** تعديل تكلفة الرسالة / مهلة الضياع — أدمن فقط (بيغيّر أرقام الربح لكل الفريق). */
export async function POST(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin') return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  const body = (await request.json().catch(() => ({}))) as { leadCostEgp?: unknown; lostAfterDays?: unknown };
  const leadCostEgp = Number(body.leadCostEgp);
  const lostAfterDays = Number(body.lostAfterDays);
  if (!Number.isFinite(leadCostEgp) || leadCostEgp < 0 || leadCostEgp > 10_000) {
    return NextResponse.json({ error: 'bad_leadCostEgp' }, { status: 400 });
  }
  if (!Number.isInteger(lostAfterDays) || lostAfterDays < 1 || lostAfterDays > 90) {
    return NextResponse.json({ error: 'bad_lostAfterDays' }, { status: 400 });
  }

  const db = getAdminDb();
  await db.collection(COCKPIT_SETTINGS_PATH.collection).doc(COCKPIT_SETTINGS_PATH.doc).set(
    { leadCostEgp, lostAfterDays, updatedAt: new Date(), updatedBy: op.uid },
    { merge: true },
  );
  return NextResponse.json({ ok: true, settings: await loadCockpitSettings(db), defaults: DEFAULT_COCKPIT_SETTINGS });
}
