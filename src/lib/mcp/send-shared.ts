import { assertRecipientNotSuppressed } from '@/lib/gateway/suppression';
import { assertMcpDocumentId } from './registry';
/**
 * Shared send-path guards for the customer-facing MCP tools.
 *
 * These were originally module-private inside reply-tools.ts. They are extracted here
 * (byte-identical) so the text reply tool (reply-tools.ts) and the file/media send tools
 * (media-tools.ts) share ONE copy — most importantly ONE `recentSends` window, so the
 * 15/min runaway-loop backstop covers text sends and media sends TOGETHER (a tight loop
 * that alternates a text and a file must still be stopped).
 *
 * Nothing here is customer-visible on its own; every guard is called by a tool that then
 * performs the real, irreversible send through the same lib functions the dashboard uses.
 */

import { getAdminDb } from '@/lib/firebase-admin';
import { McpToolError } from './errors';
import { assertConversationWritable } from './sanad-policy';

/** Sender id/name stamped on messages this tool sends (kept out of the AI/system
 *  sender list so saveOutboundMessage treats it as a human reply). */
export const MCP_SENDER = 'mcp-claude';
export const MCP_SENDER_NAME = 'MCP (Claude)';

/**
 * Runaway-loop backstop. Per-send human confirmation is the real guard; this only
 * stops an accidental tight loop from firing dozens of sends before anyone reacts.
 * Module-scoped, best-effort (resets on cold start) — intentionally simple.
 */
export const SEND_WINDOW_MS = 60_000;
export const SEND_MAX_PER_WINDOW = 15;
export const recentSends: number[] = [];
export function rateGuard(): void {
  const now = Date.now();
  while (recentSends.length && now - recentSends[0] > SEND_WINDOW_MS) recentSends.shift();
  if (recentSends.length >= SEND_MAX_PER_WINDOW) {
    throw new McpToolError(
      `Send rate limit hit (${SEND_MAX_PER_WINDOW} messages/minute). This is a safety backstop against runaway loops — wait a minute, or send from the dashboard if you genuinely need to message this many people.`,
    );
  }
  recentSends.push(now);
}

/** Digits-only phone (Meta send helpers expect 10-15 digits, no '+'). */
export function digitsOnly(v: unknown): string {
  return String(v ?? '').replace(/\D/g, '');
}

export interface ConvGuardResult {
  data: Record<string, unknown>;
}

/** Loads a conversation doc, refusing if missing, opted-out or Sanad-protected. */
export async function loadConversation(collection: string, conversationId: string): Promise<ConvGuardResult> {
  const id = assertMcpDocumentId(conversationId).trim();
  if (!id) throw new McpToolError('conversationId is required.');
  const snap = await getAdminDb().collection(collection).doc(id).get();
  if (!snap.exists) {
    throw new McpToolError(
      `No conversation "${id}" in "${collection}". Use list_conversations / get_conversation to find the exact id for this channel.`,
    );
  }
  const data = (snap.data() ?? {}) as Record<string, unknown>;
  assertConversationWritable(collection, data);
  await assertRecipientNotSuppressed({ collection, conversationId: id });
  return { data };
}

/** Phone-only compatibility boundary for integrations without a conversation. */
export async function assertNotOptedOutByPhone(phone: string): Promise<void> {
  await assertRecipientNotSuppressed({ to: phone });
}

/**
 * Persists the outbound mirror after a message has ALREADY been delivered. A save
 * failure must NEVER surface as a tool error, or the model retries and the customer
 * is messaged twice (the send is not idempotent). Mirrors /api/waha/send: report the
 * send as successful and attach a do-not-resend warning. Returns true if logged.
 */
export async function saveAfterSend(save: () => Promise<void>, label: string): Promise<boolean> {
  try {
    await save();
    return true;
  } catch (e) {
    console.error(`[mcp send_reply] ${label} outbound save failed (message ALREADY sent)`, e);
    return false;
  }
}

export const SAVE_FAILED_WARNING =
  'The message WAS delivered to the customer, but saving it to the conversation log failed. ' +
  'Do NOT resend — a retry would message the customer twice.';
