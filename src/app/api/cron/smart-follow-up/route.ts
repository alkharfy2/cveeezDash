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
 * Runs every 2 hours via Vercel Cron.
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

  if (cronSecret && authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    ensureAdmin();
    const result = await processSmartFollowUps();

    console.log(`[smart-follow-up] completed: scanned=${result.scanned} sent=${result.sent} skipped=${result.skipped} errors=${result.errors}`);

    return NextResponse.json({
      success: true,
      ...result,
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