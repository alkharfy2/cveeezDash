import { distanceMeters, type LocationVerdict } from './settings-types';

const NUM = '(-?\\d+(?:\\.\\d+)?)';
// الترتيب مقصود: `!3d…!4d` هو الدبوس نفسه، أما `@lat,lng` فمركز الكاميرا وممكن يبعد عنه.
const COORD_PATTERNS = [
  '!3d' + NUM + '!4d' + NUM,
  '/(?:search|place|dir)/' + NUM + ',[+\\s]*' + NUM,
  '[?&](?:q|query|ll|destination)=' + NUM + ',[+\\s]*' + NUM,
  '@' + NUM + ',' + NUM,
].map((p) => new RegExp(p));

export function extractCoordinates(url: string): { lat: number; lng: number } | null {
  let value: string;
  try {
    value = decodeURIComponent(url);
  } catch {
    return null;
  }
  for (const pattern of COORD_PATTERNS) {
    const match = value.match(pattern);
    if (!match) continue;
    const lat = Number(match[1]);
    const lng = Number(match[2]);
    if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
      return { lat, lng };
    }
  }
  return null;
}

/** لينك مختصر (maps.app.goo.gl) — مفيهوش إحداثيات، لازم يتفتح على السيرفر الأول. */
export function isShortMapLink(url: string): boolean {
  try {
    const u = new URL(url.trim());
    return u.protocol === 'https:' && (u.hostname === 'maps.app.goo.gl' || (u.hostname === 'goo.gl' && u.pathname.startsWith('/maps')));
  } catch {
    return false;
  }
}

const GOOGLE_HOST = /^(?:www\.|maps\.)?google\.[a-z]{2,3}(?:\.[a-z]{2})?$/;

/**
 * إحداثيات أي لينك خرائط جوجل، حتى المختصر: بيمشي ورا التحويلات (لحد 4) ويقرا
 * الإحداثيات من عنوان التحويل. **سيرفر بس** — المتصفح مبيقدرش يقرا عنوان التحويل.
 * بيفتح لينكات جوجل بس (حماية من استخدامه لفتح عناوين داخلية).
 */
export async function resolveMapCoordinates(
  url: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ lat: number; lng: number } | null> {
  const direct = extractCoordinates(url);
  if (direct) return direct;
  let current = url.trim();
  for (let hop = 0; hop < 4; hop++) {
    let u: URL;
    try {
      u = new URL(current);
    } catch {
      return null;
    }
    const allowed = u.protocol === 'https:'
      && (u.hostname === 'maps.app.goo.gl' || u.hostname === 'goo.gl' || GOOGLE_HOST.test(u.hostname));
    if (!allowed) return null;
    const res = await fetchImpl(u.toString(), { redirect: 'manual', signal: AbortSignal.timeout(6_000) });
    const next = res.headers.get('location');
    if (!next) return null;
    current = new URL(next, u).toString();
    const coords = extractCoordinates(current);
    if (coords) return coords;
  }
  return null;
}

/** رسالة الرفض للموظف لما حضوره/انصرافه «من المكتب» يتسجّل وهو مش في المكتب. */
export function officeRefusalMessage(v: LocationVerdict, permissionDenied: boolean, action: 'الحضور' | 'الانصراف'): string {
  if (v.reason === 'no-fix') {
    return permissionDenied
      ? `لازم تسمح للمتصفح بالوصول للموقع عشان تسجّل ${action} من المكتب.`
      : 'الجهاز ما حدّدش موقعك. شغّل الموقع وجرّب تاني، أو سجّل من موبايلك وانت في المكتب.';
  }
  if (v.reason === 'poor-accuracy') {
    return 'دقة تحديد الموقع ضعيفة. جرّب تاني بعد شوية، أو سجّل من موبايلك وانت في المكتب.';
  }
  return `لازم تكون في المكتب عشان تسجّل ${action} — موقعك دلوقتي على بعد ${v.distanceMeters ?? '؟'} متر من المكتب.`;
}

export function verifyHomeLocation(
  fix: { lat: number; lng: number; accuracy?: number | null } | null | undefined,
  homes: { id: string; label: string; lat: number; lng: number }[],
): LocationVerdict {
  const empty = { verified: false, locationId: null, locationLabel: null, distanceMeters: null };
  if (!fix || !Number.isFinite(fix.lat) || !Number.isFinite(fix.lng) || Math.abs(fix.lat) > 90 || Math.abs(fix.lng) > 180) {
    return { ...empty, reason: 'no-fix' };
  }
  const valid = homes.filter(h => Number.isFinite(h.lat) && Number.isFinite(h.lng) && Math.abs(h.lat) <= 90 && Math.abs(h.lng) <= 180);
  if (!valid.length) return { ...empty, reason: 'no-locations-configured' };
  const nearest = valid.map(h => ({ home: h, distance: distanceMeters(fix, h) })).sort((a, b) => a.distance - b.distance)[0];
  const common = { locationId: nearest.home.id, locationLabel: nearest.home.label, distanceMeters: Math.round(nearest.distance) };
  if (fix.accuracy == null || !Number.isFinite(fix.accuracy) || fix.accuracy < 0 || fix.accuracy > 200) {
    return { verified: false, ...common, reason: 'poor-accuracy' };
  }
  return nearest.distance <= 300
    ? { verified: true, ...common, reason: 'ok' }
    : { verified: false, ...common, reason: 'out-of-range' };
}
