import { NextRequest, NextResponse } from 'next/server';
import { Timestamp } from 'firebase-admin/firestore';
import { requireCapability } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { recordAudit } from '@/lib/audit/audit-log';
import { sendStaffWhatsApp } from '@/lib/notify/staff-sender';
export async function POST(request: NextRequest) {
  const op = await requireCapability(request, 'settings.whatsapp');
  if (op instanceof NextResponse) return op;
  const user = await getAdminDb().collection('users').doc(op.uid).get();
  const result = await sendStaffWhatsApp(user.data()?.phoneNumber, 'رسالة تجربة من خط إشعارات الموظفين ✅', { kind: 'staff_line_test', uid: op.uid });
  return NextResponse.json(result);
}
