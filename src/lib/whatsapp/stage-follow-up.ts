import { evaluateSuppression } from '../gateway/suppression-policy';
import { z } from 'zod';
import { isOfferLive, type BrandOffer } from '../brands/knowledge';
import { pipelineStage, CLASSIFIED_SOURCES, type StageableConversation } from './pipeline-stage';

/**
 * «بيفكر» follow-ups (owner decision Oct-11 2026): a customer the moderator classified «بيفكر» gets ready-made
 * reminders after 12h, 24h, 48h, 4, 8, 16, 30 and 60 days, until they answer or buy. Every text and timing is set per
 * brand from the dashboard; the brand starts OFF so nothing is sent before the owner has read the texts.
 * Safety (owner choice أ): only 10:00–22:00 Cairo, a per-number daily cap shared with the AI and campaigns, and the
 * sequence stops for good when the customer opted out or two sends failed (blocked / gone).
 * Pure module — the cron runner and the settings screen both use it.
 */
export const DEFAULT_STEP_HOURS = [12, 24, 48, 96, 192, 384, 720, 1440];
const DEFAULT_TEXTS = [
  'أهلاً {الاسم} 👋 لو لسه بتفكر ومحتاج أي تفاصيل زيادة، أنا موجود أرد عليك.',
  '{الاسم}، حبيت أطمّن عليك 😊 لو فيه أي حاجة مش واضحة في التفاصيل أو السعر قولّي وأنا أوضّحها.',
  'لو تحب، أقدر أبعتلك أمثلة من شغلنا عشان تشوف بنفسك قبل ما تقرر 👌',
  'أهلاً {الاسم} ☀️ لسه مهتم؟ لو الوقت مش مناسب دلوقتي مفيش مشكلة، قولّي إمتى أكلمك.',
  '{الاسم}، لو حابب نبدأ، بلغني وأنا أرتّب كل حاجة.',
  'أهلاً {الاسم}، بنفكّرك بس إننا موجودين لو احتجت أي حاجة 🙏',
  '{الاسم}، لو لسه محتاج الخدمة قولّي وأنا أخلّصلك كل حاجة بسرعة.',
  'أهلاً {الاسم} 👋 دي آخر رسالة متابعة مننا. لو احتجتنا في أي وقت إحنا موجودين.',
];
export const NAME_PLACEHOLDER = '{الاسم}';

const int = (min: number, max: number, what: string) =>
  z.number({ invalid_type_error: what + ' لازم رقم' }).int(what + ' لازم رقم صحيح').min(min, `${what} من ${min} لـ ${max}`).max(max, `${what} من ${min} لـ ${max}`);
const stepSchema = z.object({
  afterHours: int(1, 24 * 365, 'مدة الخطوة بالساعات'),
  text: z.string().trim().max(1000, 'نص الرسالة طويل').default(''),
  attach: z.enum(['none', 'folder', 'offer']).default('none'),
  folderId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/).optional(),
  pick: z.enum(['random', 'latest']).default('random'),
  offerId: z.string().regex(/^[a-z0-9]{8}$/).optional(),
}).strict().superRefine((s, ctx) => {
  if (s.attach !== 'offer' && s.text.length < 2) ctx.addIssue({ code: 'custom', path: ['text'], message: 'نص الرسالة فاضي' });
  if (s.attach === 'folder' && !s.folderId) ctx.addIssue({ code: 'custom', path: ['folderId'], message: 'اختار فولدر الصور' });
  if (s.attach === 'offer' && !s.offerId) ctx.addIssue({ code: 'custom', path: ['offerId'], message: 'اختار العرض' });
});
export type FollowUpStep = z.infer<typeof stepSchema>;
export const stageFollowUpSchema = z.object({
  enabled: z.boolean(),
  onReply: z.enum(['restart', 'stop']).default('restart'),
  steps: z.array(stepSchema).min(1, 'لازم خطوة واحدة على الأقل').max(12, 'أقصى حاجة 12 خطوة').refine(s => s.every((x, i) => i === 0 || x.afterHours > s[i - 1].afterHours), 'كل خطوة لازم تيجي بعد اللي قبلها'),
  startHour: int(0, 23, 'ساعة البداية'),
  endHour: int(1, 24, 'ساعة النهاية'),
  dailyCapPerNumber: int(1, 80, 'العدد اليومي لكل رقم'),
  minGapMinutes: int(1, 120, 'الفاصل بالدقايق'),
}).strict().refine(c => c.endHour > c.startHour, 'ساعة النهاية لازم بعد ساعة البداية');
export type StageFollowUpConfig = z.infer<typeof stageFollowUpSchema>;

