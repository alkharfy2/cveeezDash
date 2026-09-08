import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { logActivityAdmin } from '@/lib/activity-logger-admin';
import {
  createCampaign, listCampaigns, validateCampaignInput,
  MAX_CAMPAIGN_RECIPIENTS,
} from '@/lib/gateway/campaign-store';
import type { AudienceTier, GatewayCampaignVariant } from '@/lib/types/gateway-campaigns';

export const dynamic = 'force-dynamic';

const VALID_TIERS: AudienceTier[] = ['inbound_last', 'outbound_last', 'no_history'];

/**
 * حملات البوابة — قايمة وإنشاء. **أدمن بس**.
 *
 * إطلاق حملة = بدء محادثات مع مئات الناس من رقم واتساب شخصي. ده مش فعل مودريتور.
 */
export async function GET(request: NextRequest) {
  const auth = await requireOperator(request);
  if (auth instanceof NextResponse) return auth;
  if (auth.role !== 'admin') return NextResponse.json({ error: 'admin only' }, { status: 403 });

  try {
    const campaigns = await listCampaigns(50);
    return NextResponse.json({ campaigns });
  } catch (e) {
    console.error('[campaigns] list failed', e);
    return NextResponse.json({ error: 'تعذّر تحميل الحملات' }, { status: 503 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireOperator(request);
  if (auth instanceof NextResponse) return auth;
  if (auth.role !== 'admin') return NextResponse.json({ error: 'admin only' }, { status: 403 });

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'bad json' }, { status: 400 });
  }

  const variants: GatewayCampaignVariant[] = (Array.isArray(body.variants) ? body.variants : [])
    .slice(0, 6)
    .map((raw, i) => {
      const v = raw as Record<string, unknown>;
      return {
        id: String(v?.id || `v${i + 1}`).slice(0, 40),
        text: String(v?.text || '').slice(0, 5000),
        buttons: Array.isArray(v?.buttons)
          ? (v.buttons as unknown[]).map((b) => String(b).slice(0, 60)).filter(Boolean).slice(0, 5)
          : [],
        imageUrl: v?.imageUrl ? String(v.imageUrl).slice(0, 500) : null,
      };
    });

  const audienceRaw = (body.audience || {}) as Record<string, unknown>;
  const input = {
    name: String(body.name || '').slice(0, 120),
    brandId: String(body.brandId || 'cveeez').slice(0, 40),
    mode: body.mode === 'rotate' ? ('rotate' as const) : ('single' as const),
    variants,
    salutations: (Array.isArray(body.salutations) ? body.salutations : [])
      .map((s) => String(s).trim().slice(0, 30)).filter(Boolean).slice(0, 8),
    imageUrl: body.imageUrl ? String(body.imageUrl).slice(0, 500) : null,
    pacing: (body.pacing || {}) as Record<string, never>,
    audience: {
      // `official_first_contact` = ناس عمرهم ما كلّموا رقم البوابة. نوع خطر مختلف
      // وليه حراسات إجبارية في `campaign-first-contact.ts` — أي قيمة تانية بتتجاهل.
      source: audienceRaw.source === 'official_first_contact'
        ? ('official_first_contact' as const)
        : ('gateway' as const),
      firstContactDailyCap: Math.min(10, Math.max(1, Number(audienceRaw.firstContactDailyCap) || 5)),
      numberLabels: (Array.isArray(audienceRaw.numberLabels) ? audienceRaw.numberLabels : [])
        .map((l) => String(l).trim()).filter(Boolean).slice(0, 10),
      tiers: Array.isArray(audienceRaw.tiers)
        ? (audienceRaw.tiers as unknown[]).map(String).filter((t): t is AudienceTier => VALID_TIERS.includes(t as AudienceTier))
        : undefined,
      lastActivityDays: audienceRaw.lastActivityDays == null ? null : Number(audienceRaw.lastActivityDays),
      maxRecipients: Math.min(MAX_CAMPAIGN_RECIPIENTS, Math.max(1, Number(audienceRaw.maxRecipients) || 100)),
      includeUnimported: audienceRaw.includeUnimported !== false,
    },
    createdBy: auth.uid,
    createdByName: auth.name,
  };

  const errors = validateCampaignInput(input);
  if (errors.length) return NextResponse.json({ error: errors.join(' · '), errors }, { status: 400 });

  try {
    const campaign = await createCampaign(input);
    // الحملات فعل حسّاس — مين أنشأ إيه ومتى لازم يفضل مسجّل
    await logActivityAdmin({
      // مفيش نوع `campaign` في `ActivityType` — `bulk_action` هو الأقرب معنى
      // (فعل جماعي على مئات الجهات) ومش محتاج نوسّع الاتحاد عشان سطر تسجيل.
      type: 'bulk_action',
      title: 'إنشاء حملة بوابة',
      description: `أنشأ حملة «${campaign.name}» على الأرقام: ${input.audience.numberLabels.join('، ')}`,
      userId: auth.uid,
      userName: auth.name,
      userRole: auth.role,
      entityId: campaign.id,
      entityName: campaign.name,
    }).catch(() => { /* التسجيل مايوقفش الإنشاء */ });
    return NextResponse.json({ ok: true, campaign });
  } catch (e) {
    // ⚠️ الرسالة المبهمة كانت المشكلة نفسها: أول فشل حقيقي (كتابة `undefined`
    // على Firestore) ظهر للأدمن كـ«تعذّر إنشاء الحملة» من غير أي دليل، وماكانش
    // فيه طريقة يعرف منها إيه اللي حصل غير قراءة لوجات Vercel.
    console.error('[campaigns] create failed', e);
    const detail = e instanceof Error ? e.message.slice(0, 200) : '';
    return NextResponse.json(
      { error: detail ? `تعذّر إنشاء الحملة: ${detail}` : 'تعذّر إنشاء الحملة' },
      { status: 503 },
    );
  }
}
