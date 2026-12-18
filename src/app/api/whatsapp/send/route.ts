import { suppressionResponse } from '@/lib/gateway/suppression-http';
import { DELIVERY_POLICY_MESSAGE } from '@/lib/policy-templates';
import { NextRequest, NextResponse } from 'next/server';
import { isValidRecipient } from '@/lib/whatsapp/identity';
import {
  sendTextMessage,
  sendTemplateMessage,
  sendImageMessage,
  sendDocumentMessage,
  sendInteractiveButtons,
  sendReaction,
  sendTypingIndicator,
  sendInteractiveList,
  sendCtaUrlButton,
} from '@/lib/whatsapp-api';
import { saveOutboundMessage } from '@/lib/whatsapp-firestore';
import { requireOperator } from '@/lib/api-auth';
import { rateLimit } from '@/lib/rate-limiter';
import { isFirestoreQuotaError, toOperatorErrorMessage } from '@/lib/firestore-errors';
import type { WhatsAppMessageType } from '@/lib/types';

// POST /api/whatsapp/send — Send a WhatsApp message from the dashboard
export async function POST(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;

    // Abuse guard: cap per-operator send rate (protects the WA number from bans / runaway loops).
    const limited = rateLimit(`send:${op.uid}`, { maxRequests: 30, windowMs: 60_000 });
    if (limited) return limited;

    const body = await request.json();
    const { to, type, content, replyToMessageId, clientName } = body;

    // Validate required fields
    if (!to || !type) {
      return NextResponse.json(
        { error: 'الحقول المطلوبة: to, type' },
        { status: 400 }
      );
    }

    // Recipient: international phone (digits only) or a business-scoped user ID for a
    // customer who reaches us without a phone number (src/lib/whatsapp/identity.ts).
    if (!isValidRecipient(to)) {
      return NextResponse.json(
        { error: 'رقم الهاتف غير صالح — يجب أن يكون بصيغة دولية بدون + (مثال: 201012345678)' },
        { status: 400 }
      );
    }

    if (body.deliveryPolicy !== undefined && (body.deliveryPolicy !== true || type !== 'text' || content?.text !== DELIVERY_POLICY_MESSAGE)) {
      return NextResponse.json({ error: 'invalid_delivery_policy' }, { status: 400 });
    }

    const suppressed = await suppressionResponse({ to });
    if (suppressed) return suppressed;
    let waMessageId: string;
    let msgType: WhatsAppMessageType = type;

    switch (type) {
      case 'text':
        if (!content?.text) {
          return NextResponse.json({ error: 'نص الرسالة مطلوب' }, { status: 400 });
        }
        waMessageId = await sendTextMessage(to, content.text, replyToMessageId);
        break;

      case 'template':
        if (!content?.templateName) {
          return NextResponse.json({ error: 'اسم القالب مطلوب' }, { status: 400 });
        }
        waMessageId = await sendTemplateMessage(
          to,
          content.templateName,
          content.languageCode || 'en_US',
          content.components
        );
        msgType = 'template';
        break;

      case 'image':
        if (!content?.imageUrl) {
          return NextResponse.json({ error: 'رابط الصورة مطلوب' }, { status: 400 });
        }
        waMessageId = await sendImageMessage(to, content.imageUrl, content.caption);
        break;

      case 'document':
        if (!content?.documentUrl || !content?.fileName) {
          return NextResponse.json(
            { error: 'رابط المستند واسم الملف مطلوبان' },
            { status: 400 }
          );
        }
        waMessageId = await sendDocumentMessage(
          to,
          content.documentUrl,
          content.fileName,
          content.caption
        );
        break;

      case 'interactive':
        if (!content?.text || !content?.buttons?.length) {
          return NextResponse.json(
            { error: 'نص الرسالة والأزرار مطلوبان' },
            { status: 400 }
          );
        }
        waMessageId = await sendInteractiveButtons(to, content.text, content.buttons);
        break;

      case 'reaction':
        if (!content?.messageId || content?.emoji === undefined) {
          return NextResponse.json(
            { error: 'messageId و emoji مطلوبان لإرسال reaction' },
            { status: 400 }
          );
        }
        waMessageId = await sendReaction(to, content.messageId, content.emoji);
        break;

      case 'typing':
        if (!content?.messageId) {
          return NextResponse.json({ error: 'messageId مطلوب لإرسال typing indicator' }, { status: 400 });
        }
        await sendTypingIndicator(content.messageId);
        return NextResponse.json({ success: true });

      case 'interactive_list':
        if (!content?.header || !content?.body || !content?.buttonText || !content?.sections?.length) {
          return NextResponse.json({ error: 'header, body, buttonText, sections مطلوبة' }, { status: 400 });
        }
        waMessageId = await sendInteractiveList(to, content.header, content.body, content.footer || '', content.buttonText, content.sections);
        msgType = 'interactive';
        break;

      case 'cta_url':
        if (!content?.text || !content?.buttonText || !content?.url) {
          return NextResponse.json({ error: 'text, buttonText, url مطلوبة' }, { status: 400 });
        }
        waMessageId = await sendCtaUrlButton(to, content.text, content.buttonText, content.url, content.header, content.footer);
        msgType = 'interactive';
        break;

      default:
        return NextResponse.json(
          { error: `نوع الرسالة غير مدعوم: ${type}` },
          { status: 400 }
        );
    }

    // Save outbound message to Firestore
    await saveOutboundMessage({
      to,
      type: msgType,
      content: type === 'text' && typeof replyToMessageId === 'string' && replyToMessageId.trim()
        ? { ...content, replyToMessageId } : content || {},
      waMessageId,
      // Identity comes from the verified token — never trust a client-supplied sentBy.
      sentBy: op.uid,
      deliveryPolicy: body.deliveryPolicy === true,
      clientName,
    });

    // نقل «جديد» → «في محادثة» بقى تلقائي بالاشتقاق: `saveOutboundMessage` فوق
    // بتكتب `lastHumanReplyAt`، و`pipeline-stage.ts` بيقرا منها. مفيش نداء
    // منفصل ولا كتابة زيادة — والمرحلة بتتحدث لكل المحادثات مش للـ14% اللي
    // كان ليهم مستند lead.

    return NextResponse.json({
      success: true,
      messageId: waMessageId,
    });
  } catch (error) {
    console.error('WhatsApp send error:', error);
    // Quota outages used to reach the moderator as the raw gRPC string
    // ("8 RESOURCE_EXHAUSTED: Quota exceeded.") — unreadable, and it told them nothing about
    // whether to retry or escalate. 503 for infrastructure, 500 for genuine bugs.
    const quota = isFirestoreQuotaError(error);
    return NextResponse.json(
      { error: toOperatorErrorMessage(error), ...(quota ? { code: 'firestore_quota' } : {}) },
      { status: quota ? 503 : 500 }
    );
  }
}
