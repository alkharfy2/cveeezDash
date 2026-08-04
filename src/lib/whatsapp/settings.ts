import { getDb, Timestamp } from './db';

// ====== WhatsApp AI Settings ======

export interface WhatsAppAISettings {
  aiEnabled: boolean;
  autoSendEnabled: boolean;
  /**
   * Night-sale auto-close (lib/night-sale.ts): a trusted receipt from a new customer auto-opens
   * the task + sale. Shipped with NO kill switch of its own — the only way to stop it was
   * killing the whole AI. Defaults true (it is the point of the night shift), but the owner can
   * now switch just this off from the settings page.
   */
  nightSaleEnabled: boolean;
  customInstructions?: string;
}

export async function getWhatsAppSettings(): Promise<WhatsAppAISettings> {
  const db = getDb();
  const snap = await db.collection('whatsapp_settings').doc('ai').get();
  if (!snap.exists) {
    return { aiEnabled: false, autoSendEnabled: false, nightSaleEnabled: true };
  }
  const data = snap.data()!;
  return {
    aiEnabled: data.aiEnabled ?? false,
    autoSendEnabled: data.autoSendEnabled ?? false,
    nightSaleEnabled: data.nightSaleEnabled ?? true,
    customInstructions: data.customInstructions ?? undefined,
  };
}

export async function updateWhatsAppSettings(settings: Partial<WhatsAppAISettings>): Promise<void> {
  const db = getDb();
  await db.collection('whatsapp_settings').doc('ai').set(settings, { merge: true });
}

// ====== Smart Distribution Settings ======

export interface DistributionSettings {
  distributionEnabled: boolean;
  distributionMode: 'round_robin' | 'load_based' | 'hybrid';
  hybridIncludeAi: boolean;
  hybridAiConfidenceThreshold: number;
  /**
   * Backlog guard: a moderator holding this many unanswered customer messages (last 24h)
   * stops receiving new conversations until they clear one. Protects customers when
   * someone stops working mid-shift without saying so. Default 5.
   */
  maxUnanswered: number;
  autoPolicySendEnabled: boolean;
  aiScheduleEnabled: boolean;
  aiScheduleStart: string;
  aiScheduleEnd: string;
  aiScheduleTimezone: string;
  /**
   * EVENING AI COVER (owner decision 2026-08-04): the evening moderators quit, and 66.5% of all
   * inbound messages plus 70% of new leads land in the 16:00–08:00 Cairo window. Previously an
   * empty EVENING roster left conversations assigned to nobody — measurably losing customers
   * (worst observed wait: 34.5h; six threads ended on an unanswered customer message).
   * With this on, an empty evening roster hands the conversation to the AI, exactly as the
   * night shift already did.
   *
   * Defaults TRUE because it is the whole point of the change and a missing settings doc must
   * not silently restore the behaviour that was losing the leads. It is still gated on the AI
   * actually being enabled — see findBestModerator, which will not hand a conversation to a
   * switched-off AI.
   */
  eveningAiEnabled: boolean;
}

export async function getDistributionSettings(): Promise<DistributionSettings> {
  const db = getDb();
  const snap = await db.collection('whatsapp_settings').doc('distribution').get();
  if (!snap.exists) {
    return {
      distributionEnabled: false,
      distributionMode: 'load_based',
      // Owner decision 2026-07-25: the AI covers the night (when nobody is
      // rostered, findBestModerator returns AI directly) — it must NOT also hold
      // a permanent slot in the daytime rotation. With 1 moderator on the
      // evening shift, an AI slot meant the AI took ~50% of evening leads.
      hybridIncludeAi: false,
      hybridAiConfidenceThreshold: 0.5,
      maxUnanswered: 5,
      autoPolicySendEnabled: true,
      aiScheduleEnabled: false,
      // Defaults now MATCH the AI's actual shift (16:00→08:00, overnight wrap is supported).
      // They used to be 10:00–20:00, which silently contradicted "the AI covers the night":
      // turning this switch on would have muted the AI during exactly the hours distribution
      // hands it the conversations.
      aiScheduleStart: '16:00',
      aiScheduleEnd: '08:00',
      aiScheduleTimezone: 'Africa/Cairo',
      eveningAiEnabled: true,
    };
  }
  const data = snap.data()!;
  return {
    distributionEnabled: data.distributionEnabled ?? false,
    distributionMode: data.distributionMode ?? 'load_based',
    // Defaults false — see the comment above. The live settings doc has no
    // `hybridIncludeAi` field, so this default is what actually applies.
    hybridIncludeAi: data.hybridIncludeAi ?? false,
    hybridAiConfidenceThreshold: data.hybridAiConfidenceThreshold ?? 0.5,
    maxUnanswered: typeof data.maxUnanswered === 'number' && data.maxUnanswered > 0 ? data.maxUnanswered : 5,
    autoPolicySendEnabled: data.autoPolicySendEnabled ?? true,
    aiScheduleEnabled: data.aiScheduleEnabled ?? false,
    aiScheduleStart: data.aiScheduleStart ?? '16:00',
    aiScheduleEnd: data.aiScheduleEnd ?? '08:00',
    aiScheduleTimezone: data.aiScheduleTimezone ?? 'Africa/Cairo',
    eveningAiEnabled: data.eveningAiEnabled ?? true,
  };
}

