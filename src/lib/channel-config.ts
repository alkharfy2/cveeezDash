// Channel configuration for unified WhatsApp inbox
// Cveeez (CV line) + PromptMaster (Sales line)

// 'gateway' = the unofficial WAHA multi-brand transport (see WHATSAPP_GATEWAY_PLAN.md).
// It is ONE transport with MANY dynamic brands; per-conversation color/label come from the
// conversation's `brandId` via src/lib/gateway/brands.ts (resolveBrand), not from this config.
export type WhatsAppChannel = 'cveeez' | 'promptmaster' | 'messenger' | 'gateway';

export interface ChannelConfig {
  id: WhatsAppChannel;
  label: string;
  labelEn: string;
  color: string;
  bgColor: string;
  borderColor: string;
  badgeClass: string;
  textColor: string;
  bubbleColor: string;
  // Firestore collections
  conversationsCollection: string;
  messagesCollection: string;
  // API endpoints
  sendEndpoint: string;
  aiEndpoint: string;
  aiSuggestionEndpoint: string;
  uploadEndpoint: string;
  conversationsEndpoint: string;
  leadStatusEndpoint: string;
  // Features
  enableTasks: boolean;
  enableRegisterSale: boolean;
}

export const CHANNELS: Record<WhatsAppChannel, ChannelConfig> = {
  cveeez: {
    id: 'cveeez',
    label: 'سيفيز',
    labelEn: 'Cveeez',
    color: '#3B82F6',
    bgColor: 'bg-blue-50 dark:bg-blue-950/30',
    borderColor: 'border-blue-400',
    badgeClass: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300',
    textColor: 'text-blue-600 dark:text-blue-400',
    bubbleColor: 'bg-blue-500',
    conversationsCollection: 'whatsapp_conversations',
    messagesCollection: 'whatsapp_messages',
    sendEndpoint: '/api/whatsapp/send',
    aiEndpoint: '/api/whatsapp/ai',
    aiSuggestionEndpoint: '/api/whatsapp/ai-suggestion',
    uploadEndpoint: '/api/whatsapp/upload-send',
    conversationsEndpoint: '/api/whatsapp/conversations',
    leadStatusEndpoint: '/api/whatsapp/lead-status',
    enableTasks: true,
    // Enabled: the CV packages (200/250/450) ARE Cveeez's products, and the
    // CAPI Purchase value comes from the `sales` record this dialog creates.
    // Was off → no 🛒 → no sale amount → every Purchase skipped for missing value.
    enableRegisterSale: true,
  },
  promptmaster: {
    id: 'promptmaster',
    label: 'برومبت ماستر',
    labelEn: 'PromptMaster',
    color: '#F97316',
    bgColor: 'bg-orange-50 dark:bg-orange-950/30',
    borderColor: 'border-orange-400',
    badgeClass: 'bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-300',
    textColor: 'text-orange-600 dark:text-orange-400',
    bubbleColor: 'bg-orange-500',
    conversationsCollection: 'sales_whatsapp_conversations',
    messagesCollection: 'sales_whatsapp_messages',
    sendEndpoint: '/api/whatsapp/send-sales',
    aiEndpoint: '/api/whatsapp/sales-ai-suggest',
    aiSuggestionEndpoint: '/api/whatsapp/sales-ai-suggestion',
    uploadEndpoint: '/api/whatsapp/upload-send-sales',
    conversationsEndpoint: '/api/whatsapp/conversations-sales',
    leadStatusEndpoint: '/api/whatsapp/lead-status-sales',
    enableTasks: true,
    enableRegisterSale: true,
  },
  messenger: {
    id: 'messenger',
    label: 'ماسنجر',
    labelEn: 'Messenger',
    color: '#8B5CF6',
    bgColor: 'bg-purple-50 dark:bg-purple-950/30',
    borderColor: 'border-purple-400',
    badgeClass: 'bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-300',
    textColor: 'text-purple-600 dark:text-purple-400',
    bubbleColor: 'bg-purple-500',
    conversationsCollection: 'messenger_conversations',
    messagesCollection: 'messenger_messages',
    sendEndpoint: '/api/messenger/send',
    // AI = Co-Pilot suggestion-only (drafts a reply for the moderator to review;
    // never auto-sends). Generated on inbound by the Messenger webhook.
    aiEndpoint: '/api/messenger/ai',
    aiSuggestionEndpoint: '/api/messenger/ai-suggestion',
    uploadEndpoint: '/api/messenger/upload-send',
    conversationsEndpoint: '/api/messenger/conversations',
    // leadStatus reuses the WhatsApp read-only route — returns empty for a PSID.
    leadStatusEndpoint: '/api/whatsapp/lead-status',
    enableTasks: false,
    enableRegisterSale: false,
  },
  gateway: {
    id: 'gateway',
    label: 'بوابة',
    labelEn: 'Gateway',
    // Default (fallback) styling; the real per-conversation color is the BRAND color
    // (resolveBrand(conv.brandId).badgeClass / bubbleClass) applied in the UI. Cyan default.
    color: '#06B6D4',
    bgColor: 'bg-cyan-50 dark:bg-cyan-950/30',
    borderColor: 'border-cyan-400',
    badgeClass: 'bg-cyan-100 text-cyan-800 dark:bg-cyan-900/40 dark:text-cyan-300',
    textColor: 'text-cyan-600 dark:text-cyan-400',
    bubbleColor: 'bg-cyan-500',
    conversationsCollection: 'gateway_conversations',
    messagesCollection: 'gateway_messages',
    // Phase 1 = inbound display only; send/AI endpoints are wired in Phase 2/3.
    sendEndpoint: '/api/waha/send',
    aiEndpoint: '/api/waha/ai',
    aiSuggestionEndpoint: '/api/waha/ai-suggestion',
    uploadEndpoint: '/api/waha/upload-send',
    conversationsEndpoint: '/api/waha/conversations',
    leadStatusEndpoint: '/api/whatsapp/lead-status',
    // Gateway threads can be linked to tasks: the reverse-link button + task read/
    // reply are channel-aware (gateway ids are compound `session__phone`, so the
    // task-messages / task-send routes self-detect the gateway transport).
    enableTasks: true,
    // Gateway sales are captured internally (sales row → revenue/reports/payroll)
    // and fire a phone-matched Facebook Purchase (no ctwaClid → advanced matching).
    enableRegisterSale: true,
  },
};

export function getChannelConfig(channel: WhatsAppChannel): ChannelConfig {
  return CHANNELS[channel];
}

export function getChannelById(id: string): ChannelConfig | undefined {
  return CHANNELS[id as WhatsAppChannel];
}

// Official transport endpoints remain fixed; feature availability comes from the brand registry.
export { resolveChatFeatures } from './brands/registry';
