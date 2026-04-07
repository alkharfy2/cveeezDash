import { NextRequest, NextResponse } from 'next/server';
import {
  salesSendTextMessage,
  salesSendTemplateMessage,
  salesSendImageMessage,
  salesSendInteractiveButtons,
  salesSendReaction,
  salesSendCtaUrlButton,
} from '@/lib/whatsapp-sales-api';
import { saveSalesOutboundMessage } from '@/lib/whatsapp-sales-firestore';
import type { WhatsAppMessageType } from '@/lib/types';

// POST /api/whatsapp/send-sales — Send a WhatsApp message from the sales channel
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { to, type, content, sentBy, replyToMessageId } = body;

    if (!to || !type || !sentBy) {
      return NextResponse.json(
        { error: 'الحقول المطلوبة: to, type, sentBy' },
        { status: 400 }
      );
    }

    const phoneRegex = /^\d{10,15}$/;
    if (!phoneRegex.test(to)) {
      return NextResponse.json(
        { error: 'رقم الهاتف غير صالح' },
        { status: 400 }
      );
    }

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

      case 'interactive':
        if (!content?.text || !content?.buttons?.length) {
          return NextResponse.json({ error: 'نص الرسالة والأزرار مطلوبان' }, { status: 400 });
        }
        waMessageId = await salesSendInteractiveButtons(to, content.text, content.buttons);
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

    await saveSalesOutboundMessage({
      to,
      type: msgType,
      content: content || {},
      waMessageId,
      sentBy,
    });

    return NextResponse.json({ success: true, messageId: waMessageId });
  } catch (error) {
    console.error('[Sales Send] Error:', error);
    const message = error instanceof Error ? error.message : 'خطأ غير معروف';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
