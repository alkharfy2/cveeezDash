import { distanceMeters, type LocationVerdict } from './settings-types';

export function extractCoordinates(url: string): { lat: number; lng: number } | null {
  let value: string;
  try {
    value = decodeURIComponent(url);
  } catch {
    return null;
  }
  const n = '(-?\\d+(?:\\.\\d+)?)';
  for (const pattern of ['@' + n + ',' + n, '[?&]q=' + n + ',' + n, '!3d' + n + '!4d' + n]) {
    const match = value.match(new RegExp(pattern));
    if (!match) continue;
    const lat = Number(match[1]);
    const lng = Number(match[2]);
    if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
      return { lat, lng };
    }
  }
  return null;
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
