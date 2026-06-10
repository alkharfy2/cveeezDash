import { NextResponse } from 'next/server';
import { requireTaskActorOrSecret } from '@/lib/api-auth';
import { sendTaskCommentAlert, CommentAlertAttachment } from '@/lib/whatsapp/team-alerts';

// POST /api/whatsapp/task-comment — fire a WhatsApp alert when a comment is
// added to a task. recipient='designer' (default, e.g. moderator commented) or
// 'moderator' (the designer commented). Triggered fire-and-forget from
// notifyCommentAdded() with the commenter's ID token; designers are valid
// actors on their own task, hence requireTaskActorOrSecret. The route reads
// the task doc server-side for client name, due date and task number.
export async function POST(request: Request) {
  let taskId: string | undefined;
  let commentText: string | undefined;
  let commenterName: string | undefined;
  let source: 'client' | 'internal' | undefined;
  let recipient: 'designer' | 'moderator' | undefined;
  let attachmentCount: number | undefined;
  let attachments: CommentAlertAttachment[] = [];
  try {
    const body = await request.json();
    taskId = typeof body?.taskId === 'string' ? body.taskId : undefined;
    commentText = typeof body?.commentText === 'string' ? body.commentText : undefined;
    commenterName = typeof body?.commenterName === 'string' ? body.commenterName : undefined;
    source = body?.source === 'client' ? 'client' : 'internal';
    recipient = body?.recipient === 'moderator' ? 'moderator' : 'designer';
    attachmentCount = typeof body?.attachmentCount === 'number' ? body.attachmentCount : 0;
    if (Array.isArray(body?.attachments)) {
      attachments = body.attachments
        .filter((a: any) => a && typeof a.url === 'string' && a.url.startsWith('http'))
        .slice(0, 10)
        .map((a: any) => ({
          url: a.url,
          name: typeof a.name === 'string' ? a.name : undefined,
          type: typeof a.type === 'string' ? a.type : undefined,
        }));
    }
  } catch {
    return NextResponse.json({ error: 'invalid-json' }, { status: 400 });
  }
  if (!taskId) return NextResponse.json({ error: 'taskId-required' }, { status: 400 });

  const actor = await requireTaskActorOrSecret(request, taskId);
  if (actor instanceof NextResponse) return actor;

  try {
    const result = await sendTaskCommentAlert(taskId, {
      commentText,
      commenterName,
      source,
      recipient,
      attachmentCount,
      attachments,
    });
    return NextResponse.json({ ok: result.ok, path: result.path });
  } catch (err) {
    console.error('[task-comment] error', err);
    return NextResponse.json({ error: 'internal' }, { status: 500 });
  }
}
