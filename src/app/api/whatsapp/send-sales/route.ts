import { suppressionResponse } from '@/lib/gateway/suppression-http';
import { NextRequest, NextResponse } from 'next/server';
import { isValidRecipient } from '@/lib/whatsapp/identity';
import { requireOperator } from '@/lib/api-auth';
import {
  salesSendTextMessage,
  salesSendTemplateMessage,
  salesSendImageMessage,
  salesSendDocumentMessage,
  salesSendInteractiveButtons,
  salesSendReaction,
  salesSendCtaUrlButton,
  salesSendTypingIndicator,
  salesSendInteractiveList,
} from '@/lib/whatsapp-sales-api';
import { saveOutboundMessage } from '@/lib/whatsapp-firestore';
import { rateLimit } from '@/lib/rate-limiter';
import type { WhatsAppMessageType } from '@/lib/types';

// POST /api/whatsapp/send-sales — Send a WhatsApp message from the sales channel
export async function POST(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;

    // Abuse guard: cap per-operator send rate.
    const limited = rateLimit(`send-sales:${op.uid}`, { maxRequests: 30, windowMs: 60_000 });
    if (limited) return limited;

    const body = await request.json();
    const { to, type, content, replyToMessageId, clientName } = body;
    const sentBy = op.uid;

    if (!to || !type || !sentBy) {
      return NextResponse.json(
        { error: 'الحقول المطلوبة: to, type, sentBy' },
        { status: 400 }
      );
    }

    // phone or BSUID — see src/lib/whatsapp/identity.ts
    if (!isValidRecipient(to)) {
      return NextResponse.json(
        { error: 'رقم الهاتف غير صالح' },
        { status: 400 }
      );
    }

    const suppressed = await suppressionResponse({ collection: 'sales_whatsapp_conversations', to });
    if (suppressed) return suppressed;
    let waMessageId: string;
    let msgType: WhatsAppMessageType = type;

    switch (type) {
      case 'text':
        if (!content?.text) {
          return NextResponse.json({ error: 'نص الرسالة مطلوب' }, { status: 400 });
        }
        waMessageId = await salesSendTextMessage(to, content.text, replyToMessageId);
        break;

      case 'template':
        if (!content?.templateName) {
          return NextResponse.json({ error: 'اسم القالب مطلوب' }, { status: 400 });
        }
        waMessageId = await salesSendTemplateMessage(
          to,
          content.templateName,
          content.languageCode || 'ar',
          content.components
        );
        msgType = 'template';
        break;

      case 'image':
        if (!content?.imageUrl) {
          return NextResponse.json({ error: 'رابط الصورة مطلوب' }, { status: 400 });
        }
        waMessageId = await salesSendImageMessage(to, content.imageUrl, content.caption);
        break;

      case 'document':
        if (!content?.documentUrl || !content?.fileName) {
          return NextResponse.json(
            { error: 'رابط المستند واسم الملف مطلوبان' },
            { status: 400 }
          );
        }
        waMessageId = await salesSendDocumentMessage(
          to,
          content.documentUrl,
          content.fileName,
          content.caption
        );
        break;

      case 'interactive':
        if (!content?.text || !content?.buttons?.length) {
          return NextResponse.json({ error: 'نص الرسالة والأزرار مطلوبان' }, { status: 400 });
        }
        waMessageId = await salesSendInteractiveButtons(to, content.text, content.buttons);
        break;

      case 'typing':
        if (!content?.messageId) {
          return NextResponse.json({ error: 'messageId مطلوب لإرسال typing indicator' }, { status: 400 });
        }
        await salesSendTypingIndicator(content.messageId);
        return NextResponse.json({ success: true });

      case 'interactive_list':
        if (!content?.header || !content?.body || !content?.buttonText || !content?.sections?.length) {
          return NextResponse.json({ error: 'header, body, buttonText, sections مطلوبة' }, { status: 400 });
        }
        waMessageId = await salesSendInteractiveList(to, content.header, content.body, content.footer || '', content.buttonText, content.sections);
        msgType = 'interactive';
        break;

      case 'reaction':
        if (!content?.messageId || content?.emoji === undefined) {
          return NextResponse.json({ error: 'messageId و emoji مطلوبان' }, { status: 400 });
        }
        waMessageId = await salesSendReaction(to, content.messageId, content.emoji);
        break;

      case 'cta_url':
        if (!content?.text || !content?.buttonText || !content?.url) {
          return NextResponse.json({ error: 'text, buttonText, url مطلوبة' }, { status: 400 });
        }
        waMessageId = await salesSendCtaUrlButton(
          to, content.text, content.buttonText, content.url, content.header, content.footer
        );
        msgType = 'interactive';
        break;

      default:
        return NextResponse.json(
          { error: `نوع الرسالة غير مدعوم: ${type}` },
          { status: 400 }
        );
    }

    // Shared with the Cveeez line: stores sentBy + sentByName (the «👤 name» on the bubble),
    // and applies the same takeover / coverage / unread rules on a human reply.
    await saveOutboundMessage({
      to,
      type: msgType,
      content: type === 'text' && typeof replyToMessageId === 'string' && replyToMessageId.trim()
        ? { ...content, replyToMessageId } : content || {},
      waMessageId,
      sentBy,
      clientName,
      line: 'promptmaster',
    });

    // «جديد» → «في محادثة» بقى بالاشتقاق من `lastHumanReplyAt` اللي
    // `saveOutboundMessage` بتكتبها — شوف `src/lib/whatsapp/pipeline-stage.ts`.

    return NextResponse.json({ success: true, messageId: waMessageId });
  } catch (error) {
    console.error('[Sales Send] Error:', error);
    const message = error instanceof Error ? error.message : 'خطأ غير معروف';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