export const DEFAULT_STAGE_FOLLOW_UP: StageFollowUpConfig = {
  enabled: false,
  onReply: 'restart',
  steps: DEFAULT_STEP_HOURS.map((afterHours, i) => ({ afterHours, text: DEFAULT_TEXTS[i], attach: 'none', pick: 'random' })),
  startHour: 10,
  endHour: 22,
  dailyCapPerNumber: 30,
  minGapMinutes: 3,
};

/** Stored (possibly partial / invalid) settings → a complete, valid object. Invalid stored settings fall back OFF. */
export function normalizeStageFollowUp(raw: unknown): StageFollowUpConfig {
  if (!raw || typeof raw !== 'object') return DEFAULT_STAGE_FOLLOW_UP;
  const parsed = stageFollowUpSchema.safeParse({ ...DEFAULT_STAGE_FOLLOW_UP, ...(raw as object) });
  return parsed.success ? parsed.data : { ...DEFAULT_STAGE_FOLLOW_UP, enabled: false };
}

/** «{الاسم}» → the customer's first name; a nameless customer reads naturally («أهلاً 👋 …»). */
export function renderFollowUpText(text: string, clientName: unknown): string {
  const raw = typeof clientName === 'string' ? clientName.trim() : '';
  const first = raw && !/^[+\d\s()-]+$/.test(raw) && !raw.includes('بلا رقم') ? raw.split(/\s+/)[0] : '';
  if (first) return text.replaceAll(NAME_PLACEHOLDER, first).trim();
  return text.replaceAll(' ' + NAME_PLACEHOLDER, '').replaceAll(NAME_PLACEHOLDER, '').replace(/^[،,\s]+/, '').replace(/ {2,}/g, ' ').trim();
}

/** Per-conversation progress, stored on the conversation as `stageFollowUp`. */
export interface FollowUpState { anchorMs: number; sent: number; lastSentAt: number; sendStartedAt?: number; failures: number; done: boolean }

type Conv = {
  stageOverride?: unknown; stageSource?: unknown; optedOut?: unknown; ownerLocked?: unknown;
  lastMessageAt?: unknown; lastMessageDirection?: unknown; stageFollowUp?: Partial<FollowUpState> | null;
  [field: string]: unknown;
};
function ms(v: unknown): number {
  if (typeof v === 'number') return v;
  if (v instanceof Date) return v.getTime();
  const t = v as { toMillis?: () => number; seconds?: number; _seconds?: number } | null | undefined;
  if (typeof t?.toMillis === 'function') return t.toMillis();
  return typeof t?.seconds === 'number' ? t.seconds * 1000 : typeof t?._seconds === 'number' ? t._seconds * 1000 : 0;
}
const H = 3_600_000;
/** Old states lack a send start, so keep their 30-second allowance for replies during delivery. */
const REPLY_IN_FLIGHT_MS = 30_000;

/**
 * `dueAt` is stored on the conversation as `stageFollowUpDueAt` and is what the cron queries, so a run reads only the
 * threads that may be due. It may be EARLY (a newer message moves the real due time later — the run then recomputes)
 * but never late; `null` takes the thread out of the sequence until it is classified «بيفكر» again.
 */
export type FollowUpDecision =
  | { send: true; step: number; anchorMs: number; state: FollowUpState }
  | { send: false; reason: string; state?: FollowUpState; dueAt: number | null };

const stepGap = (config: StageFollowUpConfig, step: number) =>
  (config.steps[step].afterHours - (step > 0 ? config.steps[step - 1].afterHours : 0)) * H;

/**
 * Which step (if any) is due now. The anchor is the last real message: a reply from the customer or a moderator after
 * our last reminder restarts the sequence from step 1. Steps keep their own spacing even when a conversation is
 * classified late, so an old thread never gets several reminders in a row.
 * Only a moderator's (or the AI's 48-hour) «بيفكر» counts: 245 official-line threads carry a `thinking` written by an old leads migration.
 */
