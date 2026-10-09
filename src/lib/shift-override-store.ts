import { getAdminDb } from './firebase-admin';
import type { ShiftName } from './shift-types';
import { createShiftOverrideLoader } from './shift-overrides';
const loader = createShiftOverrideLoader(async ymd => {
  const snapshot = await getAdminDb().collection('shift_overrides').orderBy('__name__').startAt(ymd + '__').endAt(ymd + '__\uf8ff').get();
  return new Map(snapshot.docs.map(d => [d.id, d.data().shift as ShiftName | null]));
});
export const invalidateShiftOverrides = loader.invalidate;
export const loadShiftOverrides = loader.load;
