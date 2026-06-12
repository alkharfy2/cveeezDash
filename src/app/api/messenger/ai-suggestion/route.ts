import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getMessengerAiSuggestion } from '@/lib/messenger/ai-suggestion';

// GET /api/messenger/ai-suggestion?conversationId=xxx — fetch pending AI suggestion
export async function GET(request: NextRequest) {
  const conversationId = request.nextUrl.searchParams.get('conversationId');
  if (!conversationId) {
    return NextResponse.json({ suggestion: null });
  }

  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;
    const suggestion = await getMessengerAiSuggestion(conversationId);
    return NextResponse.json({ suggestion });
  } catch (error) {
    console.error('Error fetching Messenger AI suggestion:', error);
    return NextResponse.json({ suggestion: null });
  }
}
