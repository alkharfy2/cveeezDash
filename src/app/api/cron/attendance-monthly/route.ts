import { isCronAuthorized } from '@/lib/server/cron-auth';
import { usesPolicy4 } from '@/lib/kpi/policy';
import { NextRequest, NextResponse } from 'next/server';
import { Timestamp } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { businessYmd } from '@/lib/tz';
import { getShiftConfig } from '@/lib/shift-service';
import { type EmployeeAttendanceStatus } from '@/lib/attendance/employee-checkin';
import { computeMonthlyAttendance } from '@/lib/attendance/monthly';
import { getAttendanceSettings } from '@/lib/attendance/settings-service';
import { resolveEmployeeConfig } from '@/lib/attendance/employee-config';
import {
  computeEmployeeMonthSummary, upsertDeductionEntries, upsertRatingEntry, loadTrackedEmployees,
  legacyQuotaEntryId,
} from '@/lib/attendance/monthly-deductions';
import type { AttendancePolicy } from '@/lib/types/user';
import { isLivePayrollEntry, voidPayrollEntryFields } from '@/lib/payroll';

// كرون يومي: يعيد حساب خصومات الحضور للشهر الجاري (بتوقيت القاهرة) ويكتبها كبنود
// `payroll_entries` بمعرّفات ثابتة → idempotent، وبتغذّي المرتب وصفحة «المرتب» تلقائياً.
//
// نظامين شغالين جنب بعض عن قصد:
//   • النظام الجديد (salaryType = fixed_plus_commission): سلّم تأخير/غياب/انصراف/ساعات
//     من `attendance_settings`، والخصم = أيام × قيمة اليوم. وبيلغي بند النصاب القديم.
//   • النظام القديم (نسبة / مرتب ثابت): نصاب أيام البيت 200ج/يوم زي ما هو — عشان
//     تغيير النظام ما يمسّش حد لسه على الاتفاق القديم (زي دينا).
//
// مبيلمسش شهر معتمد (finalized)، وبيحترم الإعفاء اليدوي (waived).
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function daysInMonth(monthKey: string): number {
  const [y, m] = monthKey.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (!isCronAuthorized(authHeader, process.env.CRON_SECRET)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    const db = getAdminDb();
    const monthKey = businessYmd().slice(0, 7); // 'YYYY-MM' (current Cairo month)

    // Never rewrite a finalized (paid) month.
    const salSnap = await db.collection('salaries').doc(monthKey).get();
    if (salSnap.exists && salSnap.data()?.finalized === true) {
      return NextResponse.json({ ok: true, monthKey, skippedFinalized: true });
    }

    const settings = await getAttendanceSettings();
    const shiftConfig = await getShiftConfig();
    const staff = await loadTrackedEmployees(settings);
    const policyUsers = monthKey >= '2026-10'
      ? await db.collection('users').where('payrollPolicyVersion', '==', 4).get()
      : null;
    const policy4Uids = new Set(policyUsers?.docs.filter(d => usesPolicy4(d.data(), monthKey)).map(d => d.id) ?? []);
    // Reconcile all live legacy auto deductions from October onward, including untracked staff.
    for (const uid of policy4Uids) {
      const oldEntries = await db.collection('payroll_entries').where('userId', '==', uid).where('monthKey', '>=', '2026-10').get();
      let batch = db.batch();
      let writes = 0;
      for (const doc of oldEntries.docs) {
        const entry = doc.data();
        if (entry.monthKey >= '2026-10' && usesPolicy4(policyUsers!.docs.find(d => d.id === uid)!.data(), entry.monthKey) && ['auto', 'attendance_auto', 'rating_auto'].includes(entry.source) && isLivePayrollEntry(entry)) {
          batch.set(doc.ref, { ...voidPayrollEntryFields(entry, 'policy4', 'system'), voidedAt: Timestamp.now() }, { merge: true });
          batch.create(db.collection('audit_log').doc(), {
            action: 'payroll_entry.void', actorUid: 'system', targetCollection: 'payroll_entries',
            targetId: doc.id, reason: 'policy4', before: { amount: entry.amount ?? null }, at: Timestamp.now(),
          });
          writes += 2;
          if (writes >= 450) {
            await batch.commit();
            batch = db.batch();
            writes = 0;
          }
        }
      }
      if (writes > 0) {
        await batch.commit();
      }
    }
    const trackedUids = new Set(staff.map((s) => s.uid));

    const totalDays = daysInMonth(monthKey);

    /** النظام القديم: نصاب أيام البيت (200ج لكل يوم فوق النصاب). */
    async function applyLegacyQuota(uid: string, policy: AttendancePolicy): Promise<string> {
      const refs = Array.from({ length: totalDays }, (_, i) =>
        db.collection('employee_attendance').doc(`${monthKey}-${String(i + 1).padStart(2, '0')}_${uid}`),
      );
      const snaps = await db.getAll(...refs);
      const statusByYmd: Record<string, EmployeeAttendanceStatus | undefined> = {};
      snaps.forEach((s) => {
        if (!s.exists) return;
        const dd = s.data() as { ymd?: string; status?: string };
        if (dd.ymd) statusByYmd[dd.ymd] = dd.status as EmployeeAttendanceStatus;
      });
      const agg = computeMonthlyAttendance({ monthKey, policy, statusByYmd });
      const entryRef = db.collection('payroll_entries').doc(legacyQuotaEntryId(monthKey, uid));
      const existing = await entryRef.get();
      if (existing.exists && existing.data()?.waived === true) return 'waived';
      if (agg.penalty > 0) {
        await entryRef.set(
          {
            userId: uid,
            monthKey,
            type: 'penalty',
            amount: agg.penalty,
            reason: `خصم حضور: ${agg.overQuota} يوم بيت فوق النصاب (بيت ${agg.homeDays} / النصاب ${agg.quota})`,
            source: 'attendance_auto',
            createdAt: Timestamp.now(),
            createdBy: 'system',
            createdByName: 'نظام الحضور',
            voided: false,
          },
          { merge: true },
        );
        return 'penalized';
      }
      if (existing.exists && isLivePayrollEntry(existing.data())) {
        // إلغاء بدل مسح — قاعدة المالك: مفيش مسح لبيانات مالية.
        await entryRef.set(
          { ...voidPayrollEntryFields(existing.data(), 'recalculated_to_zero', 'system'), voidedAt: Timestamp.now() },
          { merge: true },
        );
        return 'cleared';
      }
      return 'noop';
    }

    let newModel = 0;
    let legacy = 0;
    let totalDeducted = 0;
    const errors: string[] = [];

    for (const emp of staff) {
      try {
        if (policy4Uids.has(emp.uid)) {
          continue;
        }
        const summary = await computeEmployeeMonthSummary({ user: emp, monthKey, settings, shiftConfig });
        if (summary.salaryType === 'fixed_plus_commission' || summary.deductionsEnabled) {
          await upsertDeductionEntries(summary, settings);
          totalDeducted += summary.amounts.total;
          newModel++;
        }
        // بند تقييم المحادثات مستقل عن نوع الراتب عن قصد: هو مش «خصم حضور»
        // محتاج قيمة يوم من مرتب ثابت — هو مبلغ ثابت (50 ج للوحدة) بيتطبّق على
        // أي مودريتور بيتقيّم. ربطه بنوع الراتب كان هيستثني اللي على النسبة من
        // نظام الجودة كله من غير سبب.
        if (summary.tracked) {
          try {
            await upsertRatingEntry(monthKey, emp.uid);
          } catch (rErr) {
            console.error('[attendance-monthly] rating entry failed', emp.uid, rErr);
          }
        }
        if (!(summary.salaryType === 'fixed_plus_commission' || summary.deductionsEnabled)) {
          const cfg = resolveEmployeeConfig(emp, settings, monthKey);
          const policy: AttendancePolicy = emp.attendanceProfile?.policy === 'office_only' ? 'office_only' : 'hybrid';
          void cfg;
          await applyLegacyQuota(emp.uid, policy);
          legacy++;
        }
      } catch (e) {
        console.error('[attendance-monthly] per-employee error', emp.uid, e);
        errors.push(emp.uid);
      }
    }

    // Reconcile orphans: an auto entry for someone no longer tracked must be cleared
    // (track=false / deactivated). Honors waivers. One month-scoped query, no index.
    let orphansCleared = 0;
    try {
      const monthEntries = await db.collection('payroll_entries').where('monthKey', '==', monthKey).get();
      for (const d of monthEntries.docs) {
        const e = d.data() as { userId?: string; source?: string; waived?: boolean; voided?: boolean; amount?: number };
        // `rating_auto` لازم يبقى هنا كمان: بند التقييم بيتكتب بنفس منطق
        // الـidempotency، فلو موظف اتشال من التتبع (أو اتعطّل) وبنده اتساب،
        // كان هيفضل في مرتبه للأبد. بيتلغي (مبلغ صفر + السبب) بدل ما يتمسح، فلو
        // اتضح إن ده غلط البند ومبلغه القديم موجودين.
        const AUTO_SOURCES = ['attendance_auto', 'rating_auto'];
        if (AUTO_SOURCES.includes(e.source || '') && e.waived !== true && isLivePayrollEntry(e) && e.userId && !trackedUids.has(e.userId)) {
          await d.ref.set(
            { ...voidPayrollEntryFields(e, 'employee_no_longer_tracked', 'system'), voidedAt: Timestamp.now() },
            { merge: true },
          );
          orphansCleared++;
        }
      }
    } catch (e) {
      console.error('[attendance-monthly] reconcile error', e);
    }

    return NextResponse.json({
      ok: true, monthKey, tracked: staff.length,
      newModel, legacy, totalDeducted: Math.round(totalDeducted), orphansCleared,
      errors: errors.length ? errors : undefined,
    });
  } catch (err) {
    console.error('[attendance-monthly] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
