import { NextRequest, NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { requireOperator } from '@/lib/api-auth';
import { businessYmd } from '@/lib/tz';
import {
  buildModeratorCockpit, loadCockpitSettings, stripPay, COCKPIT_SETTINGS_PATH, DEFAULT_COCKPIT_SETTINGS,
  type CockpitResponse,
} from '@/lib/server/moderator-cockpit';

export const maxDuration = 60;

// لوحة المودريتورز — إدارة بس. المودريتور نفسه بيشوف مرتبه من /dashboard/salary.
// المرتبات والصافي أدمن فقط (نفس صلاحيات صفحة المحاسبة) — المدراء بيشوفوا الباقي.
const VIEWER_ROLES = new Set(['admin', 'team_leader', 'moderator_manager']);
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

// كاش في الذاكرة لكل شهر: الصفحة بتطلب الشهر الحالي + اللي قبله في كل فتح، والتجميع
// ~5 ثواني وآلاف القراءات. الشهر الجاري بيتغيّر → 60 ثانية؛ الشهور اللي فاتت 10 دقايق.
// per-instance على Vercel (مش مشترك) — يعني في أسوأ الأحوال بيتحسب مرة لكل instance.
const cache = new Map<string, { at: number; data: CockpitResponse }>();
const inFlight = new Map<string, Promise<CockpitResponse>>();
let settingsRevision = 0;
const TTL_CURRENT_MS = 60_000;
const TTL_PAST_MS = 10 * 60_000;

export async function GET(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  if (!VIEWER_ROLES.has(op.role)) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  const nowYm = businessYmd().slice(0, 7);
  const month = request.nextUrl.searchParams.get('month') || nowYm;
  if (!MONTH_RE.test(month)) return NextResponse.json({ error: 'bad_month' }, { status: 400 });
  // مفيش داعي نطلع أبعد من 24 شهر لورا — الـ rollups نفسها ما بتغطيش أقدم من كده.
  const [y, m] = month.split('-').map(Number);
  const [ny, nm] = nowYm.split('-').map(Number);
  const monthsBack = (ny - y) * 12 + (nm - m);
  if (monthsBack < 0 || monthsBack > 24) return NextResponse.json({ error: 'month_out_of_range' }, { status: 400 });

  try {
    const ttl = month === nowYm ? TTL_CURRENT_MS : TTL_PAST_MS;
    const fresh = request.nextUrl.searchParams.get('fresh') === '1';
    const hit = cache.get(month);
    // الكاش per-instance: لو الأدمن غيّر الإعدادات على instance تانية، الـ cache.clear() هناك ما يوصلناش.
    // قراءة واحدة لمستند الإعدادات في كل طلب بتحسم الموضوع بدل ما الأرقام تفضل قديمة 10 دقايق.
    const settings = hit ? await loadCockpitSettings(getAdminDb()) : null;
    const sameSettings = !!hit && !!settings && settings.leadCostEgp === hit.data.settings.leadCostEgp && settings.lostAfterDays === hit.data.settings.lostAfterDays;
    let data: CockpitResponse;
    if (hit && !fresh && sameSettings && Date.now() - hit.at < ttl) {
      data = hit.data;
    } else {
      let pending = inFlight.get(month);
      if (!pending) {
        const revision = settingsRevision;
        pending = buildModeratorCockpit(getAdminDb(), month).then(result => {
          if (revision === settingsRevision) cache.set(month, { at: Date.now(), data: result });
          return result;
        });
        inFlight.set(month, pending);
        const current = pending;
        // Both success and error release the slot. An old calculation finishing
        // after a settings change must not delete the newer calculation's slot.
        void pending.then(() => { if (inFlight.get(month) === current) inFlight.delete(month); },
          () => { if (inFlight.get(month) === current) inFlight.delete(month); });
      }
      data = await pending;
    }
    return NextResponse.json(op.role === 'admin' ? data : stripPay(data), {
      headers: { 'Cache-Control': 'private, no-store' },
    });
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
  cache.clear(); // الإعدادات بتغيّر كل الأرقام المشتقة
  settingsRevision++;
  inFlight.clear();
  return NextResponse.json({ ok: true, settings: await loadCockpitSettings(db), defaults: DEFAULT_COCKPIT_SETTINGS });
}
