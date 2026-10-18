import { NextRequest, NextResponse } from 'next/server';
import { loadBrandKnowledge } from '@/lib/brands/knowledge-store';
import { listMediaLibrary } from '@/lib/media-library';
import { getAdminDb } from '@/lib/firebase-admin';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

/**
 * «بيفكر» reminders (stage-follow-up.ts) — every 5 minutes; at most one send per number per run, so the per-number
 * gap and the daily cap shared with the AI and campaigns stay the real limits. Customer-facing, so it fails CLOSED:
 * no CRON_SECRET configured = no run.
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || request.headers.get('authorization')?.trim() !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  try {
    const [{ runStageFollowUps }, autosend, { sendWahaText, sendWahaMedia }, { saveGatewayOutboundMessage }, { isSessionUnusableError }] = await Promise.all([
      import('@/lib/whatsapp/stage-follow-up-run'), import('@/lib/gateway/gateway-autosend'), import('@/lib/gateway/waha-client'),
      import('@/lib/gateway/save'), import('@/lib/gateway/session-heal'),
    ]);
    const db = getAdminDb();
    const result = await runStageFollowUps({
      db,
      now: Date.now(),
      cairoHour: autosend.cairoHour(),
      claimSlot: p => autosend.claimNumberSendSlot({ ...p, kind: 'followup' }),
      sendText: sendWahaText,
      sendImage: (session, address, url, fileName, mimeType, caption) => sendWahaMedia(session, address, 'image', url, fileName, mimeType, caption),
      loadOffers: brandId => loadBrandKnowledge(db, brandId).then(k => k.offers),
      loadFolderImages: async (brandId, folderId) => (await listMediaLibrary(brandId, folderId, { limit: 200 }))
        .filter(i => i.brandScope === brandId && i.mimeType.startsWith('image/')).sort((a, b) => b.createdAt - a.createdAt)
        .map(i => ({ url: i.r2Url, fileName: i.name, mimeType: i.mimeType })),
      saveOutbound: saveGatewayOutboundMessage,
      isNumberDown: isSessionUnusableError,
      onSent: s => autosend.recordGatewayAutoSend(s, ''),
      onFailed: autosend.recordGatewayAutoSendFailure,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    console.error('[cron/stage-follow-up] failed', e);
    return NextResponse.json({ error: 'run failed' }, { status: 500 });
  }
}
