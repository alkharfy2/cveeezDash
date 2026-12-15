import { NextRequest, NextResponse } from 'next/server';
import type { Query } from 'firebase-admin/firestore';
import { requireOperator } from '@/lib/api-auth';
import { can } from '@/lib/access/capabilities';
import { getAdminDb } from '@/lib/firebase-admin';
import { readSanadRuntimeFresh } from '@/lib/sanad/config';
import { sanadLog } from '@/lib/sanad/redact';
import type { Conversation } from '@/lib/sanad/funnel/store';
import { matchJobFromVacancy } from '@/lib/sanad/match/job';
import { digestYmdFor, readAllocConfig, readSanadHolidays, saveAllocConfig } from '@/lib/sanad/alloc/config';
import { releaseAllocation, resolveReview } from '@/lib/sanad/alloc/ledger';
import { runAllocation, type AllocationRunDoc } from '@/lib/sanad/alloc/run';
import { allocationCustomerLabel, jobDisplay } from '@/lib/sanad/alloc/presentation';
import { ALLOC_COL, type Allocation, type AllocState } from '@/lib/sanad/alloc/types';
import { readDailyConfig, saveDailyConfig } from '@/lib/sanad/daily/config';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const states: AllocState[] = ['reserved', 'authorised', 'consumed', 'delivered', 'released'];
const validId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
function validationArabic(errors: string[]): string[] {
  return errors.map(message => {
    if (message.includes('workStart must precede workEnd')) return 'بداية العمل لازم تكون قبل نهاية العمل';
    if (message.includes('ackDeadline must be inside working hours')) return 'موعد تأكيد الاستلام لازم يكون داخل ساعات العمل';
    if (message.includes('runAt must leave two allocation runs')) return 'موعد التوزيع لازم يسيب وقت لدورتين توزيع (كل 10 دقايق) قبل آخر موعد للاستلام بنص ساعة';
    if (/^(runAtLocal|ackDeadlineLocal|workStartLocal|workEndLocal):/.test(message)) return 'المواعيد لازم تكون بصيغة ساعة:دقيقة من 00:00 لـ 23:59';
    if (/^(enabled|includeTest):/.test(message)) return 'اختيارات التشغيل والاختبار لازم تكون صح أو غلط';
    if (message.startsWith('reapplyDays:')) return 'مدة إعادة التقديم لازم تكون رقم صحيح من 60 لـ 365 يوم';
    const caps: Record<string, [string, number]> = { perVacancy: ['حد الوظيفة', 3], perEmployerRole30d: ['حد الشركة والتخصص', 3],
      perInbox7d: ['حد البريد خلال أسبوع', 10], perCustomerDaySends: ['حد الإرسال اليومي للعميل', 5],
      perCustomerDayReservations: ['حد الحجوزات اليومية للعميل', 10] };
    const field = message.split(':')[0];
    if (caps[field]) return `${caps[field][0]} لازم يكون رقم صحيح من 1 لـ ${caps[field][1]}`;
    return 'إعدادات التخصيص غير صحيحة؛ راجع الحقول المطلوبة';
  });
}
function failure() {
  sanadLog.error('sanad-allocations', 'request failed');
  return NextResponse.json({ error: 'sanad_allocations_failed' }, { status: 500 });
}
export async function GET(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin' || !can(op.access ?? op, 'settings.funnel')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try {
    const params = request.nextUrl.searchParams, state = params.get('state'), convId = params.get('convId');
    const limit = params.has('limit') ? Number(params.get('limit')) : 100;
    if ((state && !states.includes(state as AllocState)) || (convId && !validId(convId))
      || !Number.isInteger(limit) || limit < 1 || limit > 100) return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
    const db = getAdminDb(), collection = db.collection(ALLOC_COL.allocations);
    const [config, dailyConfig, runtime, holidays] = await Promise.all([readAllocConfig(db), readDailyConfig(db), readSanadRuntimeFresh(process.env, db), readSanadHolidays(db)]);
    const digestYmd = digestYmdFor(Date.now(), config, holidays);
    let query: Query = collection;
    if (state) query = query.where('state', '==', state);
    if (convId) query = query.where('convId', '==', convId);
    const [run, aggregateCounts, review, allocations] = await Promise.all([
      db.doc(`sanad_alloc_runs/${digestYmd}`).get(),
      Promise.all(states.map(s => collection.where('state', '==', s).count().get())),
      collection.where('needsReview', '==', true).count().get(), query.orderBy('updatedAtMs', 'desc').limit(limit).get(),
    ]);
    const vacancyIds = [...new Set(allocations.docs.map(d => (d.data() as Allocation).vacancyId))];
    const convIds = [...new Set(allocations.docs.map(d => (d.data() as Allocation).convId))];
    const [vacancies, conversations] = await Promise.all([
      vacancyIds.length ? db.getAll(...vacancyIds.map(id => db.doc(`sanad_vacancies/${id}`))) : [],
      convIds.length ? db.getAll(...convIds.map(id => db.doc(`sanad_conversations/${id}`))) : [],
    ]);
    const vacancyById = new Map(vacancies.map(d => [d.id, d.data()]));
    const conversationById = new Map(conversations.map(d => [d.id, d.data() as Partial<Conversation> | undefined]));
    const items = allocations.docs.map(doc => {
      const a = doc.data() as Allocation, vacancy = vacancyById.get(a.vacancyId);
      const job = matchJobFromVacancy(a.vacancyId, vacancy ?? {});
      job.employer.confidential ||= vacancy?.confidential === true;
      return { allocId: doc.id, convId: a.convId, vacancyId: a.vacancyId, ...jobDisplay(job),
        channel: a.channel, score: a.score, state: a.state, version: a.version, needsApproval: a.needsApproval,
        ackDeadlineMs: a.ackDeadlineMs, approvalDeadlineMs: a.approvalDeadlineMs, deliverDeadlineMs: a.deliverDeadlineMs,
        needsReview: a.needsReview, releaseReason: a.releaseReason, scope: a.scope, digestYmd: a.digestYmd,
        createdAtMs: a.createdAtMs, updatedAtMs: a.updatedAtMs, applyInbox: a.channel === 'email' ? a.applyInbox : null,
        customer: allocationCustomerLabel(conversationById.get(a.convId)) };
    });
    const todayRun = run.data() as AllocationRunDoc | undefined;
    return NextResponse.json({ config, dailyConfig, runtime: { enabled: runtime.enabled, dryRun: runtime.dryRun },
      today: { digestYmd, run: todayRun ? { state: todayRun.state, summary: todayRun.summary, runs: todayRun.runs, finishedAtMs: todayRun.finishedAtMs } : null },
      counts: Object.fromEntries(states.map((s, i) => [s, aggregateCounts[i].data().count])), needsReview: review.data().count, items });
  } catch { return failure(); }
}
export async function POST(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin' || !can(op.access ?? op, 'settings.funnel')) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try {
    let body;
    try { body = await request.json(); } catch { return NextResponse.json({ error: 'invalid_input' }, { status: 400 }); }
    if (!body || !['save_config', 'save_daily_config', 'plan', 'run', 'release', 'resolve_review'].includes(body.action)) return NextResponse.json({ error: 'invalid_action' }, { status: 400 });
    const db = getAdminDb(), nowMs = Date.now();
    if (body.action === 'save_daily_config') {
      const result = await saveDailyConfig(db, body.config, { by: op.uid, nowMs });
      if (!result.ok) return NextResponse.json({ error: 'invalid_config', errors: result.errors }, { status: 400 });
      return NextResponse.json({ status: 'ok', dailyConfig: result.config });
    }
    if (body.action === 'save_config') {
      const result = await saveAllocConfig(db, body.config, { by: op.uid, nowMs });
      if (!result.ok) return NextResponse.json({ error: 'invalid_config', errors: validationArabic(result.errors) }, { status: 400 });
      return NextResponse.json({ status: 'ok', config: result.config });
    }
    if (body.action === 'plan' || body.action === 'run') {
      const holidays = await readSanadHolidays(db);
      const result = await runAllocation(db, { nowMs, by: op.uid, mode: body.action, trigger: 'admin', budgetMs: 45_000, holidays });
      if (result.status === 'alloc_disabled') return NextResponse.json({ error: 'alloc_disabled' }, { status: 409 });
      if (result.status === 'busy') return NextResponse.json({ error: 'busy' }, { status: 409 });
      return NextResponse.json(result);
    }
    if (!validId(body.allocId)) return NextResponse.json({ error: 'invalid_alloc_id' }, { status: 400 });
    if (body.action === 'resolve_review' && !['sent', 'not_sent'].includes(body.verdict)) return NextResponse.json({ error: 'invalid_verdict' }, { status: 400 });
    // An authorised item may already be at Gmail: staff answer «اتبعت / ما اتبعتش» (resolve_review), never a blind release.
    const result = body.action === 'release'
      ? await releaseAllocation(db, body.allocId, { reason: 'admin', by: op.uid, atMs: nowMs })
      : await resolveReview(db, body.allocId, { verdict: body.verdict, by: op.uid, nowMs });
    if (result.status === 'refused') return NextResponse.json({ error: result.reason }, { status: result.reason === 'not_found' ? 404 : 409 });
    return NextResponse.json(result);
  } catch { return failure(); }
}
