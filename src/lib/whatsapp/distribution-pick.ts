import { businessYmd } from '../tz';
import { isLiveOnline } from '../moderator-presence-utils';
import { assistantRatio, canAccessBrand } from './brand-access';

export interface ModeratorSlot {
  uid: string;
  name: string;
  role?: string;
  allowedBrands?: string[];
  /** brandId → N: assistant in that brand («1 كل N دورات»). Missing = primary. */
  assistantBrands?: Record<string, number>;
}

/**
 * الدور في البراند (أكتوبر 2026، قرار المالك).
 *
 * الأساسيين بياخدوا بالدور بترتيب ثابت (الـuid)، والدورة = كل أساسي متاح ياخد عميل.
 * المساعد اللي نسبته N بياخد عميل واحد في **آخر** كل N دورات — فأبرار وآيات أساسيين وآية
 * مساعدة 1 كل 4 = أبرار، آيات ×4 وبعدين آية، وتعيد. مساعدتين على نفس الدورة = واحدة لكل
 * واحدة ورا بعض قبل ما الدورة اللي بعدها تبدأ.
 *
 * مفيش تعويض: اللي غاب أو دخل متأخر بياخد دوره من لحظة ما يبقى متاح (قبل كده العدّ كان
 * يومي، فاللي يرجع بعد غياب كان ياخد كذا عميل ورا بعض لحد ما يلحق).
 * لو مفيش أساسي متاح، المساعدين بياخدوا كل حاجة بالدور بينهم.
 */
export interface RotationState {
  /** آخر أساسي اتدّاله في الدورة الحالية؛ null = على حدّ دورة (أول الدورة الجاية). */
  cursor: string | null;
  /** عدد الدورات اللي خلصت. */
  rounds: number;
  /** رقم الدورة اللي كل مساعد خد فيها آخر مرة (أو بدأ يتحسب منها). */
  assistLast: Record<string, number>;
  /** آخر دورة كان المساعد فيها متاح — بيكشف الرجوع بعد غياب. */
  assistSeen: Record<string, number>;
  /** الدور بين المساعدين لما مفيش أساسي متاح. */
  assistCursor: string | null;
}

export interface DistributionState {
  ymd: string;
  /** إحصائية اليوم (مين خد كام) — مبقتش بتحدد الدور. */
  counts: Record<string, number>;
  lastAssignedAt: Record<string, number>;
  /** مش بيتصفّر مع اليوم: الدور بيكمل من مكانه. */
  rotation?: RotationState;
}

export function eligibleModerator(
  uid: string,
  user: { isActive?: boolean; role?: string; isTrainee?: boolean; name?: string; allowedBrands?: string[]; assistantBrands?: Record<string, number>; shiftSchedule?: Record<string, Record<string, boolean>> },
  presence: Parameters<typeof isLiveOnline>[0],
  day: string,
  shift: string,
  brand: string | undefined,
  nowMs: number,
): ModeratorSlot | null {
  if (user.isActive !== true || user.role !== 'moderator' || user.isTrainee
    || user.shiftSchedule?.[day]?.[shift] !== true || !isLiveOnline(presence, nowMs)
    || (brand !== undefined && !canAccessBrand(user, brand))) return null;
  return {
    uid, name: user.name || uid, role: user.role, allowedBrands: user.allowedBrands,
    ...(user.assistantBrands && typeof user.assistantBrands === 'object' ? { assistantBrands: user.assistantBrands } : {}),
  };
}

export function currentDistributionState(state: Partial<DistributionState>, nowMs: number): DistributionState {
  const ymd = businessYmd(nowMs);
  const rotation = state.rotation ? { rotation: state.rotation } : {};
  return state.ymd === ymd
    ? { ymd, counts: { ...state.counts }, lastAssignedAt: { ...state.lastAssignedAt }, ...rotation }
    : { ymd, counts: {}, lastAssignedAt: {}, ...rotation };
}

