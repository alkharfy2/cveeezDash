import { businessYmd } from '../tz';
import { isLiveOnline } from '../moderator-presence-utils';
import { canAccessBrand } from './brand-access';

export interface ModeratorSlot {
  uid: string;
  name: string;
  role?: string;
  allowedBrands?: string[];
}
export interface DistributionState {
  ymd: string;
  counts: Record<string, number>;
  lastAssignedAt: Record<string, number>;
}
export function eligibleModerator(
  uid: string,
  user: { isActive?: boolean; role?: string; isTrainee?: boolean; name?: string; allowedBrands?: string[]; shiftSchedule?: Record<string, Record<string, boolean>> },
  presence: Parameters<typeof isLiveOnline>[0],
  day: string,
  shift: string,
  brand: string | undefined,
  nowMs: number,
): ModeratorSlot | null {
  if (user.isActive !== true || user.role !== 'moderator' || user.isTrainee
    || user.shiftSchedule?.[day]?.[shift] !== true || !isLiveOnline(presence, nowMs)
    || (brand !== undefined && !canAccessBrand(user, brand))) return null;
  return { uid, name: user.name || uid, role: user.role, allowedBrands: user.allowedBrands };
}
export function currentDistributionState(state: Partial<DistributionState>, nowMs: number): DistributionState {
  const ymd = businessYmd(nowMs);
  return state.ymd === ymd
    ? { ymd, counts: { ...state.counts }, lastAssignedAt: { ...state.lastAssignedAt } }
    : { ymd, counts: {}, lastAssignedAt: {} };
}
/** Eligible roster is read before the transaction; picking has no I/O or mutation. */
export function pickModerator(roster: readonly ModeratorSlot[], state: Partial<DistributionState>, nowMs: number): ModeratorSlot | null {
  const today = currentDistributionState(state, nowMs);
  return [...roster].sort((a, b) =>
    (today.counts[a.uid] || 0) - (today.counts[b.uid] || 0)
    || (today.lastAssignedAt[a.uid] || 0) - (today.lastAssignedAt[b.uid] || 0)
    || a.uid.localeCompare(b.uid),
  )[0] || null;
}
