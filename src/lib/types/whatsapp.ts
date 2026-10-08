import { Timestamp } from 'firebase/firestore';
import type { ServiceType } from './task';

// Follow-up Pipeline (Leads)
export type LeadStage = 'new' | 'in_conversation' | 'thinking' | 'sold' | 'lost';
export type LeadSource = 'facebook' | 'instagram' | 'whatsapp' | 'referral' | 'website' | 'other';

export const LEAD_STAGES: Record<LeadStage, { label: string; color: string; bgColor: string }> = {
  new: { label: 'جديد', color: 'text-blue-600 dark:text-blue-400', bgColor: 'bg-blue-50 dark:bg-blue-950' },
  in_conversation: { label: 'في محادثة', color: 'text-amber-600 dark:text-amber-400', bgColor: 'bg-amber-50 dark:bg-amber-950' },
  thinking: { label: 'يفكر', color: 'text-purple-600 dark:text-purple-400', bgColor: 'bg-purple-50 dark:bg-purple-950' },
  sold: { label: 'تم البيع', color: 'text-green-600 dark:text-green-400', bgColor: 'bg-green-50 dark:bg-green-950' },
  lost: { label: 'خسارة', color: 'text-red-600 dark:text-red-400', bgColor: 'bg-red-50 dark:bg-red-950' },
};

export const LEAD_SOURCES: Record<LeadSource, string> = {
  facebook: 'فيسبوك',
  instagram: 'إنستجرام',
  whatsapp: 'واتساب',
  referral: 'إحالة',
  website: 'موقع',
  other: 'أخرى',
};

export interface Lead {
  id: string;
  clientName: string;
  clientPhone: string;
  clientEmail?: string;
  stage: LeadStage;
  source: LeadSource;
  assignedModerator: string;
  assignedModeratorName?: string;
  expectedPackage?: ServiceType;
  expectedAmount?: number;
  lostReason?: string;
  notes?: string;
  nextFollowUpDate?: Timestamp;
  lastContactDate?: Timestamp;
  followUpCount: number;
  taskId?: string;
  whatsappConversationId?: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  createdBy: string;
}

// WhatsApp Cloud API Types
export type WhatsAppMessageType =
  | 'text' | 'image' | 'document' | 'audio' | 'video' | 'location'
  | 'interactive' | 'button' | 'reaction' | 'sticker' | 'contacts'
  | 'template' | 'unsupported' | 'unknown';

export type WhatsAppMessageStatus = 'sent' | 'delivered' | 'read' | 'failed';
export type WhatsAppMessageDirection = 'inbound' | 'outbound';
export type WhatsAppConversationStatus = 'active' | 'waiting' | 'resolved';

export interface WhatsAppMessage {
  id: string;
  conversationId: string;
  from: string;
  to: string;
  direction: WhatsAppMessageDirection;
  type: WhatsAppMessageType;
  content: {
    text?: string;
    mediaId?: string;
    mediaUrl?: string;
    storedMediaUrl?: string;
    mimeType?: string;
    fileName?: string;
    caption?: string;
    latitude?: number;
    longitude?: number;
    templateName?: string;
    buttonReplyId?: string;
    buttonReplyTitle?: string;
    reactionEmoji?: string;
    reactionMessageId?: string;
    transcription?: string;
  };
  status: WhatsAppMessageStatus;
  timestamp: Timestamp;
  metadata?: {
    profileName?: string;
    phoneNumberId?: string;
    waId?: string;
    errorCode?: number;
    errorMessage?: string;
  };
  createdAt: Timestamp;
}

export interface EscalationHistoryEntry {
  from: string;
  to: string;
  at: Timestamp;
  reason: string;
}

