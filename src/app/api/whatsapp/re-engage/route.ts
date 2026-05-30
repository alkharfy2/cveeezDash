import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { sendTemplateMessage } from '@/lib/whatsapp-api';
import { saveOutboundMessage } from '@/lib/whatsapp-firestore';
import { requireOperatorOrSecret } from "@/lib/api-auth";

function getDb() {
  const apps = getApps();
  if (apps.length > 0) return getFirestore(apps[0]);
  const sa = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (sa) {
    const app = initializeApp({ credential: cert(JSON.parse(sa)) });
    return getFirestore(app);
  }
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';
  if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
  privateKey = privateKey.replace(/^["']|["']$/g, '');
  const app = initializeApp({ credential: cert({ projectId: projectId!, clientEmail: clientEmail!, privateKey }) });
  return getFirestore(app);
}

// GET: Fetch non-purchaser conversations grouped by day
export async function GET(request: NextRequest) {
  try {
    const op = await requireOperatorOrSecret(request);
    if (op instanceof NextResponse) return op;
    const moderatorId = request.nextUrl.searchParams.get('moderatorId');
    const daysBack = parseInt(request.nextUrl.searchParams.get('daysBack') || '7');
    const role = request.nextUrl.searchParams.get('role') || 'moderator';

    const db = getDb();
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - daysBack);
    cutoff.setHours(0, 0, 0, 0);

    let q = db.collection('whatsapp_conversations')
      .where('lastMessageAt', '>=', Timestamp.fromDate(cutoff))
      .orderBy('lastMessageAt', 'desc');

    // Moderators only see their own conversations
    if (role !== 'admin' && role !== 'team_leader' && moderatorId) {
      q = q.where('assignedModerator', '==', moderatorId) as typeof q;
    }

    const snap = await q.get();
    const purchasedTags = ['purchased', 'completed'];

    // Filter: no purchased/completed tag, has at least 2 messages (real conversation)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const allConvs: any[] = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    const nonPurchasers = allConvs.filter((conv) => {
      const tags = conv.tags || [];
      const hasPurchased = tags.some((t: string) => purchasedTags.includes(t));
      const msgCount = conv.messageCount || 0;
      return !hasPurchased && msgCount >= 2;
    });

    // Group by day based on lastMessageAt
    const grouped: Record<string, { date: string; label: string; conversations: unknown[] }> = {};

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    for (const conv of nonPurchasers) {
      const lastMsg = conv.lastMessageAt as { _seconds: number };
      const msgDate = new Date(lastMsg._seconds * 1000);
      const dateKey = msgDate.toISOString().split('T')[0]; // YYYY-MM-DD

      if (!grouped[dateKey]) {
        const diffDays = Math.floor((today.getTime() - new Date(dateKey).getTime()) / (86400000));
        let label = dateKey;
        if (diffDays === 0) label = 'النهاردة';
        else if (diffDays === 1) label = 'إمبارح';
        else if (diffDays === 2) label = 'من يومين';
        else if (diffDays === 3) label = 'من 3 أيام';
        else label = `من ${diffDays} أيام`;

        grouped[dateKey] = { date: dateKey, label, conversations: [] };
      }

      grouped[dateKey].conversations.push({
        id: conv.id,
        clientName: conv.clientName || '',
        clientPhone: conv.clientPhone || '',
        lastMessage: typeof conv.lastMessage === 'string' ? conv.lastMessage.substring(0, 80) : '',
        lastMessageAt: conv.lastMessageAt,
        messageCount: conv.messageCount || 0,
        assignedModeratorName: conv.assignedModeratorName || '',
        tags: conv.tags || [],
        source: conv.source || '',
      });
    }

    // Sort by date descending
    const days = Object.values(grouped).sort((a, b) => b.date.localeCompare(a.date));
    const totalCount = nonPurchasers.length;

    return NextResponse.json({ days, totalCount });
  } catch (error) {
    console.error('Re-engage API error:', error);
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

// Build template send components per-client (same logic as broadcast)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function buildComponents(templateComponents: any[], clientName: string, headerMediaUrl?: string): any[] {
  if (!templateComponents || templateComponents.length === 0) return [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sendComponents: any[] = [];
  for (const comp of templateComponents) {
    const compType = (comp.type || '').toUpperCase();

    // Handle HEADER with media (IMAGE, VIDEO, DOCUMENT)
    if (compType === 'HEADER') {
      const format = (comp.format || '').toUpperCase();
      if (format === 'IMAGE') {
        const imageUrl = headerMediaUrl || comp.example?.header_handle?.[0] || '';
        if (imageUrl) {
          sendComponents.push({
            type: 'header',
            parameters: [{ type: 'image', image: { link: imageUrl } }],
          });
        }
      } else if (format === 'VIDEO') {
        const videoUrl = headerMediaUrl || comp.example?.header_handle?.[0] || '';
        if (videoUrl) {
          sendComponents.push({
            type: 'header',
            parameters: [{ type: 'video', video: { link: videoUrl } }],
          });
        }
      } else if (format === 'DOCUMENT') {
        const docUrl = headerMediaUrl || comp.example?.header_handle?.[0] || '';
        if (docUrl) {
          sendComponents.push({
            type: 'header',
            parameters: [{ type: 'document', document: { link: docUrl } }],
          });
        }
      }
      // TEXT headers with {{1}} placeholders
      if (format === 'TEXT' && comp.text) {
        const headerMatches = comp.text.match(/\{\{\d+\}\}/g);
        if (headerMatches && headerMatches.length > 0) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const params: any[] = headerMatches.map(() => ({ type: 'text', text: clientName || 'عميل' }));
          sendComponents.push({ type: 'header', parameters: params });
        }
      }
    }

    // Handle BODY parameters
    if (compType === 'BODY') {
      const text = comp.text || '';
      const matches = text.match(/\{\{\d+\}\}/g);
      if (matches && matches.length > 0) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const parameters: any[] = matches.map((_: string, index: number) => {
          if (index === 0) return { type: 'text', text: clientName || 'عميل' };
          return { type: 'text', text: '' };
        });
        sendComponents.push({ type: 'body', parameters });
      }
    }

    // Handle BUTTONS (quick_reply type needs index + payload)
    if (compType === 'BUTTONS' && Array.isArray(comp.buttons)) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      comp.buttons.forEach((btn: any, idx: number) => {
        if (btn.type === 'QUICK_REPLY') {
          sendComponents.push({
            type: 'button',
            sub_type: 'quick_reply',
            index: String(idx),
            parameters: [{ type: 'payload', payload: btn.text || '' }],
          });
        }
      });
    }
  }
  return sendComponents;
}

