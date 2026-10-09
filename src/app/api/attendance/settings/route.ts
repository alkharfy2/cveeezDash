import { NextRequest, NextResponse } from 'next/server';
import { requireStaff } from '@/lib/api-auth';
import { getAttendanceSettings, saveAttendanceSettings } from '@/lib/attendance/settings-service';
import {
  ATTENDANCE_MANAGER_ROLES,
  mergeAttendanceSettings,
  type AttendanceSettings,
  type LateTier,
  type AbsentTier,
  type CommissionTier,
  type OfficeLocation,
} from '@/lib/attendance/settings-types';
import type { DayOfWeek } from '@/lib/shift-types';

// GET  /api/attendance/settings — يقرأ إعدادات نظام الحضور (مدير/أدمن).
// POST /api/attendance/settings — يحفظها.
//
// المجموعة `attendance_settings` مقفولة على الكتابة في القواعد؛ الكتابة كلها من هنا
// بالـAdmin SDK بعد التحقق من الدور — نفس نمط باقي مسارات الحضور.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DAYS: ReadonlySet<string> = new Set([
  'saturday', 'sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday',
]);

export async function GET(request: NextRequest) {
  const op = await requireStaff(request);
  if (op instanceof NextResponse) return op;
  if (!ATTENDANCE_MANAGER_ROLES.has(op.role)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  return NextResponse.json({ ok: true, settings: await getAttendanceSettings() });
}

export async function POST(request: NextRequest) {
  const op = await requireStaff(request);
  if (op instanceof NextResponse) return op;
  if (!ATTENDANCE_MANAGER_ROLES.has(op.role)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  const body = (await request.json().catch(() => null)) as Partial<AttendanceSettings> | null;
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'bad-input' }, { status: 400 });
  }

  // التحقق المتقاطع تحت لازم يشوف الإعدادات **المحفوظة** مش الافتراضية: حفظ جزئي
  // (بيبعت حقل واحد بس) كان هيتحقق ضد قيم مش دي اللي هتشتغل فعلاً.
  const current = await getAttendanceSettings();
  if (body.whatsappCheckInEnabled !== undefined) {
    if (typeof body.whatsappCheckInEnabled !== 'boolean') {
      return NextResponse.json({ error: 'bad-whatsapp-check-in' }, { status: 400 });
    }
    if (op.role !== 'admin' && body.whatsappCheckInEnabled !== current.whatsappCheckInEnabled) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }
  }
  const clean = sanitize(body, current);
  if ('error' in clean) return NextResponse.json({ error: clean.error }, { status: 400 });

  const settings = await saveAttendanceSettings(clean.value, { uid: op.uid, name: op.name });
  return NextResponse.json({ ok: true, settings });
}

/**
 * تنظيف + تحقق. الواجهة بتتحقق كمان، بس دي القيم اللي بتتحول لفلوس في مرتبات ناس —
 * فمينفعش نثق في الـclient. أي رقم غلط بيترفض بدل ما يتخزّن ويطلع خصم بايظ الشهر الجاي.
 */
