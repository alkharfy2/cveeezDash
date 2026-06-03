import { getDb, Timestamp } from './db';

// ====== WhatsApp AI Settings ======

export interface WhatsAppAISettings {
  aiEnabled: boolean;
  autoSendEnabled: boolean;
  customInstructions?: string;
}

export async function getWhatsAppSettings(): Promise<WhatsAppAISettings> {
  const db = getDb();
  const snap = await db.collection('whatsapp_settings').doc('ai').get();
  if (!snap.exists) {
    return { aiEnabled: false, autoSendEnabled: false };
  }
  const data = snap.data()!;
  return {
    aiEnabled: data.aiEnabled ?? false,
    autoSendEnabled: data.autoSendEnabled ?? false,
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
  autoPolicySendEnabled: boolean;
  aiScheduleEnabled: boolean;
  aiScheduleStart: string;
  aiScheduleEnd: string;
  aiScheduleTimezone: string;
}

export async function getDistributionSettings(): Promise<DistributionSettings> {
  const db = getDb();
  const snap = await db.collection('whatsapp_settings').doc('distribution').get();
  if (!snap.exists) {
    return {
      distributionEnabled: false,
      distributionMode: 'load_based',
      hybridIncludeAi: true,
      hybridAiConfidenceThreshold: 0.5,
      autoPolicySendEnabled: true,
      aiScheduleEnabled: false,
      aiScheduleStart: '10:00',
      aiScheduleEnd: '20:00',
      aiScheduleTimezone: 'Africa/Cairo',
    };
  }
  const data = snap.data()!;
  return {
    distributionEnabled: data.distributionEnabled ?? false,
    distributionMode: data.distributionMode ?? 'load_based',
    hybridIncludeAi: data.hybridIncludeAi ?? true,
    hybridAiConfidenceThreshold: data.hybridAiConfidenceThreshold ?? 0.5,
    autoPolicySendEnabled: data.autoPolicySendEnabled ?? true,
    aiScheduleEnabled: data.aiScheduleEnabled ?? false,
    aiScheduleStart: data.aiScheduleStart ?? '10:00',
    aiScheduleEnd: data.aiScheduleEnd ?? '20:00',
    aiScheduleTimezone: data.aiScheduleTimezone ?? 'Africa/Cairo',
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

// ====== Window Reopen Settings ======

export interface WindowReopenSettings {
  autoTemplateOnWindowClose: boolean;
  windowCloseTemplateName: string;
  windowCloseTemplateLanguage: string;
  windowCloseMaxRetries: number;
  windowCloseDelayMinutes: number;
  proactiveBeforeCloseHours: number;
}

const DEFAULT_WINDOW_REOPEN_SETTINGS: WindowReopenSettings = {
  autoTemplateOnWindowClose: true,
  windowCloseTemplateName: 'cveeez_returning_client',
  windowCloseTemplateLanguage: 'ar',
  windowCloseMaxRetries: 1,
  windowCloseDelayMinutes: 30,
  proactiveBeforeCloseHours: 2,
};

export async function getWindowReopenSettings(): Promise<WindowReopenSettings> {
  const db = getDb();
  const snap = await db.collection('whatsapp_settings').doc('window').get();
  if (!snap.exists) return DEFAULT_WINDOW_REOPEN_SETTINGS;
  const data = snap.data()!;
  return {
    autoTemplateOnWindowClose: data.autoTemplateOnWindowClose ?? true,
    windowCloseTemplateName: data.windowCloseTemplateName ?? 'cveeez_returning_client',
    windowCloseTemplateLanguage: data.windowCloseTemplateLanguage ?? 'ar',
    windowCloseMaxRetries: data.windowCloseMaxRetries ?? 1,
    windowCloseDelayMinutes: data.windowCloseDelayMinutes ?? 30,
    proactiveBeforeCloseHours: data.proactiveBeforeCloseHours ?? 2,
  };
}

export async function updateWindowReopenSettings(settings: Partial<WindowReopenSettings>): Promise<void> {
  const db = getDb();
  await db.collection('whatsapp_settings').doc('window').set(settings, { merge: true });
}

// ====== Smart In-Window Follow-Up Settings ======
// Drives the AI follow-up engine: free-form messages, in-window only (zero templates).

export type SmartFollowUpSegmentKey = 'cold_silent' | 'details_no_buy' | 'price_ghost' | 'post_sale';

export interface SmartFollowUpSettings {
  enabled: boolean;
  segments: Record<SmartFollowUpSegmentKey, boolean>;
  quietHoursStart: number; // Cairo hour [0-23], inclusive — quiet period start
  quietHoursEnd: number;   // Cairo hour [0-23], exclusive — no sends before this hour
}

export const DEFAULT_SMART_FOLLOW_UP_SETTINGS: SmartFollowUpSettings = {
  enabled: true,
  segments: { cold_silent: true, details_no_buy: true, price_ghost: true, post_sale: true },
  quietHoursStart: 0,
  quietHoursEnd: 10, // no follow-ups before 10:00 AM Cairo (business opens 10am)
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
