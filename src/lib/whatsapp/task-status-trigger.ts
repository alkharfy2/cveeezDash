import { getDb, normalizePhone, stripPlus, Timestamp } from './db';
import { getTaskTemplateMap, type TaskTemplateMap } from './settings';

type TaskStatus = 'new' | 'in_progress' | 'submitted' | 'to_review' | 'done' | 'cancelled' | 'revision' | 'rejected';

interface TaskSnapshot {
  id: string;
  taskId?: string;
  clientName?: string;
  clientPhone?: string;
  clientWhatsapp?: string;
}

/**
 * Generates phone number variants for matching WhatsApp conversations
 * (handles +20, 20, 0 prefixes — same logic used in task page).
 */
function phoneVariants(rawPhone: string): string[] {
  const phone = rawPhone.replace(/[^0-9]/g, '');
  if (!phone) return [];
  const set = new Set<string>([phone, `+${phone}`]);
  if (phone.startsWith('0')) set.add(phone.substring(1));
  const stripped = phone.startsWith('0') ? phone.substring(1) : phone;
  if (!stripped.startsWith('20')) {
    set.add(`20${stripped}`);
    set.add(`+20${stripped}`);
  }
  if (phone.length > 10) {
    const local = phone.substring(phone.length - 10);
    set.add(local);
    set.add(`0${local}`);
  }
  return Array.from(set).slice(0, 10);
}

async function findConversationIdByPhone(rawPhone: string): Promise<string | null> {
  const db = getDb();
  const variants = phoneVariants(rawPhone);
  if (!variants.length) return null;

  const snap = await db.collection('whatsapp_conversations')
    .where('clientPhone', 'in', variants)
    .limit(1)
    .get();
  if (!snap.empty) return snap.docs[0].id;

  const fallback = stripPlus(normalizePhone(rawPhone));
  const direct = await db.collection('whatsapp_conversations').doc(fallback).get();
  return direct.exists ? direct.id : null;
}

/**
 * Schedule a utility template send 5 min after a task transitions to a status
 * mapped in TaskTemplateMap. Idempotent per (taskId, newStatus): re-calling
 * with the same pair cancels the previous pending schedule and replaces it.
 */
export async function scheduleTaskStatusTemplate(
  task: TaskSnapshot,
  newStatus: TaskStatus,
): Promise<{ scheduled: boolean; reason?: string }> {
  const map: TaskTemplateMap = await getTaskTemplateMap();
  if (!map.enabled) return { scheduled: false, reason: 'feature_disabled' };

  const templateName = map.templates[newStatus as keyof TaskTemplateMap['templates']];
  if (!templateName) return { scheduled: false, reason: 'no_template_for_status' };

  const phone = (task.clientPhone || task.clientWhatsapp || '').toString();
  if (!phone) return { scheduled: false, reason: 'no_phone' };

  const conversationId = await findConversationIdByPhone(phone);
  if (!conversationId) return { scheduled: false, reason: 'no_conversation' };

  const db = getDb();

  // Idempotency: cancel any pending schedule for the same task+status.
  // Lets the moderator change status back-and-forth without duplicate sends.
  const existing = await db.collection('scheduled_messages')
    .where('status', '==', 'pending')
    .where('taskId', '==', task.id)
    .where('triggerStatus', '==', newStatus)
    .get();
  for (const d of existing.docs) {
    await d.ref.update({ status: 'cancelled', cancelledReason: 'replaced' });
  }

  const delayMs = Math.max(5, map.delayMinutes) * 60 * 1000;
  const scheduledAt = Timestamp.fromMillis(Date.now() + delayMs);

  const components = [
    {
      type: 'body',
      parameters: [
        { type: 'text', text: task.clientName || 'عميلنا العزيز' },
        { type: 'text', text: task.taskId ? `#${String(task.taskId).slice(-8)}` : '' },
      ],
    },
  ];

  await db.collection('scheduled_messages').add({
    conversationId,
    to: stripPlus(normalizePhone(phone)),
    type: 'template',
    content: {
      templateName,
      languageCode: map.language,
      components,
    },
    scheduledAt,
    status: 'pending',
    createdBy: 'task-status-trigger',
    createdAt: Timestamp.now(),
    taskId: task.id,
    triggerStatus: newStatus,
  });

  return { scheduled: true };
}

/**
 * Cancel any pending scheduled template for a task — used if task is deleted
 * or the moderator transitions out of the trigger status before delay elapses.
 */
export async function cancelPendingTaskTemplates(taskId: string): Promise<number> {
  const db = getDb();
  const snap = await db.collection('scheduled_messages')
    .where('status', '==', 'pending')
    .where('taskId', '==', taskId)
    .get();
  let n = 0;
  for (const d of snap.docs) {
    await d.ref.update({ status: 'cancelled', cancelledReason: 'task_status_changed' });
    n++;
  }
  return n;
}
