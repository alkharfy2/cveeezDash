/** §4.6 customer sales paths. Payment/receipt/delivery services are exempt under ق48. */
export const GATED_AUTOMATIONS = [
  'src/app/api/whatsapp/webhook/handlers/ai-handler.ts',
  'src/app/api/whatsapp/webhook-sales/route.ts',
  'src/lib/gateway/gateway-ai.ts',
  'src/lib/gateway/gateway-autosend.ts',
  'src/lib/funnel/gate.ts',
  'src/lib/funnel/runtime.ts',
] as const;

/** Explicit inventory: adding a sender without a policy or a reviewed reason fails the guard. */
export const ALLOWED_EXCEPTIONS: Record<string, string> = {
  'src/lib/whatsapp/process-scheduled.ts': 'human queued scheduled sends; service row of §4.6',
  'src/lib/whatsapp/pipeline.ts': 'scheduled queue only; human queued sends and task status services',
  // Owner decision 2-أ (Oct-19-2026): in-window follow-ups run 10:00–22:00 (quiet hours), not in the AI night window.
  'src/lib/smart-follow-up-engine.ts': 'owner decision 2-أ: per-conversation guards via conversationAiPermission + quiet hours',
  'src/app/api/cron/stage-follow-up/route.ts': 'owner decision Oct-11: ready-made «بيفكر» reminders (text/folder image/offer), brand switch + 10–22 + shared number cap',
  'src/lib/night-sale.ts': 'ق48 payment confirmation and purchased-order data request; no sales pitch',
  'src/lib/payment-analyzer.ts': 'ق48 receipt acknowledgement',
  'src/lib/funnel/unlock-core.ts': 'ق48 paid file delivery and payment confirmation',
  'src/lib/funnel/revision.ts': 'ق48 acknowledgement of a paid CV revision request',
  'src/app/api/bridge/payment-confirmed/route.ts': 'ق48 payment confirmation and paid delivery',
  'src/app/api/waha/webhook/route.ts': 'ق48 receipt confirmation; copilot sending delegates to gated gateway-ai',
  'src/app/api/funnel/test-send/route.ts': 'explicit admin test send',
  'src/app/api/waha/send/route.ts': 'human initiated customer send',
  'src/app/api/waha/upload-send/route.ts': 'human initiated attachment send',
  'src/app/api/whatsapp/send/route.ts': 'human initiated customer send',
  'src/app/api/whatsapp/send-sales/route.ts': 'human initiated PromptMaster send',
  'src/app/api/whatsapp/upload-send/route.ts': 'human initiated attachment send',
  'src/app/api/whatsapp/upload-send-sales/route.ts': 'human initiated PromptMaster attachment send',
  'src/app/api/whatsapp/send-from-library/route.ts': 'human initiated library attachment send',
  'src/app/api/whatsapp/task-send/route.ts': 'human initiated task reply',
  'src/app/api/messenger/send/route.ts': 'human initiated Messenger send',
  'src/app/api/messenger/upload-send/route.ts': 'human initiated Messenger attachment send',
  'src/app/api/messenger/send-from-library/route.ts': 'human initiated Messenger library send',
  'src/app/api/waha/send-media/route.ts': 'human initiated gateway media send',
  'src/lib/mcp/reply-tools.ts': 'operator initiated replies',
  'src/lib/mcp/media-tools.ts': 'operator initiated attachment sends',
  'src/lib/whatsapp-api.ts': 'low-level official transport; policy belongs to the calling path',
  'src/lib/whatsapp-sales-api.ts': 'low-level PromptMaster transport; policy belongs to the calling path',
  'src/lib/messenger-api.ts': 'low-level Messenger transport; policy belongs to the calling path',
  'src/lib/gateway/waha-client.ts': 'low-level WAHA transport; policy belongs to the calling path',
  'src/lib/ai-media-send.ts': 'shared media transport; official AI caller checks canAiAutoReply',
  'src/lib/push-fcm.ts': 'staff notifications transport',
  'src/lib/notify/staff-sender.ts': 'staff notifications',
  'src/lib/attendance/employee-checkin.ts': 'staff notifications',
  'src/lib/attendance/sla.ts': 'staff notifications',
  'src/lib/whatsapp/owner-relay.ts': 'staff notification to buyer owner',
  'src/lib/whatsapp/shift-checkin.ts': 'staff notifications',
  'src/lib/whatsapp/team-alerts.ts': 'staff notifications',
  'src/lib/whatsapp/distribution.ts': 'staff assignment notifications',
  'src/lib/messenger/distribute.ts': 'staff assignment notifications (Messenger distribution)',
  'src/lib/gateway/session-alerts.ts': 'staff session health alerts',
  // Decision #120 (Dec 18 2026): staff push + owner WhatsApp only; the customer reply goes through gated gateway-ai.
  'src/lib/gateway/sanad-handoff.ts': 'staff escalation for an unanswered Sanad handoff (push + owner WhatsApp)',
  // These three were already unregistered on main (the guard was red before #120).
  'src/lib/gateway/customer-send.ts': 'low-level WAHA customer transport with suppression check; policy belongs to the calling path',
  'src/lib/gateway/sanad-bridge.ts': 'Sanad funnel transport; Sanad runtime, consent and per-session gates own it',
  'src/lib/sanad/ops/alert.ts': 'staff Sanad operations alerts (bell + push + owner WhatsApp)',
  'src/lib/orders/server/expiry-alerts.ts': 'staff stock-expiry digest (bell + push to admins)',
  'src/lib/moderator-alerts.ts': 'staff notifications',
  'src/lib/ai-failure-alert.ts': 'staff AI failure alerts',
  'src/app/api/attendance/leave/route.ts': 'staff notifications',
  'src/app/api/attendance/leave/decide/route.ts': 'staff notifications',
  'src/app/api/cron/attendance-summary/route.ts': 'staff notifications',
  'src/app/api/cron/pattern-alerts/route.ts': 'staff notifications',
  'src/app/api/cron/ai-distribution/route.ts': 'staff assignment notifications',
  'src/app/api/cron/shift-escalation/route.ts': 'staff escalation notifications',
  'src/app/api/notifications/push/route.ts': 'staff notifications',
  'src/app/api/notifications/push-diagnostic/route.ts': 'operator initiated diagnostic',
  'src/app/api/waha/health/route.ts': 'staff session health notifications',
  'src/lib/escalation-check.ts': 'staff SLA notifications',
  'src/lib/sentiment-tracker.ts': 'staff sentiment notifications',
  'src/app/api/cron/cross-sell/route.ts': 'needs owner decision', // Cross-sell is not in §4.6.
  'src/app/api/whatsapp/broadcast/route.ts': 'needs owner decision', // Broadcast campaigns are not in §4.6.
  'src/lib/gateway/campaign-engine.ts': 'needs owner decision', // Gateway campaigns are not in §4.6.
  'src/lib/whatsapp/analytics.ts': 'needs owner decision', // Feedback requests are not in §4.6.
  'src/lib/ai-holding-reply.ts': 'needs owner decision', // Static failure holding message is not in §4.6.
  'src/app/api/whatsapp/webhook/handlers/ai-handler.ts#static-escalation-ack': 'needs owner decision', // Static handoff acknowledgement, separate from the gated generic AI reply.
  'src/lib/escalation-service.ts': 'needs owner decision', // Static escalation acknowledgement is not in §4.6.
  'src/app/api/whatsapp/webhook/handlers/fast-path.ts': 'needs owner decision', // Feedback thank-you and opt-out confirmations are not in §4.6.
};
