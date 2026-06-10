import { NextResponse } from 'next/server';
import { requireOperatorOrSecret } from '@/lib/api-auth';
import { sendTaskRushAlert } from '@/lib/whatsapp/team-alerts';

// POST /api/whatsapp/task-rush — one-tap "العميل بيستعجل" nudge from a moderator
// to the task's assigned designer (WhatsApp + bell + FCM, 5-min cooldown).
// Operators only — designers can't rush themselves.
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
    const result = await sendTaskRushAlert(taskId, op.name);
    return NextResponse.json({ ok: result.ok, path: result.path, cooldown: result.cooldown === true });
  } catch (err) {
    console.error('[task-rush] error', err);
    return NextResponse.json({ error: 'internal' }, { status: 500 });
  }
}