export interface WhatsAppConversation {
  id: string;
  clientName: string;
  clientPhone: string;
  lastMessage: string;
  lastMessageAt: Timestamp;
  lastMessageDirection: WhatsAppMessageDirection;
  unreadCount: number;
  status: WhatsAppConversationStatus;
  // ── نظام التصعيد الذكي (أكتوبر 2026) ─────────────────────────────────────
  // تاريخ أول رد من المودريتور على المحادثة. بمجرد حصول أول رد، المحادثة تصبح
  // ملك المودريتور ولا يتم التحويل التلقائي (escalation) بعد ذلك. التنبيهات
  // فقط تُرسل للمودريتور نفسه عند تأخره في الرد على رسائل العميل التالية.
  firstModeratorReplyAt?: Timestamp;
  // مصفوفة المودريتورز المشاركين في التغطية. عندما مودريتور يرد على محادثة
  // في وضع التغطية، يُضاف uid له هنا. المحادثة تبقى مشتركة بينه وبين
  // المودريتور الأصلي (assignedModerator)، وكلاهما يستطيع: الرد، الإغلاق،
  // التقييم، والتحويل.
  sharedWith?: string[];
  assignedModerator?: string;
  assignedModeratorName?: string;
  // ── تنبيهات الواتساب الشخصي ───────────────────────────────────────────────
  // آخر تنبيه واتساب شخصي تم إرساله للمودريتور (بعد 5 أو 10 دقائق من عدم الرد).
  lastWhatsAppAlertAt?: Timestamp;
  // عدد التنبيهات المرسلة على الواتساب الشخصي (0, 1, 2, أو 3+).
  whatsAppAlertCount?: number;
  // ── Escalation tracking fields ──
  escalationAttempts?: number;
  escalationHistory?: EscalationHistoryEntry[];
  lastEscalationAt?: Timestamp;
  clientId?: string;
  leadId?: string;
  taskId?: string;
  messageCount: number;
  firstMessageAt: Timestamp;
  firstResponseAt?: Timestamp;
  responseTimeSeconds?: number;
  source?: 'facebook_ad' | 'direct' | 'website' | 'referral' | 'unknown';
  serviceWindowExpiresAt?: Timestamp;
  fepExpiresAt?: Timestamp; // CTWA free-entry-point (72h) window
  isInServiceWindow: boolean;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  // Non-buyer targeting signals (written at runtime by funnel/lead/sentiment/opt-out pipelines)
  tags?: string[];
  funnelStages?: Record<string, Timestamp>;
  hasReceivedQuote?: boolean;
  latestAiIntent?: string;
  leadLevel?: 'cold' | 'warm' | 'hot' | 'on_fire';
  leadScore?: number;
  lastEmotionalTone?: 'curious' | 'hesitant' | 'urgent' | 'frustrated' | 'ready_to_buy' | 'neutral';
  optedOut?: boolean;
  followUpAwaitingReply?: boolean;
  // Smart follow-up fields
  smartFollowUpCount?: number;
  lastSmartFollowUpAt?: Timestamp;
  smartFollowUpHistory?: Array<{
    stage: string;
    sentAt: Timestamp;
    messagePreview: string;
  }>;
  // AI / moderation fields
  assignedToAi?: boolean;
  feedbackSent?: boolean;
  feedbackRating?: number;
  escalated?: boolean;
  clientClassification?: string;
  classificationConfidence?: number;
  classificationReason?: string;
  classifiedAt?: Timestamp;
  clientProfile?: string;
  clientIndustry?: string;
  // A/B experiments — see src/lib/whatsapp/ab-experiment.ts
  experimentBucket?: 'ai_only' | 'control';
  experimentAssignedAt?: Timestamp;
  priceStrategyBucket?: 'packages' | 'budget';
  priceStrategyAssignedAt?: Timestamp;
  // ── Smart funnel (CVEEEZ_WHATSAPP_FUNNEL_PLAN.md) ──
  /** Live position of this client inside the configurable WhatsApp funnel. */
  funnelState?: ConversationFunnelState;
  /** Count of revision requests after delivery — > 3 hands the thread to a human. */
  revisionRequests?: number;
}

/**
 * Where a client currently sits inside a `funnel_flows` definition.
 *
 * `lastAdvancedAt` is load-bearing, not bookkeeping: the long_conversation
 * escalation rule reads it to tell "the AI is walking the client through a
 * 12-message data-collection flow" (healthy) apart from "the AI has sent 12
 * replies and nothing is moving" (needs a human). See detectEscalation().
 */
export interface ConversationFunnelState {
  flowId: string;
  flowVersion: number;
  stepId: string;
  /**
   * Answers collected so far, keyed by the step's `saveAs`.
   *
   * Strings only — this must stay assignable to/from the engine's own
   * `EngineState.vars`, which the webhook copies straight across. Widening it
   * to `string | string[]` (as an earlier draft did) compiles fine here and
   * then fails at the one place it matters.
   */
  vars: Record<string, string>;
  startedAt: Timestamp;
  /** Bumped ONLY when stepId actually changes — never on a repeated prompt. */
  lastAdvancedAt: Timestamp;
  /** AI replies sent while sitting on the current step (stall detector). */
  repliesOnCurrentStep: number;
  /** Visited step ids, oldest first — used for back-navigation and loop detection. */
  stepHistory: string[];
  completedAt?: Timestamp;
}

// WhatsApp Broadcast Types
export type BroadcastStatus = 'draft' | 'scheduled' | 'sending' | 'paused' | 'completed' | 'failed';

// Where the audience comes from:
//  - 'clients'       → existing buyers (clients collection): retention / cross-sell
//  - 'conversations' → non-buyers (whatsapp_conversations): re-engagement / win-back
export type BroadcastAudienceSource = 'clients' | 'conversations';

// Behavioral non-buyer segments (source = 'conversations'). See WHATSAPP_CAMPAIGNS_REVAMP_PLAN.md §4.
export type BroadcastConversationSegment =
  | 'still_thinking'        // got a quote, didn't buy
  | 'price_ghost'           // asked price / objected, no quote, went silent
  | 'ai_never_messaged'     // AI follow-up never reached them
  | 'hot_ready_to_buy'      // hot / on_fire / ready_to_buy, not bought
  | 'went_cold'             // engaged then silent 7-90 days
  | 'never_engaged_one_msg';// one/two messages then silence

