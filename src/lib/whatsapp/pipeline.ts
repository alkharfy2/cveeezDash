import { getDb, normalizePhone, Timestamp } from './db';
import { findClientByPhone } from './conversations';
import { saveOutboundMessage } from './messages';
import type { WhatsAppMessageType } from '../types';
import { SAFETY_BUFFER_MS } from '../smart-follow-up-engine';

// ====== Client & Lead Creation ======

export async function createClientFromWhatsApp(data: {
  name: string;
  phone: string;
  email?: string;
  country?: string;
}): Promise<string> {
  const db = getDb();
  const now = Timestamp.now();

  const existingId = await findClientByPhone(data.phone);
  if (existingId) return existingId;

  const cleanedData: Record<string, unknown> = {
    name: data.name,
    phone: normalizePhone(data.phone),
    totalTasks: 0,
    completedTasks: 0,
    totalSpent: 0,
    source: 'whatsapp',
    createdAt: now,
    updatedAt: now,
  };

  if (data.email) cleanedData.email = data.email;
  if (data.country) cleanedData.country = data.country;

  // Stamp the ad campaign from this phone's CTWA conversation, so the new
  // client carries its attribution from creation (flows to Airtable too).
  try {
    const convId = normalizePhone(data.phone);
    const convSnap = await db.collection('whatsapp_conversations').doc(convId).get();
    const campaign = convSnap.data()?.campaign;
    if (campaign?.campaignId) cleanedData.campaign = campaign;
  } catch { /* non-fatal — attribution is best-effort */ }

  const docRef = await db.collection('clients').add(cleanedData);
  return docRef.id;
}

export async function createLeadFromWhatsApp(data: {
  clientName: string;
  clientPhone: string;
  clientEmail?: string;
  assignedModerator: string;
  assignedModeratorName?: string;
  conversationId: string;
  notes?: string;
}): Promise<string> {
  const db = getDb();
  const now = Timestamp.now();

  const existingSnap = await db.collection('leads')
    .where('whatsappConversationId', '==', data.conversationId)
    .limit(1)
    .get();

  if (!existingSnap.empty) return existingSnap.docs[0].id;

  const leadData: Record<string, unknown> = {
    clientName: data.clientName,
    clientPhone: normalizePhone(data.clientPhone),
    stage: 'new',
    source: 'whatsapp',
    assignedModerator: data.assignedModerator,
    followUpCount: 0,
    whatsappConversationId: data.conversationId,
    createdAt: now,
    updatedAt: now,
    createdBy: 'system-auto',
  };

  if (data.clientEmail) leadData.clientEmail = data.clientEmail;
  if (data.assignedModeratorName) leadData.assignedModeratorName = data.assignedModeratorName;
  if (data.notes) leadData.notes = data.notes;

  const docRef = await db.collection('leads').add(leadData);

  await db.collection('whatsapp_conversations').doc(data.conversationId).update({
    leadId: docRef.id,
    updatedAt: now,
  });

  return docRef.id;
}

export async function linkConversationToLead(conversationId: string, leadId: string): Promise<void> {
  const db = getDb();
  await db.collection('whatsapp_conversations').doc(conversationId).update({
    leadId,
    updatedAt: Timestamp.now(),
  });
}

export async function getLeadByConversation(conversationId: string): Promise<Record<string, unknown> | null> {
  const db = getDb();
  const snap = await db.collection('leads')
    .where('whatsappConversationId', '==', conversationId)
    .limit(1)
    .get();
  if (snap.empty) return null;
  return { id: snap.docs[0].id, ...snap.docs[0].data() };
}

export async function updateLeadStage(
  leadId: string,
  newStage: string,
  extra?: { lostReason?: string }
): Promise<void> {
  const db = getDb();
  const now = Timestamp.now();
  const updates: Record<string, unknown> = { stage: newStage, updatedAt: now };
  if (newStage === 'lost' && extra?.lostReason) {
    updates.lostReason = extra.lostReason;
  }
  if (newStage === 'in_conversation' || newStage === 'thinking') {
    updates.lastContactDate = now;
  }
  await db.collection('leads').doc(leadId).update(updates);
}

