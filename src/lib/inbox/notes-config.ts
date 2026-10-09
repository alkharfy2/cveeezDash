// Preserve InternalNotes legacy storage routing for every handler.
export const NOTES_CONVERSATION_COLLECTIONS: Record<string, string> = {
  cveeez: 'whatsapp_conversations',
  promptmaster: 'sales_whatsapp_conversations',
};
export const notesCollection = (channel: string) => NOTES_CONVERSATION_COLLECTIONS[channel] || 'whatsapp_conversations';
