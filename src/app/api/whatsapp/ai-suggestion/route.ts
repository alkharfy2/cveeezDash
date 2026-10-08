import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from "@/lib/api-auth";
import { getAiSuggestion } from '@/lib/whatsapp-firestore';

// GET /api/whatsapp/ai-suggestion?conversationId=xxx — fetch pending AI suggestion
export async function GET(request: NextRequest) {
  const conversationId = request.nextUrl.searchParams.get('conversationId');
  if (!conversationId) {
    return NextResponse.json({ suggestion: null });
  }

  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;
    const suggestion = await getAiSuggestion(conversationId);
    return NextResponse.json({ suggestion });
  } catch (error) {
    console.error('Error fetching AI suggestion:', error);
    return NextResponse.json({ suggestion: null });
  }
}