function parseHHmmToMinutes(value: string): number | null {
  if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(value)) return null;
  const [h, m] = value.split(':').map(Number);
  return h * 60 + m;
}

function getMinutesInTimeZone(now: Date, timeZone: string): number | null {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);
    const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 'NaN');
    const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? 'NaN');
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
    return hour * 60 + minute;
  } catch {
    return null;
  }
}

export function isAiAllowedBySchedule(
  settings: Pick<DistributionSettings, 'aiScheduleEnabled' | 'aiScheduleStart' | 'aiScheduleEnd' | 'aiScheduleTimezone'>,
  now: Date = new Date(),
): boolean {
  if (!settings.aiScheduleEnabled) return true;

  const startMin = parseHHmmToMinutes(settings.aiScheduleStart);
  const endMin = parseHHmmToMinutes(settings.aiScheduleEnd);
  const currentMin = getMinutesInTimeZone(now, settings.aiScheduleTimezone || 'Africa/Cairo');

  if (startMin === null || endMin === null || currentMin === null) return false;
  if (startMin === endMin) return false;

  if (startMin < endMin) {
    return currentMin >= startMin && currentMin < endMin;
  }

  return currentMin >= startMin || currentMin < endMin;
}

export async function updateDistributionSettings(settings: Partial<DistributionSettings>): Promise<void> {
  const db = getDb();
  await db.collection('whatsapp_settings').doc('distribution').set(settings, { merge: true });
}

// ====== Follow-Up Settings ======

export interface FollowUpSettings {
  enabled: boolean;
  followUps: Array<{ delayHours: number; message: string }>;
}

const DEFAULT_FOLLOW_UP_SETTINGS: FollowUpSettings = {
  enabled: false,
  followUps: [
    { delayHours: 72, message: 'مرحباً! 👋 حبينا نتابع معاك — لو عندك أي استفسار عن خدماتنا أو محتاج مساعدة، إحنا موجودين! 😊' },
    { delayHours: 96, message: 'أهلاً! نحن نقدر وقتك 🙏 بس حبينا نفكرك إن فريقنا جاهز يساعدك في أي وقت. لو محتاج عرض خاص أو تفاصيل أكتر، كلمنا! ✨' },
  ],
};

export async function getFollowUpSettings(): Promise<FollowUpSettings> {
  const db = getDb();
  const snap = await db.collection('whatsapp_settings').doc('follow_up').get();
  if (!snap.exists) return DEFAULT_FOLLOW_UP_SETTINGS;
  const data = snap.data()!;
  return {
    enabled: data.enabled ?? false,
    followUps: data.followUps ?? DEFAULT_FOLLOW_UP_SETTINGS.followUps,
  };
}

export async function updateFollowUpSettings(settings: Partial<FollowUpSettings>): Promise<void> {
  const db = getDb();
  await db.collection('whatsapp_settings').doc('follow_up').set(settings, { merge: true });
}

// ====== Smart In-Window Follow-Up Settings ======
// Drives the AI follow-up engine: free-form messages, in-window only (zero templates).

export type SmartFollowUpSegmentKey = 'cold_silent' | 'details_no_buy' | 'price_ghost' | 'post_sale';

