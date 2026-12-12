import { isCronAuthorized } from '@/lib/server/cron-auth';
import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { runShiftCheckin } from '@/lib/whatsapp/shift-checkin';

// Shift-start check-in: pings each scheduled moderator at the start of their shift.
// Trigger every ~15 min via an external scheduler (cron-job.org →
// `authorization: Bearer <CRON_SECRET>`). The helper self-gates to the first 90 min
// of a shift and dedups per moderator/shift/day, so frequent calls are safe.

function ensureAdmin() {
  if (getApps().length > 0) return;
  const json = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (json) {
    initializeApp({ credential: cert(JSON.parse(json)) });
    return;
  }
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';
  if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
  privateKey = privateKey.replace(/^["']|["']$/g, '');
  initializeApp({ credential: cert({ projectId: projectId!, clientEmail: clientEmail!, privateKey }) });
}

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (!isCronAuthorized(authHeader, process.env.CRON_SECRET)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    ensureAdmin();
    const result = await runShiftCheckin();
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    console.error('[shift-checkin] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
