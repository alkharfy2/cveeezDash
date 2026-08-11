// قراءة/كتابة إعدادات الحضور من Firestore (Admin SDK — سيرفر فقط).
//
// نفس نمط `shift-service.ts`: مستند إعدادات واحد بيتقرا من مسارات ساخنة (كل تسجيل
// حضور، كل لفّة كرون)، فبيتخزّن في ذاكرة العملية بـTTL قصير. الفشل بيتخزّن كمان
// لمدة أقصر عشان انقطاع Firestore ما يتحوّلش لضغط استعلامات في اللحظة الغلط.
import { getFirestore } from 'firebase-admin/firestore';
import { getApps } from 'firebase-admin/app';
import {
  DEFAULT_ATTENDANCE_SETTINGS,
  mergeAttendanceSettings,
  type AttendanceSettings,
} from './settings-types';

export const ATTENDANCE_SETTINGS_COLLECTION = 'attendance_settings';
export const ATTENDANCE_SETTINGS_DOC = 'config';

const TTL_MS = 5 * 60_000;
const FAILURE_TTL_MS = 60_000;

let _cache: { value: AttendanceSettings; expires: number } | null = null;

export async function getAttendanceSettings(): Promise<AttendanceSettings> {
  if (getApps().length === 0) return { ...DEFAULT_ATTENDANCE_SETTINGS };
  if (_cache && _cache.expires > Date.now()) return _cache.value;
  try {
    const doc = await getFirestore()
      .collection(ATTENDANCE_SETTINGS_COLLECTION)
      .doc(ATTENDANCE_SETTINGS_DOC)
      .get();
    const value = mergeAttendanceSettings(doc.exists ? (doc.data() as Partial<AttendanceSettings>) : null);
    _cache = { value, expires: Date.now() + TTL_MS };
    return value;
  } catch (e) {
    console.error('[attendance-settings] read failed, using defaults', e);
    const value = { ...DEFAULT_ATTENDANCE_SETTINGS };
    _cache = { value, expires: Date.now() + FAILURE_TTL_MS };
    return value;
  }
}

/** كتابة الإعدادات (من واجهة المدير) + تصفير الكاش فوراً في نفس العملية. */
export async function saveAttendanceSettings(
  patch: Partial<AttendanceSettings>,
  by: { uid: string; name?: string },
): Promise<AttendanceSettings> {
  const db = getFirestore();
  const ref = db.collection(ATTENDANCE_SETTINGS_COLLECTION).doc(ATTENDANCE_SETTINGS_DOC);
  const current = await ref.get();
  const merged = mergeAttendanceSettings({
    ...(current.exists ? (current.data() as Partial<AttendanceSettings>) : {}),
    ...patch,
  });
  await ref.set(
    { ...merged, updatedAt: Date.now(), updatedBy: by.uid, updatedByName: by.name || by.uid },
    { merge: true },
  );
  // الكاش ده لكل عملية (instance) على حدة — الكتابة هنا بتحدّث العملية اللي عملت
  // الحفظ بس، والباقي بيلحق خلال TTL. مقبول: مفيش قرار فلوس بيتاخد في الفرق ده،
  // والكرون الشهري بيعيد الحساب من الصفر كل يوم.
  _cache = { value: merged, expires: Date.now() + TTL_MS };
  return merged;
}

/** للاختبارات + بعد أي كتابة خارجية. */
export function clearAttendanceSettingsCache(): void {
  _cache = null;
}
