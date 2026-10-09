import type { ShiftName } from '../shift-types';
export interface Swap { requesterUid: string; colleagueUid: string; ymd: string; requesterShift: ShiftName; colleagueShift: ShiftName; status: 'pending' | 'accepted' | 'declined' | 'cancelled' }
export function validateSwapDate(ymd: string, today: string) {
  const days = (Date.parse(ymd + 'T12:00:00Z') - Date.parse(today + 'T12:00:00Z')) / 86400000;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd) || !Number.isInteger(days) || days < 1 || days > 14 || new Date(ymd + 'T12:00:00Z').toISOString().slice(0, 10) !== ymd) throw new RangeError('التاريخ يجب أن يكون خلال 14 يومًا من الغد');
}
export function validateSwap(s: Swap, today: string, requester: ShiftName[], colleague: ShiftName[]) {
  validateSwapDate(s.ymd, today);
  if (s.requesterUid === s.colleagueUid) throw new RangeError('لا يمكن التبديل مع نفسك');
  if (requester.length !== 1 || colleague.length !== 1 || !requester.includes(s.requesterShift) || !colleague.includes(s.colleagueShift)) throw new RangeError('يجب أن يكون لكل موظفة شيفت واحد مطابق في نفس اليوم');
}
export function decideSwap(s: Swap, actor: string, action: 'accepted' | 'declined' | 'cancelled'): Swap {
  if (s.status !== 'pending') throw new RangeError('تم اتخاذ القرار بالفعل');
  if (actor !== (action === 'cancelled' ? s.requesterUid : s.colleagueUid)) throw new RangeError('غير مصرح');
  return { ...s, status: action };
}

export interface SwapDependencies {
  today: () => string;
  scheduled: (uid: string, ymd: string) => Promise<ShiftName[]>;
}
export function createSwapWorkflow(deps: SwapDependencies) {
  return async (swap: Swap, actor: string, action: 'request' | 'accepted' | 'declined' | 'cancelled') => {
    if (action === 'request' && actor !== swap.requesterUid) throw new RangeError('غير مصرح');
    if (action === 'request' || action === 'accepted') {
      const shifts = await Promise.all([swap.requesterUid, swap.colleagueUid].map(uid => deps.scheduled(uid, swap.ymd)));
      validateSwap(swap, deps.today(), shifts[0], shifts[1]);
    }
    const next = action === 'request' ? swap : decideSwap(swap, actor, action);
    const overrides = action === 'accepted' ? [{ uid: swap.requesterUid, shift: swap.colleagueShift }, { uid: swap.colleagueUid, shift: swap.requesterShift }] : [];
    return { swap: next, overrides };
  };
}
