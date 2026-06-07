import { NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminApp } from '@/lib/firebase-admin';
import { processSmartFollowUps } from '@/lib/smart-follow-up-engine';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/whatsapp/follow-up-dry-run
 *
 * Operator-authed diagnostic: runs the smart follow-up engine in dryRun mode (scan + classify,
 * ignore quiet hours, SEND NOTHING) and returns the full skip-reason funnel. Lets the dashboard
 * show "why nothing is going out" with one button — no CRON_SECRET / curl needed.
 */
export async function GET(request: Request) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;

  try {
    getAdminApp(); // ensure the default admin app is initialized before the engine reads Firestore
    const result = await processSmartFollowUps({ dryRun: true });

    const skipReasons: Record<string, number> = {};
    for (const d of result.details) {
      if (d.action === 'skipped' && d.reason) skipReasons[d.reason] = (skipReasons[d.reason] || 0) + 1;
    }

    return NextResponse.json({
      scanned: result.scanned,
      wouldSend: result.sent,
      skipped: result.skipped,
      errors: result.errors,
      shortCircuit: result.shortCircuit || null,
      skipReasons,
      ranAt: Date.now(),
    });
  } catch (err) {
    console.error('[follow-up-dry-run] error', err);
    return NextResponse.json({ error: 'فشل الفحص' }, { status: 500 });
  }
}
