import { isCronAuthorized } from '@/lib/server/cron-auth';
import { NextRequest, NextResponse } from 'next/server';
import { runAttendanceSweep } from '@/lib/attendance/employee-checkin';

// Employee attendance sweep: reminder → (5 min) → absent, per Cairo deadline.
// Trigger every 1–2 min via an external scheduler (cron-job.org →
// `authorization: Bearer <CRON_SECRET>`). It is a resilient state machine over
// `employee_attendance/{ymd}_{uid}` (timestamps + terminal status), so a skipped,
// delayed, or double run is safe — never a one-shot "fire at 10:05". Self-gates to
// Fridays-off and to whoever is actually past their deadline, so off-window calls
// are a single cheap query with no writes.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// Reminders/absent notices are sent sequentially with a human-pacing delay each, so give
// the run headroom (matches the WAHA webhook budget). Schedule every 1–2 min via cron-job.org.
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (!isCronAuthorized(authHeader, process.env.CRON_SECRET)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    const result = await runAttendanceSweep();
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    console.error('[attendance-sweep] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
