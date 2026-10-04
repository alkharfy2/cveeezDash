import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import {
  sendMessengerTextSmart,
  sendMessengerAttachmentSmart,
  sendMessengerTypingOn,
  isOutsideWindowError,
} from '@/lib/messenger-api';
import {
  isSendpulseConfigured,
  resolveSpContactId,
  sendSpText,
  sendSpImage,
  sendSpTyping,
} from '@/lib/messenger/sendpulse';
import { saveOutboundMessengerMessage } from '@/lib/messenger/save-message';
import { pageForConversation } from '@/lib/messenger/pages';
import { getDb } from '@/lib/whatsapp/db';
import { requireOperator } from '@/lib/api-auth';
import { rateLimit } from '@/lib/rate-limiter';
import type { WhatsAppMessageType } from '@/lib/types';

// PSIDs are long numeric strings (no '+', not a phone number).
const PSID_REGEX = /^\d{6,25}$/;

// POST /api/messenger/send — Send a Messenger reply from the dashboard
export async function POST(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;

    const limited = rateLimit(`messenger-send:${op.uid}`, { maxRequests: 30, windowMs: 60_000 });
    if (limited) return limited;

    const body = await request.json();
    const { to, type, content, clientName } = body;

    if (!to || !type) {
      return NextResponse.json({ error: 'الحقول المطلوبة: to, type' }, { status: 400 });
    }
    if (!PSID_REGEX.test(String(to))) {
      return NextResponse.json({ error: 'معرّف المستلم (PSID) غير صالح' }, { status: 400 });
    }

    // A PSID only exists on the page that scoped it — reply from the conversation's
    // own page (src/lib/messenger/pages.ts). Docs without `pageId` = the primary page.
    const convSnap = await getDb().collection('messenger_conversations').doc(String(to)).get();
    const page = await pageForConversation(convSnap.data());
    if (!page) {
      return NextResponse.json({ error: 'صفحة المحادثة دي مش مربوطة بالداشبورد' }, { status: 409 });
    }

    // SendPulse bridge: while our own app awaits pages_messaging review, sends
    // to real customers only work through SendPulse's approved app. Resolve the
    // SendPulse contact id for this PSID; when available, prefer that path.
    // The SendPulse bot is bound to the primary page only.
    const spContactId = page.primary && isSendpulseConfigured() && type !== 'reaction'
      ? await resolveSpContactId(to).catch(() => null)
      : null;

    // Best-effort typing indicator — no DB record, return early.
    if (type === 'typing') {
      try {
        if (spContactId) await sendSpTyping(spContactId);
        else await sendMessengerTypingOn(to, page.pageId);
      } catch { /* best-effort */ }
      return NextResponse.json({ success: true });
    }
    // Message reactions aren't supported on Messenger in phase 1 — no-op so the
    // UI doesn't surface an error.
    if (type === 'reaction') {
      return NextResponse.json({ success: true, skipped: true });
    }

    let messageId: string;
    const msgType: WhatsAppMessageType = type;

    switch (type) {
      case 'text':
        if (!content?.text) {
          return NextResponse.json({ error: 'نص الرسالة مطلوب' }, { status: 400 });
        }
        if (spContactId) {
          await sendSpText(spContactId, content.text);
          messageId = `sp_out_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
        } else {
          messageId = await sendMessengerTextSmart(to, content.text, page.pageId);
        }
        break;

      case 'image':
        if (!content?.imageUrl) {
          return NextResponse.json({ error: 'رابط الصورة مطلوب' }, { status: 400 });
        }
        if (spContactId) {
          await sendSpImage(spContactId, content.imageUrl);
          messageId = `sp_out_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
        } else {
          messageId = await sendMessengerAttachmentSmart(to, content.imageUrl, 'image', page.pageId);
        }
        // Messenger sends the image as a standalone attachment — deliver any
        // caption as a follow-up text bubble.
        if (content.caption) {
          try {
            if (spContactId) await sendSpText(spContactId, content.caption);
            else await sendMessengerTextSmart(to, content.caption, page.pageId);
          } catch { /* non-fatal */ }
        }
        break;

      default:
        return NextResponse.json(
          { error: `نوع الرسالة غير مدعوم على ماسنجر: ${type}` },
          { status: 400 }
        );
    }

    await saveOutboundMessengerMessage({
      to,
      type: msgType,
      content: content || {},
      messageId,
      sentBy: op.uid,
      clientName,
      pageId: page.pageId,
      brandId: page.brandId,
    });

    return NextResponse.json({ success: true, messageId });
  } catch (error) {
    console.error('Messenger send error:', error);
    const message = error instanceof Error ? error.message : 'خطأ غير معروف';
    // Still blocked after the Human-Agent retry → the customer is outside the
    // 7-day window (or unreachable). Explain it instead of a raw Meta code.
    if (isOutsideWindowError(message)) {
      return NextResponse.json(
        {
          error: 'العميل خارج نافذة الرد المسموح بيها على ماسنجر (آخر رسالة منه بقالها أكتر من المسموح). محتاج العميل يبعتلك رسالة جديدة الأول عشان تقدر ترد.',
          code: 'messenger_outside_window',
        },
        { status: 422 }
      );
    }
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
