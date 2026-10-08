export function computeStartLateness(checkInAtMs: number, shiftStartMs: number, graceMinutes = 10): number {
  if (!Number.isFinite(checkInAtMs) || !Number.isFinite(shiftStartMs)) return 0;
  const lateMinutes = (checkInAtMs - shiftStartMs) / 60000;
  return lateMinutes <= graceMinutes ? 0 : Math.max(0, lateMinutes);
}
