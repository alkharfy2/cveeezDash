import { NextResponse } from 'next/server';
import { requireTaskActorOrSecret } from '@/lib/api-auth';
import { sendTaskSentToReviewAlert } from '@/lib/whatsapp/team-alerts';
import { getDb } from '@/lib/whatsapp/db';

// POST /api/whatsapp/task-review — when a designer submits a task for review,
// alert the task's moderator + the on-shift moderator(s). Triggered fire-and-forget
// from the task delivery save (handleSaveDelivery) with the user's ID token.
// The designer is NOT an operator role, so this uses requireTaskActorOrSecret
// (accepts the assigned designer / operators / internal secret).
export async function POST(request: Request) {
  let taskId: string | undefined;
  let previousStatus: string | undefined;
  try {
    const body = await request.json();
    taskId = typeof body?.taskId === 'string' ? body.taskId : undefined;
    previousStatus = typeof body?.previousStatus === 'string' ? body.previousStatus : undefined;
  } catch {
    return NextResponse.json({ error: 'invalid-json' }, { status: 400 });
  }
  if (!taskId) return NextResponse.json({ error: 'taskId-required' }, { status: 400 });

  const actor = await requireTaskActorOrSecret(request, taskId);
  if (actor instanceof NextResponse) return actor;

  try {
    // Idempotency: only fire on a real transition INTO 'submitted' (lets it re-fire
    // after a revision cycle, but not on repeated saves while already submitted).
    const snap = await getDb().collection('tasks').doc(taskId).get();
    if (!snap.exists) return NextResponse.json({ error: 'not-found' }, { status: 404 });
    const status = snap.data()?.status;
    if (status !== 'submitted' || previousStatus === 'submitted') {
      return NextResponse.json({ ok: false, skipped: true });
    }

    await sendTaskSentToReviewAlert(taskId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('[task-review] error', err);
    return NextResponse.json({ error: 'internal' }, { status: 500 });
  }
}
