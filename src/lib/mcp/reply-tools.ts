import { assertRecipientNotSuppressed } from '@/lib/gateway/suppression';
import { sendCustomerWahaText, sendCustomerWahaMedia } from '@/lib/gateway/customer-send';
/**
 * MCP customer-reply tool — the ONLY tool in this project that sends a real,
 * irreversible message to a real customer. Treat it accordingly.
 *
 * Design (owner-approved):
 * - Registered on BOTH the admin and viewer servers (the owner chose this; note
 *   that it makes the "viewer" token capable of messaging customers — it is no
 *   longer a pure read-only credential).
 * - One message per call. The safety model is human review + per-send
 *   confirmation on the client side, NOT batching.
 * - The tool takes a `conversationId`, never a raw phone number. The recipient is
 *   read from the existing conversation document, so the model can only REPLY to
 *   an inbound thread — it can never originate a message to an arbitrary number.
 *   (Same "authorization anchor" the /api/waha/send route uses.)
 * - Every send goes through the exact same lib functions the dashboard's own send
 *   endpoints use (whatsapp-api / whatsapp-sales-api / gateway waha-client + the
 *   matching save helpers), so message logging, conversation state, and the
 *   human-reply/auto-follow-up bookkeeping all behave identically to a moderator
 *   replying from the chat panel.
 * - Extra guard added here that a manual moderator send does not have: a hard
 *   refusal when the conversation is flagged opted-out.
 *
 * Meta's 24h rule: for the official/sales channels a free-form text is only
 * accepted by Meta within 24h of the customer's last inbound message. Outside
 * that window `sendTextMessage` throws and this tool surfaces the error — it does
 * not silently drop the reply.
 */

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { McpToolError } from './errors';
import { guarded } from './serialize';
import type { McpRole } from './oauth';
import {
  MCP_SENDER,
  MCP_SENDER_NAME,
  rateGuard,
  digitsOnly,
  loadConversation,
  saveAfterSend,
  SAVE_FAILED_WARNING,
} from './send-shared';