function freshRotation(r: Partial<RotationState> | undefined): RotationState {
  return {
    cursor: typeof r?.cursor === 'string' ? r.cursor : null,
    rounds: typeof r?.rounds === 'number' && r.rounds >= 0 ? r.rounds : 0,
    assistLast: { ...r?.assistLast },
    assistSeen: { ...r?.assistSeen },
    assistCursor: typeof r?.assistCursor === 'string' ? r.assistCursor : null,
  };
}

const byUid = (a: ModeratorSlot, b: ModeratorSlot) => (a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0);

/**
 * Pure: who gets the next new conversation of `brand`, and the rotation state after it.
 * The roster must already be filtered to moderators eligible right now for this brand.
 */
export function planPick(
  roster: readonly ModeratorSlot[],
  state: Partial<DistributionState>,
  brand: string,
): { chosen: ModeratorSlot | null; rotation: RotationState } {
  const rot = freshRotation(state.rotation);
  const ratio = new Map(roster.map(u => [u.uid, assistantRatio(u, brand)]));
  const primaries = roster.filter(u => ratio.get(u.uid) == null).sort(byUid);
  const assistants = roster.filter(u => ratio.get(u.uid) != null).sort(byUid);
  if (!roster.length) return { chosen: null, rotation: freshRotation(state.rotation) };

  // مساعد جديد، أو راجع بعد ما فاتته دورة كاملة → يبدأ عدّه من دلوقتي (مفيش تعويض).
  for (const a of assistants) {
    const seen = rot.assistSeen[a.uid];
    if (seen === undefined || seen < rot.rounds - 1) rot.assistLast[a.uid] = rot.rounds;
    rot.assistSeen[a.uid] = rot.rounds;
  }

  if (!primaries.length) {
    // مفيش أساسي متاح → المساعدين بياخدوا كل حاجة بالدور.
    const next = assistants.find(a => rot.assistCursor === null || a.uid > rot.assistCursor) ?? assistants[0];
    rot.assistCursor = next.uid;
    rot.assistLast[next.uid] = rot.rounds;
    return { chosen: next, rotation: rot };
  }

  let next = rot.cursor === null ? undefined : primaries.find(p => p.uid > rot.cursor!);
  if (rot.cursor !== null && !next) {
    // آخر أساسي في الترتيب خد دوره → الدورة خلصت.
    rot.rounds += 1;
    rot.cursor = null;
  }
  if (rot.cursor === null) {
    const due = assistants
      .filter(a => rot.rounds - (rot.assistLast[a.uid] ?? rot.rounds) >= ratio.get(a.uid)!)
      .sort((a, b) => (rot.assistLast[a.uid] ?? 0) - (rot.assistLast[b.uid] ?? 0) || byUid(a, b));
    if (due.length) {
      // الـcursor بيفضل null: مساعد تاني مستحق أو أول أساسي هما اللي بعده.
      rot.assistLast[due[0].uid] = rot.rounds;
      return { chosen: due[0], rotation: rot };
    }
    next = primaries[0];
  }
  rot.cursor = next!.uid;
  return { chosen: next!, rotation: rot };
}

/** Who would get the next conversation (no state change). */
export function pickModerator(roster: readonly ModeratorSlot[], state: Partial<DistributionState>, brand: string): ModeratorSlot | null {
  return planPick(roster, state, brand).chosen;
}

/** The distribution_state document after `chosen` got a conversation. */
export function stateAfterPick(
  state: Partial<DistributionState>,
  chosenUid: string,
  rotation: RotationState | undefined,
  nowMs: number,
): DistributionState {
  const today = currentDistributionState(state, nowMs);
  today.counts[chosenUid] = (today.counts[chosenUid] || 0) + 1;
  today.lastAssignedAt[chosenUid] = nowMs;
  if (rotation) today.rotation = rotation;
  return today;
}