function sanitize(
  b: Partial<AttendanceSettings>,
  current: AttendanceSettings,
): { value: Partial<AttendanceSettings> } | { error: string } {
  const out: Partial<AttendanceSettings> = {};
  const num = (v: unknown, min: number, max: number): number | null => {
    const n = Number(v);
    return Number.isFinite(n) && n >= min && n <= max ? n : null;
  };

  if (b.whatsappCheckInEnabled !== undefined) out.whatsappCheckInEnabled = b.whatsappCheckInEnabled;
  if (b.systemEnabled !== undefined) out.systemEnabled = !!b.systemEnabled;
  if (b.earlyLeaveEnabled !== undefined) out.earlyLeaveEnabled = !!b.earlyLeaveEnabled;
  if (b.slaEnabled !== undefined) out.slaEnabled = !!b.slaEnabled;

  const scalars: Array<[keyof AttendanceSettings, number, number]> = [
    ['maxGpsAccuracyMeters', 10, 10_000],
    ['graceMinutes', 0, 240],
    ['lateCutoffMinutes', 5, 1440],
    ['lateExtensionMinutes', 0, 240],
    ['autoCheckoutPenaltyDays', 0, 5],
    ['absentFirstDays', 0, 30],
    ['absentRepeatDays', 0, 30],
    ['maxDailyDeductionDays', 0, 5],
    ['defaultTargetHours', 0, 24],
    ['hoursShortfallGraceMinutes', 0, 480],
    ['slaWarnMinutes', 1, 1440],
    ['slaEscalateMinutes', 1, 1440],
    ['slaViolationsPerPenalty', 1, 1000],
    ['slaPenaltyAmount', 0, 1_000_000],
  ];
  for (const [key, min, max] of scalars) {
    if (b[key] === undefined) continue;
    const n = num(b[key], min, max);
    if (n === null) return { error: `bad-${String(key)}` };
    (out as Record<string, unknown>)[key] = n;
  }

  if (b.lateBankMonthlyMinutes !== undefined) {
    const n = num(b.lateBankMonthlyMinutes, 0, 1440);
    if (n === null) return { error: 'bad-late-bank' };
    out.lateBankMonthlyMinutes = n;
  }
  if (b.lateBankBandMaxMinutes !== undefined) {
    const n = num(b.lateBankBandMaxMinutes, 1, 1440);
    if (n === null) return { error: 'bad-late-bank' };
    out.lateBankBandMaxMinutes = n;
  }

  if (b.slaOwnerWhatsapp !== undefined) {
    const raw = String(b.slaOwnerWhatsapp || '').trim();
    if (raw && !/^\+?\d{8,15}$/.test(raw.replace(/[\s-]/g, ''))) return { error: 'bad-whatsapp' };
    out.slaOwnerWhatsapp = raw.replace(/[\s-]/g, '');
  }

  if (b.weeklyOffDays !== undefined) {
    if (!Array.isArray(b.weeklyOffDays) || b.weeklyOffDays.some((d) => !DAYS.has(String(d)))) {
      return { error: 'bad-weekly-off' };
    }
    // كل أيام الأسبوع إجازة = مفيش شغل خالص، وده بيقسم على صفر في قيمة اليوم.
    if (b.weeklyOffDays.length >= 7) return { error: 'all-days-off' };
    out.weeklyOffDays = [...new Set(b.weeklyOffDays as DayOfWeek[])];
  }

  if (b.holidays !== undefined) {
    if (!Array.isArray(b.holidays) || b.holidays.some((d) => !/^\d{4}-\d{2}-\d{2}$/.test(String(d)))) {
      return { error: 'bad-holidays' };
    }
    out.holidays = [...new Set(b.holidays.map(String))].sort();
  }

  if (b.locations !== undefined) {
    if (!Array.isArray(b.locations)) return { error: 'bad-locations' };
    const locs: OfficeLocation[] = [];
    for (const [i, raw] of b.locations.entries()) {
      const l = raw as Partial<OfficeLocation>;
      const lat = num(l.lat, -90, 90);
      const lng = num(l.lng, -180, 180);
      const radius = num(l.radiusMeters, 10, 50_000);
      if (lat === null || lng === null || radius === null) return { error: 'bad-location-coords' };
      locs.push({
        id: String(l.id || `loc_${i + 1}`),
        label: String(l.label || 'المكتب').slice(0, 60),
        lat, lng, radiusMeters: radius,
      });
    }
    out.locations = locs;
  }

  if (b.lateTiers !== undefined) {
    if (!Array.isArray(b.lateTiers) || b.lateTiers.length === 0) return { error: 'bad-late-tiers' };
    const tiers: LateTier[] = [];
    for (const raw of b.lateTiers) {
      const t = raw as Partial<LateTier>;
      const from = num(t.fromMinutes, 1, 1440);
      const days = num(t.deductionDays, 0, 5);
      if (from === null || days === null) return { error: 'bad-late-tiers' };
      tiers.push({ fromMinutes: from, deductionDays: days });
    }
    tiers.sort((a, b2) => a.fromMinutes - b2.fromMinutes);
    // شريحة أقل من السماح مستحيل توصلها — الأرجح غلطة إدخال، فنقولها بدل ما نبلعها.
    const grace = out.graceMinutes ?? current.graceMinutes;
    if (tiers[0].fromMinutes <= grace) return { error: 'tier-below-grace' };
    out.lateTiers = tiers;
  }

  if (b.absentTiers !== undefined) {
    if (!Array.isArray(b.absentTiers) || b.absentTiers.length === 0) return { error: 'bad-absent-tiers' };
    const tiers: AbsentTier[] = [];
    const seen = new Set<number>();
    for (const raw of b.absentTiers) {
      const t = raw as Partial<AbsentTier>;
      const from = num(t.fromAbsence, 1, 100);
      const days = num(t.deductionDays, 0, 30);
      if (from === null || days === null) return { error: 'bad-absent-tiers' };
      if (seen.has(from)) return { error: 'bad-absent-tiers' };
      seen.add(from);
      tiers.push({ fromAbsence: from, deductionDays: days });
    }
    tiers.sort((a, b2) => a.fromAbsence - b2.fromAbsence);
    if (tiers[0].fromAbsence !== 1) return { error: 'absent-tier-must-start-at-1' };
    out.absentTiers = tiers;
  }

  if (b.commissionMode !== undefined) {
    if (b.commissionMode !== 'slab' && b.commissionMode !== 'progressive') return { error: 'bad-commission-mode' };
    out.commissionMode = b.commissionMode;
  }

  if (b.commissionTiers !== undefined) {
    if (!Array.isArray(b.commissionTiers) || b.commissionTiers.length === 0) return { error: 'bad-commission-tiers' };
    const tiers: CommissionTier[] = [];
    for (const raw of b.commissionTiers) {
      const t = raw as Partial<CommissionTier>;
      const from = num(t.fromTask, 1, 100_000);
      const pct = num(t.percent, 0, 100);
      if (from === null || pct === null) return { error: 'bad-commission-tiers' };
      const to = t.toTask === null || t.toTask === undefined ? null : num(t.toTask, 1, 100_000);
      if (to !== null && to < from) return { error: 'commission-tier-inverted' };
      tiers.push({ fromTask: from, toTask: to, percent: pct });
    }
    tiers.sort((a, b2) => a.fromTask - b2.fromTask);
    // فجوة أو تداخل بين الشرائح = مهام بتاخد نسبة غلط أو مفيش نسبة خالص، من غير ما
    // يبان في أي شاشة. أرخص بكتير نمسكها هنا.
    for (let i = 1; i < tiers.length; i++) {
      const prevTo = tiers[i - 1].toTask;
      if (prevTo === null) return { error: 'commission-open-tier-not-last' };
      if (tiers[i].fromTask !== prevTo + 1) return { error: 'commission-tier-gap' };
    }
    out.commissionTiers = tiers;
  }

  // التحقق المتقاطع على الحالة النهائية (المحفوظ + التعديل)، مش على التعديل لوحده.
  const merged = mergeAttendanceSettings({ ...current, ...out });
  const lastTier = merged.lateTiers[merged.lateTiers.length - 1];
  if (lastTier && merged.lateCutoffMinutes < lastTier.fromMinutes) return { error: 'cutoff-before-last-tier' };
  if (merged.lateTiers[0].fromMinutes <= merged.graceMinutes) return { error: 'tier-below-grace' };
  // فحوصات البنك بتتطبّق بس لما البنك يكون شغّال. لو المدير قفل البنك (رصيد = 0)
  // قيمة النطاق بقت بلا معنى، وكان بيرفض حفظ إعدادات سليمة عشان رقم مش بيتقرا أصلاً.
  if (merged.lateBankMonthlyMinutes > 0) {
    if (merged.lateBankBandMaxMinutes <= merged.graceMinutes) return { error: 'late-bank-band-below-grace' };
    // النطاق لازم يقف **قبل** أول شريحة خصم. لو اتداخلوا، نفس الدقيقة يبقى ليها
    // معنيين متناقضين — «تتغطّى من الرصيد» و«تتخصم ربع يوم» — والإعداد ده مستحيل
    // المدير يقصده، بس شكله في الشاشة عادي تمامًا.
    if (merged.lateBankBandMaxMinutes >= merged.lateTiers[0].fromMinutes) {
      return { error: 'late-bank-band-overlaps-tier' };
    }
  }
  if (merged.slaEscalateMinutes < merged.slaWarnMinutes) return { error: 'escalate-before-warn' };

  return { value: out };
}
