import { NextRequest, NextResponse } from 'next/server';
import { getSalesAiSuggestion } from '@/lib/whatsapp-sales-firestore';

export async function GET(request: NextRequest) {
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
