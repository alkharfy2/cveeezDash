import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getGatewaySuggestion } from '@/lib/gateway/gateway-ai';

export const dynamic = 'force-dynamic';

// GET /api/waha/ai-suggestion?conversationId=... — the co-pilot draft for a gateway conversation
// (auto-generated on inbound for cveeez/promptmaster brands). Suggestion-only; never auto-sent.
export async function GET(request: NextRequest) {
  const auth = await requireOperator(request);
  if (auth instanceof NextResponse) return auth;
  const conversationId = request.nextUrl.searchParams.get('conversationId') || '';
  if (!conversationId) return NextResponse.json({ suggestion: null });
  const suggestion = await getGatewaySuggestion(conversationId);
  return NextResponse.json({ suggestion });
}
