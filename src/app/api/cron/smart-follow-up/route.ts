import { isCronAuthorized } from '@/lib/server/cron-auth';
import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { processSmartFollowUps } from '@/lib/smart-follow-up-engine';

export const maxDuration = 60;

function ensureAdmin() {
  if (getApps().length > 0) return;
  const json = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (json) {
    initializeApp({ credential: cert(JSON.parse(json)) });
    return;
  }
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
 * Smart Follow-Up Cron
 *
 * Triggered hourly by an external cron (cron-job.org) hitting this route,
 * with the daily Vercel Cron as a fallback.
 * Scans active conversations with inbound last messages, detects their
 * conversation stage, and sends personalized follow-up messages based
 * on inactivity time, sentiment, lead score, and client profile.
 *
 * This is SEPARATE from the existing auto follow-up system in pipeline.ts
 * which sends static admin-configured messages to leads and stale conversations.
 */
export async function GET(request: NextRequest) {
  // Verify cron secret — matches existing /api/cron/follow-up pattern
  const authHeader = request.headers.get('authorization')?.trim();
  const cronSecret = process.env.CRON_SECRET?.trim();

  if (!isCronAuthorized(authHeader, cronSecret)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    ensureAdmin();

    // ?dryRun=1 → scan + classify but DON'T send and IGNORE quiet hours. Lets you see the real
    // skip-reason funnel at any time (even during quiet hours) without messaging clients.
    const dryRun = request.nextUrl.searchParams.get('dryRun') === '1';
    const result = await processSmartFollowUps({ dryRun });

    // Aggregate skip reasons so a manual/test run instantly shows WHY nothing was sent
    // (e.g. not_enough_inactivity / window_closed / no_detectable_stage / quiet_hours).
    const skipReasons: Record<string, number> = {};
    for (const d of result.details) {
      if (d.action === 'skipped' && d.reason) skipReasons[d.reason] = (skipReasons[d.reason] || 0) + 1;
    }
    const sentTo = result.details.filter((d) => d.action === 'sent').map((d) => d.conversationId).slice(0, 20);

    console.log(`[smart-follow-up] completed: dryRun=${dryRun} shortCircuit=${result.shortCircuit || 'none'} scanned=${result.scanned} sent=${result.sent} skipped=${result.skipped} errors=${result.errors} reasons=${JSON.stringify(skipReasons)}`);

    return NextResponse.json({
      success: true,
      dryRun,
      shortCircuit: result.shortCircuit || null,
      scanned: result.scanned,
      sent: result.sent,
      skipped: result.skipped,
      errors: result.errors,
      skipReasons,
      sentTo,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error('[smart-follow-up] cron error:', error);
    return NextResponse.json(
      { error: 'Failed to process smart follow-ups' },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  return GET(request);
}