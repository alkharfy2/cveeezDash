import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { logActivityAdmin } from '@/lib/activity-logger-admin';
import {
  getCampaign, setCampaignStatus, deleteAllRecipients,
  CAMPAIGNS_COLLECTION, RECIPIENTS_SUBCOLLECTION,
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
        sentAt: r.sentAt ?? null,
        repliedAt: r.repliedAt ?? null,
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

  const result = await setCampaignStatus(id, to);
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
