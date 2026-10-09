import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { rateLimit } from '@/lib/rate-limiter';
import { buildAudienceForFilter } from '@/lib/gateway/campaign-store';
import { FIRST_CONTACT_INTRO } from '@/lib/gateway/campaign-first-contact';
import { renderCampaignMessage, validateVariant, type TemplateIssue } from '@/lib/gateway/campaign-template';
import type { AudienceTier, GatewayCampaignVariant } from '@/lib/types/gateway-campaigns';

const VALID_TIERS: AudienceTier[] = ['inbound_last', 'outbound_last', 'no_history'];

export const dynamic = 'force-dynamic';
export const maxDuration = 300; // 4 أرقام × قوايم شاتات + كتابة مئات المستندات — القياس الفعلي عدّى الـ60

/**
 * POST /api/waha/campaigns/preview — **قراءة فقط**: بيحسب الجمهور ويرسم عيّنات حقيقية.
 *
 * الراوت ده مش بيكتب أي حاجة ومش بيبعت أي رسالة. الغرض إن الأدمن يشوف بالظبط
 * كام واحد هيوصلهم، مين اتستبعد وليه، وشكل الرسالة على أسماء عملاء حقيقيين —
 * **قبل** ما يتعمل أي مستلم في قاعدة البيانات.
 *
 * أدمن بس: الجمهور بيتبني من قايمة جهات رقم شخصي = بيانات حساسة، والحملة نفسها
 * فعل بيبدأ محادثات مع مئات الناس.
 */
export async function POST(request: NextRequest) {
  const auth = await requireOperator(request);
  if (auth instanceof NextResponse) return auth;
  if (auth.role !== 'admin') {
    return NextResponse.json({ error: 'admin only' }, { status: 403 });
  }

  // كل نداء بيمشي على WAHA بالصفحات وبيقرا مئات المستندات — نقفل باب الضغط المتكرر
  const rl = rateLimit(`waha-campaign-preview:${auth.uid}`, { maxRequests: 10, windowMs: 60_000 });
  if (rl) return rl;

  let body: {
    brandId?: string;
    numberLabels?: string[];
    tiers?: string[];
    lastActivityDays?: number | null;
    maxRecipients?: number;
    includeUnimported?: boolean;
    variants?: GatewayCampaignVariant[];
    salutations?: string[];
    hasImage?: boolean;
    sampleSize?: number;
    source?: string;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'bad json' }, { status: 400 });
  }

  const numberLabels = Array.isArray(body.numberLabels)
    ? body.numberLabels.map((l) => String(l).trim()).filter(Boolean).slice(0, 10)
    : [];
  if (numberLabels.length === 0) {
    return NextResponse.json({ error: 'اختار رقم واحد على الأقل' }, { status: 400 });
  }

  const variants = (Array.isArray(body.variants) ? body.variants : [])
    .slice(0, 6)
    .map((v, i) => ({
      id: String(v?.id || `v${i + 1}`),
      text: String(v?.text || ''),
      buttons: Array.isArray(v?.buttons) ? v.buttons.map((b) => String(b)).slice(0, 5) : [],
      imageUrl: v?.imageUrl ? String(v.imageUrl) : null,
    }));

  const salutations = (Array.isArray(body.salutations) ? body.salutations : [])
    .map((s) => String(s).trim()).filter(Boolean).slice(0, 8);

  const isFirstContact = body.source === 'official_first_contact';
  let audience;
  try {
    // نفس دالة البناء بالظبط — المعاينة كانت بتحسب جمهور البوابة دايمًا حتى
    // لحملة «رسايل أولى»، فالعدد والعيّنات كانوا لناس تانيين خالص.
    audience = await buildAudienceForFilter({
      source: isFirstContact ? 'official_first_contact' : 'gateway',
      numberLabels,
      // بنقبل الشرايح المعروفة بس — قيمة مش معروفة كانت هتفلتر الجمهور كله لصفر بصمت
      tiers: Array.isArray(body.tiers)
        ? body.tiers.map(String).filter((t): t is AudienceTier => VALID_TIERS.includes(t as AudienceTier))
        : undefined,
      lastActivityDays: body.lastActivityDays === undefined
        ? (isFirstContact ? 180 : null)
        : body.lastActivityDays,
      maxRecipients: clampInt(body.maxRecipients, 1, 5000, 1000),
      includeUnimported: body.includeUnimported !== false,
    }, body.brandId);
  } catch (e) {
    console.error('[campaign-preview] audience build failed', e);
    return NextResponse.json(
      { error: 'تعذّر بناء الجمهور — جرّب تاني، ولو فضلت شوف حالة الرقم في صفحة الأرقام' },
      { status: 503 },
    );
  }

  // فحص القوالب — الأخطاء بتمنع التشغيل بعدين، بنعرضها بدري
  const issues: Record<string, TemplateIssue[]> = {};
  for (const v of variants) {
    issues[v.id] = validateVariant(v, { hasImage: !!body.hasImage || !!v.imageUrl });
  }

  // عيّنات حقيقية: مستلمين متفرّقين على طول القايمة، بعرض ولقب مختلفين لكل واحد،
  // وبنفس البذرة اللي هتستخدم وقت الإرسال → **المعاينة = المُرسَل بالحرف**.
  const sampleSize = clampInt(body.sampleSize, 1, 10, 5);
  const samples: Array<{
    tier: string; usedName: boolean; length: number; text: string;
    variantId: string; salutation: string | null; known: boolean;
  }> = [];

  if (variants.length > 0 && audience.entries.length > 0) {
    const step = Math.max(1, Math.floor(audience.entries.length / sampleSize));
    for (let i = 0; i < sampleSize; i++) {
      const entry = audience.entries[Math.min(i * step, audience.entries.length - 1)];
      if (!entry) break;
      const variant = variants[i % variants.length];
      const salutation = salutations.length ? salutations[i % salutations.length] : null;
      const rendered = renderCampaignMessage({
        variant,
        salutation,
        rawName: entry.rawName,
        seed: `preview:${entry.conversationId}`,
      });
      // الرسايل الأولى بياخدوا سطر التعريف الإجباري قبل النص — المعاينة لازم تبينه
      const text = isFirstContact ? `${FIRST_CONTACT_INTRO}\n\n${rendered.text}` : rendered.text;
      samples.push({
        tier: entry.tier,
        usedName: rendered.usedName,
        length: text.length,
        text,
        variantId: variant.id,
        salutation,
        known: entry.known,
      });
    }
  }

  // إحصاءات مجمّعة — **من غير أي أرقام أو أسماء**. الاستجابة دي بتعدّي على الشبكة
  // وبتتخزّن في كاش المتصفح، فمالهاش لازمة تشيل بيانات عملاء.
  const tierCounts: Record<string, number> = {};
  let withName = 0, knownCount = 0;
  for (const e of audience.entries) {
    tierCounts[e.tier] = (tierCounts[e.tier] || 0) + 1;
    if (e.name) withName++;
    if (e.known) knownCount++;
  }

  return NextResponse.json({
    ok: true,
    total: audience.entries.length,
    scanned: audience.scanned,
    excluded: audience.excluded,
    warnings: audience.warnings,
    tiers: tierCounts,
    withName,
    withNamePercent: audience.entries.length
      ? Math.round((withName / audience.entries.length) * 100)
      : 0,
    knownCount,
    issues,
    samples,
  });
}

function clampInt(v: unknown, min: number, max: number, dflt: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, Math.floor(n)));
}
