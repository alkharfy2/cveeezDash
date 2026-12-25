import { z } from 'zod';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { SANAD_CHAT_CONFIG_DOC } from './store';

/** How many of the new customers get the guided chat (#171). A chat that has started keeps its style, so a change is only for the next ones. */
const schema = z.object({ share: z.number().min(0).max(1) });
export interface ChatConfig { share: number; updatedBy: string | null; updatedAtMs: number | null }

export async function readChatConfig(db: Firestore, tx?: Transaction): Promise<ChatConfig> {
  const ref = db.doc(SANAD_CHAT_CONFIG_DOC), data = (await (tx ? tx.get(ref) : ref.get())).data(), parsed = schema.safeParse(data);
  return { share: parsed.success ? parsed.data.share : 0, updatedBy: data?.updatedBy ?? null, updatedAtMs: data?.updatedAtMs ?? null };
}
/** The only writer: the setting and who changed it, together. */
export async function saveChatConfig(db: Firestore, input: unknown, opts: { by: string; nowMs: number }): Promise<{ ok: true; config: ChatConfig } | { ok: false }> {
  const parsed = schema.strict().safeParse(input);
  if (!parsed.success || !opts.by.trim()) return { ok: false };
  const audit = db.collection('sanad_config_audit').doc();
  return db.runTransaction(async tx => {
    const before = await readChatConfig(db, tx), after: ChatConfig = { share: parsed.data.share, updatedBy: opts.by, updatedAtMs: opts.nowMs };
    tx.set(db.doc(SANAD_CHAT_CONFIG_DOC), after);
    tx.create(audit, { doc: 'chat', by: opts.by, atMs: opts.nowMs, before, after });
    return { ok: true as const, config: after };
  });
}
