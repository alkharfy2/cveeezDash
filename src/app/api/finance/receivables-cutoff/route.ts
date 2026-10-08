import { NextRequest, NextResponse } from 'next/server';
import { requireStaff } from '@/lib/api-auth';
import { getReceivablesSettings } from '@/lib/server/receivables-settings';
export const dynamic = 'force-dynamic';
export async function GET(request: NextRequest) {
  const op = await requireStaff(request);
  if (op instanceof NextResponse) return op;
  const settings = await getReceivablesSettings();
  return NextResponse.json({ writeOffBefore: settings.writeOffBefore.toDate().toISOString() });
}
