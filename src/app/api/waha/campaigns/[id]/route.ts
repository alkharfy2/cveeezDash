import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { logActivityAdmin } from '@/lib/activity-logger-admin';
import {
  getCampaign, setCampaignStatus, deleteAllRecipients, updateCampaign,
  sanitizeVariants, sanitizeSalutations,
  CAMPAIGNS_COLLECTION, RECIPIENTS_SUBCOLLECTION, MAX_CAMPAIGN_RECIPIENTS,
  type EditCampaignInput,
} from '@/lib/gateway/campaign-store';
import { getAdminDb } from '@/lib/firebase-admin';
import type { GatewayCampaignStatus } from '@/lib/types/gateway-campaigns';

export const dynamic = 'force-dynamic';

/** الحالات اللي الواجهة مسموح لها تطلبها — «completed» و«halted» بيتحطوا من المحرّك بس. */
const USER_SETTABLE: GatewayCampaignStatus[] = ['running', 'paused', 'cancelled', 'draft'];

/** GET — حملة واحدة + عيّنة من المستلمين لصفحة التفاصيل. */
export async function GET(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireOperator(request);
  if (auth instanceof NextResponse) return auth;
  if (auth.role !== 'admin') return NextResponse.json({ error: 'admin only' }, { status: 403 });

  const { id } = await ctx.params;
  try {
    const campaign = await getCampaign(id);
    if (!campaign) return NextResponse.json({ error: 'الحملة مش موجودة' }, { status: 404 });

    const statusFilter = request.nextUrl.searchParams.get('status');
    let q = getAdminDb()
      .collection(CAMPAIGNS_COLLECTION).doc(id)
      .collection(RECIPIENTS_SUBCOLLECTION)
      .limit(100) as FirebaseFirestore.Query;
    if (statusFilter) q = q.where('status', '==', statusFilter).limit(100);

    const snap = await q.get();
    // الرد ده بيتعرض للأدمن بس، على صفحة بيفتحها بإيده، بحد أقصى 100 صف.
    // بيشيل الرقم والاسم الظاهر ومفتاح المحادثة عشان الأدمن يعرف **مين** اتبعتله
    // ويفتح الخيط يقرا الرد — من غيرهم الصفحة بتقول «اتبعت 9» ومش بتقول لمين،
    // وده بيخلي التحقق مستحيل. نفس مستوى البيانات اللي الإنبوكس بيعرضه أصلاً.
    const recipients = snap.docs.map((d) => {
      const r = d.data();
      return {
        id: r.id,
        name: r.name ?? null,
        rawName: r.rawName ?? null,
        phone: r.phone ?? null,
        conversationId: r.conversationId ?? null,
        tier: r.tier,
        status: r.status,
        skipReason: r.skipReason ?? null,
        error: r.error ?? null,
        variantIndex: r.variantIndex,
        numberLabel: r.numberLabel ?? null,
        deliveryState: r.deliveryState ?? null,
        sentAt: r.sentAt ?? null,
        repliedAt: r.repliedAt ?? null,
        stoppedAt: r.stoppedAt ?? null,
      };
    });

    return NextResponse.json({ campaign, recipients });
  } catch (e) {
    console.error('[campaigns] get failed', e);
    return NextResponse.json({ error: 'تعذّر تحميل الحملة' }, { status: 503 });
  }
}