// POST: Send template to selected conversations
export async function POST(request: NextRequest) {
  try {
    const op = await requireOperatorOrSecret(request);
    if (op instanceof NextResponse) return op;
    const { conversationIds, templateName, languageCode, templateComponents, headerMediaUrl, sentBy, sentByName } = await request.json();

    if (!conversationIds?.length || !templateName || !sentBy) {
      return NextResponse.json({ error: 'بيانات ناقصة' }, { status: 400 });
    }

    // Extract template body text for display in chat
    const bodyComp = (templateComponents || []).find((c: { type: string }) => (c.type || '').toUpperCase() === 'BODY');
    const templateBodyText = bodyComp?.text || '';
    // Check if template has image header
    const headerComp = (templateComponents || []).find((c: { type: string; format?: string }) => 
      (c.type || '').toUpperCase() === 'HEADER' && ['IMAGE', 'VIDEO', 'DOCUMENT'].includes((c.format || '').toUpperCase())
    );
    const mediaUrl = headerMediaUrl || headerComp?.example?.header_handle?.[0] || '';
    // Extract quick reply button texts
    const buttonsComp = (templateComponents || []).find((c: { type: string }) => (c.type || '').toUpperCase() === 'BUTTONS');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const buttonTexts: string[] = buttonsComp?.buttons?.map((b: any) => b.text || '').filter(Boolean) || [];

    const results: { phone: string; success: boolean; messageId?: string; error?: string }[] = [];
    const BATCH_DELAY = 1000; // 1 second between messages

    for (const convId of conversationIds) {
      try {
        // Get conversation phone
        const db = getDb();
        const convDoc = await db.collection('whatsapp_conversations').doc(convId).get();
        if (!convDoc.exists) {
          results.push({ phone: convId, success: false, error: 'محادثة غير موجودة' });
          continue;
        }
        const conv = convDoc.data()!;
        let phone = (conv.clientPhone as string) || '';
        phone = phone.replace(/[^0-9]/g, '');
        if (phone.startsWith('0') && phone.length === 11) phone = '2' + phone;
        const clientName = (conv.clientName as string) || '';

        // Build proper components per-client (substitutes client name)
        const components = buildComponents(templateComponents || [], clientName, headerMediaUrl);

        // Call sendTemplateMessage directly
        const waMessageId = await sendTemplateMessage(
          phone,
          templateName,
          languageCode || 'ar',
          components.length > 0 ? components : undefined
        );

        // Save the outbound message to Firestore
        // Include body text (with client name substituted), media URL, and buttons for chat display
        const displayText = templateBodyText ? templateBodyText.replace(/\{\{1\}\}/g, clientName || 'عميل') : '';
        await saveOutboundMessage({
          to: phone,
          type: 'template',
          content: {
            templateName,
            text: displayText,
            ...(mediaUrl ? { mediaUrl } : {}),
            ...(buttonTexts.length > 0 ? { buttons: buttonTexts } : {}),
          } as Record<string, unknown>,
          waMessageId,
          sentBy,
          clientName: (conv.clientName as string) || '',
        });

        results.push({ phone, success: true, messageId: waMessageId });

        // Rate limiting delay
        if (conversationIds.indexOf(convId) < conversationIds.length - 1) {
          await new Promise(r => setTimeout(r, BATCH_DELAY));
        }
      } catch (err) {
        console.error(`[RE-ENGAGE] Failed to send to ${convId}:`, err);
        results.push({ phone: convId, success: false, error: String(err) });
      }
    }

    const sent = results.filter(r => r.success).length;
    const failed = results.filter(r => !r.success).length;

    return NextResponse.json({ sent, failed, total: results.length, results });
  } catch (error) {
    console.error('Re-engage send error:', error);
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
