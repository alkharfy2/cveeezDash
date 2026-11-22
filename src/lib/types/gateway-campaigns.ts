import type { Timestamp } from 'firebase-admin/firestore';

/**
 * حملات واتساب على البوابة (WAHA) — الأنواع.
 *
 * ⚠️ دي أول ميزة **بتبدأ محادثة** على أرقام البوابة بدل ما ترد على واحدة قايمة.
 * خطة البوابة الأصلية كاتبة «no broadcasts from these numbers» كقاعدة ذهبية،
 * والقرار اتاخد يوم 6 سبتمبر 2026 بكسرها عن قصد مع طبقة حراسة كاملة.
 * التفاصيل والمبررات في `GATEWAY_CAMPAIGNS_PLAN.md`.
 *
 * الحملات ليها مجموعاتها الخاصة (`gateway_campaigns*`) — عمرها ما تكتب على
 * `whatsapp_*` ولا على `broadcasts` (دي بتاعة القوالب الرسمية من Meta).
 */

export type GatewayCampaignStatus =
  | 'draft'      // بيتكتب، مفيش مستلمين لسه
  | 'ready'      // المستلمين اتبنوا، مستني ضغطة «شغّل»
  | 'running'
  | 'paused'     // وقف بإيد المستخدم — يكمل من مكانه
  | 'halted'     // وقف أوتوماتيك بسبب فشل متكرر — محتاج تدخل
  | 'completed'
  | 'cancelled';

export type GatewayCampaignMode = 'single' | 'rotate';

/** شريحة الجهة حسب قوة الدليل إنها كلمتنا فعلاً — بتحدد ترتيب الإرسال. */
export type AudienceTier =
  | 'inbound_last'   // 🟢 العميل آخر واحد بعت — أقوى دليل
  | 'outbound_last'  // 🟡 إحنا آخر واحد بعت
  | 'no_history';    // 🟠 الشات موجود بس مخزنه فاضي — مش عارفين عنه حاجة

/** عرض واحد من عروض الحملة (٣-٤ عروض بتتوزّع بالدور على المستلمين). */
export interface GatewayCampaignVariant {
  id: string;
  /** النص. بيقبل `{{الاسم}}` و`{{اللقب}}` وبدائل `[أ|ب|ج]` وبلوكات اختيارية `((...))`. */
  text: string;
  /** «أزرار» نصية مرقّمة — أزرار واتساب الحقيقية مهجورة في WAHA وبتفشل. */
  buttons: string[];
  /** صورة تخص العرض ده وحده (تغلب صورة الحملة العامة). */
  imageUrl?: string | null;
}

export interface GatewayCampaignPacing {
  /** أقل فجوة بين رسالتين على مستوى الفليت كله (ثواني). */
  minGapSec: number;
  maxGapSec: number;
  /** سقف الإرسال اليومي للرقم الواحد — **مشترك مع سقف الـAI** على نفس العدّاد. */
  perNumberDailyCap: number;
  /** أقل فجوة بين رسالتين على **نفس الرقم** (ثواني) — حماية من التسارع. */
  perNumberMinGapSec: number;
  /** ساعات القاهرة المسموح فيها بالإرسال (شامل البداية، غير شامل النهاية). */
  allowedHours: { start: number; end: number };
  /** أيام الأسبوع المسموحة (0=الأحد … 6=السبت). فاضية = كل الأيام. */
  allowedWeekdays?: number[];
}

/** مصدر الجمهور: شاتات البوابة نفسها، ولا محادثات القناة الرسمية (رسايل أولى). */
export type CampaignAudienceSource = 'gateway' | 'official_first_contact';

