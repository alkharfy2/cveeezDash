/**
 * POST /api/cv/harvest — «اسحب البيانات»
 *
 * Given a task, gather everything already known about its client from the
 * linked conversation, the task's own fields, and every PDF/photo either of
 * them carries, and return CANDIDATES for the moderator to approve.
 *
 * Writes nothing. Approving is a separate, explicit act in the dialog — see
 * src/lib/cv-harvest/types.ts for why nothing here decides on its own.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireTaskActorOrSecret } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { rateLimit, getClientIp } from '@/lib/rate-limiter';
import { samePhoneNumber } from '@/lib/phone';
import { fromFunnelVars, fromTask, fromFiles, flattenTranscript, mediaFromMessages, type FileRef } from '@/lib/cv-harvest/sources';
import { fromTranscript } from '@/lib/cv-harvest/transcript';
import { combine, buildReport } from '@/lib/cv-harvest/merge';
import { resolveConversation, conversationPhone } from '@/lib/cv-harvest/resolve-conversation';
import type { HarvestNotice } from '@/lib/cv-harvest/types';

export const runtime = 'nodejs';
/** Several sequential Gemini calls plus file downloads. */
export const maxDuration = 120;

/**
 * How much of the thread to read.
 *
 * Firestore reads are a live, binding constraint here — this project has hit
 * 345K reads/day against a 50K/day no-cost cap. A real client thread is ~8
 * messages and the known worst case is 107, so 200 covers essentially
 * everything while bounding a pathological thread. Read DESC and reversed: an
 * ASC limit would return the OLDEST 200 and silently hide the recent messages
 * where the answers actually are — the exact bug that broke the follow-up
 * engine.
 */
const MAX_MESSAGES = 200;

/**
 * Gemini calls per harvest, worst case: this many files plus one transcript.
 * Every one is a paid multimodal call against a pool that has been exhausted
 * before, so the ceiling is deliberate rather than "read them all".
 */
const MAX_FILES = 4;

function err(code: string, message: string, status: number) {
  return NextResponse.json({ error: code, message }, { status });
}

