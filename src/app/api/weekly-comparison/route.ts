import { NextRequest, NextResponse } from 'next/server';
import { generateWeeklyComparison } from '@/ai/flows/weekly-comparison';

// TODO: Add authentication — verify Firebase ID token before processing
export async function POST(req: NextRequest) {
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
