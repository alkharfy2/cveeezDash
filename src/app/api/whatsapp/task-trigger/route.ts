import { NextRequest, NextResponse } from 'next/server';
import { requireOperatorOrSecret } from "@/lib/api-auth";
import { scheduleTaskStatusTemplate, cancelPendingTaskTemplates } from '@/lib/whatsapp/task-status-trigger';

type TaskStatus = 'new' | 'in_progress' | 'submitted' | 'to_review' | 'done' | 'cancelled' | 'revision' | 'rejected';

const VALID_STATUSES: TaskStatus[] = ['new', 'in_progress', 'submitted', 'to_review', 'done', 'cancelled', 'revision', 'rejected'];

export async function POST(request: NextRequest) {
  try {
    const op = await requireOperatorOrSecret(request);
    if (op instanceof NextResponse) return op;
    const body = await request.json();
    const { task, newStatus } = body as {
      task: { id: string; taskId?: string; clientName?: string; clientPhone?: string; clientWhatsapp?: string };
      newStatus: TaskStatus;
    };

    if (!task?.id || !newStatus) {
      return NextResponse.json({ error: 'task.id and newStatus are required' }, { status: 400 });
    }
    if (!VALID_STATUSES.includes(newStatus)) {
      return NextResponse.json({ error: 'invalid status' }, { status: 400 });
    }

    // Cancel any pending templates from previous transitions of the same task,
    // so we never send a stale "delivered" template after status was reverted.
    await cancelPendingTaskTemplates(task.id);

    const result = await scheduleTaskStatusTemplate(task, newStatus);
    return NextResponse.json(result);
  } catch (error) {
    console.error('Task trigger error:', error);
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
}
