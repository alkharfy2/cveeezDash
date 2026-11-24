import { canonicalCustomerKey } from '../customer-key';
import { effectivePolicy } from './policy-store';
import { closedCycleVersion } from './cycle-store';
import type { ScorecardInput } from '../scorecard';
import { saleLines, reviewedSaleLines, collectedSaleLines, taskCollected, orderCollected } from '../statement-money';
import { readSaleReviewState, applyStatementSaleReviews } from './sale-reviews';
import { classifyRefunds } from './refunds';
import { getAdminDb } from '../../firebase-admin';
import { cycleBounds, cycleYmds, workingDays, TEAM_READ_CAP, TEAM_MONEY_CAP } from '../cycle';
import { aggregateDaily } from '../aggregate';
import type { Daily } from './processor';
import { scorecard } from '../scorecard';
import { payrollV4, type PayrollV4Input } from '../../payroll-v4';
import { readManual, manualNumbers } from '../manual';
import { manualProvenance } from '../provenance';
import { assessmentMetric } from '../assessments';
import { readLatestAssessments } from './assessment-store';
import { prEvidence } from '../../pr/kpis';
import { AUTO_CHECKOUT_PENALTY_FROM, computeMonthDeductions } from '../../attendance/deductions';
import { getAttendanceSettings } from '../../attendance/settings-service';
import { computeEmployeeMonthSummary } from '../../attendance/monthly-deductions';
import type { EmployeeConfigInput } from '../../attendance/employee-config';
import { isLivePayrollEntry } from '../../payroll';
import type { Query, DocumentData } from 'firebase-admin/firestore';

