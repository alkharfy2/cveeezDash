import { NextRequest, NextResponse } from 'next/server';
import { generateWeeklyComparison } from '@/ai/flows/weekly-comparison';
import { requireStaff } from '@/lib/api-auth';

export async function POST(req: NextRequest) {
  const staff = await requireStaff(req);
  if (staff instanceof NextResponse) return staff;

  try {
    const body = await req.json();

    const result = await generateWeeklyComparison(body);

    return NextResponse.json({ result });
  } catch (error: any) {
    console.error('Weekly comparison error:', error);
    return NextResponse.json(
      { error: error.message || 'فشل إنشاء التقرير الأسبوعي' },
      { status: 500 }
    );
  }
}
