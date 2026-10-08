// حلّ اسم سيشن WAHA بتاع خط الموظفين — بالاسم المضبوط، وإلا **بالرقم**.
//
// ── ليه موجودة ───────────────────────────────────────────────────────────────
// أسماء سيشنات WAHA عشوائية (`gw_cveeez_45f977a6`). لما الرقم يتشال ويترجع من
// لوحة البوابة، بيتولّد له **اسم جديد**، والاسم القديم المخزّن في متغيرات البيئة
// يفضل مشاور على سيشن مش موجود. كل إرسال بيرجّع HTTP 422
// «Session does not exist» — من غير أي إنذار.
//
// ده مش سيناريو نظري: اتكشف على الإنتاج (سبتمبر 2026) والقيمة المخزّنة كانت
// `gw_cveeez_45f977a6` بينما رقم الحضور +201001482501 شغّال تحت
// `gw_cveeez_169079f5`. النتيجة إن **تلات مزايا** كانت واقفة صامتة:
//   · تأكيدات تسجيل الحضور وتذكيراته  (`employee-checkin.ts`)
//   · تنبيهات تأخير الرد               (`attendance/sla.ts`)
//   · تحويل رسايل المشتري لواتساب صاحبها (`whatsapp/owner-relay.ts`)
//
// الرقم ثابت ومعروف؛ الاسم هو اللي بيتغيّر. فبنستخدم الرقم كمرجع.
import { getAdminDb } from '@/lib/firebase-admin';
import { wahaSessionApi } from '@/lib/gateway/waha-client';

const CONFIGURED = (process.env.ATTENDANCE_WAHA_SESSION || '').trim();
const NUMBER = (process.env.ATTENDANCE_WHATSAPP_NUMBER || '').trim();

interface WahaSession { name: string; status?: string; me?: { id?: string | null } | null }

/** أرقام بس — عشان نقارن `201001482501@c.us` بـ`+201001482501`. */
function digits(s: string): string {
  return s.replace(/\D/g, '');
}

// السيشنات بتتغيّر نادر جداً، والحل ده بيتنادى على مسار كل رسالة واردة على خط
// الموظفين. 10 دقايق كفاية إن تغيير يتلقط من غير ما نستعلم في كل مرة.
let cache: { at: number; name: string | null } | null = null;
const TTL_MS = 10 * 60_000;

/**
 * اسم السيشن اللي المفروض نبعت منه، أو `null` لو الخط مش متظبّط/مش موجود.
 *
 * الترتيب: خط الإشعارات من الإعدادات لو موجود → الاسم المضبوط → السيشن اللي رقمه يطابق
 * `ATTENDANCE_WHATSAPP_NUMBER`. لو الاتنين فشلوا بنسجّل تحذير واضح بدل ما
 * نسيب الإرسال يفشل بـ422 غامضة.
 */
export async function resolveAttendanceSession(): Promise<string | null> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.name;

  let resolved: string | null = null;
  try {
    let staffLineSession: unknown = null;
    try {
      const settings = await getAdminDb().collection('settings').doc('notifications').get();
      staffLineSession = settings.data()?.staffLineSession;
    } catch (err) {
      console.error('[attendance] فشل قراءة خط الموظفين — هنستخدم إعدادات البيئة', err);
    }
    if (!staffLineSession && !CONFIGURED && !NUMBER) {
      cache = { at: Date.now(), name: null };
      return null;
    }
    const res = await wahaSessionApi('GET', '/api/sessions');
    const list = Array.isArray(res.data) ? (res.data as WahaSession[]) : [];

    // 1) الاسم المضبوط لو لسه موجود — أسرع وأدق.
    if (typeof staffLineSession === 'string' && list.some(s => s.name === staffLineSession)) {
      resolved = staffLineSession;
    } else if (CONFIGURED && list.some((s) => s.name === CONFIGURED)) {
      resolved = CONFIGURED;
    } else if (NUMBER) {
      // 2) وإلا ندوّر بالرقم. ده اللي بيخلي إعادة إضافة الرقم ما تكسرش حاجة.
      const want = digits(NUMBER);
      const match = list.find((s) => want && digits(String(s.me?.id ?? '')) === want);
      if (match) {
        resolved = match.name;
        console.warn(
          `[attendance] اسم السيشن اتغيّر: المخزّن "${CONFIGURED}" مش موجود، `
          + `والرقم ${NUMBER} شغّال تحت "${match.name}". بنستخدم الجديد — `
          + 'حدّث ATTENDANCE_WAHA_SESSION عشان توفّر الاستعلام ده.',
        );
      }
    }

    if (!resolved) {
      console.error(
        `[attendance] مفيش سيشن مطابق. المخزّن="${CONFIGURED}" الرقم="${NUMBER}" `
        + `الموجود=[${list.map((s) => s.name).join(', ')}]`,
      );
    }
  } catch (err) {
    // فشل الاستعلام مش سبب نوقف كل حاجة — بنجرّب بالاسم المخزّن.
    console.error('[attendance] فشل حلّ السيشن — هنجرّب بالاسم المخزّن', err);
    resolved = CONFIGURED || null;
  }

  cache = { at: Date.now(), name: resolved };
  return resolved;
}

export function clearAttendanceSessionCache() { cache = null; }
