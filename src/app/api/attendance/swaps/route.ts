import { NextResponse } from 'next/server';
import { requireStaff } from '@/lib/api-auth';
import { can } from '@/lib/access/capabilities';
import { getAdminDb } from '@/lib/firebase-admin';
import { businessYmd, businessWeekday, businessStartOfDayMsForYmd } from '@/lib/tz';
import { createSwapWorkflow, decideSwap, validateSwapDate, type Swap } from '@/lib/attendance/swaps';
import { resolvedSchedule } from '@/lib/shift-overrides';
import { invalidateShiftOverrides } from '@/lib/shift-override-store';
import { invalidateOnShiftRoster } from '@/lib/shift-service';
import { invalidateHumanCache } from '@/lib/whatsapp/ai-policy';
import { invalidateStatementCycle } from '@/lib/kpi/server/scorecard-sources';
import { sendOwnerWhatsApp } from '@/lib/notify/staff-sender';
import type { ShiftName } from '@/lib/shift-types';
import { z } from 'zod';
const input = z.discriminatedUnion('action', [z.object({ action: z.literal('request'), colleagueUid: z.string().min(1).regex(/^[^/]+$/), ymd: z.string(), requesterShift: z.enum(['morning', 'evening', 'night']), colleagueShift: z.enum(['morning', 'evening', 'night']) }), z.object({ action: z.enum(['accepted', 'declined', 'cancelled']), id: z.string().min(1).regex(/^[^/]+$/) })]);
export async function GET(request: Request) {
  const actor = await requireStaff(request);
  if (actor instanceof NextResponse) return actor;
  if (actor.role === 'client') return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const db = getAdminDb();
  const all = can(actor.access, 'shifts.manage');
  const snapshots = all ? [await db.collection('shift_swaps').get()] : await Promise.all(['requesterUid', 'colleagueUid'].map(k => db.collection('shift_swaps').where(k, '==', actor.uid).get()));
  const users = await db.collection('users').where('isActive', '==', true).where('role', '==', 'moderator').get();
  return NextResponse.json({ uid: actor.uid, swaps: [...new Map(snapshots.flatMap(s => s.docs).map(d => [d.id, { id: d.id, ...d.data() }])).values()], colleagues: users.docs.filter(d => d.id !== actor.uid).map(d => ({ uid: d.id, name: d.data().name, shiftSchedule: d.data().shiftSchedule })) });
}
export async function POST(request: Request) {
  const actor = await requireStaff(request);
  if (actor instanceof NextResponse) return actor;
  if (actor.role === 'client') return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try {
    const body = input.parse(await request.json()), db = getAdminDb();
    const ref = body.action === 'request' ? db.collection('shift_swaps').doc() : db.collection('shift_swaps').doc(body.id);
    let accepted = false;
    await db.runTransaction(async tx => {
      const now = new Date();
      const existing = body.action === 'request' ? null : await tx.get(ref);
      const swap: Swap = body.action === 'request' ? { requesterUid: actor.uid, colleagueUid: body.colleagueUid, ymd: body.ymd, requesterShift: body.requesterShift, colleagueShift: body.colleagueShift, status: 'pending' } : existing?.data() as Swap;
      if (!swap) throw new RangeError('الطلب غير موجود');
      if (body.action !== 'request') decideSwap(swap, actor.uid, body.action);
      const needsSchedule = body.action === 'request' || body.action === 'accepted';
      if (needsSchedule) validateSwapDate(swap.ymd, businessYmd());
      const users = needsSchedule ? await Promise.all([swap.requesterUid, swap.colleagueUid].map(uid => tx.get(db.collection('users').doc(uid)))) : [];
      const refs = [swap.requesterUid, swap.colleagueUid].map(uid => db.collection('shift_overrides').doc(swap.ymd + '__' + uid));
      const overrides = needsSchedule ? await Promise.all(refs.map(r => tx.get(r))) : [];
      const day = needsSchedule ? businessWeekday(businessStartOfDayMsForYmd(swap.ymd)) : 'sunday';
      const shifts = users.map(u => {
        if (!u.exists || u.data()?.isActive !== true || u.data()?.role !== 'moderator') throw new RangeError('الموظفة غير متاحة');
        const map = new Map(overrides.filter(d => d.exists).map(d => [d.id, d.data()!.shift]));
        const schedule = resolvedSchedule(u.data()?.shiftSchedule, u.id, swap.ymd, map);
        return (['morning', 'evening', 'night'] as ShiftName[]).filter(s => schedule?.[day]?.[s]);
      });
      const transition = await createSwapWorkflow({ today: businessYmd, scheduled: async uid => shifts[uid === swap.requesterUid ? 0 : 1] })(swap, actor.uid, body.action);
      if (body.action === 'accepted' && overrides.some(d => d.exists)) throw new RangeError('تم تبديل هذا اليوم بالفعل');
      const next = transition.swap;
      tx.set(ref, { ...next, ...(body.action === 'request' ? { createdAt: now, decidedAt: null } : { decidedAt: now }) }, { merge: true });
      if (body.action === 'accepted') {
        tx.create(refs[0], { shift: swap.colleagueShift, sourceSwapId: ref.id, createdAt: now });
        tx.create(refs[1], { shift: swap.requesterShift, sourceSwapId: ref.id, createdAt: now });
      }
      tx.create(db.collection('notifications').doc(), { userId: body.action === 'request' ? swap.colleagueUid : swap.requesterUid, title: 'طلبات التبديل', message: body.action === 'request' ? 'طلب تبديل شيفت جديد' : 'قرار تبديل الشيفت: ' + next.status, type: 'shift_swap', link: '/dashboard/attendance/swaps', isRead: false, createdAt: now });
      accepted = body.action === 'accepted';
    });
    invalidateShiftOverrides();
    invalidateOnShiftRoster();
    invalidateHumanCache();
    invalidateStatementCycle();
    if (accepted) await sendOwnerWhatsApp('تم قبول تبديل شيفت بين الموظفتين. الطلب: ' + ref.id, { kind: 'shift_swap', ref: ref.id }).catch(e => console.error('[shift-swap] owner notification failed', e));
    return NextResponse.json({ id: ref.id });
  } catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : 'تعذر تنفيذ الطلب' }, { status: 400 }); }
}
