// PromptMaster (sales line) — AI settings + AI suggestions only.
//
// Message/conversation saving used to live here as a separate copy of the Cveeez logic. It
// drifted: it never stored who sent a reply, never distributed, and had none of the
// ownership/coverage rules. Both official numbers now share src/lib/whatsapp/messages.ts
// (see src/lib/whatsapp/official-line.ts); only the PromptMaster-specific AI remains here.

import { Timestamp } from 'firebase-admin/firestore';
import { getDb } from './whatsapp/db';

// ====== Get Sales AI Settings ======

export interface SalesAISettings {
  aiEnabled: boolean;
  autoSendEnabled: boolean;
  customInstructions?: string;
}

export async function getSalesAISettings(): Promise<SalesAISettings> {
  const db = getDb();
  const snap = await db.collection('whatsapp_settings').doc('ai_sales').get();
  if (!snap.exists) {
    return { aiEnabled: true, autoSendEnabled: false };
  }
  const data = snap.data()!;
  return {
    aiEnabled: data.aiEnabled ?? true,
    autoSendEnabled: data.autoSendEnabled ?? false,
    customInstructions: data.customInstructions ?? undefined,
  };
}

// ====== Save AI Suggestion ======

export async function saveSalesAiSuggestion(data: {
  conversationId: string;
  messageId: string;
  suggestedReply: string;
  intent: string;
  confidence: number;
  suggestedAction?: string;
}): Promise<void> {
  const db = getDb();
  // suggestedAction is optional and the sales webhook forwards it unconditionally, so an AI reply
  // that doesn't set one would put `suggestedAction: undefined` in the document — a value Firestore
  // refuses, which would throw away the whole suggestion instead of saving it without the field.
  const { suggestedAction, ...rest } = data;
  await db.collection('sales_ai_suggestions').add({
    ...rest,
    ...(suggestedAction ? { suggestedAction } : {}),
    channel: 'sales',
    createdAt: Timestamp.now(),
    status: 'pending',
  });
}

// ====== Get Latest AI Suggestion ======

export async function getSalesAiSuggestion(conversationId: string): Promise<Record<string, unknown> | null> {
  const db = getDb();
  const snap = await db.collection('sales_ai_suggestions')
    .where('conversationId', '==', conversationId)
    .where('status', '==', 'pending')
    .orderBy('createdAt', 'desc')
    .limit(1)
    .get();

  if (snap.empty) return null;
  return { id: snap.docs[0].id, ...snap.docs[0].data() };
}
