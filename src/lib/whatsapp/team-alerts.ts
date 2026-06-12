// Server-only. WhatsApp task alerts to internal team members (designers / moderators).
//
// Window-aware delivery:
//  - 24h customer-service window OPEN  → free-form message (interactive buttons or
//    text). FREE on the Cloud API, no template, no Meta approval.
//  - window CLOSED + buttons + WHATSAPP_TASK_ALERT_TEMPLATE configured → approved
//    UTILITY template carrying the details in body {{1}} + dynamic quick-reply
//    button payloads.
//  - window CLOSED otherwise → skipped (callers also fall back to FCM push).
//
// Covers requirements: (1) on-assignment alert, (2) 12h-before-deadline reminder,
// (4) تم الاستلام / رفض المهمة buttons + moderator notification on reject.
import { getDb, stripPlus, Timestamp, FieldValue } from './db';
import { safeNormalizePhone, samePhoneNumber } from '@/lib/phone';
import {
  sendTextMessage,
  sendInteractiveButtons,
  sendTemplateMessage,
  sendImageMessage,
  sendDocumentMessage,
} from '@/lib/whatsapp-api';
import { sendPushToUsers } from '@/lib/push-fcm';
import { getShiftConfig, getCurrentShiftSlot, getOnShiftModerators } from '@/lib/shift-service';
import { effectiveDueMs } from '@/lib/sla';

export interface TeamButton {
  id: string;
  title: string;
}

export interface TeamAlertResult {
  ok: boolean;
  path: 'buttons' | 'text' | 'template' | 'skipped' | 'queued';
}

const TZ = 'Africa/Cairo';

// ====== User lookups ======

interface TeamUser {
  phone?: string;
  name: string;
}

export async function getTeamUser(userId?: string): Promise<TeamUser | null> {
  if (!userId) return null;
  try {
    const snap = await getDb().collection('users').doc(userId).get();
    if (!snap.exists) return null;
    const d = snap.data() || {};
    const phone = typeof d.phoneNumber === 'string' && d.phoneNumber ? d.phoneNumber : undefined;
    return { phone, name: (d.name as string) || (d.email as string) || 'مستخدم' };
  } catch {
    return null;
  }
}

// ====== 24h service-window detection ======

/** True when the WhatsApp 24h customer-service window is currently open for this phone. */
async function isWindowOpen(phoneE164: string): Promise<boolean> {
  try {
    const convId = stripPlus(phoneE164);
    const snap = await getDb().collection('whatsapp_conversations').doc(convId).get();
    if (!snap.exists) return false;
    const d = snap.data() || {};
    // serviceWindowExpiresAt is only refreshed by an INBOUND message, so it is a
    // reliable signal (unlike lastMessageAt, which outbound sends also bump).
    const expires = (d.serviceWindowExpiresAt as Timestamp | undefined)?.toMillis?.() ?? 0;
    return d.isInServiceWindow === true && expires > Date.now();
  } catch {
    return false;
  }
}

// ====== Core sender ======

/**
 * Send a WhatsApp alert to a team member by their stored phone number.
 * Never throws — returns a result describing which path was used.
 */