/** PATCH — تغيير حالة الحملة (شغّل / وقّف / استأنف / ألغِ). */
export async function PATCH(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireOperator(request);
  if (auth instanceof NextResponse) return auth;
  if (auth.role !== 'admin') return NextResponse.json({ error: 'admin only' }, { status: 403 });

  const { id } = await ctx.params;
  let body: { status?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'bad json' }, { status: 400 });
  }

  const to = String(body.status || '') as GatewayCampaignStatus;
  if (!USER_SETTABLE.includes(to)) {
    return NextResponse.json({ error: 'حالة غير مسموحة' }, { status: 400 });
  }

  // الاستئناف بيسجّل الأرقام اللي واقعة **دلوقتي**: الأدمن شافها في المؤشر ووافق
  // يكمّل من غيرها، فالمحرّك يتخطاها بدل ما يوقف الحملة أول نبضة. أي رقم تاني
  // يقع بعد كده = إيقاف فوري للحملة كلها.
  let extra: Record<string, unknown> | undefined;
  if (to === 'running') {
    try {
      const campaign = await getCampaign(id);
      const { loadSessionHealth, ensureNumberStats } = await import('@/lib/gateway/campaign-risk');
      // العدّادات لازم تكون موجودة **قبل** ما خط الأساس يتاخد، وإلا الأساس يطلع
      // فاضي والنبضة الأولى تحكم على تاريخ الحملة كله وتوقفها تاني فورًا.
      if (campaign) await ensureNumberStats(campaign);
      const health = await loadSessionHealth();
      const down = (campaign?.audience?.numberLabels || []).filter((l) => {
        const h = health.byLabel.get(l);
        return !!h && !h.working;
      });
      extra = { knownDownLabels: down };
    } catch (e) {
      console.error('[campaigns] resume health read failed', e);
      extra = { knownDownLabels: [] };
    }
  }

  const result = await setCampaignStatus(id, to, extra);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 409 });

  // الإلغاء بيمسح المستلمين المتبقيين: الحملة الملغية مايصحش تفضل شايلة قايمة
  // جاهزة للإرسال لو حد رجّع حالتها بأي طريقة بعدين.
  if (to === 'cancelled') {
    deleteAllRecipients(id).catch((e) => console.error('[campaigns] cleanup failed', e));
  }

  await logActivityAdmin({
    type: 'bulk_action',
    title: `حملة بوابة: ${to === 'running' ? 'تشغيل' : to === 'paused' ? 'إيقاف مؤقت' : to === 'cancelled' ? 'إلغاء' : 'رجوع لمسودة'}`,
    description: `الحملة ${id} → ${to}`,
    userId: auth.uid,
    userName: auth.name,
    userRole: auth.role,
    entityId: id,
  }).catch(() => { /* التسجيل مايوقفش الفعل */ });

  return NextResponse.json({ ok: true, status: to });
}

/**
 * PUT — تعديل حملة: «وقّف، عدّل، كمّل من مكانك».
 *
 * الحملة لازم تكون موقوفة (الواجهة بتوقفها الأول). اللي اتبعتلهم خلاص مابيتلمسوش؛
 * المستنيين بياخدوا النسخة الجديدة. التفاصيل والحدود في `updateCampaign`.
 */
export async function PUT(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireOperator(request);
  if (auth instanceof NextResponse) return auth;
  if (auth.role !== 'admin') return NextResponse.json({ error: 'admin only' }, { status: 403 });

  const { id } = await ctx.params;
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'bad json' }, { status: 400 });
  }

  const input: EditCampaignInput = {};
  if (body.name !== undefined) input.name = String(body.name);
  if (body.variants !== undefined) input.variants = sanitizeVariants(body.variants);
  if (body.salutations !== undefined) input.salutations = sanitizeSalutations(body.salutations);
  if (body.imageUrl !== undefined) input.imageUrl = body.imageUrl ? String(body.imageUrl).slice(0, 500) : null;
  if (body.pacing && typeof body.pacing === 'object') input.pacing = body.pacing as EditCampaignInput['pacing'];
  if (body.firstContactDailyCap !== undefined) input.firstContactDailyCap = Number(body.firstContactDailyCap);
  if (body.audience && typeof body.audience === 'object') {
    const a = body.audience as Record<string, unknown>;
    input.audience = {
      ...(Array.isArray(a.numberLabels)
        ? { numberLabels: (a.numberLabels as unknown[]).map((l) => String(l).trim()).filter(Boolean).slice(0, 10) }
        : {}),
      ...(a.maxRecipients !== undefined
        ? { maxRecipients: Math.min(MAX_CAMPAIGN_RECIPIENTS, Math.max(1, Number(a.maxRecipients) || 1)) }
        : {}),
      ...(a.source !== undefined
        ? { source: a.source === 'official_first_contact' ? ('official_first_contact' as const) : ('gateway' as const) }
        : {}),
    };
  }
  if (Array.isArray(body.removeNumberLabels)) {
    input.removeNumberLabels = (body.removeNumberLabels as unknown[]).map((l) => String(l).trim()).filter(Boolean).slice(0, 10);
  }

  const result = await updateCampaign(id, input, auth.name);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });

  if (result.changed.length) {
    await logActivityAdmin({
      type: 'bulk_action',
      title: 'تعديل حملة بوابة',
      description: `الحملة ${id}: ${result.changed.join(' · ')}${result.removedPending ? ` — اتخطى ${result.removedPending} مستني` : ''}`,
      userId: auth.uid,
      userName: auth.name,
      userRole: auth.role,
      entityId: id,
    }).catch(() => { /* التسجيل مايوقفش التعديل */ });
  }

  return NextResponse.json(result);
}
