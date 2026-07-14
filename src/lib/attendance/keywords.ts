// Pure, dependency-free Arabic keyword classifier for employee attendance check-ins
// sent to the dedicated WAHA attendance number. Tolerant of hamza/alef/taa-marbuta
// spelling variants, tashkeel, spacing ("اوف لاين" vs "اوفلاين", "ساعه" vs "ساعة"),
// and Arabic-Indic (١٢٣) / emoji-keycap (1️⃣) digits.
//
// Kept pure (no Firebase/Next imports) so it is trivially unit-testable and shared
// by both the inbound webhook path and any future UI preview.

export type AttendanceIntent =
  | 'present_offline'
  | 'present_online'
  | 'present_generic' // "حاضر" with no explicit mode → resolved to the employee's expected mode
  | 'leave_planned'
  | 'emergency'
  | 'late_extended';

/**
 * Normalize Arabic text for keyword matching: map Arabic-Indic digits -> Latin,
 * strip tashkeel/tatweel/bidi-marks, fold alef+hamza+yaa+taa-marbuta variants,
 * drop anything that isn't an Arabic letter / Latin digit / space, then collapse
 * whitespace and lowercase. Uses \u escapes so invisible marks stay explicit.
 */
export function normalizeArabic(input: string): string {
  if (!input) return '';
  return input
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)) // ١٢٣ -> 123
    .replace(/[ً-ٰٕ]/g, '')  // tashkeel + maddah/hamza marks + superscript alef
    .replace(/ـ/g, '')                 // tatweel
    .replace(/[‎‏‪-‮⁦-⁩]/g, '') // bidi control marks
    .replace(/[أإآٱ]/g, 'ا') // أ إ آ ٱ -> ا
    .replace(/ى/g, 'ي')           // ى -> ي
    .replace(/ة/g, 'ه')           // ة -> ه
    .replace(/[ؤئ]/g, 'ء')   // ؤ ئ -> ء
    .replace(/[^ء-ي0-9\s]/g, ' ') // keep arabic letters + latin digits + space
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Classify a raw inbound message into an attendance intent, or null if it is not a
 * recognizable check-in. Because the message is sent to a number DEDICATED to
 * attendance, matching is permissive on token presence but ordered so the more
 * specific intents (extension / emergency / leave) win over a bare "present".
 */
export function classifyAttendanceIntent(raw: string): AttendanceIntent | null {
  const norm = normalizeArabic(raw);
  if (!norm) return null;
  const compact = norm.replace(/\s+/g, '');

  // Numbered quick-reply from the reminder list (1..5) — must be the WHOLE message.
  if (/^[1-5]$/.test(compact)) {
    return (
      ['present_offline', 'present_online', 'leave_planned', 'emergency', 'late_extended'] as const
    )[Number(compact) - 1];
  }

  // 5) "مد ربع ساعة" — push the deadline back 15 min
  if (
    compact.includes('ربعساعه') || // ربعساعه
    (compact.includes('مد') && compact.includes('ساعه')) || // مد + ساعه
    ((compact.includes('متاخر') || // متاخر
      compact.includes('هتاخر') || // هتاخر
      compact.includes('اتاخر')) && // اتاخر
      compact.includes('ربع')) // ربع
  ) {
    return 'late_extended';
  }
  // 4) "طوارئ" (-> طوار after folding)
  if (compact.includes('طوار')) return 'emergency';
  // 3) "إجازة متفق عليها مسبقًا"
  if (compact.includes('اجازه')) return 'leave_planned'; // اجازه
  // 2) "حاضر أونلاين" (ريموت)
  if (compact.includes('اونلاين')) return 'present_online'; // اونلاين
  // 1) "حاضر أوفلاين" (بالمكتب)
  if (compact.includes('اوفلاين')) return 'present_offline'; // اوفلاين
  // Generic presence with no explicit mode -> caller resolves to the employee's expected mode.
  if (
    compact.includes('حاضر') || // حاضر
    compact.includes('حضور') || // حضور
    compact.includes('موجود') || // موجود
    compact.includes('جيت') || // جيت
    compact.includes('وصلت') // وصلت
  ) {
    return 'present_generic';
  }
  return null;
}