export async function sendTeamAlert(opts: {
  phone?: string;
  bodyText: string;
  buttons?: TeamButton[];
  /** Explicit closed-window template (own body params). Falls back to WHATSAPP_TASK_ALERT_TEMPLATE if omitted. */
  template?: { name: string; lang?: string; bodyParams: string[] };
}): Promise<TeamAlertResult> {
  const phoneE164 = safeNormalizePhone(opts.phone);
  if (!phoneE164) return { ok: false, path: 'skipped' };
  const to = stripPlus(phoneE164); // Meta accepts bare digits; matches existing sends.

  try {
    if (await isWindowOpen(phoneE164)) {
      if (opts.buttons?.length) {
        await sendInteractiveButtons(to, opts.bodyText, opts.buttons.slice(0, 3));
        return { ok: true, path: 'buttons' };
      }
      await sendTextMessage(to, opts.bodyText);
      return { ok: true, path: 'text' };
    }

    // Window closed → template fallback.
    // (a) Explicit caller-supplied template with its own body params (e.g. shift check-in).
    if (opts.template?.name) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const components: any[] = [
        { type: 'body', parameters: opts.template.bodyParams.map((t) => ({ type: 'text', text: t })) },
        ...(opts.buttons || []).slice(0, 3).map((b, i) => ({
          type: 'button',
          sub_type: 'quick_reply',
          index: String(i),
          parameters: [{ type: 'payload', payload: b.id }],
        })),
      ];
      await sendTemplateMessage(to, opts.template.name, opts.template.lang || 'ar', components);
      return { ok: true, path: 'template' };
    }

    // (b) Generic task template (single {{1}} body variable = bodyText).
    // Configure WHATSAPP_TASK_ALERT_TEMPLATE = an approved template whose body has
    // one {{1}} variable and two quick-reply buttons.
    const templateName = process.env.WHATSAPP_TASK_ALERT_TEMPLATE;
    if (opts.buttons?.length && templateName) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const components: any[] = [
        { type: 'body', parameters: [{ type: 'text', text: opts.bodyText }] },
        ...opts.buttons.slice(0, 3).map((b, i) => ({
          type: 'button',
          sub_type: 'quick_reply',
          index: String(i),
          parameters: [{ type: 'payload', payload: b.id }],
        })),
      ];
      await sendTemplateMessage(
        to,
        templateName,
        process.env.WHATSAPP_TASK_ALERT_TEMPLATE_LANG || 'ar',
        components
      );
      return { ok: true, path: 'template' };
    }

    console.warn(`[team-alert] window closed for ${to}; no template fallback — skipped`);
    return { ok: false, path: 'skipped' };
  } catch (err) {
    console.error('[team-alert] send failed:', err instanceof Error ? err.message : err);
    return { ok: false, path: 'skipped' };
  }
}

// ====== Message formatting ======

