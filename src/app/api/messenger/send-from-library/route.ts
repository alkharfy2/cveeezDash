import { brandFeatureGuard } from '@/lib/brands/feature-guard';
import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { sendMessengerAttachmentSmart, friendlyMessengerError } from '@/lib/messenger-api';
import { isSendpulseConfigured, resolveSpTarget, sendSpImage, sendSpFile } from '@/lib/messenger/sendpulse';
import { saveOutboundMessengerMessage } from '@/lib/messenger/save-message';
import { pageForConversation } from '@/lib/messenger/pages';
import { getMediaLibraryItem } from '@/lib/media-library';
import { getDb } from '@/lib/whatsapp/db';
import { requireOperator } from '@/lib/api-auth';
import { rateLimit } from '@/lib/rate-limiter';

const PSID_REGEX = /^\d{6,25}$/;

// POST /api/messenger/send-from-library — send a media-library / catalog item on Messenger.
// The Messenger twin of /api/whatsapp/send-from-library: the library button used to call that
// WhatsApp route for Messenger threads too, which tried to deliver to the PSID as a phone number.
// No re-upload — Messenger fetches the item straight from its public R2 URL.
export async function POST(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;

    const limited = rateLimit(`messenger-library:${op.uid}`, { maxRequests: 30, windowMs: 60_000 });
    if (limited) return limited;

    const { conversationId, mediaLibraryId } = (await request.json()) as {
      conversationId?: string; mediaLibraryId?: string;
    };
    const to = String(conversationId || '');
    if (!PSID_REGEX.test(to) || !mediaLibraryId) {
      return NextResponse.json({ error: 'conversationId و mediaLibraryId مطلوبان' }, { status: 400 });
    }

    const item = await getMediaLibraryItem(String(mediaLibraryId));
    if (!item?.r2Url) return NextResponse.json({ error: 'الصورة غير موجودة' }, { status: 404 });

    // Send from the conversation's own page (a PSID is page-scoped).
    const convSnap = await getDb().collection('messenger_conversations').doc(to).get();
    const page = await pageForConversation(convSnap.data());
    if (!page) {
      return NextResponse.json({ error: 'صفحة المحادثة دي مش مربوطة بالداشبورد' }, { status: 409 });
    }

    const denied = await brandFeatureGuard(page.brandId, 'mediaLibrary', 'messenger', op, { data: convSnap.data() });
    if (denied) return denied;
    const isImage = item.mimeType.startsWith('image/');
    let messageId: string;
    // SendPulse bridge when the page has a bot there (same rule as /api/messenger/upload-send).
    const sp = (await isSendpulseConfigured()) ? await resolveSpTarget(to, page.pageId, convSnap.data()).catch(() => null) : null;
    if (sp) {
      if (isImage) await sendSpImage(sp, item.r2Url);
      else await sendSpFile(sp, item.r2Url);
      messageId = `sp_out_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
    } else {
      messageId = await sendMessengerAttachmentSmart(to, item.r2Url, isImage ? 'image' : 'file', page.pageId);
    }

    await saveOutboundMessengerMessage({
      to,
      type: isImage ? 'image' : 'document',
      content: { mediaUrl: item.r2Url, fileName: item.name, mimeType: item.mimeType },
      messageId,
      sentBy: op.uid,
      clientName: (convSnap.data()?.clientName as string | undefined) || undefined,
      pageId: page.pageId,
      brandId: page.brandId,
    });

    return NextResponse.json({ success: true, messageId });
  } catch (error) {
    console.error('Messenger send-from-library error:', error);
    const message = error instanceof Error ? error.message : 'خطأ غير معروف';
    const friendly = friendlyMessengerError(message);
    if (friendly) {
      return NextResponse.json({ error: friendly.error, code: friendly.code }, { status: friendly.status });
    }
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