export interface SmartFollowUpSettings {
  enabled: boolean;
  segments: Record<SmartFollowUpSegmentKey, boolean>;
  quietHoursStart: number; // Cairo hour [0-23], inclusive — quiet period start
  quietHoursEnd: number;   // Cairo hour [0-23], exclusive — no sends before this hour
  /**
   * Follow up conversations that were escalated to a human too (safety net for when the human
   * also goes silent). Sensitive escalations (complaint / payment issue) are ALWAYS skipped.
   */
  followUpWhileEscalated: boolean;
  /** Follow up leads with no detectable funnel stage (falls back to the gentle discovery nudge). */
  followUpWithoutStage: boolean;
}

export const DEFAULT_SMART_FOLLOW_UP_SETTINGS: SmartFollowUpSettings = {
  enabled: true,
  segments: { cold_silent: true, details_no_buy: true, price_ghost: true, post_sale: true },
  quietHoursStart: 0,
  quietHoursEnd: 10, // no follow-ups before 10:00 AM Cairo (business opens 10am)
  followUpWhileEscalated: true,
  followUpWithoutStage: true,
};

export async function getSmartFollowUpSettings(): Promise<SmartFollowUpSettings> {
  const db = getDb();
  const snap = await db.collection('whatsapp_settings').doc('smart_follow_up').get();
  if (!snap.exists) return DEFAULT_SMART_FOLLOW_UP_SETTINGS;
  const data = snap.data()!;
  const d = DEFAULT_SMART_FOLLOW_UP_SETTINGS;
  return {
    enabled: data.enabled ?? d.enabled,
    segments: {
      cold_silent: data.segments?.cold_silent ?? d.segments.cold_silent,
      details_no_buy: data.segments?.details_no_buy ?? d.segments.details_no_buy,
      price_ghost: data.segments?.price_ghost ?? d.segments.price_ghost,
      post_sale: data.segments?.post_sale ?? d.segments.post_sale,
    },
    quietHoursStart: data.quietHoursStart ?? d.quietHoursStart,
    quietHoursEnd: data.quietHoursEnd ?? d.quietHoursEnd,
    followUpWhileEscalated: data.followUpWhileEscalated ?? d.followUpWhileEscalated,
    followUpWithoutStage: data.followUpWithoutStage ?? d.followUpWithoutStage,
  };
}

export async function updateSmartFollowUpSettings(settings: Partial<SmartFollowUpSettings>): Promise<void> {
  const db = getDb();
  await db.collection('whatsapp_settings').doc('smart_follow_up').set(settings, { merge: true });
}

// ====== Task Status Template Map ======
// Maps internal task statuses → approved Meta utility templates.
// Sent automatically (with delay) when a task transitions into the status.

export interface TaskTemplateMap {
  enabled: boolean;
  delayMinutes: number;
  language: string;
  templates: Partial<Record<'in_progress' | 'to_review' | 'submitted' | 'done' | 'revision', string>>;
}

const DEFAULT_TASK_TEMPLATE_MAP: TaskTemplateMap = {
  enabled: true,
  delayMinutes: 5,
  language: 'ar',
  templates: {
    to_review: 'cveeez_task_review',
    submitted: 'cveeez_task_delivered',
  },
};

export async function getTaskTemplateMap(): Promise<TaskTemplateMap> {
  const db = getDb();
  const snap = await db.collection('whatsapp_settings').doc('task_templates').get();
  if (!snap.exists) return DEFAULT_TASK_TEMPLATE_MAP;
  const data = snap.data()!;
  return {
    enabled: data.enabled ?? true,
    delayMinutes: data.delayMinutes ?? 5,
    language: data.language ?? 'ar',
    templates: data.templates ?? DEFAULT_TASK_TEMPLATE_MAP.templates,
  };
}

export async function updateTaskTemplateMap(settings: Partial<TaskTemplateMap>): Promise<void> {
  const db = getDb();
  await db.collection('whatsapp_settings').doc('task_templates').set(settings, { merge: true });
}

// ====== Push Notification Settings ======

export async function updatePushRegistration(
  userId: string,
  fcmToken: string,
): Promise<void> {
  const db = getDb();
  await db.collection('users').doc(userId).update({
    fcmToken,
    fcmTokenUpdatedAt: Timestamp.now(),
  });
}
