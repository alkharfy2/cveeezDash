import { NextRequest, NextResponse } from 'next/server';
import { sanadLog } from '@/lib/sanad/redact';
import { requireOperator } from '@/lib/api-auth';
import { can } from '@/lib/access/capabilities';
import { getAdminDb } from '@/lib/firebase-admin';
import { readSanadRuntimeFresh } from '@/lib/sanad/config';
import { readSanadPlans, readSanadPlansWithStatus, saveSanadPlans } from '@/lib/sanad/plans/config';
import { extendSubscription, listWaitlist, removeFromWaitlist, seatUsage, subscriptionRef } from '@/lib/sanad/plans/store';
import { endSubscriptionNow } from '@/lib/sanad/plans/expire';
import { reviewActivation, type Activation } from '@/lib/sanad/plans/activate';
import type { SanadPlansConfig, Subscription } from '@/lib/sanad/plans/types';
import { subscriptionSummary } from '@/lib/sanad/plans/presentation';
import { SANAD_TRACK_IDS, SANAD_TRACK_LABEL_AR } from '@/lib/sanad/tracks';
import { sanadPlanDeps } from '@/lib/gateway/sanad-plan-deps';
import { runSanadDispatch } from '@/lib/gateway/sanad-bridge';
import { recordSanadSale } from '@/lib/gateway/sanad-sale';
import { sanadConversationAccess } from '@/lib/gateway/sanad-conversation-access';
import { activationEligibility } from '@/lib/sanad/gateway/action-rules';
import { parseGatewaySessions } from '@/lib/sanad/gateway/config';
import { GatewayActionError } from '@/lib/sanad/gateway/actions';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function validationArabic(raw: string[], input: unknown, before: SanadPlansConfig): string[] {
  const plans = (input && typeof input === 'object' && 'plans' in input && Array.isArray(input.plans)) ? input.plans : [];
  const methods: { id?: unknown; labelAr?: unknown }[] = (input && typeof input === 'object' && 'paymentMethods' in input && Array.isArray(input.paymentMethods)) ? input.paymentMethods : [];
  const methodName = (i: number) => { const label = methods[i]?.labelAr; return typeof label === 'string' && label.trim() ? `«${label.trim().slice(0, 40)}»` : `رقم ${i + 1}`; };
  return raw.map(message => {
    // First: a kind nobody knows is quoted inside the message, so its text could look like any branch below.
    if (message.startsWith('paymentMethods')) {
      const method = message.match(/^paymentMethods\.(\d+)\.?(\w*)/);
      if (!method) {
        const twins = methods.flatMap((m, i) => methods.some((other, n) => n !== i && other?.id === m?.id) ? [methodName(i)] : []);
        return message.includes('duplicate') ? `كل نوع دفع بيتضاف مرة واحدة بس؛ المتكرر: ${twins.join(' و')}` : 'طرق الدفع لازم تكون 4 بالكتير';
      }
      const name = methodName(Number(method[1]));
      if (method[2] === 'labelAr') return `اسم طريقة الدفع ${name} لازم يكون من 1 لـ 40 حرف`;
      if (method[2] === 'textAr') return message.includes('{amount}') ? `نص طريقة الدفع ${name} لازم يكون فيه {amount} عشان السعر يتكتب مكانها`
        : `نص طريقة الدفع ${name} لازم يكون من 10 لـ 600 حرف`;
      return `نوع طريقة الدفع ${name} مش من الأنواع المتاحة`;
    }
    if (message.startsWith('paymentInstructionsAr')) return 'تعليمات الدفع لازم تكون نص بحد أقصى 2000 حرف';
    if (message.includes('cannot be deleted')) return 'مينفعش تمسح باقة – وقّفها بدل كده';
    const id = message.match(/^Plan (\S+)/)?.[1];
    if (id) return `مينفعش تغيّر مسار باقة "${before.plans.find(p => p.id === id)?.labelAr ?? id}"`;
    const match = message.match(/^plans\.(\d+)\.(\w+)[.:]/);
    const label = match ? plans[Number(match[1])]?.labelAr ?? `رقم ${Number(match[1]) + 1}` : '';
    const prefix = `باقة "${String(label).slice(0, 60)}"`;
    if (match) {
      switch (match[2]) {
        case 'priceEgp': return `سعر "${String(label).slice(0, 60)}" لازم يكون رقم صحيح من 1 لـ 100000 أو فاضي`;
        case 'durationDays': return `مدة ${prefix} لازم تكون رقم صحيح من 1 لـ 90 يوم`;
        case 'labelAr': return `اسم ${prefix} لازم يكون من 1 لـ 60 حرف`;
        case 'track': return `مسار ${prefix} لازم يكون واحد من التخصصات المتاحة`;
        case 'id': return `معرّف ${prefix} لازم يبدأ بـ sanad_ ويحتوي حروف إنجليزية صغيرة وأرقام وشرطة سفلية`;
        case 'active': return `حالة تشغيل ${prefix} لازم تكون صح أو غلط`;
        case 'trial': return `ضمان تجربة ${prefix} لازم يكون من 1 لـ 100 وظيفة، ومرات المدّ من 0 لـ 10`;
        case 'returning': return `اختيار التجديد في ${prefix} لازم يكون صح أو غلط`;
      }
    }
    const trackLabel = () => SANAD_TRACK_LABEL_AR[SANAD_TRACK_IDS.find(t => message.split(':')[0].split('.').includes(t)) ?? 'engineering'];
    if (message.startsWith('seats.')) return `مقاعد «${trackLabel()}» لازم تكون رقم صحيح من 0 لـ 10000 أو فاضية`;
    if (message.startsWith('guarantee.target.')) return `هدف ضمان «${trackLabel()}» لازم يكون رقم صحيح من 1 لـ 500`;
    if (message.startsWith('guarantee.extendStepDays')) return 'أيام تمديد الضمان لازم تكون رقم صحيح من 1 لـ 30';
    if (message.startsWith('guarantee.guarantee2ApprovedSends')) return 'عدد الإرسالات للضمان الثاني لازم يكون رقم صحيح من 1 لـ 500';
    if (message.startsWith('plans')) return 'لازم يكون فيه من 1 لـ 40 باقة بمعرّفات مختلفة';
    if (message.startsWith('freePreview.')) return 'حدود المعاينة المجانية لازم تكون أرقام صحيحة جوّه الحدود الموضحة';
    if (message.startsWith('version')) return 'إصدار إعدادات الباقات لازم يكون 1';
    if (message.startsWith('updatedBy')) return 'اسم معدّل الإعدادات لازم يكون نص أو فاضي';
    if (message.startsWith('updatedAtMs')) return 'وقت تعديل الإعدادات لازم يكون رقم موجب أو فاضي';
    return 'إعدادات الباقات غير صحيحة؛ راجع الحقول المطلوبة';
  });
}
function failure(error: unknown) {
  if (error instanceof GatewayActionError) return NextResponse.json({ error: error.message }, { status: error.status });
  sanadLog.error('sanad-plans', 'request failed', { error: error instanceof Error ? error.name : 'UnknownError' });
  return NextResponse.json({ error: 'sanad_plans_failed' }, { status: 500 });
}
export async function GET(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin' || !can(op.access ?? op, 'settings.funnel')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try {
    const db = getAdminDb();
    const [configStatus, seats, subs, waitlist, pending, abandoned, audit] = await Promise.all([
      readSanadPlansWithStatus(db), seatUsage(db),
      db.collection('sanad_subscriptions').where('status', 'in', ['active', 'expired', 'ended']).orderBy('updatedAtMs', 'desc').limit(50).get(),
      listWaitlist(db, 50),
      db.collection('sanad_activations').where('status', 'in', ['awaiting_approval', 'reserved', 'sale_recorded', 'subscribed', 'needs_review']).orderBy('createdAtMs', 'desc').limit(50).get(),
      db.collection('sanad_activations').where('status', '==', 'abandoned').orderBy('createdAtMs', 'desc').limit(10).get(),
      db.collection('sanad_config_audit').where('doc', '==', 'plans').orderBy('atMs', 'desc').limit(10).get(),
    ]);
    const { config, valid, defaultsUsed } = configStatus;
    // Cache the bounded joins: at most 100 gateway docs, 50 state docs and 10 user docs.
    const names = new Map<string, Promise<string | null>>();
    const clientName = (id: string | null) => {
      if (!id) return Promise.resolve(null);
      if (!names.has(id)) names.set(id, db.collection('gateway_conversations').doc(id).get().then(s => s.data()?.clientName ?? null));
      return names.get(id)!;
    };
    const subscriptions = await Promise.all(subs.docs.map(async doc => {
      const s = doc.data() as Subscription;
      const [name, state] = await Promise.all([
        s.transport === 'sim' ? Promise.resolve(s.sim?.label ?? null) : clientName(s.gatewayConversationId),
        db.collection('sanad_conversations').doc(doc.id).get(),
      ]);
      const paid = s.periods.filter(p => p.kind === 'new' || p.kind === 'renewal').at(-1)?.guarantee;
      return { convId: doc.id, transport: s.transport, test: s.test, status: s.status, track: s.track, planId: s.planId,
        startedAtMs: s.startedAtMs, endsAtMs: s.endsAtMs, expiredAtMs: s.expiredAtMs, flags: s.flags,
        guarantee: paid ? { type: paid.type, target: paid.target, count: paid.count, approvedSends: paid.approvedSends } : null,
        periods: s.periods.length, clientName: name, gatewayConversationId: s.gatewayConversationId, stage: state.data()?.state?.stage ?? null };
    }));
    const users = new Map<string, Promise<string>>();
    const auditRows = await Promise.all(audit.docs.map(async doc => {
      const a = doc.data(), uid = String(a.by);
      if (!users.has(uid)) users.set(uid, db.collection('users').doc(uid).get().then(s => s.data()?.name || uid));
      return { byName: await users.get(uid), atMs: a.atMs };
    }));
    return NextResponse.json({ config, defaultsUsed, invalidConfig: !valid,
      seats, subscriptions, waitlist: await Promise.all(waitlist.map(async w => ({ ...w, clientName: await clientName(w.gatewayConversationId) }))),
      pendingActivations: [...pending.docs, ...abandoned.docs].map(doc => { const a = doc.data() as Activation;
        return { activationId: doc.id, status: a.status, abandonedReason: a.abandonedReason ?? null, planId: a.planId, labelAr: a.plan.labelAr,
          priceEgp: a.priceEgp, paymentMethod: a.paymentMethod, gatewayConversationId: a.gatewayConversationId,
          createdAtMs: a.createdAtMs, by: a.by }; }), audit: auditRows });
  } catch (error) { return failure(error); }
}
export async function POST(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin' || !can(op.access ?? op, 'settings.funnel')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try {
    let body;
    try { body = await request.json(); } catch { return NextResponse.json({ error: 'invalid_input' }, { status: 400 }); }
    if (!body || !['save', 'extend', 'grant_guarantee2', 'end', 'remove_waitlist', 'approve_activation', 'reject_activation'].includes(body.action)) return NextResponse.json({ error: 'invalid_action' }, { status: 400 });
    const db = getAdminDb(), nowMs = Date.now();
    if (body.action === 'approve_activation' || body.action === 'reject_activation') {
      if (typeof body.activationId !== 'string' || !/^act_[a-f0-9]{40}$/.test(body.activationId)) return NextResponse.json({ error: 'invalid_activation_id' }, { status: 400 });
      const a = (await db.doc(`sanad_activations/${body.activationId}`).get()).data() as Activation | undefined;
      if (!a?.gatewayConversationId) return NextResponse.json({ error: 'activation_not_found' }, { status: 404 });
      const ctx = await sanadConversationAccess(op, a.gatewayConversationId);
      const runtime = await readSanadRuntimeFresh(process.env, db);
      const approve = body.action === 'approve_activation';
      if (approve) {
        const session = String(ctx.conversation.channelNumberId ?? '');
        const sessionDoc = await db.doc(`sanad_gateway_sessions/${session}`).get();
        const e = activationEligibility({ conversation: ctx.conversation, runtime, role: op.role, nowMs,
          allowlisted: parseGatewaySessions().has(session), mode: sessionDoc.data()?.mode });
        // A live request cannot turn into a test activation when the runtime switches back to dry.
        if (!e.eligible || runtime.dryRun || runtime.killed) return NextResponse.json({ error: e.reasonIfNot ?? 'runtime_disabled' }, { status: 409 });
      }
      const result = await reviewActivation({ ...sanadPlanDeps(db, runtime, String(ctx.conversation.brandId ?? 'cveeez')),
        recordSale: approve ? recordSanadSale.bind(null, op) : undefined }, body.activationId,
      { decision: approve ? 'approve' : 'reject', by: op, nowMs });
      if (result.status === 'refused') return NextResponse.json({ error: result.reason }, { status: 409 });
      if (approve && result.status !== 'awaiting_approval' && result.status !== 'abandoned') {
        try { await runSanadDispatch({ gatewayConversationId: a.gatewayConversationId }); }
        catch { sanadLog.error('sanad-plans', 'dispatch deferred'); }
      }
      return NextResponse.json(result);
    }
    if (body.action === 'save') {
      const result = await saveSanadPlans(db, body.config, { by: op.uid, nowMs });
      if (!result.ok) return NextResponse.json({ error: 'invalid_config',
        errors: validationArabic(result.errors, body.config, await readSanadPlans(db)), raw: result.errors }, { status: 400 });
      return NextResponse.json({ status: 'ok', config: result.config });
    }
    if (typeof body.convId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(body.convId)) return NextResponse.json({ error: 'invalid_conv_id' }, { status: 400 });
    if (body.action === 'remove_waitlist') {
      await removeFromWaitlist(db, body.convId, { by: op.uid, nowMs });
      return NextResponse.json({ status: 'ok', waitlisted: false });
    }
    if (body.action === 'end') {
      const sub = (await subscriptionRef(db, body.convId).get()).data() as Subscription | undefined;
      if (!sub || sub.status !== 'active') return NextResponse.json({ error: 'no_subscription' }, { status: 404 });
      const gateway = sub.gatewayConversationId ? (await db.collection('gateway_conversations').doc(sub.gatewayConversationId).get()).data() : null;
      const deps = sanadPlanDeps(db, await readSanadRuntimeFresh(process.env, db), gateway?.brandId ?? 'cveeez');
      const result = await endSubscriptionNow(deps, body.convId, { by: op.uid, nowMs });
      if (sub.gatewayConversationId) {
        try { await runSanadDispatch({ gatewayConversationId: sub.gatewayConversationId }); }
        catch { sanadLog.error('sanad-plans', 'dispatch deferred'); }
      }
      // A refused end (e.g. an unfinished activation holds the subscription) must not look like success.
      if (!result.ended) return NextResponse.json({ error: result.reason ?? 'not_active' }, { status: 409 });
      return NextResponse.json({ status: 'ok', ...result });
    }
    if (body.action === 'extend' && (!Number.isInteger(body.days) || body.days < 1 || body.days > 90
      || typeof body.opId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(body.opId)
      || typeof body.reasonAr !== 'string' || !body.reasonAr.trim() || body.reasonAr.length > 200)) {
      return NextResponse.json({ error: 'invalid_extension' }, { status: 400 });
    }
    try {
      const sub = await extendSubscription(db, body.convId, { kind: body.action === 'extend' ? 'extension_manual' : 'guarantee2',
        ...(body.action === 'extend' ? { days: body.days, reasonAr: body.reasonAr, opId: body.opId } : {}), by: op.uid, nowMs });
      return NextResponse.json({ status: 'ok', subscription: subscriptionSummary(sub) });
    } catch (error) {
      if (error instanceof Error && ['not_active', 'other_activation_pending', 'guarantee2_not_due', 'period_limit', 'invalid_days', 'invalid_reason'].includes(error.message)) {
        return NextResponse.json({ error: error.message }, { status: 409 });
      }
      throw error;
    }
  } catch (error) { return failure(error); }
}
