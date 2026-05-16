import { getDb, normalizePhone, Timestamp } from './db';
import { findClientByPhone } from './conversations';
import { saveOutboundMessage } from './messages';
import { getFollowUpSettings, getWindowReopenSettings } from './settings';
import type { WhatsAppMessageType } from '../types';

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
  const settings = await getFollowUpSettings();

  if (!settings.enabled || !settings.followUps.length) {
    return { sent: 0, errors: 0 };
  }

  let sent = 0;
  let errors = 0;
  const now = Date.now();

  // Part 1: Follow up on leads in "thinking" stage
  try {
    const leadSnap = await db.collection('leads').where('stage', '==', 'thinking').get();
    const processedConversationIds = new Set<string>();

    for (const doc of leadSnap.docs) {
      const lead = doc.data();
      const conversationId = lead.whatsappConversationId;
      if (!conversationId) continue;

      processedConversationIds.add(conversationId);

      const stageEnteredAt = lead.lastContactDate?.toMillis?.() || lead.updatedAt?.toMillis?.() || 0;
      if (!stageEnteredAt) continue;

      const hoursSinceEntry = (now - stageEnteredAt) / (1000 * 60 * 60);
      const followUpsSent = lead.autoFollowUpsSent || 0;
      if (followUpsSent >= settings.followUps.length) continue;

      const nextFollowUp = settings.followUps[followUpsSent];
      if (hoursSinceEntry < nextFollowUp.delayHours) continue;

      const lastSentAt = lead.lastAutoFollowUpAt?.toMillis?.() || 0;
      if (lastSentAt && (now - lastSentAt) < 3600000) continue;

      try {
        const { sendTextMessage } = await import('@/lib/whatsapp-api');
        const phone = lead.clientPhone?.replace(/[^0-9]/g, '') || conversationId;
        const waMessageId = await sendTextMessage(phone, nextFollowUp.message);

        await saveOutboundMessage({
          to: phone,
          type: 'text' as WhatsAppMessageType,
          content: { text: nextFollowUp.message },
          waMessageId,
          sentBy: 'auto-follow-up',
        });

        await doc.ref.update({
          autoFollowUpsSent: followUpsSent + 1,
          lastAutoFollowUpAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        });

        sent++;
      } catch (err) {
        console.error(`Follow-up error for lead ${doc.id}:`, err);
        errors++;
      }
    }
  } catch (leadErr) {
    console.error('Lead follow-up scan error:', leadErr);
  }

  // Part 2: Follow up on conversations where client is waiting
  try {
    const convSnap = await db.collection('whatsapp_conversations')
      .where('status', '==', 'active')
      .where('lastMessageDirection', '==', 'inbound')
      .get();

    for (const doc of convSnap.docs) {
      const conv = doc.data();
      const conversationId = doc.id;
      if (conv.leadId) continue;

      const lastMsgAt = conv.lastMessageAt?.toMillis?.() || 0;
      if (!lastMsgAt) continue;

      const hoursSinceLastMsg = (now - lastMsgAt) / (1000 * 60 * 60);
      const followUpsSent = conv.autoFollowUpsSent || 0;
      if (followUpsSent >= settings.followUps.length) continue;

      const nextFollowUp = settings.followUps[followUpsSent];
      if (hoursSinceLastMsg < nextFollowUp.delayHours) continue;

      const lastSentAt = conv.lastAutoFollowUpAt?.toMillis?.() || 0;
      if (lastSentAt && (now - lastSentAt) < 3600000) continue;

      try {
        const { sendTextMessage } = await import('@/lib/whatsapp-api');
        const phone = conv.clientPhone?.replace(/[^0-9]/g, '') || conversationId;
        const waMessageId = await sendTextMessage(phone, nextFollowUp.message);

        await saveOutboundMessage({
          to: phone,
          type: 'text' as WhatsAppMessageType,
          content: { text: nextFollowUp.message },
          waMessageId,
          sentBy: 'auto-follow-up',
        });

        await doc.ref.update({
          autoFollowUpsSent: followUpsSent + 1,
          lastAutoFollowUpAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        });

        sent++;
      } catch (err) {
        console.error(`Follow-up error for conversation ${conversationId}:`, err);
        errors++;
      }
    }
  } catch (convErr) {
    console.error('Conversation follow-up scan error:', convErr);
  }

  // Part 3: Proactive window reopen — fires before the 24h service window
  // (or 72h FEP window for CTWA leads) closes, so we keep the channel open
  // for free-form follow-up. Skips conversations already handled by the
  // task-status trigger (those already have a recent outbound template).
  try {
    const windowSettings = await getWindowReopenSettings();
    if (windowSettings.autoTemplateOnWindowClose && windowSettings.windowCloseTemplateName) {
      const now2 = Date.now();
      const proactiveMs = windowSettings.proactiveBeforeCloseHours * 60 * 60 * 1000;
      const horizon = Timestamp.fromMillis(now2 + proactiveMs);
      const nowTs = Timestamp.fromMillis(now2);

      // Conversations whose service window expires within the next N hours.
      // We trigger here (proactive) — keeps a free template send while the
      // window is still open instead of waiting for it to close.
      const windowClosingSnap = await db.collection('whatsapp_conversations')
        .where('status', '==', 'active')
        .where('serviceWindowExpiresAt', '>=', nowTs)
        .where('serviceWindowExpiresAt', '<=', horizon)
        .limit(50)
        .get();

      for (const doc of windowClosingSnap.docs) {
        const conv = doc.data();
        const conversationId = doc.id;

        if (conv.lastMessageDirection !== 'inbound') continue;
        if (conv.status === 'resolved') continue;
        const tags = conv.tags || [];
        if (tags.includes('purchased') || tags.includes('lost') || tags.includes('bad_client')) continue;

        const attempts = conv.windowReopenAttempts || 0;
        if (attempts >= windowSettings.windowCloseMaxRetries) continue;

        // Skip if a task-status template was already sent in the last 30 min
        // (avoid double-templating the same conversation).
        const recentOutboundSnap = await db.collection('whatsapp_messages')
          .where('conversationId', '==', conversationId)
          .where('direction', '==', 'outbound')
          .where('type', '==', 'template')
          .where('timestamp', '>=', Timestamp.fromMillis(now2 - 30 * 60 * 1000))
          .limit(1)
          .get();
        if (!recentOutboundSnap.empty) continue;

        try {
          const { sendTemplateMessage } = await import('@/lib/whatsapp-api');
          const phone = conv.clientPhone?.replace(/[^0-9]/g, '') || conversationId;
          const waMessageId = await sendTemplateMessage(
            phone,
            windowSettings.windowCloseTemplateName,
            windowSettings.windowCloseTemplateLanguage
          );

          await saveOutboundMessage({
            to: phone,
            type: 'template' as WhatsAppMessageType,
            content: { templateName: windowSettings.windowCloseTemplateName },
            waMessageId,
            sentBy: 'auto-window-reopen',
          });

          await doc.ref.update({ windowReopenAttempts: attempts + 1, updatedAt: Timestamp.now() });
          sent++;
        } catch (err) {
          console.error(`Window reopen error for ${conversationId}:`, err);
          errors++;
        }
      }
    }
  } catch (windowErr) {
    console.error('Window reopen scan error:', windowErr);
  }

  // Part 4: Process scheduled messages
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
          const { sendTextMessage } = await import('@/lib/whatsapp-api');
          const waMessageId = await sendTextMessage(phone, msg.content.text);
          await saveOutboundMessage({
            to: phone,
            type: 'text' as WhatsAppMessageType,
            content: { text: msg.content.text },
            waMessageId,
            sentBy: msg.createdBy || 'scheduled',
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
