import { NextRequest, NextResponse } from 'next/server';
import { Timestamp } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { businessYmd } from '@/lib/tz';
import { getTrackedStaff, type EmployeeAttendanceStatus } from '@/lib/attendance/employee-checkin';
import { computeMonthlyAttendance } from '@/lib/attendance/monthly';
import type { AttendancePolicy } from '@/lib/types/user';

// Daily: recompute the office/home monthly quota for the CURRENT Cairo month and upsert each
// tracked employee's attendance PENALTY as a `payroll_entries` doc (type 'penalty', deterministic
// id attendance_{monthKey}_{uid} → idempotent; amount 0 → the prior auto penalty is removed).
// That entry feeds the salary math + «نسبتك الان» automatically. Runs 18:00 UTC (within the Cairo
// day, so the last-of-month run still captures that day). NEVER touches a finalized month, and
// RESPECTS a manager waiver (waived:true). Also reconciles orphans: clears an auto penalty for
// anyone no longer tracked (deactivated / track=false / duplicate-phone) so no stale deduction lingers.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function daysInMonth(monthKey: string): number {
  const [y, m] = monthKey.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (process.env.CRON_SECRET && authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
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

    const totalDays = daysInMonth(monthKey);
    const staff = await getTrackedStaff();
    const trackedUids = new Set(staff.map((s) => s.uid));

    // Compute + upsert/delete one employee's penalty entry. Respects a manager waiver.
    async function applyFor(uid: string, policy: AttendancePolicy): Promise<'penalized' | 'cleared' | 'waived' | 'noop'> {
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
      const entryRef = db.collection('payroll_entries').doc(`attendance_${monthKey}_${uid}`);
      const existing = await entryRef.get();
      if (existing.exists && existing.data()?.waived === true) return 'waived'; // honor manager waiver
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
          },
          { merge: true },
        );
        return 'penalized';
      }
      if (existing.exists) {
        await entryRef.delete();
        return 'cleared';
      }
      return 'noop';
    }

    let penalized = 0;
    let cleared = 0;
    let waived = 0;
    for (const emp of staff) {
      try {
        const r = await applyFor(emp.uid, emp.policy);
        if (r === 'penalized') penalized++;
        else if (r === 'cleared') cleared++;
        else if (r === 'waived') waived++;
      } catch (e) {
        console.error('[attendance-monthly] per-employee error', emp.uid, e);
      }
    }

    // Reconcile orphans: an auto penalty for someone no longer tracked must be cleared
    // (track=false / deactivated / ambiguous). Honor waivers. One month-scoped query, no index.
    let orphansCleared = 0;
    try {
      const monthEntries = await db.collection('payroll_entries').where('monthKey', '==', monthKey).get();
      for (const d of monthEntries.docs) {
        const e = d.data() as { userId?: string; source?: string; waived?: boolean };
        if (e.source === 'attendance_auto' && e.waived !== true && e.userId && !trackedUids.has(e.userId)) {
          await d.ref.delete();
          orphansCleared++;
        }
      }
    } catch (e) {
      console.error('[attendance-monthly] reconcile error', e);
    }

    return NextResponse.json({ ok: true, monthKey, tracked: staff.length, penalized, cleared, waived, orphansCleared });
  } catch (err) {
    console.error('[attendance-monthly] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