export async function moveLeadToInConversation(conversationId: string): Promise<void> {
  const db = getDb();
  const snap = await db.collection('leads')
    .where('whatsappConversationId', '==', conversationId)
    .where('stage', '==', 'new')
    .limit(1)
    .get();
  if (snap.empty) return;
  await snap.docs[0].ref.update({
    stage: 'in_conversation',
    lastContactDate: Timestamp.now(),
    updatedAt: Timestamp.now(),
  });
}

// ====== Auto Follow-Up Processing ======

export async function processAutoFollowUps(): Promise<{ sent: number; errors: number }> {
  const db = getDb();

  let sent = 0;
  let errors = 0;

  // NOTE: the OLD static auto-follow-up senders (admin-configured messages to "thinking"
  // leads and to inbound-last conversations) were REMOVED — they duplicated the AI smart
  // follow-up engine (src/lib/smart-follow-up-engine.ts), which now owns all follow-ups.
  // This function now only keeps the conversation window healthy and drains scheduled sends.

  // Part 4: Process scheduled messages (task-status templates etc.)
  try {
    const nowScheduled = Timestamp.now();
    const scheduledSnap = await db.collection('scheduled_messages')
      .where('status', '==', 'pending')
      .where('scheduledAt', '<=', nowScheduled)
      .limit(30)
      .get();

    for (const doc of scheduledSnap.docs) {
      const msg = doc.data();
      try {
        const phone = msg.to;
        if (msg.type === 'text' && msg.content?.text) {
          // WINDOW GUARD: free-form text messages can only be delivered inside Meta's 24h
          // customer-service window. Mirrors process-scheduled.ts, with the SAFETY_BUFFER_MS
          // margin so a send near the edge doesn't land past the cutoff. Template messages
          // are allowed outside the window, so the guard applies to text only.
          if (msg.conversationId) {
            const convSnap = await db.collection('whatsapp_conversations').doc(msg.conversationId).get();
            const conv = convSnap.data();
            const windowExpires = conv?.serviceWindowExpiresAt?.toMillis?.() || 0;
            if (!windowExpires || windowExpires <= Date.now() + SAFETY_BUFFER_MS) {
              await doc.ref.update({ status: 'failed', errorMessage: 'window_closed' });
              errors++;
              continue;
            }
          }
          const { sendTextMessage } = await import('@/lib/whatsapp-api');
          const waMessageId = await sendTextMessage(phone, msg.content.text);
          await saveOutboundMessage({
            to: phone,
            type: 'text' as WhatsAppMessageType,
            content: { text: msg.content.text },
            waMessageId,
            sentBy: msg.createdBy || 'scheduled',
            automated: true, // queued earlier by a human — not someone replying now
          });
        } else if (msg.type === 'template' && msg.content?.templateName) {
          const { sendTemplateMessage } = await import('@/lib/whatsapp-api');
          const waMessageId = await sendTemplateMessage(
            phone,
            msg.content.templateName,
            msg.content.languageCode || 'en_US',
            msg.content.components
          );
          await saveOutboundMessage({
            to: phone,
            type: 'template' as WhatsAppMessageType,
            content: { templateName: msg.content.templateName },
            waMessageId,
            sentBy: msg.createdBy || 'scheduled',
            automated: true, // queued earlier by a human — not someone replying now
          });
        }

        await doc.ref.update({ status: 'sent', sentAt: Timestamp.now() });
        sent++;
      } catch (err) {
        console.error(`Scheduled message error for ${doc.id}:`, err);
        await doc.ref.update({
          status: 'failed',
          errorMessage: err instanceof Error ? err.message : 'Unknown error',
        });
        errors++;
      }
    }
  } catch (schedErr) {
    console.error('Scheduled messages scan error:', schedErr);
  }

  return { sent, errors };
}
