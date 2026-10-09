import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { loadVisibleConversation } from '@/lib/inbox/conversation-access';
import { buildCustomer360, createCustomer360Cache } from '@/lib/inbox/customer-360';
import { phoneVariants } from '@/lib/kpi/server/today-sources';
const cache = createCustomer360Cache();
export async function GET(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  const id = request.nextUrl.searchParams.get('conversationId');
  if (!id || id.includes('/')) return NextResponse.json({ error: 'conversationId مطلوب' }, { status: 400 });
  const channel = request.nextUrl.searchParams.get('channel') || 'cveeez';
  const key = [op.uid, op.role, channel, id].join(':');
  try {
    const db = getAdminDb();
    // Visibility is re-checked on every call (1 read) so a reassignment can't be outlived by the cache.
    const access = await loadVisibleConversation(db, op, id, channel);
    if ('status' in access) return NextResponse.json({ error: access.status === 403 ? 'غير مصرح بعرض المحادثة' : 'المحادثة غير موجودة' }, { status: access.status });
    const cached = cache.get(key);
    if (cached) return NextResponse.json(cached);
    const phone = String(access.conv.clientPhone || '');
    const variants = channel !== 'messenger' && /^\+?[\d ()-]{7,20}$/.test(phone) ? phoneVariants(phone).slice(0, 10) : [];
    const payload = await buildCustomer360(db, access.conv, op, variants);
    cache.set(key, payload);
    return NextResponse.json(payload);
  } catch (error) {
    console.error('Customer 360 error:', error);
    return NextResponse.json({ error: 'تعذر جلب بيانات العميل' }, { status: 500 });
  }
}
