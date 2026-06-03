import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

function ensureAdmin() {
  if (getApps().length > 0) return;
  const json = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (json) { initializeApp({ credential: cert(JSON.parse(json)) }); return; }
  let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';
  if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
  privateKey = privateKey.replace(/^["']|["']$/g, '');
  initializeApp({
    credential: cert({
      projectId: process.env.FIREBASE_PROJECT_ID!,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL!,
      privateKey,
    }),
  });
}

/**
 * Daily follow-up nudges for stale conversations that asked about pricing but didn't buy.
 * Sends a friendly, low-pressure message via Template (since 24h window is closed).
 *
 * Designed to run once per day (e.g., 11 AM Cairo) via cron-job.org.
 */
export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (process.env.CRON_SECRET && authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  // DISABLED by the zero-template follow-up policy: this cron re-engages clients OUTSIDE the
  // 24h window via a paid Meta template. Re-engagement is now handled entirely by the smart
  // follow-up engine with free-form text INSIDE the window only. Flip ENABLE_FOLLOWUP_NUDGES=true
  // to restore the template path if ever needed.
  if (process.env.ENABLE_FOLLOWUP_NUDGES !== 'true') {
    return NextResponse.json({ ok: true, disabled: true, reason: 'zero_template_policy' });
  }

  try {
    ensureAdmin();
    const db = getFirestore();

    // Conversations: last activity 24-72h ago, has pricing inquiry, no purchase, not nudged
    const min = Timestamp.fromMillis(Date.now() - 72 * 60 * 60 * 1000); // 3 days ago
    const max = Timestamp.fromMillis(Date.now() - 24 * 60 * 60 * 1000); // 1 day ago

    const snap = await db.collection('whatsapp_conversations')
      .where('lastMessageAt', '>=', min)
      .where('lastMessageAt', '<=', max)
      .orderBy('lastMessageAt', 'desc')
      .limit(200)
      .get();

    let nudged = 0;
    let skipped = 0;
    let errors = 0;

    for (const conv of snap.docs) {
      const data = conv.data();
      const tags = (data.tags || []) as string[];

      // Skip if already purchased / completed / opted out / already nudged
      if (tags.includes('purchased') || tags.includes('completed')) { skipped++; continue; }
      if (data.nudgeSent === true) { skipped++; continue; }
      if (data.escalated === true) { skipped++; continue; } // human is handling

      // Heuristic: had a pricing inquiry — check last few messages for price keywords
      let hadPricingInquiry = false;
      try {
        const msgs = await db.collection('whatsapp_messages')
          .where('conversationId', '==', conv.id)
          .orderBy('timestamp', 'desc')
          .limit(10)
          .get();
        const PRICE_KW = ['سعر', 'تكلفة', 'كام', 'بكام', 'الأسعار', 'price'];
        msgs.forEach((m) => {
          const t = (m.data().content?.text as string | undefined)?.toLowerCase() || '';
          if (PRICE_KW.some((kw) => t.includes(kw))) hadPricingInquiry = true;
        });
      } catch { /* skip */ }

      if (!hadPricingInquiry) { skipped++; continue; }

      // Send a soft nudge via TEMPLATE (window expired, only template allowed)
      try {
        const { sendTemplateMessage } = await import('@/lib/whatsapp-api');
        const { saveOutboundMessage } = await import('@/lib/whatsapp-firestore');

        const clientName = (data.clientName as string) || '';
        const phone = ((data.clientPhone as string) || '').replace(/^\+/, '');
        if (!phone) { skipped++; continue; }

        // Use a generic re-engagement template (must be pre-approved in Meta Business Manager)
        // Fallback: skip if template not configured
        const templateName = process.env.WHATSAPP_FOLLOWUP_TEMPLATE || '';
        if (!templateName) { skipped++; continue; }

        const components = clientName
          ? [{ type: 'body', parameters: [{ type: 'text', text: clientName }] }]
          : undefined;

        const wamid = await sendTemplateMessage(phone, templateName, 'ar', components);
        await saveOutboundMessage({
          to: phone,
          type: 'template',
          content: { templateName, text: `تذكير متابعة لـ ${clientName || phone}` },
          waMessageId: wamid,
          sentBy: 'follow-up-nudge',
        });

        // Mark as nudged so we don't send again
        await conv.ref.update({ nudgeSent: true, nudgeSentAt: Timestamp.now() });
        nudged++;
      } catch (sendErr) {
        console.error(`[nudge] failed for ${conv.id}:`, sendErr);
        errors++;
      }
    }

    return NextResponse.json({ ok: true, scanned: snap.size, nudged, skipped, errors });
  } catch (err) {
    console.error('[follow-up-nudges] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
