import { brandFeatureGuard } from '@/lib/brands/feature-guard';
import { NextRequest, NextResponse } from 'next/server';
import { generateSalesReply, getConversationContext } from '@/lib/sales-ai-service';
import { requireOperator } from "@/lib/api-auth";
import { rateLimit } from '@/lib/rate-limiter';

export async function POST(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;
    // Cost guard: cap AI generation per operator (generous — won't hit normal use).
    const limited = rateLimit(`sales-ai-suggest:${op.uid}`, { maxRequests: 60, windowMs: 60_000 });
    if (limited) return limited;
    const body = await request.json();
    const { conversationId, clientName } = body;

    if (!conversationId) {
      return NextResponse.json({ error: 'conversationId required' }, { status: 400 });
    }
    const denied = await brandFeatureGuard('promptmaster', 'aiSuggestions', 'promptmaster', op, { collection: 'sales_whatsapp_conversations', id: String(conversationId) });
    if (denied) return denied;

    // Get conversation history from Firestore
    const history = await getConversationContext(conversationId);
    if (!history) {
      return NextResponse.json({ error: 'No messages found' }, { status: 404 });
    }

    // Extract last client message from history
    const lines = history.split('\n');
    const lastClientLine = [...lines].reverse().find(l => l.startsWith('العميل:'));
    const clientMessage = lastClientLine?.replace('العميل: ', '') || '';

    if (!clientMessage) {
      return NextResponse.json({ error: 'No client message to respond to' }, { status: 400 });
    }

    const result = await generateSalesReply(clientMessage, history, clientName);

    return NextResponse.json({
      success: true,
      data: {
        reply: result.reply,
        intent: result.intent,
        confidence: result.confidence,
        suggestedAction: result.suggestedAction,
      },
    });
  } catch (error) {
    console.error('Sales AI suggest error:', error);
    return NextResponse.json({ error: 'AI suggestion failed' }, { status: 500 });
  }
}