export interface GatewayCampaignAudienceFilter {
  /**
   * الافتراضي `gateway`. `official_first_contact` = ناس كلّموا القناة الرسمية
   * وعمرهم ما كلّموا رقم البوابة — **نوع خطر مختلف**، شوف `campaign-first-contact.ts`.
   */
  source?: CampaignAudienceSource;
  /** سقف يومي منفصل للرسايل الأولى لكل رقم — **بره** السقف العادي. */
  firstContactDailyCap?: number;
  /** ليبلات الأرقام (63/99/501/38) — **مش** أسماء الجلسات، عشان الجلسات القديمة تتلم كمان. */
  numberLabels: string[];
  /** الشرايح المسموح بيها. فاضية = كلها. */
  tiers?: AudienceTier[];
  /** سقف زمني اختياري لآخر نشاط بالأيام. `null` = **كل التاريخ** (قرار ق5). */
  lastActivityDays?: number | null;
  /** سقف عدد المستلمين في الحملة الواحدة. */
  maxRecipients: number;
  /** يضم الجهات اللي WAHA شايفها ومش موجودة في Firestore (الأغلبية على 38). */
  includeUnimported: boolean;
}

export interface GatewayCampaignStats {
  total: number;
  pending: number;
  sent: number;
  failed: number;
  skipped: number;
  replied: number;
  optedOut: number;
}

/**
 * عدّادات **لكل رقم** جوّه الحملة — مصدر مؤشر خطر الحظر والإيقاف التلقائي.
 *
 * لازم تبقى لكل رقم مش للحملة كلها: الحظر بينزل على الرقم. حملة 19 سبتمبر كان
 * فيها رقم (501) بعت 280 رسالة وصفر رد و12% مـوصلتش، ورقم تاني (63) 5% ردود —
 * المتوسط على الحملة كلها كان بيخبّي الرقم اللي بيموت.
 */
export interface CampaignNumberStats {
  /** ليبل الرقم (63/99/…) زي ما بيتعرض. */
  label: string;
  sent: number;
  replied: number;
  /** اتسلّمت للجهاز (ack ≥ 2) بعد مهلة السماح. */
  delivered: number;
  /** فضلت علامة واحدة بعد مهلة السماح — غالبًا بلوك. */
  undelivered: number;
  /** مستلمين قالوا «قف» **بعد** ما وصلتهم رسالة الحملة. */
  stops: number;
}

export interface GatewayCampaign {
  id: string;
  name: string;
  status: GatewayCampaignStatus;
  brandId: string;
  mode: GatewayCampaignMode;
  /** أسماء جلسات WAHA بترتيب الدوران (الحيّة فقط). */
  sessions: string[];
  /** دور مين دلوقتي في العجلة الدوارة. */
  rotationIndex: number;

  variants: GatewayCampaignVariant[];
  /** ألقاب بتتبدّل: «حضرتك» / «يا فندم» / «سيادتك». */
  salutations: string[];
  imageUrl?: string | null;

  pacing: GatewayCampaignPacing;
  audience: GatewayCampaignAudienceFilter;
  stats: GatewayCampaignStats;

  createdBy: string;
  createdByName?: string | null;
  createdAt: Timestamp;
  builtAt?: Timestamp | null;
  startedAt?: Timestamp | null;
  finishedAt?: Timestamp | null;
  haltedReason?: string | null;
  /** سبب آخر نبضة — تشخيص «ليه الحملة واقفة» في الواجهة. */
  lastTickReason?: string | null;
  lastTickAt?: Timestamp | null;

  /** عدّادات لكل رقم، مفتاحها `numberStatsKey(label)`. */
  numberStats?: Record<string, CampaignNumberStats>;
  /** اتحسبت من المستلمين مرة واحدة (للحملات اللي اتبنت قبل العدّادات). */
  numberStatsAt?: Timestamp | null;
  /**
   * نسخة من `numberStats` لحظة آخر تشغيل/استئناف. الإيقاف التلقائي بيحكم على
   * **الفرق** من اللحظة دي — وإلا حملة وقفت بسبب رقم وحش كانت هتقف تاني بعد
   * ثانية من الاستئناف، والاستئناف يبقى مستحيل.
   */
  riskBaseline?: Record<string, Partial<CampaignNumberStats>> | null;
  riskBaselineAt?: Timestamp | null;
  /**
   * أرقام كانت خارج واتساب لحظة الاستئناف — الأدمن شافها وقرر يكمّل. المحرّك
   * بيتخطاها بدل ما يوقف الحملة، ولو رجعت بتتشال من هنا فخروجها تاني يوقف.
   */
  knownDownLabels?: string[];
  /** أرقام اتشالت من الحملة بالتعديل — مستلميها المستنيين اتخطوا. */
  removedNumberLabels?: string[];
  editedAt?: Timestamp | null;
  editedByName?: string | null;
  editCount?: number;
}