async function bounded(query: Query, cap = TEAM_MONEY_CAP) {
  const result = await query.limit(cap + 1).get();
  if (result.docs.length > cap) throw new RangeError('بيانات الدورة تجاوزت حد القراءة؛ يلزم تقسيم القراءة قبل الحساب أو القفل');
  return result;
}
function millis(v: unknown): number {
  if (typeof v === 'string') {
    return Date.parse(v);
  }
  if (typeof v === 'number') {
    return v;
  }
  return v && typeof (v as { toMillis?: unknown }).toMillis === 'function' ? (v as { toMillis(): number }).toMillis() : NaN;
}
type StatementCycle = Awaited<ReturnType<typeof readStatementCycle>>;
const cycleCache = new Map<string, { expiresAt: number; promise: Promise<StatementCycle> }>();
export function invalidateStatementCycle() { cycleCache.clear(); }
export async function loadStatementCycle(cycle: string) {
  const now = Date.now();
  for (const [key, entry] of cycleCache) {
    if (entry.expiresAt <= now) { cycleCache.delete(key); }
  }
  const cached = cycleCache.get(cycle);
  if (cached) { return cached.promise; }
  // Share all heavy reads, including attendance, across statement and approval requests for 60 seconds.
  const entry = { expiresAt: now + 60_000, promise: readStatementCycle(cycle) };
  cycleCache.set(cycle, entry);
  try {
    return await entry.promise;
  } catch (error) {
    if (cycleCache.get(cycle) === entry) { cycleCache.delete(cycle); }
    throw error;
  }
}
async function readStatementCycle(cycle: string) {
  const b = cycleBounds(cycle);
  const db = getAdminDb();
  const policy = await effectivePolicy(db, cycle);
  const months = [...new Set(cycleYmds(cycle).map(d => d.slice(0, 7)))];
  const [tasks, orders, daily, contacted, decided, users, salary, cycleEntries, monthEntries, settings, refunds] = await Promise.all([
    bounded(db.collection('tasks').where('createdAt', '>=', new Date(b.startMs)).where('createdAt', '<', new Date(b.endMs))),
    bounded(db.collection('orders').where('updatedAt', '>=', new Date(b.startMs))),
    bounded(db.collection('kpi_daily').where('cycleKey', '==', cycle)),
    bounded(db.collection('pr_contacts').where('contactedAt', '>=', new Date(b.startMs)).where('contactedAt', '<', new Date(b.endMs))),
    bounded(db.collection('pr_contacts').where('agreement.decidedAt', '>=', new Date(b.startMs)).where('agreement.decidedAt', '<', new Date(b.endMs))),
    db.collection('users').where('role', '==', 'moderator').limit(TEAM_READ_CAP + 1).get(),
    db.collection('salaries').doc(cycle).get(),
    bounded(db.collection('payroll_entries').where('cycleKey', '==', cycle)),
    bounded(db.collection('payroll_entries').where('monthKey', 'in', months)),
    getAttendanceSettings(),
    bounded(db.collection('refunds').where('appliesToCycle', '==', cycle)),
  ]);
  if (users.docs.length > TEAM_READ_CAP) throw new RangeError('الفريق تجاوز حد القراءة (' + TEAM_READ_CAP + ' موظفة)');
  // Use the existing uid/approved index; never scan every approved statement.
  const approvedByUser = await Promise.all(users.docs.map(d => bounded(db.collection('payroll_statements').where('uid', '==', d.id).where('approved', '==', true), 500)));
  const approved = { docs: approvedByUser.flatMap(s => s.docs) };
  const passedCoursesByUid = new Map(await Promise.all(users.docs.map(async d => [d.id, await dbCourses(d.id, b)] as const)));
  const manualDocs = await Promise.all(users.docs.map(d => db.collection('kpi_manual').doc(cycle + '__' + d.id).get()));
  const assessmentsByUid = new Map(await Promise.all(users.docs.map(async d => [d.id, await readLatestAssessments(db, cycle, d.id)] as const)));
  const attendanceByUid = new Map(await Promise.all(users.docs.map(async d => {
    const summaries = await Promise.all(months.map(monthKey => computeEmployeeMonthSummary({ user: { ...d.data(), uid: d.id } as EmployeeConfigInput, monthKey, settings })));
    return [d.id, summaries.flatMap(s => s.dayInputs)] as const;
  })));
  const pr = { docs: [...new Map([...contacted.docs, ...decided.docs].map(d => [d.id, d])).values()] };
  const entries = { docs: [...new Map([...cycleEntries.docs, ...monthEntries.docs].map(d => [d.id, d])).values()] };
  const reviewState = await readSaleReviewState(db, cycle);
  const allSales = reviewedSaleLines(saleLines(tasks, orders, b), reviewState.reviews);
  const group = <T extends { data(): DocumentData }>(docs: T[], field: string) => {
    const grouped = new Map<string, T[]>();
    for (const doc of docs) {
      const uid = doc.data()[field];
      grouped.set(uid, [...(grouped.get(uid) ?? []), doc]);
    }
    return grouped;
  };
  return { policy, assessmentsByUid, passedCoursesByUid, refunds, approved, tasks, orders, users, manualDocs, salary, settings, attendanceByUid, allSales, saleReviewRevision: reviewState.revision, dailyByUid: group(daily.docs, 'uid'), prByUid: group(pr.docs, 'createdBy'), entriesByUid: group(entries.docs, 'userId') };
}
export async function closedStatementRows(db: import('firebase-admin/firestore').Firestore, cycle: string, frozen: DocumentData, uid?: string): Promise<LiveStatement[]> {
  const reviewState = await readSaleReviewState(db, cycle);
  const teamLines = frozen.saleLines ?? frozen.statements.flatMap((s: LiveStatement) => s.sales ?? []);
  const saved = (frozen.statements as LiveStatement[]).filter(s => !uid || s.uid === uid);
  return Promise.all(saved.map(async statement => {
    const approved = (await db.collection('payroll_statements').doc(cycle + '__' + statement.uid).get()).data();
    if (approved?.approved && approved.snapshot) return { ...approved.snapshot, approved: true, closed: true } as LiveStatement;
    return { ...applyStatementSaleReviews(statement, teamLines, reviewState.reviews), preview: false, approved: false, closed: true, saleReviewRevision: reviewState.revision } as LiveStatement;
  }));
}
export async function statementSources(cycle: string, uid: string, shared?: Awaited<ReturnType<typeof loadStatementCycle>>): Promise<LiveStatement> {
  const db = getAdminDb();
  const frozen = await closedCycleVersion(db, cycle);
  if (frozen) {
    const saved = (await closedStatementRows(db, cycle, frozen, uid))[0];
    if (!saved) throw new RangeError('الموظفة غير موجودة في نسخة الدورة');
    return saved;
  }
  const approved = (await db.collection('payroll_statements').doc(cycle + '__' + uid).get()).data();
  const preview = await liveStatementSources(cycle, uid, shared);
  return { ...preview, approved: approved?.approved === true };
}
export type LiveStatement = Awaited<ReturnType<typeof liveStatementSources>>;
async function liveStatementSources(cycle: string, uid: string, shared?: Awaited<ReturnType<typeof loadStatementCycle>>) {
  const b = cycleBounds(cycle);
  const inCycle = (v: unknown) => millis(v) >= b.startMs && millis(v) < b.endMs;
  const sources = shared ?? await loadStatementCycle(cycle);
  const { tasks, orders, salary, settings, allSales } = sources;
  const userIndex = sources.users.docs.findIndex(d => d.id === uid);
  const userDoc = sources.users.docs[userIndex];
  const manualDoc = sources.manualDocs[userIndex];
  if (!userDoc || !userDoc.exists || userDoc.data()?.role !== 'moderator') {
    throw new RangeError('Moderator not found');
  }
  const manualData = manualDoc.data() ?? {};
  const currentManual = readManual(manualData);
  const manual = manualNumbers(currentManual);
  const attempts = sources.assessmentsByUid.get(uid) ?? [];
  const english = assessmentMetric(attempts, uid, 'english', cycle, manual, manualData);
  const typing = assessmentMetric(attempts, uid, 'typing', cycle, manual, manualData);
  const platforms = assessmentMetric(attempts, uid, 'platforms', cycle, manual, manualData);
  const days = (sources.dailyByUid.get(uid) ?? []).map(d => d.data() as Daily);
  const metrics = aggregateDaily(days, uid);
  const customers = new Set(days.flatMap(d => d.customers.map(c => canonicalCustomerKey(c))));
  const bought = new Set<string>();
  const rows = allSales.filter(line => line.uid === uid);
  const totalCollected = collectedSaleLines(allSales);
  for (const doc of tasks.docs) {
    const t = doc.data();
    if (t.status === 'cancelled') {
      continue;
    }
    const amount = taskCollected(t);
    if (amount > Number(t.refundedAmount ?? 0) && (t.moderatorId === uid || t.assistUids?.includes(uid)) && t.conversationId) {
      // Tasks store conversationId without a collection; never credit several same-ID conversations.
      const matches = [...customers].filter(key => key.endsWith('__' + t.conversationId));
      if (matches.length === 1) {
        bought.add(matches[0]);
      }
    }
  }
  let pmCopies = 0;
  let crossSell = 0;
  for (const doc of orders.docs) {
    const o = doc.data();
    if (o.status === 'cancelled') {
      continue;
    }
    // Actual schema stores verification time on each payment, not paymentVerifiedAt on the order.
    const amount = orderCollected(o, b.startMs, b.endMs);
    const firstVerified = (o.payments ?? []).filter((p: DocumentData) => p.verified).sort((a: DocumentData, c: DocumentData) => millis(a.verifiedAt) - millis(c.verifiedAt))[0];
    if (Number(o.refundedAmount ?? 0) < Number(o.collectedVerified) && firstVerified && inCycle(firstVerified.verifiedAt) && (o.closerUid === uid || o.assistUids?.includes(uid)) && o.conversation) {
      bought.add(canonicalCustomerKey(o.conversation.collection, o.conversation.id));
    }
    if (o.closerUid !== uid || amount <= 0) {
      continue;
    }
    if (Number(o.refundedAmount ?? 0) < Number(o.collectedVerified) && firstVerified && inCycle(firstVerified.verifiedAt)) {
      pmCopies += o.brandId === 'promptmaster' && Number(o.collectedVerified) >= Number(o.total) ? 1 : 0;
      crossSell += o.crossSell === true ? 1 : 0;
    }
  }
  const ymds = new Set(cycleYmds(cycle));
  const months = [...new Set([...ymds].map(d => d.slice(0, 7)))];
  // Reuse cached day classification, including off/future/start dates, without approval rereads.
  const classified = (sources.attendanceByUid.get(uid) ?? []).filter(d => ymds.has(d.ymd));
  const attendance = computeMonthDeductions({ settings, days: classified.map(d => ({ ...d })) });
  const presentDays = attendance.days.filter(d => !d.excused && ['present_offline', 'present_online'].includes(d.status)).length;
  const leaveDays = manual.approvedLeaveDays ?? attendance.days.filter(d => d.excused || d.status === 'leave_planned').length;
  const wd = workingDays(cycle);
  if (leaveDays > wd) {
    throw new RangeError('Leave exceeds cycle working days');
  }
  const previousStatements = sources.approved.docs.map(d => d.data()).filter(d => d.uid === uid && d.cycleKey < cycle).sort((a, b) => b.cycleKey.localeCompare(a.cycleKey));
  const previous = previousStatements[0];
  const refundRows = sources.refunds.docs.map(d => ({ id: d.id, ...d.data() })).filter((r: DocumentData) => r.voided !== true && r.closerUid === uid);
  const { inCycle: refunds, afterPayroll: afterPayrollRefunds } = classifyRefunds(refundRows, previousStatements);
  const collected = rows.reduce((s, r) => s + (r.counted ? r.amount : 0), 0);
  const evidence = prEvidence((sources.prByUid.get(uid) ?? []).map(d => d.data()) as Parameters<typeof prEvidence>[0], uid, b.startMs, b.endMs);
  const passedCourses = sources.passedCoursesByUid.get(uid) ?? 0;
  const coursesManual = passedCourses === 0 && manual.courses !== undefined;
  const inputs: ScorecardInput = { ...manual, english: english.value, typing: typing.value, platformTests: platforms.value, provenance: { 9: manual.quality === undefined ? { source: 'na' } : manualProvenance(manualData, 'quality'), 10: coursesManual ? manualProvenance(manualData, 'courses') : { source: 'measured' }, 11: english.provenance, 12: typing.provenance, 13: platforms.provenance }, courses: coursesManual ? manual.courses : passedCourses, workingDays: wd, approvedLeaveDays: leaveDays, absenceDays: attendance.totals.absentCount, pmTargetPerDay: manual.pmTargetPerDay ?? 2, collected: collected - refunds, pmCopies, prAgreements: evidence.agreements, prContacts: evidence.entitiesContacted, crossSell, firstReplyMeanSec: metrics.meanSec, activeMinutes: metrics.activeMinutes, customers: customers.size, boughtCustomers: [...bought].filter(c => customers.has(c)).length };
  const kpi = scorecard(inputs, sources.policy.dictionary);
  const manualNet = (sources.entriesByUid.get(uid) ?? []).map(d => d.data()).filter(e => e.userId === uid && isLivePayrollEntry(e) && !['auto', 'attendance_auto', 'rating_auto', 'payroll_v4'].includes(e.source) && (e.cycleKey === cycle || (!e.cycleKey && months.includes(e.monthKey) && inCycle(e.createdAt ?? e.date)))).reduce((s, e) => s + (e.type === 'bonus' ? 1 : -1) * (Number(e.amount) || 0), 0);
  const adSpend = typeof salary.data()?.advertisingCost === 'number' ? salary.data()!.advertisingCost as number : undefined;
  // Refunds are dated independently of sale status and attributed to the original closer.
  const presentYmds = new Set(attendance.days.filter(d => !d.excused && ['present_offline', 'present_online'].includes(d.status)).map(d => d.ymd));
  const workedDaily = days.filter(d => presentYmds.has(d.ymd));
  // The policy supplies each day's activity target (300 minutes by default).
  // Include present days without a KPI row; exclude absence/leave/off/future days.
  // «نسي الانصراف» (قرار المالك، أكتوبر 2026): اليوم اللي اتقفل لوحده عليه دقايق خصم بتتجمّع
  // مع دقايق التأخير — نفس عملة السياسة 4 (Σ دقايق ÷ 180 = أيام).
  const forgotMinutes = Math.max(0, settings.autoCheckoutPenaltyMinutes ?? 0);
  const forgotYmds = new Set(attendance.days.filter(d => d.autoCheckout && !d.excused && d.ymd >= AUTO_CHECKOUT_PENALTY_FROM).map(d => d.ymd));
  const timeDays = [...presentYmds].map(ymd => {
    const d = workedDaily.find(row => row.ymd === ymd);
    return { targetActive: sources.policy.dictionary.indicators[6].target,
      activeMinutes: d?.activeMinutes ?? 0, lateStartMinutes: (d?.lateStartMinutes ?? 0) + (forgotYmds.has(ymd) ? forgotMinutes : 0), replyDelayMinutes: d?.replyDelayMinutes ?? 0 };
  });
  const payrollInput: PayrollV4Input = { timeDays, workingDays: wd, baseSalary: manual.baseSalary, collected, totalCollected, adSpend, refunds, afterPayrollRefunds, previousCommissionCarry: previous?.snapshot?.payroll?.commissionDeficit ?? 0, previousUnrecoveredCarry: previous?.snapshot?.payroll?.unrecoveredCarry ?? 0, score: kpi.score, lateStartMinutes: timeDays.reduce((s, d) => s + d.lateStartMinutes, 0), replyDelayMinutes: workedDaily.reduce((s, d) => s + d.replyDelayMinutes, 0), targetActive: kpi.targetActive, activeMinutes: workedDaily.reduce((s, d) => s + d.activeMinutes, 0), presentDays, absenceDays: attendance.totals.absentCount, manualNet };
  const payroll = payrollV4(payrollInput, sources.policy.dictionary.ratingThresholds);
  return { approved: false, inputs, payrollInput, saleReviewRevision: sources.saleReviewRevision, saleReviewUnavailable: false, policyVersionId: sources.policy.id, policyDictionary: sources.policy.dictionary, closed: false, cycle, uid, previousApprovedVersionId: previous?.approvedVersionId ?? null, refundRows, name: userDoc.data()?.name ?? uid, preview: true, manual: currentManual, settings: { baseSalary: { value: manual.baseSalary ?? 3000, ...(manual.baseSalary === undefined ? { source: 'default' as const } : manualProvenance(manualData, 'baseSalary')) }, pmTargetPerDay: { value: manual.pmTargetPerDay ?? 2, ...(manual.pmTargetPerDay === undefined ? { source: 'default' as const } : manualProvenance(manualData, 'pmTargetPerDay')) }, approvedLeaveDays: { value: leaveDays, ...(manual.approvedLeaveDays === undefined ? { source: 'measured' as const } : manualProvenance(manualData, 'approvedLeaveDays')) } }, kpi, payroll, sales: rows, attendance, metrics, sources: { adSpend: 'salaries/' + cycle + '.advertisingCost (accounting month as-is; inaugural cycle exception)', refunds: 'refunds.appliesToCycle (voided excluded); approved previous sales deduct from whole salary', orders: 'payments[].verifiedAt', activeMinutes: 'kpi_daily; pre-presence days from replies only' } };
}

async function dbCourses(uid: string, bounds: ReturnType<typeof cycleBounds>) {
  const results = await getAdminDb().collection('course_results').where('uid', '==', uid).where('passed', '==', true).limit(501).get();
  if (results.docs.length > 500) throw new RangeError('نتائج الكورسات تجاوزت حد القراءة (500 نتيجة لكل موظفة)');
  return results.docs.filter(d => {
    const decidedAt = millis(d.data().decidedAt);
    return decidedAt >= bounds.startMs && decidedAt < bounds.endMs;
  }).length;
}
