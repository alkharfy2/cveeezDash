// إشارات المتصفح اللي النبضة بتبعتها مع كل خفقة: هل الموظف **بيشتغل** فعلاً،
// وهو فين.
//
// الملف ده متصفح-only (بيلمس document/navigator) بس منطق القرار فيه نقي وقابل
// للاختبار — الدوال اللي بتاخد قرار بتاخد `now` كباراميتر.
//
// ── ليه الحاجتين مع بعض؟ ────────────────────────────────────────────────────
// `onScreenMinutes` (اللي خصم «نقص الساعات» مبني عليه) بيتحسب من «التاب ظاهر».
// تاب مفتوح على شاشة تانية بيجيب 7 ساعات كاملة من غير ما حد يشتغل — يعني الرقم
// اللي بنخصم عليه فلوس كان قابل للتزوير بإنك تسيب الصفحة مفتوحة.
//
// عشان كده كشف الخمول **مش إشعار بس**: هو اللي بيوقّف عدّاد الساعات. من غير كده
// الـ7 ساعات تفضل رقم وهمي والإشعار مجرد إزعاج.

/** بعد أد إيه من غير أي حركة نعتبره خامل. قرار المالك: ربع ساعة. */
export const IDLE_AFTER_MS = 15 * 60_000;

/** كل أد إيه ناخد عيّنة لوكيشن أثناء الشيفت. قرار المالك: كل ساعة على الأقل. */
export const LOCATION_SAMPLE_EVERY_MS = 60 * 60_000;

/** الأحداث اللي بتثبت إن في بني آدم قدام الشاشة. */
const ACTIVITY_EVENTS = [
  'pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll',
] as const;

/**
 * أقل فرق بين تحديثين لـ«آخر نشاط». `pointermove` بيضرب مئات المرات في الثانية،
 * وكتابة `Date.now()` على كل واحدة فيهم شغل مجاني نتجنبه.
 */
const ACTIVITY_THROTTLE_MS = 5_000;

export interface ActivityTracker {
  /** آخر لحظة اتسجّل فيها نشاط بشري. */
  lastActivityMs(): number;
  stop(): void;
}

/** بيبدأ يسمع لحركة المستخدم. لازم يتنادى في المتصفح بس. */
export function trackActivity(now: () => number = Date.now): ActivityTracker {
  let last = now();
  let lastWrite = 0;

  const onActivity = () => {
    const t = now();
    if (t - lastWrite < ACTIVITY_THROTTLE_MS) return;
    lastWrite = t;
    last = t;
  };

  for (const ev of ACTIVITY_EVENTS) {
    window.addEventListener(ev, onActivity, { passive: true });
  }

  return {
    lastActivityMs: () => last,
    stop: () => {
      for (const ev of ACTIVITY_EVENTS) window.removeEventListener(ev, onActivity);
    },
  };
}

/** خامل = عدّى `IDLE_AFTER_MS` من غير أي حركة. نقية عشان تتختبر. */
export function isIdle(lastActivityMs: number, now: number = Date.now()): boolean {
  return now - lastActivityMs >= IDLE_AFTER_MS;
}

export interface GeoFix {
  lat: number;
  lng: number;
  accuracy: number | null;
}

/**
 * عيّنة لوكيشن **صامتة** — من غير ما تظهر للموظف أي طلب إذن.
 *
 * ⚠️ الصمت هنا مشروط: `getCurrentPosition` بيفتح نافذة إذن لو الإذن لسه ما
 * اتديش. عشان كده بنسأل Permissions API الأول وبنرجع null من غير ما ننادي
 * الجيولوكيشن لو الحالة مش 'granted'. الموظف بيدي الإذن **مرة واحدة** وقت
 * تسجيل الحضور، وبعد كده العيّنات بتاخد صامتة فعلاً.
 *
 * وحدود المتصفح لازم تكون مفهومة: ده بيشتغل **بس** والتاب مفتوح. تاب مقفول =
 * مفيش عيّنة، والسيرفر بيسجّلها كـ«مفيش لوكيشن» مش كـ«بره النطاق» — إن الموظف
 * قافل الداشبورد ده معلومة في حد ذاتها، مش اتهام بالغش.
 */
export async function sampleLocationSilently(timeoutMs = 10_000): Promise<GeoFix | null> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) return null;

  // Permissions API مش موجود في كل المتصفحات (Safari قديم). لو مش موجود بنسيب
  // العيّنة — أهون من إننا نفاجئ الموظف بنافذة إذن في نص شغله.
  try {
    const perm = await navigator.permissions?.query({ name: 'geolocation' as PermissionName });
    if (perm?.state !== 'granted') return null;
  } catch {
    return null;
  }

  return new Promise<GeoFix | null>((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
      }),
      // فشل القراءة مش خطأ نعرضه للموظف — بنسيب العيّنة وخلاص.
      () => resolve(null),
      { enableHighAccuracy: false, timeout: timeoutMs, maximumAge: 5 * 60_000 },
    );
  });
}

/** هل حان وقت عيّنة لوكيشن جديدة؟ (0 = عمرها ما اتاخدت) */
export function shouldSampleLocation(lastSampleMs: number, now: number = Date.now()): boolean {
  return now - lastSampleMs >= LOCATION_SAMPLE_EVERY_MS;
}
