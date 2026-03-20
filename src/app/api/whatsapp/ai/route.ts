import { NextRequest, NextResponse } from 'next/server';
import { extractClientInfo, generateAutoReply, summarizeConversation, translateMessage } from '@/ai/flows/whatsapp-ai';
import { getConversationMessages } from '@/lib/whatsapp-firestore';

// POST /api/whatsapp/ai — AI actions for WhatsApp
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { action, conversationId, clientName, existingClientInfo } = body;

    if (!action || !conversationId) {
      return NextResponse.json(
        { error: 'action و conversationId مطلوبان' },
        { status: 400 }
      );
    }

    // Get conversation messages
    const rawMessages = await getConversationMessages(conversationId, 20);
    if (!rawMessages.length) {
      return NextResponse.json(
        { error: 'لا توجد رسائل في هذه المحادثة' },
        { status: 404 }
      );
    }

    // Format messages for AI
    const formattedMessages = rawMessages
      .map((msg) => {
        const dir = msg.direction === 'inbound' ? 'العميل' : 'CVeeez';
        const content =
          (msg.content as { text?: string })?.text ||
          (msg.content as { caption?: string })?.caption ||
          (msg.content as { templateName?: string })?.templateName ||
          '[مرفق]';
        return `${dir}: ${content}`;
      })
      .join('\n');

    const lastInbound = rawMessages
      .filter((m) => m.direction === 'inbound')
      .pop();

    switch (action) {
      case 'extract': {
        const result = await extractClientInfo({
          messages: formattedMessages,
          existingClientInfo: existingClientInfo || undefined,
        });
        return NextResponse.json({ success: true, data: result });
      }

      case 'suggest-reply': {
        if (!lastInbound) {
          return NextResponse.json(
            { error: 'لا توجد رسالة واردة للرد عليها' },
            { status: 400 }
          );
        }

        const lastMessage =
          (lastInbound.content as { text?: string })?.text ||
          (lastInbound.content as { caption?: string })?.caption ||
          '';

        const result = await generateAutoReply({
          clientMessage: lastMessage,
          conversationHistory: formattedMessages,
          clientName: clientName || undefined,
          extractedInfo: existingClientInfo || undefined,
        });
        return NextResponse.json({ success: true, data: result });
      }

      case 'summarize': {
        const summaryMessages = rawMessages
          .slice(-50)
          .map((msg) => {
            const dir = msg.direction === 'inbound' ? 'عميل' : 'مودريتور';
            const content =
              (msg.content as { text?: string })?.text ||
              (msg.content as { caption?: string })?.caption ||
              '[ميديا]';
            return `[${dir}] ${content}`;
          })
          .join('\n');
        const summaryResult = await summarizeConversation(summaryMessages, clientName || undefined);
        return NextResponse.json({ success: true, data: summaryResult });
      }

      case 'translate': {
        const { text, targetLanguage } = body;
        if (!text) {
          return NextResponse.json({ error: 'text مطلوب' }, { status: 400 });
        }
        const translateResult = await translateMessage(text, targetLanguage || 'ar');
        return NextResponse.json({ success: true, data: translateResult });
      }

      default:
        return NextResponse.json(
          { error: `إجراء غير معروف: ${action}` },
          { status: 400 }
        );
    }
  } catch (error) {
    console.error('WhatsApp AI error:', error);
    const message = error instanceof Error ? error.message : 'خطأ في الذكاء الاصطناعي';
    const stack = error instanceof Error ? error.stack : undefined;
    return NextResponse.json({ error: message, detail: stack?.split('\n').slice(0, 5).join('\n') }, { status: 500 });
  }
}