export async function POST(req: NextRequest) {
  const startedAt = Date.now();

  // rateLimit returns the 429 response itself, or null when allowed.
  const limited = rateLimit(getClientIp(req), { maxRequests: 12, windowMs: 60_000 });
  if (limited) return limited;

  let body: { taskId?: string; conversationId?: string; force?: boolean };
  try {
    body = await req.json();
  } catch {
    return err('bad_json', 'Body is not valid JSON', 400);
  }
  const taskId = (body.taskId || '').trim();
  if (!taskId) return err('bad_request', 'taskId مطلوب', 400);

  /**
   * Task-scoped, not merely staff-scoped.
   *
   * `requireStaff` admits every non-client role, which would let any designer
   * pull ANY client's full conversation and CV files — data firestore.rules
   * deliberately denies them — and burn up to five paid Gemini calls doing it.
   * `requireTaskActorOrSecret` lets operators act on any task (correct: a
   * moderator covering a shift must be able to work an unassigned funnel task)
   * while a designer is confined to their own.
   */
  const op = await requireTaskActorOrSecret(req, taskId);
  if (op instanceof NextResponse) return op;

  const db = getAdminDb();
  const taskSnap = await db.collection('tasks').doc(taskId).get();
  if (!taskSnap.exists) return err('not_found', 'المهمة غير موجودة', 404);
  const task = taskSnap.data() as Record<string, unknown>;

  const notices: HarvestNotice[] = [];

  // ── Resolve the conversation ──────────────────────────────────────────────
  const conversationId = (body.conversationId || (task.conversationId as string) || '').trim();

  let conv: Record<string, unknown> | null = null;
  let messages: Record<string, unknown>[] = [];

  if (!conversationId) {
    notices.push({
      level: 'warn',
      message: 'المهمة مش مربوطة بمحادثة — قرأنا بيانات المهمة والمرفقات بس. اربطها بمحادثة عشان نقرا الشات كمان.',
    });
  } else {
    // Resolved across ALL four inboxes, not guessed from the id's shape — see
    // resolve-conversation.ts. A sales-linked task guessed as "official" gets
    // told its conversation does not exist, while it sits in the sales inbox.
    const resolved = await resolveConversation(db, conversationId);
    if (!resolved) {
      notices.push({ level: 'warn', message: 'المحادثة المربوطة مش موجودة في أي إنبوكس' });
    } else {
      conv = resolved.data;

      // The conversation must belong to this task's client. Same guard as
      // /api/whatsapp/task-messages — without it a mistyped conversationId
      // pours ANOTHER client's CV into this task, and the moderator sees a
      // plausible review table with no reason to doubt it.
      //
      // Unverifiable is NOT the same as verified. A messenger thread keys on a
      // PSID and a task may carry no phone at all; in both cases we say so
      // instead of quietly proceeding as though identity had been checked.
      const taskPhone = String(task.clientWhatsapp || task.clientPhone || '').trim();
      const convPhone = conversationPhone(resolved, conversationId);
      if (taskPhone && convPhone) {
        /**
         * A MANUAL link outranks a phone comparison.
         *
         * Clients routinely message from a different number than the one they
         * want printed on the CV — a work phone, a spouse's phone, a second
         * line — so a mismatch is ordinary, not suspicious. When a moderator
         * pressed «ربط مهمة» they were looking at both sides and decided; this
         * route comparing two strings knows strictly less than they did.
         *
         * The guard still does its job where it can actually help: an `auto`
         * link was made BY a phone match, so a phone that no longer matches
         * means the basis for that link is gone.
         *
         * Either way the harvest continues. It used to return 403 and read
         * nothing at all — including the CV the client uploaded onto THIS task,
         * which no conversation is involved in. Found on a live task the first
         * time this was run against a second real client.
         */
        const linkedByHuman = String(task.conversationLinkSource || '') === 'manual';
        if (!samePhoneNumber(convPhone, taskPhone)) {
          if (linkedByHuman) {
            notices.push({
              level: 'info',
              message:
                'رقم المحادثة مختلف عن رقم العميل في المهمة — عادي، وموديريتور ربطها يدوي، فقرأناها.',
            });
          } else {
            notices.push({
              level: 'warn',
              message:
                'المحادثة اتربطت أوتوماتيك برقم مابقاش مطابق لرقم العميل — تجاهلناها وقرأنا المرفقات بس. '
                + 'اربطها يدوي لو هي فعلاً بتاعة نفس العميل.',
            });
            conv = null;
            messages = [];
          }
        }
      } else {
        notices.push({
          level: 'warn',
          message: taskPhone
            ? 'مقدرناش نتأكد إن المحادثة دي بتاعة نفس العميل (قناة من غير رقم) — راجع البيانات كويس'
            : 'المهمة مالهاش رقم تليفون، فمقدرناش نتأكد إن المحادثة بتاعة نفس العميل — راجع البيانات كويس',
        });
      }

      // `conv` is cleared above when the thread failed the identity check, and
      // reading its messages anyway would put back exactly what was rejected.
      if (conv) {
        const msgSnap = await db
          .collection(resolved.messagesCollection)
          .where('conversationId', '==', conversationId)
          .orderBy('timestamp', 'desc')
          .limit(MAX_MESSAGES)
          .get();
        messages = msgSnap.docs.reverse().map((d) => ({ id: d.id, ...d.data() }));
      }
    }
  }

  // ── Collect the file candidates ───────────────────────────────────────────
  // Task attachments first: a moderator deliberately filed those under "old CV"
  // / "certificates", which is a stronger signal than an unlabelled image
  // somewhere in a chat.
  const taskFiles: FileRef[] = [];
  const pushTaskFiles = (urls: unknown, folder: string) => {
    if (!Array.isArray(urls)) return;
    for (const u of urls) {
      if (typeof u !== 'string' || !u) continue;
      taskFiles.push({ url: u, label: `${folder}/${u.split('/').pop() || 'file'}` });
    }
  };
  // NOTE: read-only. These arrays are rewritten wholesale by the task page on
  // every upload, so a background writer here would clobber a concurrent one.
  pushTaskFiles(task.oldCvUrls, 'old_cv');

  const certificateFiles: FileRef[] = [];
  const pushInto = (into: FileRef[], urls: unknown, folder: string) => {
    if (!Array.isArray(urls)) return;
    for (const u of urls) {
      if (typeof u !== 'string' || !u) continue;
      into.push({ url: u, label: `${folder}/${u.split('/').pop() || 'file'}` });
    }
  };
  pushInto(certificateFiles, task.certificatesUrls, 'certificates');
  pushInto(certificateFiles, task.imagesUrls, 'images');

  const chatFiles = mediaFromMessages(messages, notices);

  /**
   * Order by how likely a file is to BE a CV, because only MAX_FILES of them
   * get read and each one costs a paid multimodal call.
   *
   * Measured on a live task: the client had no `old_cv` but four certificates,
   * and the certificates consumed the entire budget of four. The extractor then
   * correctly rejected all four as "not a CV" — and the nine files in the chat,
   * which is where the CV would have been, never got a turn. Result: 80
   * messages read, thirteen files present, zero experience harvested.
   *
   * `certificates/` and `images/` are what a moderator files a degree scan or a
   * national ID under. They are the LEAST likely to be a résumé and the most
   * likely to be rejected, so they go last rather than first.
   */
  const allFiles = [...taskFiles, ...chatFiles, ...certificateFiles];

  // ── Run the sources ───────────────────────────────────────────────────────
  const transcript = flattenTranscript(messages);

  // Files and transcript are independent and both slow, so overlap them. The
  // file reader is internally sequential to protect the Gemini key pool; this
  // only adds ONE more concurrent call, not a fan-out.
  // Stop starting new files ~30s before the platform would kill us. A kill
  // returns nothing and still bills every call already made.
  const deadline = startedAt + (maxDuration - 30) * 1000;

  const [fileResult, transcriptCandidates] = await Promise.all([
    fromFiles(allFiles, MAX_FILES, notices, deadline),
    fromTranscript(transcript, notices),
  ]);

  const candidates = combine(
    fromFunnelVars(conv),
    fromTask(task),
    fileResult.candidates,
    transcriptCandidates,
  );

  /**
   * Did we actually have anything NEW to read?
   *
   * With no conversation and no attachments, the only source left is the task's
   * own fields — so harvest writes back exactly what was already there and
   * looks, from the outside, like it did nothing. That is precisely what the
   * first live run looked like to the owner, and "it seemed to do nothing" is
   * the fastest way to lose a feature. Say it outright.
   */
  const hadExternalSource = messages.length > 0 || fileResult.read > 0;
  if (!hadExternalSource) {
    notices.push({
      level: 'warn',
      message:
        'مفيش مصدر جديد نسحب منه: المهمة دي مالهاش محادثة مربوطة ولا مرفقات مقروءة. '
        + 'اللي تحت ده بيانات المهمة نفسها. اربطها بمحادثة أو ارفع سيرة العميل القديمة وجرّب تاني.',
    });
  }

  const report = buildReport(candidates, notices, {
    messagesRead: messages.length,
    filesRead: fileResult.read,
    filesSkipped: fileResult.skipped,
    fromCache: false,
  });

  if (messages.length >= MAX_MESSAGES) {
    report.notices.push({
      level: 'info',
      message: `المحادثة أطول من ${MAX_MESSAGES} رسالة — قرأنا آخر ${MAX_MESSAGES}`,
    });
  }

  return NextResponse.json({ ok: true, report });
}
