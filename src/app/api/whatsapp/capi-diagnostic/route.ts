import { NextResponse, type NextRequest } from 'next/server';
import { requireOperator } from '@/lib/api-auth';

export const runtime = 'nodejs';

const FACEBOOK_API_VERSION = 'v25.0';
const GRAPH = 'https://graph.facebook.com';

// GET /api/whatsapp/capi-diagnostic
// Diagnoses WHY Meta/CAPI events fail: checks env presence, validates the access
// token, and verifies the Pixel ID + WhatsApp Dataset ID actually exist and are
// reachable by the token. Returns a clear per-check report so you know whether
// the problem is the TOKEN (expired/wrong) or the OBJECT ID (wrong pixel/dataset).
export async function GET(request: NextRequest) {
  // Operator-gated: this discloses Meta env/token info and fires live Graph probes.
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;

  const META_PIXEL_ID = process.env.META_PIXEL_ID;
  const CAPI_ACCESS_TOKEN = process.env.CAPI_ACCESS_TOKEN;
  const WHATSAPP_DATASET_ID = process.env.WHATSAPP_DATASET_ID;
  const WABA_ID = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const checks: any[] = [];

  // 1) Env presence
  checks.push({
    check: 'متغيرات البيئة',
    ok: !!(META_PIXEL_ID && CAPI_ACCESS_TOKEN),
    detail: {
      META_PIXEL_ID: META_PIXEL_ID ? `موجود (${META_PIXEL_ID})` : '❌ ناقص',
      CAPI_ACCESS_TOKEN: CAPI_ACCESS_TOKEN ? `موجود (${CAPI_ACCESS_TOKEN.slice(0, 6)}…)` : '❌ ناقص',
      WHATSAPP_DATASET_ID: WHATSAPP_DATASET_ID ? `موجود (${WHATSAPP_DATASET_ID})` : 'غير مضبوط (اختياري لرسائل واتساب)',
      WHATSAPP_BUSINESS_ACCOUNT_ID: WABA_ID ? `موجود (${WABA_ID})` : 'غير مضبوط',
    },
  });

  if (!CAPI_ACCESS_TOKEN) {
    return NextResponse.json({ ok: false, summary: 'CAPI_ACCESS_TOKEN غير مضبوط في Vercel', checks });
  }

  // 2) Token validity (debug_token against itself)
  try {
    const r = await fetch(`${GRAPH}/${FACEBOOK_API_VERSION}/me?access_token=${encodeURIComponent(CAPI_ACCESS_TOKEN)}`);
    const j = await r.json();
    checks.push({
      check: 'صلاحية التوكن (Access Token)',
      ok: r.ok && !j.error,
      detail: r.ok ? `صالح — مرتبط بـ: ${j.name || j.id || 'كيان'}` : `❌ ${j.error?.message || 'فشل'}`,
      hint: !r.ok ? 'التوكن منتهي أو غير صحيح — جدّده من Meta Events Manager / System User.' : undefined,
    });
  } catch (e) {
    checks.push({ check: 'صلاحية التوكن', ok: false, detail: `❌ ${e instanceof Error ? e.message : e}` });
  }

  // 3) Pixel ID reachability
  if (META_PIXEL_ID) {
    try {
      const r = await fetch(`${GRAPH}/${FACEBOOK_API_VERSION}/${META_PIXEL_ID}?fields=id,name&access_token=${encodeURIComponent(CAPI_ACCESS_TOKEN)}`);
      const j = await r.json();
      checks.push({
        check: `Pixel ID (${META_PIXEL_ID})`,
        ok: r.ok && !j.error,
        detail: r.ok ? `موجود ويمكن الوصول له — ${j.name || j.id}` : `❌ ${j.error?.message || 'لا يمكن الوصول'}`,
        hint: !r.ok ? 'الـ Pixel ID خطأ أو التوكن لا يملك صلاحية عليه (هذا غالباً سبب رسالة "Object with ID does not exist").' : undefined,
      });
    } catch (e) {
      checks.push({ check: `Pixel ID (${META_PIXEL_ID})`, ok: false, detail: `❌ ${e instanceof Error ? e.message : e}` });
    }
  }

  // 4) WhatsApp Dataset ID reachability (used for CTWA business_messaging events)
  if (WHATSAPP_DATASET_ID) {
    try {
      const r = await fetch(`${GRAPH}/${FACEBOOK_API_VERSION}/${WHATSAPP_DATASET_ID}?fields=id,name&access_token=${encodeURIComponent(CAPI_ACCESS_TOKEN)}`);
      const j = await r.json();
      checks.push({
        check: `WhatsApp Dataset ID (${WHATSAPP_DATASET_ID})`,
        ok: r.ok && !j.error,
        detail: r.ok ? `موجود ويمكن الوصول له — ${j.name || j.id}` : `❌ ${j.error?.message || 'لا يمكن الوصول'}`,
        hint: !r.ok ? 'الـ Dataset ID خطأ أو التوكن لا يملك صلاحية عليه.' : undefined,
      });
    } catch (e) {
      checks.push({ check: `WhatsApp Dataset ID (${WHATSAPP_DATASET_ID})`, ok: false, detail: `❌ ${e instanceof Error ? e.message : e}` });
    }
  }

  const failed = checks.filter((c) => c.ok === false);
  const summary = failed.length === 0
    ? '✅ كل الفحوصات سليمة — إرسال CAPI يجب أن يعمل.'
    : `❌ فشل ${failed.length} فحص: ${failed.map((c) => c.check).join('، ')}`;

  return NextResponse.json({ ok: failed.length === 0, summary, checks });
}