export function nextFollowUp(conv: Conv, config: StageFollowUpConfig, now: number): FollowUpDecision {
  if (conv.stageOverride !== 'thinking' || !CLASSIFIED_SOURCES.includes(String(conv.stageSource))) return { send: false, reason: 'not_thinking', dueAt: null };
  if (evaluateSuppression(conv as Record<string, unknown>).suppressed) return { send: false, reason: 'opted_out', dueAt: null };
  // A registered sale beats the classification (pipeline-stage.ts) — a buyer is never reminded.
  if (conv.ownerLocked === true || pipelineStage(conv as StageableConversation, now) === 'sold') return { send: false, reason: 'sold', dueAt: null };
  // A paused conversation or one handed to a human (escalated) gets no automation — rechecked later, not dropped.
  if (conv.aiPaused === true || conv.escalated === true) return { send: false, reason: 'paused_or_escalated', dueAt: now + 6 * H };
  const lastAt = ms(conv.lastMessageAt);
  if (!lastAt) return { send: false, reason: 'no_messages', dueAt: null };
  const prev = conv.stageFollowUp;
  const reset = !prev || !prev.lastSentAt || lastAt > (prev.lastSentAt ?? 0) + 1000;
  const state: FollowUpState = reset
    ? { anchorMs: lastAt, sent: 0, lastSentAt: 0, failures: prev?.failures ?? 0, done: false }
    : { anchorMs: prev.anchorMs ?? lastAt, sent: prev.sent ?? 0, lastSentAt: prev.lastSentAt ?? 0, ...(prev.sendStartedAt === undefined ? {} : { sendStartedAt: prev.sendStartedAt }), failures: prev.failures ?? 0, done: prev.done === true };
  // lastSentAt is written after the send returns, so a reply that landed while it was in flight counts too.
  if (config.onReply === 'stop' && (prev?.sent ?? 0) > 0 && prev?.lastSentAt && ms(conv.lastInboundAt) > (prev.sendStartedAt ?? (prev.lastSentAt - REPLY_IN_FLIGHT_MS))) {
    return { send: false, reason: 'customer_replied', state: { ...state, ...prev, done: true }, dueAt: null };
  }
  if (state.failures >= 2) return { send: false, reason: 'send_failures', state, dueAt: null };
  // The customer's last message is still unanswered → that is a moderator's job, a reminder would hide it. Checked
  // whether or not the anchor moved (a reply landing within the 1-second tolerance must still block). Any answer comes
  // after now, so step 1 cannot fall due before now + its delay.
  if (conv.lastMessageDirection !== 'outbound') return { send: false, reason: 'customer_waiting', state, dueAt: now + config.steps[0].afterHours * H };
  if (state.done || state.sent >= config.steps.length) return { send: false, reason: 'sequence_done', state: { ...state, done: true }, dueAt: null };
  const step = state.sent;
  const due = Math.max(state.anchorMs + config.steps[step].afterHours * H, state.lastSentAt ? state.lastSentAt + stepGap(config, step) : 0);
  if (now < due) return { send: false, reason: 'not_due', state, dueAt: due };
  return { send: true, step, anchorMs: state.anchorMs, state };
}

/** When the step after a successful send falls due (`null` = that was the last one). */
export function dueAfterSend(anchorMs: number, sentStep: number, sentAt: number, config: StageFollowUpConfig): number | null {
  const next = sentStep + 1;
  if (next >= config.steps.length) return null;
  return Math.max(anchorMs + config.steps[next].afterHours * H, sentAt + stepGap(config, next));
}

/** Inside the brand's sending hours (Cairo)? */
export function inSendingHours(cairoHour: number, config: StageFollowUpConfig): boolean {
  return cairoHour >= config.startHour && cairoHour < config.endHour;
}

export type FollowUpMessage =
  | { kind: 'skip'; reason: string }
  | { kind: 'text'; text: string; note?: string }
  | { kind: 'image'; text: string; imageUrl: string; fileName: string; mimeType: string };

export function composeFollowUpMessage(step: FollowUpStep, ctx: {
  clientName: unknown; nowMs: number; offers: BrandOffer[];
  folderImages?: { url: string; fileName: string; mimeType: string }[];
  random?: () => number;
}): FollowUpMessage {
  const text = renderFollowUpText(step.text, ctx.clientName);
  if (step.attach === 'none') return { kind: 'text', text };
  if (step.attach === 'folder') {
    const images = ctx.folderImages ?? [];
    if (!images.length) return { kind: 'text', text, note: 'folder_empty' };
    const index = step.pick === 'latest' ? 0 : Math.max(0, Math.min(images.length - 1, Math.floor((ctx.random ?? Math.random)() * images.length)));
    const image = images[index];
    return { kind: 'image', text, imageUrl: image.url, fileName: image.fileName, mimeType: image.mimeType };
  }
  const offer = ctx.offers.find(o => o.id === step.offerId);
  if (!offer || !isOfferLive(offer, ctx.nowMs)) return text.length >= 2
    ? { kind: 'text', text, note: 'offer_not_live' } : { kind: 'skip', reason: 'offer_not_live' };
  const message = [text, renderFollowUpText(offer.text, ctx.clientName)].filter(Boolean).join('\n\n');
  if (!offer.imageUrl) return { kind: 'text', text: message };
  const fileName = new URL(offer.imageUrl).pathname.split('/').pop() || 'offer.jpg';
  const ext = fileName.split('.').pop()?.toLowerCase();
  const mimeType = ({ png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml' } as Record<string, string>)[ext ?? ''] || 'image/jpeg';
  return { kind: 'image', text: message, imageUrl: offer.imageUrl, fileName, mimeType };
}