export type GatewayCampaignRecipientStatus =
  | 'pending'
  | 'sending'   // محجوز ذرّيًا — بيمنع الإرسال المكرر لو الكرون اتنده مرتين
  | 'sent'
  | 'failed'
  | 'skipped';

export interface GatewayCampaignRecipient {
  id: string;
  campaignId: string;
  /** مفتاح محادثة البوابة (`{session}__{phone}` أو `{session}__lid_{digits}`). */
  conversationId: string;
  /** وجهة الإرسال الفعلية: رقم مجرّد أو عنوان `<digits>@lid`. */
  address: string;
  /** الرقم لو معروف — بيستخدم في الـdedup والاستثناءات. `null` لعملاء الـlid. */
  phone: string | null;
  /** الاسم بعد التنضيف. `null` معناها **متكتبش اسم** بدل ما نحط حشو. */
  name: string | null;
  /** اسم الجلسة اللي هتبعت — بيتحدد وقت البناء. */
  sessionAssigned: string;
  /** ليبل الرقم (63/99/…) — بيستخدم للإصلاح لو الجلسة اتغيّر اسمها. */
  numberLabel?: string;
  /** رسالة أولى: العميل عمره ما كلّم الرقم ده. بتفرض سطر تعريف + سقف منفصل. */
  isFirstContact?: boolean;
  tier: AudienceTier;
  variantIndex: number;
  salutationIndex: number;
  /** بذرة ثابتة عشان المعاينة تطابق اللي هيتبعت بالحرف. */
  seed: string;
  status: GatewayCampaignRecipientStatus;
  skipReason?: string | null;
  error?: string | null;
  providerMessageId?: string | null;
  sentAt?: Timestamp | null;
  repliedAt?: Timestamp | null;
  /** قال «قف» بعد ما وصلته الرسالة — بيتعدّ مرة واحدة في `numberStats.stops`. */
  stoppedAt?: Timestamp | null;
}

/** صف واحد من `/chats/overview` بعد التطبيع. */
export interface WahaChatOverviewRow {
  /** العنوان الكامل زي ما WAHA رجّعه: `<digits>@c.us` أو `<digits>@lid`. */
  chatId: string;
  name: string | null;
  lastMessageTs: number | null; // ثواني (زي WAHA)
  lastMessageFromMe: boolean | null;
  isGroup: boolean;
  archived: boolean;
  unreadCount: number;
}

/** جهة مرشّحة بعد الدمج والفلترة — لسه **مش** مستلم، لازم مراجعة. */
export interface CampaignAudienceEntry {
  conversationId: string;
  address: string;
  phone: string | null;
  name: string | null;
  /** الاسم الخام قبل التنضيف — بيتعرض في شاشة المراجعة عشان الأدمن يحكم. */
  rawName: string | null;
  sessionAssigned: string;
  numberLabel: string;
  tier: AudienceTier;
  lastActivityMs: number | null;
  /** موجود في Firestore أصلاً ولا جهة مستوردة من WAHA بس. */
  known: boolean;
}

/** سبب استبعاد جهة — بيتعرض مجمّعًا في المعاينة عشان الأدمن يفهم الأرقام. */
export type AudienceExclusionReason =
  | 'sanad'
  | 'group_or_broadcast'
  | 'own_company_number'
  | 'opted_out'
  | 'active_recently'
  | 'campaign_recently'
  | 'staff_number'
  | 'open_task'
  | 'tier_filtered'
  | 'stale_activity'
  | 'duplicate'
  | 'no_address'
  | 'over_cap';

export interface CampaignAudienceResult {
  entries: CampaignAudienceEntry[];
  /** عدد المستبعدين لكل سبب — مجاميع، من غير أي PII. */
  excluded: Record<AudienceExclusionReason, number>;
  /** إجمالي اللي اتفحص قبل الفلترة. */
  scanned: number;
  /** مصادر ما ردّتش (مثلاً WAHA واقع) — عشان مانعرضش «صفر» كأنه حقيقة. */
  warnings: string[];
}