export function registerReplyTools(server: McpServer, role: McpRole): void {
  server.registerTool(
    'send_reply',
    {
      title: 'Send a WhatsApp reply to a customer',
      description:
        '⚠️ SENDS A REAL WHATSAPP MESSAGE TO A REAL CUSTOMER, IMMEDIATELY AND IRREVERSIBLY. ' +
        'Send exactly ONE message per call, and always show the user the exact text and get their go-ahead before calling this — never blast many conversations unattended. ' +
        'It replies to an EXISTING conversation only (it reads the recipient from the thread; you cannot message an arbitrary number). ' +
        'channel: "official" = the main Meta WhatsApp number, "sales" = the PromptMaster sales number, "gateway" = a moderator\'s WAHA (unofficial) number. ' +
        'conversationId is the id shown by list_conversations / get_conversation for that same channel (official/sales = the phone digits, gateway = "session__phone"). ' +
        'Refuses if the customer has opted out. For official/sales, Meta only accepts a free-form reply within 24h of the customer\'s last message — outside that window the send fails and you must use an approved template from the dashboard instead. ' +
        'The reply is logged on the thread exactly like a human moderator\'s chat-panel reply.',
      inputSchema: {
        channel: z
          .enum(['official', 'sales', 'gateway'])
          .describe('Which channel the conversation is on: official (Meta WA), sales (PromptMaster WA), or gateway (moderator WAHA number).'),
        conversationId: z
          .string()
          .min(1)
          .describe('The conversation id from list_conversations/get_conversation for this channel. Official/sales: the phone digits. Gateway: "session__phone". The recipient is derived from this thread — a raw phone number is not accepted.'),
        message: z
          .string()
          .min(1)
          .max(4000)
          .describe('The exact text to send to the customer. This is delivered verbatim — double-check names, prices and numbers before sending.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    ({ channel, conversationId, message }) =>
      guarded(async () => {
        const text = message.trim();
        if (!text) throw new McpToolError('message is empty after trimming.');
        rateGuard();

        const cid = conversationId.trim();

        if (channel === 'official') {
          const { data } = await loadConversation('whatsapp_conversations', cid);
          const to = digitsOnly(data.clientPhone) || digitsOnly(cid);
          if (to.length < 10) throw new McpToolError(`Conversation "${cid}" has no valid recipient phone.`);

          const clientName = typeof data.clientName === 'string' ? data.clientName : undefined;

          const { sendTextMessage } = await import('@/lib/whatsapp-api');
          const { saveOutboundMessage } = await import('@/lib/whatsapp-firestore');
          await assertRecipientNotSuppressed({ collection: 'whatsapp_conversations', conversationId: cid });
          const waMessageId = await sendTextMessage(to, text);
          const logged = await saveAfterSend(
            () => saveOutboundMessage({ to, type: 'text', content: { text }, waMessageId, sentBy: MCP_SENDER, clientName }),
            'official',
          );
          // Advance the lead new -> in_conversation, exactly like the dashboard send route. Best-effort.
          return {
            sent: true,
            channel,
            conversationId: cid,
            to,
            clientName: clientName ?? null,
            providerMessageId: waMessageId,
            sentAt: new Date().toISOString(),
            logged,
            ...(logged ? {} : { warning: SAVE_FAILED_WARNING }),
            note: 'Delivered on the official Meta WhatsApp number and logged on the thread as a human reply.',
          };
        }

        if (channel === 'sales') {
          const { data } = await loadConversation('sales_whatsapp_conversations', cid);
          const to = digitsOnly(data.clientPhone) || digitsOnly(cid);
          if (to.length < 10) throw new McpToolError(`Conversation "${cid}" has no valid recipient phone.`);

          const clientName = typeof data.clientName === 'string' ? data.clientName : undefined;

          const { salesSendTextMessage } = await import('@/lib/whatsapp-sales-api');
          const { saveOutboundMessage } = await import('@/lib/whatsapp-firestore');
          await assertRecipientNotSuppressed({ collection: 'sales_whatsapp_conversations', conversationId: cid });
          const waMessageId = await salesSendTextMessage(to, text);
          const logged = await saveAfterSend(
            () => saveOutboundMessage({ to, type: 'text', content: { text }, waMessageId, sentBy: MCP_SENDER, clientName, line: 'promptmaster' }),
            'sales',
          );
          return {
            sent: true,
            channel,
            conversationId: cid,
            to,
            clientName: clientName ?? null,
            providerMessageId: waMessageId,
            sentAt: new Date().toISOString(),
            logged,
            ...(logged ? {} : { warning: SAVE_FAILED_WARNING }),
            note: 'Delivered on the sales (PromptMaster) WhatsApp number and logged on the thread.',
          };
        }

        // channel === 'gateway'
        const { data } = await loadConversation('gateway_conversations', cid);
        const { normalizePhoneForConversationId } = await import('@/lib/gateway/normalize');
        const session = String(data.channelNumberId ?? '');
        const rawPhone = typeof data.clientPhone === 'string' ? data.clientPhone : null;
        const phone = normalizePhoneForConversationId(rawPhone);
        if (!session || !phone) {
          throw new McpToolError(`Gateway conversation "${cid}" is missing its session or phone.`);
        }

        const brandId = typeof data.brandId === 'string' ? data.brandId : 'unknown';
        const channelNumberDisplay =
          typeof data.channelNumberDisplay === 'string' ? data.channelNumberDisplay : null;

        const { saveGatewayOutboundMessage } = await import('@/lib/gateway/save');
        const providerMessageId = await sendCustomerWahaText({ collection: 'gateway_conversations', conversationId: cid }, session, phone, text);
        const logged = await saveAfterSend(
          () =>
            saveGatewayOutboundMessage({
              session,
              brandId,
              channelNumberDisplay,
              customerPhone: phone,
              conversationId: cid,
              text,
              providerMessageId: providerMessageId || '',
              sentBy: MCP_SENDER,
              sentByName: MCP_SENDER_NAME,
            }),
          'gateway',
        );
        return {
          sent: true,
          channel,
          conversationId: cid,
          to: phone,
          brandId,
          providerMessageId: providerMessageId ?? null,
          sentAt: new Date().toISOString(),
          logged,
          ...(logged ? {} : { warning: SAVE_FAILED_WARNING }),
          note: 'Delivered on the gateway (WAHA / moderator) number and logged on the thread.',
        };
      }),
  );

  // role is accepted for symmetry with the other register* helpers and to allow a
  // future per-role gate; the owner deliberately enabled send on both servers.
  void role;
}
