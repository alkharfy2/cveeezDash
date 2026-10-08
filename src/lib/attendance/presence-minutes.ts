// دقايق الوجود على الداش بورد — الدليل الخام لـ «الوقت النشط» (ق12 + ق43، المرحلة 6).
//
// كل دقيقة بتتسجل برقمها من أول يوم القاهرة (0 = 00:00) في مستند لكل يوم وموظفة:
//   presence_minutes/{ymd}_{uid} = { open: number[], idle: number[], inbox: number[] }
//   open  = التاب ظاهر ومفيش خمول · idle = ظاهر بس خامل · inbox = open وهي على صفحة الإنبوكس
// بنسجّل الخام بس. الحساب (اتحاد مع فترات الرد، وطرح دقايق «فيه عميل مستني»، والقص على
// الشيفت) بيتعمل بعدين من الدليل ده، فأي تعديل في التعريف مايحتاجش بيانات ماتسجلتش.
import { businessStartOfDayMsForYmd, businessYmd } from '@/lib/tz';

export const PRESENCE_MINUTES_COLLECTION = 'presence_minutes';

const MINUTE_MS = 60_000;
/** حد أمان: النبضة بتغطي 6 دقايق بالكتير (MAX_PRESENCE_GAP_MS)، فمفيش مدى أطول من كده. */
const MAX_MARKS = 30;

/**
 * أرقام الدقايق اللي بتلمس المدى [fromMs, toMs]، متقسمة على أيام القاهرة.
 * فرق توقيت القاهرة ساعات كاملة، فحدود الدقيقة بالقاهرة = حدودها بالـ UTC.
 */
export function minuteMarksByDay(fromMs: number, toMs: number): Map<string, number[]> {
  const out = new Map<string, number[]>();
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs < fromMs) return out;
  const last = Math.floor(toMs / MINUTE_MS) * MINUTE_MS;
  const first = Math.max(Math.floor(fromMs / MINUTE_MS) * MINUTE_MS, last - (MAX_MARKS - 1) * MINUTE_MS);
  const dayStart = new Map<string, number>();
  for (let m = first; m <= last; m += MINUTE_MS) {
    const ymd = businessYmd(m);
    let start = dayStart.get(ymd);
    if (start === undefined) {
      start = businessStartOfDayMsForYmd(ymd);
      dayStart.set(ymd, start);
    }
    const marks = out.get(ymd) ?? [];
    marks.push(Math.floor((m - start) / MINUTE_MS));
    out.set(ymd, marks);
  }
  return out;
}
