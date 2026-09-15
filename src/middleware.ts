import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

/**
 * Cron routes run ONLY on the VPS since 2026-09-15 (deploy/vps/cveeez-dash.cron).
 *
 * The 11 jobs that lived on cron-job.org still point at this Vercel host until
 * the owner deletes them there; answering 200 here (no Firestore read, no
 * send) is what keeps them from double-firing against the same database —
 * a follow-up sent twice is a customer-facing bug, an idle 200 is not.
 *
 * `VERCEL` is set only on Vercel's build/runtime, never in the Docker image,
 * so the VPS falls through to the real handlers. Delete this file together
 * with the Vercel project (phase 3 of deploy/vps/CUTOVER.md).
 */
export const config = { matcher: ['/api/cron/:path*'] };

export function middleware(_req: NextRequest) {
  if (process.env.VERCEL) {
    return NextResponse.json({ ok: true, skipped: 'cron-host-moved-to-vps' });
  }
  return NextResponse.next();
}
