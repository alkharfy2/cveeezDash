import { isCronAuthorized } from '@/lib/server/cron-auth';
import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { proactiveAiPermission } from '@/lib/whatsapp/ai-policy-gate';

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
 * Cross-sell campaign — runs daily.
 * Finds clients who purchased CV 3-7 days ago and offers complementary services
 * (LinkedIn / Portfolio / Europass) via approved template.
 */
export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (!isCronAuthorized(authHeader, process.env.CRON_SECRET)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    ensureAdmin();
    const db = getFirestore();

    // Window: 3-7 days after purchase (sweet spot — client received CV, time to upsell)
    const min = Timestamp.fromMillis(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const max = Timestamp.fromMillis(Date.now() - 3 * 24 * 60 * 60 * 1000);

    const snap = await db.collection('whatsapp_conversations')
      .where('lastMessageAt', '>=', min)
      .where('lastMessageAt', '<=', max)
      .where('tags', 'array-contains', 'purchased')
      .orderBy('lastMessageAt', 'desc')
      .limit(100)
      .get();

    let sent = 0, skipped = 0, errors = 0;

    for (const conv of snap.docs) {
      const data = conv.data();
      // Skip if already cross-sold or escalated
      if (data.crossSellSent === true) { skipped++; continue; }
      if (data.escalated === true) { skipped++; continue; }
      if ((data.tags || []).includes('completed')) { skipped++; continue; } // already done business
      if ((data.tags || []).includes('bad_client')) { skipped++; continue; }
      // Owner rule (Oct-11 2026): a buyer hears nothing automated for 30 days, and a classified customer follows their
      // classification. With a 3–7-day window this route sends nothing — it is not scheduled on the VPS either.
      if (data.optedOut === true || !proactiveAiPermission(data, Date.now()).allowed) { skipped++; continue; }

      const phone = ((data.clientPhone as string) || '').replace(/^\+/, '');
      const clientName = (data.clientName as string) || '';
      if (!phone) { skipped++; continue; }

      const templateName = process.env.WHATSAPP_CROSSSELL_TEMPLATE || '';
      if (!templateName) { skipped++; continue; }

      try {
        const { sendTemplateMessage } = await import('@/lib/whatsapp-api');
        const { saveOutboundMessage } = await import('@/lib/whatsapp-firestore');

        const components = clientName
          ? [{ type: 'body', parameters: [{ type: 'text', text: clientName }] }]
          : undefined;

        const wamid = await sendTemplateMessage(phone, templateName, 'ar', components);
        await saveOutboundMessage({
          to: phone,
          type: 'template',
          content: { templateName, text: `cross-sell offer لـ ${clientName || phone}` },
          waMessageId: wamid,
          sentBy: 'cross-sell',
        });

        await conv.ref.update({ crossSellSent: true, crossSellSentAt: Timestamp.now() });
        sent++;
      } catch (sendErr) {
        console.error(`[cross-sell] failed for ${conv.id}:`, sendErr);
        errors++;
      }
    }

    return NextResponse.json({ ok: true, scanned: snap.size, sent, skipped, errors });
  } catch (err) {
    console.error('[cross-sell] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
