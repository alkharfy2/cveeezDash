import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { requireStaff } from '@/lib/api-auth';
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const actor = await requireStaff(request);
  if (actor instanceof NextResponse) return actor;
  if (actor.role !== 'admin') return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const { id } = await context.params;
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return NextResponse.json({ error: 'Invalid user' }, { status: 400 });
  try {
    // Single equality query avoids requiring a new composite index; includes old audit entries.
    const snapshot = await getAdminDb().collection('audit_log').where('targetId', '==', id).get();
    const records = snapshot.docs.filter(doc => doc.data().targetCollection === 'users').map(doc => {
      const data = doc.data();
      return { id: doc.id, ...data, timestamp: (data.timestamp || data.at)?.toDate?.().toISOString() || null };
    }).sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));
    return NextResponse.json({ records }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('[profile-audit]', error);
    return NextResponse.json({ error: 'تعذر تحميل السجل' }, { status: 500 });
  }
}