function fmtDate(ts?: Timestamp | Date): string {
  try {
    const date = ts instanceof Date ? ts : ts?.toDate?.();
    if (!date) return '—';
    return date.toLocaleString('ar-EG', { timeZone: TZ, dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return '—';
  }
}

/** Effective deadline as a Date — LinkedIn tasks use taskDate + 10 days. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function effectiveDue(task: any): Date | undefined {
  const ms = effectiveDueMs({ dueDate: task?.dueDate, taskDate: task?.taskDate, services: task?.services });
  return ms != null ? new Date(ms) : undefined;
}

/** Human-readable Arabic "time left until the deadline" (or how long it's overdue). */
function fmtRemaining(due?: Timestamp | Date): string {
  try {
    const dueMs = due instanceof Date ? due.getTime() : due?.toMillis?.();
    if (dueMs == null) return '—';
    const diff = dueMs - Date.now();
    if (diff <= 0) {
      const overH = Math.floor(Math.abs(diff) / 3_600_000);
      const overD = Math.floor(overH / 24);
      if (overD >= 1) return `⚠️ تجاوز الموعد بـ ${overD} يوم`;
      if (overH >= 1) return `⚠️ تجاوز الموعد بـ ${overH} ساعة`;
      return '⚠️ تجاوز موعد التسليم';
    }
    const totalMin = Math.floor(diff / 60_000);
    const days = Math.floor(totalMin / 1440);
    const hours = Math.floor((totalMin % 1440) / 60);
    const mins = totalMin % 60;
    if (days >= 1) return `${days} يوم${hours ? ` و${hours} ساعة` : ''}`;
    if (hours >= 1) return `${hours} ساعة${mins ? ` و${mins} دقيقة` : ''}`;
    return `${mins} دقيقة`;
  } catch {
    return '—';
  }
}

// Absolute base URL so the WhatsApp link is tappable on the designer's phone.
const APP_URL = (process.env.NEXT_PUBLIC_APP_URL || 'https://cveeez-dashboard.vercel.app').replace(/\/$/, '');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function shortId(task: any, fallbackId: string): string {
  return `#${String(task.taskId || fallbackId).slice(-8)}`;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function buildTaskDetails(task: any, taskId: string, heading: string): string {
  const services = Array.isArray(task.services)
    ? task.services
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .map((s: any) => `• ${s.type}${s.language ? ` (${s.language})` : ''}${s.deliveryTime ? ` — ${s.deliveryTime}` : ''}`)
        .join('\n')
    : '';
  const priorityAr: Record<string, string> = { low: 'منخفضة', medium: 'متوسطة', high: 'عالية' };

  const lines = [
    heading,
    '',
    `👤 العميل: ${task.clientName || '—'}`,
    `🆔 رقم المهمة: ${shortId(task, taskId)}`,
    services ? `🧾 الخدمات:\n${services}` : '',
    task.priority ? `⚡ الأولوية: ${priorityAr[task.priority] || task.priority}` : '',
    `⏰ موعد التسليم: ${fmtDate(effectiveDue(task))}`,
    typeof task.financialTotal === 'number' ? `💰 الإجمالي: ${task.financialTotal} جنيه` : '',
    task.notes ? `📝 ملاحظات: ${task.notes}` : '',
  ].filter(Boolean);

  return lines.join('\n');
}

function taskButtons(taskId: string): TeamButton[] {
  return [
    { id: `task_ack_${taskId}`, title: 'تم الاستلام' },
    { id: `task_reject_${taskId}`, title: 'رفض المهمة' },
  ];
}

// ====== Flow 1: on-assignment alert (requirement 1) ======

/** Notify the assigned designer on WhatsApp that a new task was created for them. */
export async function sendTaskAssignedAlert(taskId: string): Promise<TeamAlertResult> {
  const snap = await getDb().collection('tasks').doc(taskId).get();
  if (!snap.exists) return { ok: false, path: 'skipped' };
  const task = snap.data()!;

  const designer = await getTeamUser(task.designerId);
  if (!designer?.phone) return { ok: false, path: 'skipped' };

  const body = buildTaskDetails(task, taskId, '🎨 تم تعيين مهمة جديدة لك');
  return sendTeamAlert({ phone: designer.phone, bodyText: body, buttons: taskButtons(taskId) });
}

// ====== Flow 2: 12h-before-deadline reminder (requirement 2) ======

/**
 * Alert the designer (with buttons) and the moderator (info) that a not-started
 * task is due within 12 hours. FCM push is sent too as a safety net for closed
 * windows. The caller owns the dedup flag (designerDueSoonAlertAt).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function sendTaskDueSoonAlert(taskId: string, task: any): Promise<void> {
  const [designer, moderator] = await Promise.all([
    getTeamUser(task.designerId),
    getTeamUser(task.moderatorId),
  ]);

  if (designer?.phone) {
    const body = buildTaskDetails(task, taskId, '⏳ تبقّى أقل من 12 ساعة على تسليم مهمة لم تبدأ بعد');
    await sendTeamAlert({ phone: designer.phone, bodyText: body, buttons: taskButtons(taskId) });
  }

  if (moderator?.phone) {
    const heading = `⏳ تنبيه: مهمة المصمم ${designer?.name || ''} لم تبدأ ومتبقٍ أقل من 12 ساعة`;
    const body = buildTaskDetails(task, taskId, heading);
    await sendTeamAlert({ phone: moderator.phone, bodyText: body });
  }

  // Safety net — works even if the WhatsApp window is closed and no template is set.
  await sendPushToUsers({
    userIds: [task.designerId, task.moderatorId].filter(Boolean),
    title: '⏳ مهمة قرب التسليم ولم تبدأ',
    body: `${task.clientName || 'مهمة'} — متبقٍ أقل من 12 ساعة`,
    event: 'task_overdue',
    link: `/dashboard/tasks/${taskId}`,
  });
}

// ====== Flow 2b: "start now" reminder (in-app + WhatsApp + FCM) ======

/**
 * Tell the assigned designer to START the task now (deadline window is running
 * out). Unlike the due-soon flow this writes an IN-APP notification (the bell)
 * as the primary signal, with WhatsApp + FCM as extras. The caller owns the
 * dedup flag (designerStartNowAlertAt).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function sendTaskStartNowAlert(taskId: string, task: any): Promise<void> {
  const db = getDb();
  const now = Timestamp.now();

  // (1) In-app notification — the "internal" signal the bell renders.
  if (task.designerId) {
    try {
      await db.collection('notifications').add({
        userId: task.designerId,
        title: '🚀 ابدأ المهمة الآن',
        message: `اقترب موعد تسليم مهمة ${task.clientName || ''} — يُفضّل البدء الآن`,
        body: `رقم المهمة: ${shortId(task, taskId)}`,
        link: `/dashboard/tasks/${taskId}`,
        type: 'task',
        taskId,
        isRead: false,
        createdAt: now,
      });
    } catch (e) {
      console.error('[task-start-now] failed to write designer notification:', e);
    }
  }

  // (2) WhatsApp (window-aware) with ack/reject buttons.
  const designer = await getTeamUser(task.designerId);
  if (designer?.phone) {
    const body = buildTaskDetails(task, taskId, '🚀 اقترب موعد التسليم — يُفضّل بدء المهمة الآن');
    await sendTeamAlert({ phone: designer.phone, bodyText: body, buttons: taskButtons(taskId) });
  }

  // (3) FCM push safety net.
  await sendPushToUsers({
    userIds: [task.designerId].filter(Boolean),
    title: '🚀 ابدأ المهمة الآن',
    body: `${task.clientName || 'مهمة'} — اقترب موعد التسليم`,
    event: 'task_start_now',
    link: `/dashboard/tasks/${taskId}`,
  });
}

// ====== Flow 3: designer button tap (requirement 4) ======

/**
 * Handle a designer tapping تم الاستلام / رفض المهمة (free-form button_reply id OR
 * template quick-reply payload). Returns true when the id is a task button (so the
 * webhook skips the client AI pipeline), false otherwise.
 */
export async function handleDesignerTaskButton(payloadOrId: string, senderWaId?: string): Promise<boolean> {
  const m = payloadOrId.match(/^task_(ack|reject)_(.+)$/);
  if (!m) return false;
  const action = m[1] as 'ack' | 'reject';
  const taskId = m[2];

  const db = getDb();
  const ref = db.collection('tasks').doc(taskId);
  const snap = await ref.get();
  if (!snap.exists) return true; // recognized button, nothing to act on
  const task = snap.data()!;

  // Buttons are only ever sent to the assigned designer — verify the sender.
  const designer = await getTeamUser(task.designerId);
  if (designer?.phone && senderWaId && !samePhoneNumber(designer.phone, senderWaId)) {
    console.warn(`[task-button] sender ${senderWaId} is not the assigned designer for ${taskId}; ignoring`);
    return true;
  }

  const now = Timestamp.now();

  if (action === 'ack') {
    await ref.update({ designerAckedAt: now, updatedAt: now });
    if (senderWaId) await sendTeamAlert({ phone: senderWaId, bodyText: '✅ تم تسجيل استلامك للمهمة. بالتوفيق!' });
    return true;
  }

  // reject → record + notify the moderator (WhatsApp + in-app + FCM)
  await ref.update({ designerRejectedAt: now, updatedAt: now });

  const moderator = await getTeamUser(task.moderatorId);
  if (moderator?.phone) {
    const body = buildTaskDetails(task, taskId, `🚫 المصمم ${designer?.name || ''} رفض المهمة`);
    await sendTeamAlert({ phone: moderator.phone, bodyText: body });
  }

  if (task.moderatorId) {
    try {
      await db.collection('notifications').add({
        userId: task.moderatorId,
        title: '🚫 المصمم رفض المهمة',
        message: `${designer?.name || 'المصمم'} رفض مهمة ${task.clientName || ''}`,
        body: `رقم المهمة: ${shortId(task, taskId)}`,
        link: `/dashboard/tasks/${taskId}`,
        type: 'task',
        taskId,
        isRead: false,
        createdAt: now,
      });
    } catch (e) {
      console.error('[task-button] failed to write moderator notification:', e);
    }
    await sendPushToUsers({
      userIds: [task.moderatorId],
      title: '🚫 المصمم رفض المهمة',
      body: `${designer?.name || 'المصمم'} رفض مهمة ${task.clientName || ''}`,
      event: 'task_status_changed',
      link: `/dashboard/tasks/${taskId}`,
      includeAdmins: true,
    });
  }

  if (senderWaId) await sendTeamAlert({ phone: senderWaId, bodyText: '📩 تم تسجيل رفضك وإبلاغ المشرف.' });
  return true;
}

// ====== Flow 4: designer submitted a task for review ======

/**
 * When a designer submits a task for review (status -> 'submitted'), alert the
 * task's owner moderator AND the moderator(s) scheduled for the current shift.
 * Recipients are deduped by uid then by normalized phone. WhatsApp via the
 * window-aware sender + an FCM push safety net. Never throws.
 */
export async function sendTaskSentToReviewAlert(taskId: string): Promise<void> {
  const snap = await getDb().collection('tasks').doc(taskId).get();
  if (!snap.exists) return;
  const task = snap.data()!;

  // On-shift moderators scheduled for the current Cairo shift (best-effort).
  let onShift: string[] = [];
  try {
    const config = await getShiftConfig();
    const { day, shift } = getCurrentShiftSlot(config);
    if (shift) onShift = await getOnShiftModerators(day, shift);
  } catch (e) {
    console.error('[task-review] shift lookup failed:', e);
  }

  // Recipients = task owner moderator + on-shift moderators, deduped by uid.
  const uids = [...new Set([task.moderatorId, ...onShift].filter(Boolean))] as string[];
  if (uids.length === 0) return;

  const body = buildTaskDetails(task, taskId, '📩 المصمم أرسل مهمة للمراجعة');

  // WhatsApp to each unique phone (deduped — owner moderator may also be on-shift).
  const seenPhones = new Set<string>();
  for (const uid of uids) {
    const u = await getTeamUser(uid);
    const phone = u?.phone;
    const norm = safeNormalizePhone(phone);
    if (norm && !seenPhones.has(norm)) {
      seenPhones.add(norm);
      await sendTeamAlert({ phone, bodyText: body });
    }
  }

  // FCM safety net (covers closed window / no phone).
  await sendPushToUsers({
    userIds: uids,
    title: '📩 مهمة في انتظار المراجعة',
    body: `${task.clientName || 'مهمة'} — المصمم سلّم الشغل`,
    event: 'task_status_changed',
    link: `/dashboard/tasks/${taskId}`,
  });
}

// ====== Flow 5: comment added on a task ======

export interface CommentAlertAttachment {
  url: string;
  name?: string;
  type?: string; // 'image' | 'file'
}

const COMMENT_ALERT_THROTTLE_MS = 120_000; // digest window: 2 minutes
const MAX_FORWARDED_MEDIA = 3;

/**
 * Alert a team member (the assigned designer, or the moderator when the designer
 * is the one commenting) on WhatsApp that a comment was added to their task.
 *
 * - Body: direct tappable task link + commenter + comment text + time remaining
 *   + client name + task number, as one tidy card.
 * - Digest throttle: alerts to the same recipient within 2 minutes are queued
 *   (bell notifications still fire per comment) and ride along with the NEXT
 *   alert as «+N تعليقات» lines — one WhatsApp message instead of three.
 * - Image attachments are forwarded as REAL WhatsApp images (and docs as
 *   documents) when the 24h window is open, so the designer sees the client's
 *   screenshot right in the chat.
 * - FCM safety net for closed windows / missing phone. Never throws.
 */
export async function sendTaskCommentAlert(
  taskId: string,
  opts: {
    commentText?: string;
    commenterName?: string;
    source?: 'client' | 'internal';
    attachmentCount?: number;
    /** Who gets the alert. Default: the assigned designer. */
    recipient?: 'designer' | 'moderator';
    /** Comment attachments — images get forwarded into the WhatsApp chat. */
    attachments?: CommentAlertAttachment[];
  },
): Promise<TeamAlertResult> {
  const db = getDb();
  const snap = await db.collection('tasks').doc(taskId).get();
  if (!snap.exists) return { ok: false, path: 'skipped' };
  const task = snap.data()!;

  const recipientId: string | undefined =
    opts.recipient === 'moderator' ? task.moderatorId : task.designerId;
  if (!recipientId) return { ok: false, path: 'skipped' };

  const fromClient = opts.source === 'client';
  const author = fromClient ? 'العميل' : (opts.commenterName || 'المشرف');
  const fullText = (opts.commentText || '').trim();
  const text = fullText.length > 400 ? `${fullText.slice(0, 400)}…` : fullText;

  // ---- Digest throttle (per task + recipient) ----
  const stateRef = db.collection('taskCommentAlertState').doc(`${taskId}_${recipientId}`);
  const now = Date.now();
  let pendingLines: string[] = [];
  try {
    const stateSnap = await stateRef.get();
    const lastSentAt = (stateSnap.data()?.lastSentAt as number) || 0;
    const pending = stateSnap.data()?.pending;
    pendingLines = Array.isArray(pending) ? pending.filter((p) => typeof p === 'string') : [];
    if (now - lastSentAt < COMMENT_ALERT_THROTTLE_MS) {
      // Too soon — queue this one to ride along with the next alert. The in-app
      // bell (written by the caller) already covers immediacy.
      await stateRef.set(
        { pending: FieldValue.arrayUnion(`${author}: «${text.slice(0, 150)}»`), updatedAt: now },
        { merge: true },
      );
      return { ok: true, path: 'queued' };
    }
  } catch {
    pendingLines = [];
  }

  const totalNew = pendingLines.length + 1;
  const heading = fromClient
    ? '💬 تعليق جديد من العميل على مهمتك'
    : totalNew > 1
      ? `💬 ${totalNew} تعليقات جديدة على مهمتك`
      : '💬 تعليق جديد على مهمتك';
  const link = `${APP_URL}/dashboard/tasks/${taskId}`;
  const attachLine =
    opts.attachmentCount && opts.attachmentCount > 0 ? `📎 مرفقات: ${opts.attachmentCount} ملف` : '';

  const commentBlock =
    totalNew > 1
      ? [...pendingLines.map((l) => `• ${l}`), text ? `• ${author}: «${text}»` : ''].filter(Boolean).join('\n')
      : text
        ? `✍️ بواسطة: ${author}\n💬 التعليق:\n«${text}»`
        : `✍️ بواسطة: ${author}`;

  const body = [
    heading,
    '',
    `👤 العميل: ${task.clientName || '—'}`,
    `🆔 رقم المهمة: ${shortId(task, taskId)}`,
    commentBlock,
    attachLine,
    `⏳ المتبقي على التسليم: ${fmtRemaining(effectiveDue(task))}`,
    '',
    `🔗 افتح المهمة مباشرة:\n${link}`,
  ]
    .filter(Boolean)
    .join('\n');

  // WhatsApp (window-aware). No buttons → the URL renders as a tappable link.
  const recipient = await getTeamUser(recipientId);
  const result = await sendTeamAlert({ phone: recipient?.phone, bodyText: body });

  // Mark sent + clear the queue (even if WhatsApp was skipped, FCM below fires —
  // resetting prevents an ever-growing pending list).
  try {
    await stateRef.set({ lastSentAt: now, pending: [], updatedAt: now });
  } catch {
    /* non-fatal */
  }

  // Forward attachments as real media — only on the free-form path (open window).
  if (result.path === 'text' && opts.attachments?.length && recipient?.phone) {
    const phoneE164 = safeNormalizePhone(recipient.phone);
    if (phoneE164) {
      const to = stripPlus(phoneE164);
      const media = opts.attachments.slice(0, MAX_FORWARDED_MEDIA);
      for (const att of media) {
        try {
          if (att.type === 'image' || /\.(png|jpe?g|webp)(\?|$)/i.test(att.url)) {
            await sendImageMessage(to, att.url, `📎 مرفق تعليق — ${task.clientName || ''}`.trim());
          } else {
            await sendDocumentMessage(to, att.url, att.name || 'مرفق', `📎 مرفق تعليق — ${task.clientName || ''}`.trim());
          }
        } catch (e) {
          console.error('[comment-alert] media forward failed:', e instanceof Error ? e.message : e);
        }
      }
    }
  }

  // FCM safety net — works even when the 24h window is closed / no phone on file.
  await sendPushToUsers({
    userIds: [recipientId],
    title: fromClient ? '💬 تعليق جديد من العميل' : heading,
    body: `${task.clientName || 'مهمة'}${text ? ` — ${text.slice(0, 80)}` : ''}`,
    event: 'task_status_changed',
    link: `/dashboard/tasks/${taskId}`,
  });

  return result;
}

// ====== Flow 6: "client is rushing" nudge (moderator → designer) ======

const RUSH_COOLDOWN_MS = 5 * 60_000;

/**
 * One-tap "العميل بيستعجل" nudge from the moderator to the assigned designer:
 * WhatsApp card (with task link + time remaining) + in-app bell + FCM. A 5-minute
 * per-task cooldown stops accidental double-taps from spamming the designer.
 */
export async function sendTaskRushAlert(
  taskId: string,
  byName?: string,
): Promise<TeamAlertResult & { cooldown?: boolean }> {
  const db = getDb();
  const ref = db.collection('tasks').doc(taskId);
  const snap = await ref.get();
  if (!snap.exists) return { ok: false, path: 'skipped' };
  const task = snap.data()!;
  if (!task.designerId) return { ok: false, path: 'skipped' };

  const last = (task.lastRushAlertAt as Timestamp | undefined)?.toMillis?.() ?? 0;
  if (Date.now() - last < RUSH_COOLDOWN_MS) {
    return { ok: false, path: 'skipped', cooldown: true };
  }

  const now = Timestamp.now();
  const link = `${APP_URL}/dashboard/tasks/${taskId}`;
  const body = [
    '🔥 العميل بيستعجل على المهمة دي',
    '',
    `👤 العميل: ${task.clientName || '—'}`,
    `🆔 رقم المهمة: ${shortId(task, taskId)}`,
    byName ? `📣 تنبيه من: ${byName}` : '',
    `⏳ المتبقي على التسليم: ${fmtRemaining(effectiveDue(task))}`,
    '',
    'يُرجى إعطاؤها أولوية الآن 🙏',
    `🔗 افتح المهمة مباشرة:\n${link}`,
  ]
    .filter(Boolean)
    .join('\n');

  const designer = await getTeamUser(task.designerId);
  const result = await sendTeamAlert({ phone: designer?.phone, bodyText: body });

  // In-app bell.
  try {
    await db.collection('notifications').add({
      userId: task.designerId,
      title: '🔥 العميل بيستعجل',
      message: `العميل بيستعجل على مهمة ${task.clientName || ''} — أولوية الآن`,
      body: `رقم المهمة: ${shortId(task, taskId)}`,
      link: `/dashboard/tasks/${taskId}`,
      type: 'task',
      taskId,
      isRead: false,
      createdAt: now,
    });
  } catch (e) {
    console.error('[task-rush] failed to write designer notification:', e);
  }

  // FCM push.
  await sendPushToUsers({
    userIds: [task.designerId],
    title: '🔥 العميل بيستعجل',
    body: `${task.clientName || 'مهمة'} — مطلوب أولوية الآن`,
    event: 'task_status_changed',
    link: `/dashboard/tasks/${taskId}`,
  });

  await ref.update({ lastRushAlertAt: now });
  return result;
}