export type BroadcastAudienceType =
  | 'all_clients' | 'recent_24hours' | 'recent_week' | 'recent_month' | 'recent_3months'
  | 'vip_only' | 'ats_only' | 'linkedin_only' | 'standard_cv_only' | 'europass_only'
  | 'gulf_cv_only' | 'portfolio_only' | 'job_applications_only' | 'cv_edit_only' | 'custom'
  | BroadcastConversationSegment;
export type BroadcastRecipientStatus = 'pending' | 'sent' | 'delivered' | 'read' | 'replied' | 'failed';
export type BroadcastOptoutSource = 'reply' | 'manual';

export interface BroadcastCustomFilter {
  minSpent?: number;
  maxSpent?: number;
  services?: string[];
  dateRange?: { from: Timestamp; to: Timestamp };
}

export interface BroadcastTargetAudience {
  type: BroadcastAudienceType;
  // Defaults to 'clients' for backwards compatibility with existing broadcasts.
  source?: BroadcastAudienceSource;
  // For conversation segments: overrides the segment's default recency window (days).
  recencyDays?: number;
  customFilter?: BroadcastCustomFilter;
}

export interface BroadcastStats {
  totalRecipients: number;
  sent: number;
  delivered: number;
  read: number;
  replied: number;
  failed: number;
  optedOut: number;
  blocked: number;
}

export interface Broadcast {
  id: string;
  name: string;
  templateName: string;
  templateLanguage: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  templateComponents?: any[];
  targetAudience: BroadcastTargetAudience;
  stats: BroadcastStats;
  estimatedCost: number;
  actualCost: number;
  status: BroadcastStatus;
  batchSize: number;
  batchDelaySeconds: number;
  currentBatch: number;
  pauseReason?: string;
  createdBy: string;
  createdAt: Timestamp;
  startedAt?: Timestamp;
  completedAt?: Timestamp;
  headerMediaUrl?: string;
}

export interface BroadcastRecipient {
  id: string;
  clientId: string;
  clientName: string;
  clientPhone: string;
  status: BroadcastRecipientStatus;
  messageId?: string;
  sentAt?: Timestamp;
  deliveredAt?: Timestamp;
  readAt?: Timestamp;
  errorCode?: number;
  errorMessage?: string;
  pricing?: {
    billable: boolean;
    category: 'marketing' | 'utility' | 'authentication';
    model: string;
  };
}

export interface BroadcastOptout {
  id: string;
  phone: string;
  clientName?: string;
  optedOutAt: Timestamp;
  source: BroadcastOptoutSource;
}

// Smart Escalation System
export type EscalationReason =
  | 'negative_sentiment' | 'complex_question' | 'payment_issue'
  | 'explicit_request' | 'long_conversation' | 'high_value'
  | 'vip_client' | 'unknown_service'
  // ── Smart-funnel reasons (CVEEEZ_WHATSAPP_FUNNEL_PLAN.md §8) ──
  | 'too_many_revisions'   // client asked for > N revisions — stuck in an AI loop
  | 'funnel_stalled';      // funnel sat on the same step across many AI replies

export type EscalationStatus = 'pending' | 'assigned' | 'resolved';

export interface Escalation {
  id: string;
  conversationId: string;
  reason: EscalationReason;
  reasonDetails: string;
  aiSummary: string;
  assignedModerator?: string;
  assignedModeratorName?: string;
  clientPhone: string;
  clientName?: string;
  status: EscalationStatus;
  createdAt: Timestamp;
  assignedAt?: Timestamp;
  resolvedAt?: Timestamp;
  resolvedBy?: string;
  resolvedByName?: string;
  /**
   * How it closed. `human_replied` = a moderator answered the customer (messages.ts);
   * `expired_unserviced` = nobody did and the AI resumed after 24h (ai-handler);
   * `backfill` = the Sep-2026 one-off that closed the historical pile-up.
   */
  resolution?: 'human_replied' | 'expired_unserviced' | 'backfill';
}

export interface StoredConversationQuality {
  id: string;
  conversationId: string;
  moderatorId: string;
  moderatorName: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  scores: any;
  createdAt: Timestamp;
}

export interface Sale {
  id: string;
  clientName: string;
  clientPhone: string;
  conversationId?: string;
  packageId: 'basic' | 'advanced' | 'vip';
  packageName: string;
  originalPrice: number;
  promoCode?: string;
  discount?: number;
  finalAmount: number;
  currency: 'EGP';
  paymentStatus: 'pending' | 'paid' | 'refunded';
  paymentMethod?: 'vodafone_cash' | 'e_wallet' | 'kashier' | 'other';
  notes?: string;
  createdBy: string;
  createdByName: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}
