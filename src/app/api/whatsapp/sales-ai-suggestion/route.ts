import { NextRequest, NextResponse } from 'next/server';
import { getSalesAiSuggestion } from '@/lib/whatsapp-sales-firestore';
import { requireOperator } from "@/lib/api-auth";

export async function GET(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;
  const conversationId = request.nextUrl.searchParams.get('conversationId');
  if (!conversationId) {
    return NextResponse.json({ suggestion: null });
  }

  try {
    const suggestion = await getSalesAiSuggestion(conversationId);
    return NextResponse.json({ suggestion });
  } catch (error) {
    console.error('Error fetching sales AI suggestion:', error);
    return NextResponse.json({ suggestion: null });
  }
}
