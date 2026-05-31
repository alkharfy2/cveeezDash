import { NextResponse } from 'next/server';
import { requireOperatorOrSecret } from '@/lib/api-auth';
import { sendTaskAssignedAlert } from '@/lib/whatsapp/team-alerts';

// POST /api/whatsapp/task-assign — fire the designer's WhatsApp assignment alert.
// Triggered fire-and-forget from notifyTaskCreated() with the operator's ID token
// (so no server secret is exposed to the browser). Internal/cron callers may use
// INTERNAL_API_SECRET / CRON_SECRET via requireOperatorOrSecret.
export async function POST(request: Request) {
  const op = await requireOperatorOrSecret(request);
  if (op instanceof NextResponse) return op;

  let taskId: string | undefined;
  try {
    const body = await request.json();
    taskId = typeof body?.taskId === 'string' ? body.taskId : undefined;
  } catch {
    return NextResponse.json({ error: 'invalid-json' }, { status: 400 });
  }
  if (!taskId) return NextResponse.json({ error: 'taskId-required' }, { status: 400 });

  try {
    const result = await sendTaskAssignedAlert(taskId);
    return NextResponse.json({ ok: result.ok, path: result.path });
  } catch (err) {
    console.error('[task-assign] error', err);
    return NextResponse.json({ error: 'internal' }, { status: 500 });
  }
}
