import { NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { can } from '@/lib/access/capabilities';
import { invalidateStatementCycle } from '@/lib/kpi/server/scorecard-sources';
import { z } from 'zod';
const id = z.string().min(1).regex(/^[^/]+$/);
const payload = z.discriminatedUnion('action', [
  z.object({ action: z.literal('save'), id: id.optional(), title: z.string().min(1).max(200), description: z.string().max(5000), examDate: z.string().datetime(), link: z.string().url().refine(s => /^https?:/.test(s)).optional(), active: z.boolean() }),
  z.object({ action: z.literal('archive'), id }),
  z.object({ action: z.literal('result'), courseId: id, uid: id, passed: z.boolean(), score: z.number().min(0).max(100).optional() })
]);
export async function GET(request: Request) {
  const actor = await requireCapability(request, 'dashboard.view');
  if (actor instanceof NextResponse) return actor;
  if (actor.role === 'client') return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const db = getAdminDb(), manage = actor.role === 'admin' || can(actor.access, 'academy.manage');
  const courses = await db.collection('courses').get();
  const listed = courses.docs.filter(d => !d.data().archivedAt && (manage || d.data().active));
  const resultPages = await Promise.all(listed.map(course => {
    const query = db.collection('course_results').where('courseId', '==', course.id);
    return (manage ? query : query.where('uid', '==', actor.uid)).get();
  }));
  const users = manage ? await db.collection('users').where('role', '==', 'moderator').get() : null;
  return NextResponse.json({ manage, courses: listed.map(d => ({ id: d.id, ...d.data(), examDate: d.data().examDate.toDate().toISOString() })), results: resultPages.flatMap(page => page.docs.map(d => d.data())), users: users?.docs.map(d => ({ uid: d.id, name: d.data().name })) ?? [] });
}
export async function POST(request: Request) {
  const actor = await requireCapability(request, 'academy.manage');
  if (actor instanceof NextResponse) return actor;
  if (actor.role === 'client') return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  try {
    const body = payload.parse(await request.json()), db = getAdminDb(), now = new Date();
    await db.runTransaction(async tx => {
      if (body.action === 'result') {
        const course = await tx.get(db.collection('courses').doc(body.courseId));
        const user = await tx.get(db.collection('users').doc(body.uid));
        if (!course.exists || course.data()?.archivedAt || !user.exists || user.data()?.role !== 'moderator') throw new RangeError('الكورس أو الموظفة غير موجود');
        tx.set(db.collection('course_results').doc(body.courseId + '__' + body.uid), { courseId: body.courseId, uid: body.uid, passed: body.passed, ...(body.score === undefined ? {} : { score: body.score }), decidedBy: actor.uid, decidedAt: now });
      } else {
        const ref = body.action === 'save' && !body.id ? db.collection('courses').doc() : db.collection('courses').doc(body.id!);
        const old = await tx.get(ref);
        if (body.action === 'archive') { if (!old.exists) throw new RangeError('الكورس غير موجود'); tx.update(ref, { archivedAt: now, active: false }); }
        else {
          if (old.data()?.archivedAt) throw new RangeError('الكورس مؤرشف');
          tx.set(ref, { title: body.title, description: body.description, examDate: new Date(body.examDate), link: body.link ?? null, active: body.active, ...(!old.exists ? { archivedAt: null, createdAt: now, createdBy: actor.uid } : {}) }, { merge: true });
        }
      }
    });
    invalidateStatementCycle();
    return NextResponse.json({ ok: true });
  } catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : 'تعذر الحفظ' }, { status: 400 }); }
}
