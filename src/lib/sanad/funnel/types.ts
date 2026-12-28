/**
 * Sanad Phase F — the funnel's shared contract (PLAN.md v1.4 §4 Phase F, DECISIONS #25–#31).
 *
 * The conversation engine is transport-free: the staff simulator (`sim`) feeds it first, gateway number 99
 * (`gateway`, Phase E) second. The engine never sends, stores or calls a provider itself — every side effect
 * goes through `FunnelServices`, and every write is returned in `StepResult` for the runner to commit.
 *
 * Rules the types encode:
 *  • Consent comes before any AI processing (F1): before `state.consent` is set, nothing is transcribed or
 *    extracted; files that arrive early wait in `cvParts`.
 *  • One free preview per number (F2/F4): `claimExtraction` claims it atomically before the first paid call.
 *  • A fact counts only once confirmed (F3): extraction yields `confirmed: false`; «1 صح» confirms.
 *  • Customer data reaches only budgeted, non-training providers (S6). Only extraction of built-in
 *    synthetic CV fixtures uses the `public` data class; corrections always use `customer`.
 */
import { DEFAULT_FREE_PREVIEW_LIMITS, type PaymentMethod, type PaymentMethodId } from '../plans/types';
import type { OfferTerms } from '../plans/config';
import type { ReceiptFacts } from '../plans/receipt';
import type { BudgetPool } from '../budget/ledger';
import type { DutyChoice, MasterCv, UnappliedEdit } from '../cv/types';
import type { MasterGap } from '../cv/gaps';
import type { AddGuideSection } from './grammar';
import type { OpenAsk } from './open-ask';
import type { SalesAnswer, SalesQuestion } from './sales-answer';
import type { Governorate, Metro } from '../jobs/places';
import type { PostGender } from '../match/post-identity';
import type { SanadRoleId, SanadTrack } from '../jobs/roles';
import type { SanadCertificateId, SanadSkillId } from '../jobs/vocab';
import type { MilitaryStatus, SanadMatchProfile } from '../match/types';
import type { ChatStyle, FoundJob, GuidedState, JobGuide, PastJob } from './guided-state';
import type { CustomerFile } from './customer-file';
import type { Reading, ReaderInput } from './reader';

export const FUNNEL_STATE_VERSION = 2 as const;
/** Versioned notices: a new wording gets a new id, and records keep the id they were given under. */
export const CONSENT_NOTICE_VERSION = 'consent-v5';
/** The notices that also said «your file goes to companies that hire, and a nameless summary shows on cveeez.net».
 * A yes to an older notice (v2–v4: «used only to find you work», g1: the first guided wording) never puts anybody in the talent pool. */
export const SHARING_NOTICE_VERSIONS = ['consent-v5', 'consent-v5-file', 'consent-v5-details', 'consent-g2'] as const;
export const sharesWithEmployers = (version: string | null | undefined): boolean =>
  (SHARING_NOTICE_VERSIONS as readonly string[]).includes(version ?? '');
export const APPLY_CONSENT_VERSION = 'apply-v1';
export const AUTOPILOT_CONSENT_VERSION = 'autopilot-v1';

export const FUNNEL_LIMITS = {
  pdfMaxBytes: 5 * 1024 * 1024,
  pdfMaxPages: 4,
  maxPhotos: 3,
  imageMaxBytes: 5 * 1024 * 1024,
  voiceMaxSeconds: 120,
  /** Per number, inside its one claimed preview attempt (F2, review W10). */
  maxExtractionAttempts: DEFAULT_FREE_PREVIEW_LIMITS.maxExtractionAttempts,
  /** Per customer per UTC day; no forward allowance config exists yet. */
  maxForwardAttemptsPerDay: 10,
  maxReplacementUploads: DEFAULT_FREE_PREVIEW_LIMITS.maxReplacementUploads,
  maxEditRounds: 3,
  /** Card corrections kept for the master CV, the ones after the last edit round included. */
  maxSavedCorrections: 6,
  /** A typed message shorter than this is not treated as a CV. */
  minCvTextChars: 40,
  maxCvTextChars: 12_000,
  maxCorrectionChars: 1_000,
  /** Text kept from a message received while staff owned the chat (replayed on return). */
  maxHeldTextChars: 4_000,
  /** Owner 5-أ: an outage while building a subscriber's CV is retried every 2 minutes, 3 times, before a hand-off. */
  outageRetryDelayMs: 120_000,
  /** Before a subscription the wait may be hours (2026-12-23: the prepaid AI balance ran out mid-campaign), so the tries spread over a day. */
  leadRetryMinutes: [5, 10, 15, 30, 30, 60, 60, 60, 120, 120, 120, 240, 240, 240] as readonly number[],
  outageRetries: 3,
  /** Audit #12: a master review PDF lost before sending is re-rendered and resent this many times. */
  masterDeliveryResends: 2,
  /** Audit Dec 21: a pending STOP/erasure confirmation expires (a «1» days later must not erase). */
  controlConfirmTtlMs: 24 * 3_600_000,
  /** How long a card shown but not marked sent counts as still on its way. */
  queuedCardMs: 5 * 60_000,
  previewItems: 3,
  /** Unknown replies in one stage before the conversation is handed to a human (E3: "can't classify"). */
  unknownBeforeHandoff: 2,
  /** Free-form questions the model answers for one unpaid customer in 24 h; after that the fixed menu answers (cost, loops). */
  maxAiAnswersPerDay: 12,
  /** Messages of one customer the reader reads in 24 h; then the rules alone (two bots talking to each other). */
  maxReadingsPerDay: 40,
  /** Voice notes heard before the consent, for one customer in 24 h. */
  maxEarlyVoicesPerDay: 10,
  /** Of a post's own text, for an answer about a job they were shown. */
  postDetailChars: 500,
  /** The free search has three different ways to ask before a person is paged (campaign 2026-12-22: 33 handoffs here). */
  unknownBeforeSearchHandoff: 3,
  /** Their own words kept until they agree to the analysis. */
  maxCvDraftChars: 2000,
  /** An onboarding answer that can't be parsed is asked again this many times, then left unknown (null). */
  onboardingRetries: 1,
} as const;

export type TransportId = 'sim' | 'gateway';

// ── Inbound ──────────────────────────────────────────────────────────────────

/** 'pdf' = a one-file CV: PDF or Word .docx; 'file' = any other document (doc, xlsx, …); 'other' = sticker, location, contact card, reaction… */
export type InboundKind = 'text' | 'image' | 'pdf' | 'voice' | 'file' | 'other';

/** A file the transport already put in Sanad's private storage (D1) before the engine runs. */
export interface InboundFile {
  fileId: string;
  mimeType: string;
  bytes: number;
  /** PDFs only: page count read locally; null = unreadable. */
  pages?: number | null;
  /** Audio only: exact duration bound from `audio-duration.ts`; null = a format Sanad refuses. */
  durationBoundSec?: number | null;
}

export interface InboundMessage {
  /**
   * The transport's message id — the idempotency key. Opaque: Phase E passes a keyed hash of the WhatsApp
   * message id, never the raw id (which can contain the phone number); dedup markers and consent records keep it.
   */
  id: string;
  /** Keyed hash of the quoted WhatsApp message key, never a raw provider id. */
  quotedRef?: string;
  atMs: number;
  kind: InboundKind;
  /** Body or caption; '' when there is none. */
  text: string;
  file: InboundFile | null;
  /** The type the sender's app gave the file: known also when it could not be downloaded (`file` is null). */
  mimeType?: string;
  /** The text is a voice note's, heard before the consent: it is read like typed words, and never agrees to anything. */
  spoken?: true;
  /** This voice note could not be heard, and what to say about it. */
  unheard?: string;
  /** When Sanad's newest message reached this customer, as known when the turn started. Absent: the transport does not know. */
  lastShownAtMs?: number;
}

// ── CV and profile ───────────────────────────────────────────────────────────

/** Drop the entire partial line; never turn an unfinished credential into a full one. */
export function truncateCvText(text: string, cap: number): { text: string; truncated: boolean } {
  if (text.length <= cap) return { text, truncated: false };
  const end = text.lastIndexOf('\n', cap);
  return { text: end < 0 ? '' : text.slice(0, end).replace(/\r$/u, ''), truncated: true };
}
/** Something received as (part of) a CV and not yet extracted. */
export interface CvPart {
  kind: 'pdf' | 'image' | 'text' | 'voice_transcript';
  /** Private file id for pdf / image; null for text. */
  fileId: string | null;
  /** Typed text or a voice transcript; null for files. */
  text: string | null;
  truncated?: boolean;
  mimeType: string | null;
  bytes: number;
  pages: number | null;
  inboundId: string;
  atMs: number;
}

export const FACT_TYPES = [
  'role', 'years', 'city', 'education', 'certificate', 'skill', 'employer_current', 'employer_previous',
  'language', 'gender', 'military', 'nationality', 'other',
] as const;
export type FactType = (typeof FACT_TYPES)[number];
export type FactSource = 'cv_pdf' | 'cv_image' | 'cv_text' | 'voice' | 'customer_edit' | 'onboarding';

/** `{id, type, valueAr, valueEn?, source}` (F2). The confirmed Arabic value is the truth for Phase I. */
export interface Fact {
  /** 'f1', 'f2', … unique inside one profile. */
  id: string;
  type: FactType;
  /** ≤ 300 chars; what the customer sees and confirms. */
  valueAr: string;
  /** Generated lazily, only when an English post is matched (Phase I) — never at extraction. */
  valueEn?: string;
  source: FactSource;
  confirmed: boolean;
}

/** What extraction (and each correction) returns, after code post-processing. */
export interface ExtractedProfile {
  /** null: the person is not an accountant or engineer — Sanad doesn't serve them yet. */
  track: SanadTrack | null;
  /** 0–4 canonical roles of `track` (S10); [0] is the main role. */
  roleIds: SanadRoleId[];
  /** Years of relevant experience, 0–50. */
  years: number | null;
  /** The place as written in the CV (≤ 80 chars). */
  cityText: string | null;
  /** From `resolvePlace(cityText)` — by code, never taken from the model. */
  governorate: Governorate | null;
  metro: Metro | null;
  gender: 'male' | 'female' | null;
  militaryStatus: MilitaryStatus | null;
  /** ISO 3166 alpha-2, upper case. */
  nationality: string | null;
  certificates: SanadCertificateId[];
  skills: SanadSkillId[];
  currentEmployer: string | null;
  /** One line for the card «انت: …» (≤ 200 chars). */
  summaryAr: string;
  facts: Fact[];
}

// ── State ────────────────────────────────────────────────────────────────────

/** Temporary menu choices only. Never used as confirmed CV facts. */
export interface JobSearch {
  remoteOnly?: boolean;
  field: { track: SanadTrack; roleId: SanadRoleId | null };
  place: { governorate: Governorate | null; metro: Metro | null };
  /** «أي حاجة» / a first job: search the fields that take beginners, not one field. */
  any?: boolean;
  /** Fields they ruled out («غير التسويق والمبيعات»). */
  excluded?: SanadTrack[];
  /** Working languages they said they have, and «عربي بس». */
  languages?: SanadSkillId[];
  arabicOnly?: boolean;
  avoid?: Avoid;
  /** Only from their own words («عايزة شغل», «أنا راجل»), never from the name: a list leaves out posts for the other one. */
  gender?: PostGender;
}
/** Work the customer turned down in their own words. It never comes back unless they ask for it. */
export interface Avoid { tracks?: SanadTrack[]; roleIds?: SanadRoleId[]; /** Titles that ask for English. */ english?: boolean }
export type JobSuggestion = Pick<PreviewItem, 'titleAr' | 'roleAr' | 'employerAr' | 'placeAr' | 'onlyFor'> & Partial<Pick<PreviewItem, 'vacancyId'>> & {
  /** Nothing in their area: the same field in Greater Cairo, said so in the message. */
  elsewhere?: boolean;
  /** #165: not there either: the nearest governorates that have it. Always together with `elsewhere`. */
  farther?: boolean;
  /** The ad itself, only for a guided list. */
  found?: FoundJob };

export type FunnelStage =
  | 'new'          // nothing handled yet
  | 'routing'      // asked «بتدوّر على شغل ولا عايز تعمل CV؟»
  | 'job_search'   // public suggestions before CV processing consent
  | 'consent'      // consent notice sent
  | 'awaiting_cv'  // consent given, waiting for a CV
  | 'collecting'   // photos arriving; waiting for more or «1»
  | 'card'         // profile card shown: «1 صح / 2 عدّل»
  | 'editing'      // asked what to change
  | 'paywall'      // after the preview (or a preview used before): canned replies only (F6)
  | 'onboarding'   // paid: F7 questions
  | 'cv_review'    // paid: explicit approval of the current master PDF
  | 'active'       // paid, onboarding done — Phases H/J take over
  | 'refused'      // processing consent refused
  | 'confirming_control' // long text mentioned STOP/erasure; proactive sends pause until the next reply
  | 'stopped'      // STOP
  | 'erased';      // «امسح بياناتي»

export type HandoffReason =
  | 'moderator'          // a human replied while Sanad held the chat
  | 'human_request'      // the customer explicitly asked to speak to a person
  | 'ad_lead'            // a CVeeez ad conversation: sales, no Sanad message (F1, V3)
  | 'cv_request'         // wants a CV made (E3)
  | 'linkedin_request'   // wants a LinkedIn profile made or fixed
  | 'both'               // «الاتنين»
  | 'no_cv'              // «معنديش CV»
  | 'price_cv'           // «بكام» before routing — a CV price question
  | 'mixed'              // job seeking and CV interest in one message
  | 'no_track'           // not an accountant or engineer
  | 'subscribe'          // «اشترك» (F5) — never to the sales AI (V2)
  | 'price'              // Sanad price asked and no price text configured
  | 'payment'            // «دفعت», «ازاي ادفع», «محدش رد», a payment method (V4)
  | 'paywall_media'      // an image / file / voice in paywall mode — maybe a receipt
  | 'distress'           // talks of dying or of hurting themselves: a person, first
  | 'unclassified'       // repeated replies Sanad can't classify
  | 'edit_rounds'        // edit rounds used up
  | 'master_edit_failed'
  | 'master_edit_unclear'
  | 'extraction_failed'  // the CV couldn't be read within the allowed attempts
  | 'master_pdf_gate'
  | 'preview_failed';    // the preview couldn't be built

export const ONBOARDING_STEPS = [
  'residency', 'restrict', 'military', 'notice', 'salary', 'current_employer', 'excluded', 'apply_consent',
] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];
export type NoticePeriod = 'immediate' | 'two_weeks' | 'one_month' | 'more';

/** `undefined` = not asked yet; `null` = asked, still unknown (Phase H asks again and blocks allocation). */
export interface OnboardingAnswers {
  residency?: { governorate: Governorate | null; metro: Metro | null; text: string } | null;
  restrictToGovernorate?: boolean | null;
  militaryStatus?: MilitaryStatus | null;
  noticePeriod?: NoticePeriod | null;
  salaryFloorEgp?: number | null;
  currentEmployer?: string | null;
  excludedEmployers?: string[] | null;
}

export interface InterviewQuestionId { gapKey: string; atMs: number }
export interface QuestionDispatch {
  reminderTurnKey?: string; reminderRef?: string;
  atMs: number; inboundId: string | null; index?: number; sentAtMs?: number; messageRef?: string;
  /** A re-sent notice keeps when the first one was delivered and the refs of the earlier sends (campaign 2026-12-21). */
  firstSentAtMs?: number; priorRefs?: string[];
  /** When its newest delivered copy arrived, kept while the next copy is on its way: which of two numbered lists is the lower one. */
  lastSentAtMs?: number;
}

export interface OnboardingState {
  question?: QuestionDispatch | null;
  step: OnboardingStep;
  retries: number;
  answers: OnboardingAnswers;
}

export interface ConsentSnapshot {
  version: string;
  atMs: number;
  inboundId: string;
  /** The normalised reply that matched the grammar («موافق», «1») — never free text. */
  reply: string;
}

export interface FunnelState {
  version: typeof FUNNEL_STATE_VERSION;
  stage: FunnelStage;
  /** Scope is the current directory lookup only. Never a CV, application or messaging grant. */
  jobSearch?: (Partial<JobSearch> & { offeredFor?: SanadTrack; noticeAtMs?: number;
    /** The one-line privacy note was sent (campaign 2026-12-22); the older `noticeAtMs` promised «مش موافق» = erase. */
    infoAtMs?: number;
    /** What Sanad is, and that the daily service is paid, was said in full once. */
    introduced?: boolean;
    /** The numbered fields menu: a bare digit counts only after it was delivered. */
    menu?: QuestionDispatch | null;
    /** They were told there is no home work in their field; a city after that means on-site is fine. */
    remoteNone?: boolean;
    /** Told that this field opened, and nothing of it shown yet (#165): «تمام» runs the search. */
    unseen?: true;
    /** They said no to the analysis under this list: its question is asked once more, not under every message. */
    declined?: true;
    /** The talent-network referral was sent: the next outside field gets the short answer. */
    outside?: boolean;
    /** «هندسة إيه؟» was asked once; a second vague answer searches all engineering. */
    kindAsked?: boolean;
    /** The vacancy read failed: their next message runs the same search again. */
    retry?: boolean; /** The one-line answers they heard in this search: each once, then the message counts as not understood. */ told?: ('field' | 'place' | 'near' | 'wait')[];
    /** Who the restricted posts of the last list were for: «أنا راجل» under «للسيدات بس» gets a new list. */
    onlyFor?: PostGender[] }) | null;
  /** What they wrote about their work before consent or in short pieces, used as their CV text once they agree. */
  cvDraft?: string | null;
  /** The field they searched in before consent; used when their CV itself names none of the fields Sanad searches. */
  wantedField?: JobSearch['field'] | null;
  /** They searched for work from home before consent: the three free matches put it first. */
  wantedRemote?: boolean;
  /** Said before the card in their own words («عايزة شغل», «أنا راجل»), never read from the name. Searches leave out posts for the other one; it is never a CV fact,
   * and what the confirmed card says wins. */
  heardGender?: PostGender | null;
  /** Their age in their own words, in the classic chat. Under 18 nothing is sold (#185). */
  toldAge?: number | null;
  /** Work they turned down («مش عايز مبيعات», «عربي بس»). */
  avoid?: Avoid | null;
  /** Model answers used in the current 24 h window (absent = none). */
  aiAnswers?: { sinceMs: number; count: number };
  /** «الخطوات بسيطة» was sent at the offer: the next question nobody can read goes to a person, and the next «إزاي» gets the way to pay. */
  toldHowAtMs?: number | null;
  /** What the owner was already told about this chat while Sanad kept it: first alert of the day and how many times it came up. */
  staffTold?: Partial<Record<HandoffReason, { atMs: number; count: number }>>;
  /** The last picture after the payment details that was no transfer. */
  notReceiptAtMs?: number;
  /** The last questions at the offer and what Sanad answered, so an answer never repeats itself. Contacts are removed. */
  /** Our last reply invited «اكتب «CV»» for a CV we write: a bare «CV» right after it asks for that. */
  cvInvited?: boolean;
  salesTalk?: { q: string; a: string; /** The invitation to choose a duration was under it. */ invited?: boolean; /** A hard situation: no invitation follows. */ quiet?: boolean }[];
  /** The field and the city they named at the offer: the next search there starts from them, and the staff note carries them. */
  offerSearch?: Partial<Pick<JobSearch, 'field' | 'place'>> & { /** Told that this field opened, and nothing of it shown yet (#165): their own city is the search, not a complaint about the last one. */ unseen?: true;
    /** The jobs of the last list here: the same ones again are said to be the same, not shown a third time (#170). */ shown?: string[] };
  /** «إيه اللي موقّفك؟» was asked; it is never asked twice. */
  reasonAsked?: boolean;
  /** They said no at the offer (#172): nothing sent there ends in «ابعت 1 أو 2» or asks for the receipt until they ask about the subscription themselves. */
  declined?: boolean;
  /** They called it a fraud, or swore: 1 = answered once, 2 = said goodbye; after that nothing. */
  accused?: 0 | 1 | 2;
  /** A bare «تمام» at the offer was asked «1 ولا 2؟» once; the next one gets the payment details with both prices. */
  planAsked?: boolean;
  /** The last message that asked them to choose at the offer; a «1» or «صح» typed before it arrived answers something else. */
  offerQuestion?: (QuestionDispatch & { version?: string }) | null;
  /** The offer (its `atMs`) for which one such early answer was already passed over in silence. */
  earlyAnswerFor?: number | null;
  /** They were asked to pick another field: their CV or text is outside them. */
  fieldPick?: boolean;
  /** 'human' = a moderator (or the sales flow) has the conversation; Sanad stays silent. */
  owner: 'sanad' | 'human';
  /** Staff simulator: only built-in CV fixture extraction is public; files are refused. */
  synthetic: boolean;
  startedAtMs: number;
  /** Last genuine customer message (F8 clock). Outbound messages, acks and duplicates never move it. */
  lastGenuineInboundMs: number | null;
  /** Consecutive replies the current stage couldn't classify (reset on any recognised reply). */
  unknownCount: number;
  /** The message last counted there: what they wrote before our reply to it could be read is the same misunderstanding. */
  unknownAtMs?: number;
  /** Persisted fallback-menu throttle, independent of recognised replies resetting unknownCount. */
  activeHelpAtMs: number | null;
  gmailConnectLinkAtMs: number | null;
  /** `plan` = the offer they picked, when they said which. `menu` = the payment methods, a numbered list of its own once it was delivered.
   * `choosing` = they have the list and no account yet; `method` = the account they were sent last (#140), `either` = the one number Vodafone Cash and InstaPay share (#145), `explained` = and once more with how to use it. Neither: the older text with every account. */
  payment: { awaitingReceipt: boolean; screenshotAsked: boolean; plan?: 'trial' | 'month'; menu?: (QuestionDispatch & { version?: string }) | null; choosing?: true; method?: PaymentMethodId; either?: true; explained?: true } | null;
  /** What Sanad's last question was, when a bare «اه»/«1» depends on it. */
  awaiting: 'pitch' | 'reason' | null;
  /** `again` = the erasure question went out a second time: its answer needs no proof of delivery. */
  pendingControl?: { kind: 'stop' | 'erasure'; inboundId: string; atMs: number; resumeStage: FunnelStage; again?: true } | null;
  /** When we asked «ابعت 1 للمسح، أو 2 نكمّل». Asking for the erasure once more within the day erases at once. */
  erasureAskedAtMs?: number | null;
  consent: ConsentSnapshot | null;
  /** They asked us not to send their file to companies. The rest of their yes stands (absent = never asked). */
  noSharingAtMs?: number;
  /** The latest processing notice; optional for states written before question fencing. */
  processingNotice?: (QuestionDispatch & { version?: string }) | null;
  cardQuestion?: QuestionDispatch | null;
  /** Received but not yet extracted (before consent, or while photos are being collected). */
  cvParts: CvPart[];
  cvSource: CvPart[] | null;
  master: { status: 'building' | 'awaiting' | 'editing' | 'approved' | 'failed'; version: number | null;
    hash: string | null; offered?: { version: number; hash: string; sentAtMs: number; messageRef?: string; interviewQuestion?: true; questionId?: InterviewQuestionId }; editRounds: number; failures: number;
    unclearEdits?: number; // Absent on older conversations.
    pendingAdd?: AddGuideSection;
    pendingDuties?: { text: string; choices: DutyChoice[] };
    contactChecked?: boolean;
    /** Audit #12: the review PDF was lost before transport (dispatch cancelled it); resent at most twice, then handed off. */
    deliveryLost?: { hash: string; version: number; count: number; atMs: number };
    interviewDone?: boolean;
    interview?: { startedAtMs: number; freshGrad?: boolean; offered: string[]; asked: number; answered: number; skipped: number;
      suggestionsAccepted: number; endedEarly: boolean; reminderSent?: boolean; attempts: number;
      current?: MasterGap; prompt?: string; question?: QuestionDispatch; promptAtMs?: number; promptMessageRef?: string; draft?: string[]; editingSuggestion?: boolean; pendingTasks?: MasterGap;
      /** Audit #23: an over-long answer is taken in two parts for the same question. */
      split?: 'first' | 'second' };
    contactRequest?: { missing: ('email' | 'phone')[]; attempts: number; document: MasterDocument; polished?: true; missingCore?: string[] } } | null;
  /** Latest extraction, with corrections applied. */
  profile: ExtractedProfile | null;
  /** Customer data, bounded like card edit rounds; replayed only into the first extracted master. */
  profileCorrections?: string[];
  masterEmployers?: string[];
  profileConfirmedAtMs: number | null;
  /** Exact demographics displayed on the latest card; absent on legacy cards. */
  profileDemographics?: (Pick<ExtractedProfile, 'gender' | 'militaryStatus' | 'nationality'> & { confirmed: boolean }) | null;
  editRounds: number;
  /** `unsuited`: no free match fits their field and place, so they got the talent network instead of the offer. */
  preview: { status: 'shown' | 'none' | 'used_before'; atMs: number; vacancyIds: string[]; unsuited?: true } | null;
  handoff: { reason: HandoffReason; atMs: number; inboundId: string | null; resumeStage: FunnelStage;
    /** They say the money is sent, and did not ask for it back since (#156). */ claim?: true } | null;
  expiredAtMs?: number | null;
  expiryNoticeAtMs?: number | null;
  paid: { activationId: string; atMs: number; by: string; /** Subscription end known at activation (audit B16). */
    endsAtMs?: number | null } | null;
  onboarding: OnboardingState | null;
  applyConsent: (ConsentSnapshot & { decision: 'granted' | 'refused' }) | null;
  autopilot: { status: 'off' | 'on'; offeredAtMs: number | null; offerSummaryId: string | null;
    onAtMs: number | null; offAtMs: number | null; consent: ConsentSnapshot | null } | null;
  stoppedAtMs: number | null;
  /** Where «وقف» stopped them; they go on from there if they come back. */
  stoppedFrom?: FunnelStage;
  stopHintSent?: boolean;
  /** The «تأكيد المسح؟» question lapsed and nobody has written since: a late «1» still answers that question, never the step under it. */
  controlLapsed?: boolean;
  /** «عايز اشترك» before the offer was answered with the step that comes first; the second time a person takes it. */
  subscribeEarly?: boolean;
  erasureRequestedAtMs: number | null;
  freshStartAtMs?: number | null;
  /** The customer's latest message while staff owned the chat (owner 2-أ, Dec 21): answered on return if nobody did. */
  heldInbound?: InboundMessage | null;
  /** Owner 5-أ (Dec 21): a provider outage while building a subscriber's CV, retried automatically (outage-retry.ts). */
  outageRetry?: { kind: 'master' | 'extraction'; attempt: number; dueAtMs: number; replacement?: boolean } | null;
  /** #171: which conversation this customer gets, chosen once when the chat starts and kept through an erasure. Absent = the classic one. */
  style?: ChatStyle;
  /** Where a guided conversation stands. */
  guided?: GuidedState | null;
  /** #176: a model reads what they write from the first message, and the first message says so. Chosen when the chat starts, like `style`; without it only after the consent. */
  reads?: true;
  /** When a message with that line reached them (`noticePatch`). Until Dec 26, 2026: when it was written. */
  readsToldAtMs?: number;
  /** #177: that line says that voice notes are heard as well, so they are once it has reached them, before the consent too. */
  hears?: true;
  /** The ones heard before the consent, for the day's limit. */
  voices?: { sinceMs: number; count: number };
  /** They refused the analysis or the AI: no model reads or answers them until they agree. */
  noReading?: true;
  /** They said no to the analysis, went on writing, and got its question once more. */
  askedAgain?: true;
  /** What was said and what is worth remembering about them. */
  file?: CustomerFile | null;
}

// ── Inputs and results ───────────────────────────────────────────────────────

export type FunnelInput =
  | { kind: 'master_reminder'; questionId?: InterviewQuestionId; reminderId: string; hash: string; version: number; atMs: number }
  | { kind: 'summary'; summaryId: string; atMs: number }
  /** One written offer to a customer who wanted to start and was left waiting (gateway/offer-reminders.ts). */
  /** `subscriber`: words the owner approved for one paying customer; nothing is sold and no step changes (#184). */
  | { kind: 'offer_reminder'; reminderId: string; atMs: number; text?: string; field?: JobSearch['field']; subscriber?: true }
  | { kind: 'digest'; digestId: string; atMs: number }
  /** DECISIONS #85: the day's digest was skipped for the master-translation review; tell the customer once. */
  | { kind: 'digest_delayed'; digestId: string; atMs: number }
  /** Phase C: the customer just finished the Gmail OAuth flow (callback). A reply to their own action. */
  | { kind: 'gmail_connected'; email: string; atMs: number }
  | { kind: 'inbound'; message: InboundMessage; /** Transport says the chat started from a CVeeez ad. */ adLead: boolean;
      /** Contextual objection already fenced at gateway intake, even if the worker has since advanced. */
      searchWithdrawal?: boolean;
      /** The gateway revoked the data the moment this message was saved: nothing is left to ask. */
      erasureSaved?: boolean }
  /** G1 «تفعيل سند» (in Phase F: the simulator's staff button). Idempotent on `activationId`. */
  | { kind: 'activated'; activationId: string; by: string; atMs: number; renewal?: boolean; endsAtMs?: number | null; startsWithFirstList?: boolean }
  | { kind: 'expired'; atMs: number }
  /** «رجّع لسند»: a moderator gives the conversation back. */
  | { kind: 'returned_to_sanad'; by: string; atMs: number; automatic?: boolean; gatewaySeq?: number;
    /** The chat's last message is the customer's (nobody answered it); absent = unknown, treated as waiting. */
    customerWaiting?: boolean;
    /** The messages nobody answered are queued as their own turns: no generic prompt before their answer. */
    replayQueued?: boolean }
  | { kind: 'transferred'; by: string; atMs: number; customerWaiting?: boolean }
  | { kind: 'human_took_over'; by: string; atMs: number }
  /** Their last message was read but its reply never left (daily cap, owner change): ask the current question again. */
  | { kind: 'prompt_again'; atMs: number }
  /** The gateway tick found `state.outageRetry` due (owner 5-أ). */
  /** `blocked`: the customer's STOP or erasure is saved at the gateway and not processed yet. */
  | { kind: 'retry_due'; retryId: string; atMs: number; blocked?: boolean };

export const FUNNEL_EVENT_NAMES = [
  'started', 'ad_lead', 'routing_asked', 'routed_job', 'routed_cv', 'consent_asked', 'consent_granted',
  'consent_refused', 'cv_received', 'extraction_failed', 'card_from_words', 'card_shown', 'card_edited', 'card_confirmed',
  'preview_shown', 'preview_none', 'preview_used_before', 'pitch_sent', 'subscribe_requested', 'handoff',
  'returned_to_sanad', 'activated', 'renewed', 'expired', 'onboarding_done', 'apply_consent_granted', 'apply_consent_refused',
  'erased', 'stopped', 'forward_received', 'transferred',
  'master_sent', 'master_approved', 'master_edited', 'master_edit_requested', 'master_edit_failed', 'master_failed',
  'autopilot_on', 'autopilot_off', 'interview_started', 'interview_prompt', 'interview_answer_failed', 'interview_name_asked_again', 'subscriber_told', 'too_young', 'interview_done', 'master_thin',
  'master_polished', 'held_message_replayed', 'outage_retry_scheduled', 'outage_retry_result', 'replacement_rejected', 'control_expired',
  'jobs_listed', 'outside_field', 'prompt_repeated', 'ai_answered', 'ai_rejected', 'payment_method_sent', 'stop_lifted',
  'staff_told', 'offer_reminded', 'receipt_checked', 'talent_offered', 'sharing_refused',
  'message_read', 'voice_heard', 'voice_unheard', 'job_chosen', 'guided_method', 'guided_answer', 'guided_ready', 'guided_nudged',
] as const;
export type FunnelEventName = (typeof FUNNEL_EVENT_NAMES)[number];

/** For O7 (F10). `meta` carries ids and codes only — never customer text. */
export interface FunnelEvent {
  name: FunnelEventName;
  atMs: number;
  meta?: Record<string, string | number | boolean | string[]>;
}

export interface ConsentRecord {
  kind: 'processing' | 'apply' | 'autopilot';
  version: string;
  decision: 'granted' | 'refused';
  reply: string;
  inboundId: string;
  atMs: number;
}

/** E3: an idempotent handoff event; Phase E's worker routes it the way sales works today. */
export interface HandoffEvent {
  reason: HandoffReason;
  inboundId: string | null;
  atMs: number;
  /** Internal note for the moderator: profile, preview titles, reason. No contacts. */
  noteAr: string;
  /** 'high' = the «سند – اشتراك» queue (subscription and payment). */
  priority: 'normal' | 'high';
  /** The owner is told, and Sanad keeps the chat. */
  stays?: true;
  /** They say the money is sent (#156): the payment messages are checked before a person is called. Never on a refund or a problem with paying. */
  claim?: true;
  /** What the picture says, null when nobody could read it, absent when there was none. It proves nothing: the payment message does. */
  receipt?: ReceiptFacts | null;
}

export type MasterDocument = { fileId: string; fileName: string; mimeType: 'application/pdf'; caption: string; kitApplicationId?: string; masterReview?: { version: number; hash: string } };
export type OutboundReply = { kind: 'text'; text: string; kitApplicationId?: string;
  preview?: { status: 'shown' | 'none'; vacancyIds: string[] } } | ({ kind: 'document' } & MasterDocument);
export type MasterReplyOutcome = { ok: true; version: number; hash: string; document: MasterDocument; polished?: true; polishCounts?: Record<string, number>; changes?: string; translated?: number; languageAsk?: string; unapplied?: UnappliedEdit[]; missingCore?: string[]; missingContact?: ('email' | 'phone')[] }
  | { ok: false; error: 'missing_item' | 'ambiguous_target' | 'no_change' | 'no_source' | 'unavailable' | 'budget_exhausted' | 'invalid_output' | 'master_pdf_gate' | 'language_mismatch' | 'unreadable' | 'precheck'; languageAsk?: string; unapplied?: UnappliedEdit[]; dutyChoices?: DutyChoice[] };

export interface StepResult {
  state: FunnelState;
  replies: OutboundReply[];
  /** The question each reply ends with, by index (open-ask.ts). */
  asks?: (OpenAsk | null)[];
  events: FunnelEvent[];
  consents: ConsentRecord[];
  handoff: HandoffEvent | null;
  /** «امسح بياناتي»: the runner revokes the subject's files at once and queues the purge (F8, K4). */
  erase: boolean;
  /** Files to purge now, e.g. a CV kept while consent was pending and then refused. */
  purgeFileIds: string[];
}

// ── Services the engine calls ────────────────────────────────────────────────

export type ExtractError =
  | 'precheck' | 'not_cv' | 'unreadable' | 'invalid_output' | 'unavailable' | 'budget_exhausted' | 'no_provider';
export type ExtractOutcome = { ok: true; profile: ExtractedProfile } | { ok: false; error: ExtractError };

export type TranscribeOutcome =
  | { ok: true; text: string }
  | { ok: false; error: 'format' | 'too_long' | 'budget_exhausted' | 'unavailable' | 'no_provider' };

export interface PreviewItem {
  rank: number;
  vacancyId: string;
  /** No email, phone, URL or handle (scrubbed). */
  titleAr: string;
  /** The role in Arabic, for titles posted in English. */
  roleAr?: string;
  /** Scrubbed display name; null when the employer is confidential or unknown. */
  employerAr: string | null;
  placeAr: string | null;
  fresh: boolean;
  /** email → «هقدّم عليها بنفسي»; kit → «هجهزلك الملف وتدوس تقديم». */
  channel: 'email' | 'kit';
  reasonsAr: string[];
  /** #76: a top-up item from the same track that is not an exact match (another area, role or experience). */
  near?: true;
  /** A top-up outside their area: the text says so. */
  elsewhere?: boolean;
  /** The title says the work is remote. */
  remote?: true;
  /** The title asks for English and their profile names none: the text says so. */
  asksEnglish?: true;
  /** Exactly one item of a preview carries a contact (DECISIONS #26, W14); the others carry none. */
  contact: { kind: 'url' | 'email'; value: string } | null;
  /** The post takes men only or women only, and we do not know which one is reading. */
  onlyFor?: PostGender;
}

export interface PreviewResult {
  status: 'shown' | 'none';
  /** 1–3 items when shown. */
  items: PreviewItem[];
  /** Budgeted searches run for missing (role, city) pairs. */
  searchedPairs: number;
  /** The free search budget was exhausted (or there is no search key): cached vacancies only. */
  cacheOnly: boolean;
  /** Recent vacancies of the customer's field that were compared with their profile. */
  reviewed?: number;
  /** Items in the customer's own field that they can reach. Absent (older callers): not judged. */
  suited?: number;
}
export type PreviewOutcome = { ok: true; result: PreviewResult } | { ok: false; error: 'unavailable' };

export type MasterDraftOutcome = { ok: true; master: MasterCv; eligible?: boolean } | Extract<MasterReplyOutcome, { ok: false }>;
export interface FunnelServices {
  /** DECISIONS #156: what a picture sent after the payment details shows. */
  readReceipt?(file: InboundFile, kind: InboundKind): Promise<ReceiptFacts>;
  /** A transfer of a plan's price from this customer's own mobile came since `sinceMs`, and nobody claimed it. */
  transferSeen?(track: SanadTrack | null, subscribedBefore: boolean, sinceMs: number): Promise<boolean>;
  /** Words an answer to a free-form question from facts only; null = no safe answer, so the fixed text replies. */
  answerQuestion?(input: { question: string; step: SalesQuestion['step']; customer: string[]; vacancyIds: string[]; track: SanadTrack | null; history: SalesQuestion['history'];
    /** Subscribed before: the returning price, and no trial week. */
    returning: boolean;
    /** Before the consent only the model that reads the messages may answer, and only while the reading is on. */
    early?: true },
    opts: { pool: BudgetPool; dataClass: 'customer' | 'public' }): Promise<SalesAnswer | null>;
  /** #176: what their message means. Null: nobody read it (switched off, over budget, slow), so the rules do. */
  readTurn?(input: ReaderInput, opts: { pool: BudgetPool; dataClass: 'customer' | 'public' }): Promise<Reading | null>;
  /** Public listings only. Never calls a provider or consumes the CV preview. */
  suggestJobs?(query: JobSearch, who?: SanadMatchProfile | null, guide?: JobGuide): Promise<JobSuggestion[]>;
  /** The phone they write from, or null when WhatsApp hides it. */
  customerPhone?(): Promise<string | null>;
  /** Three plain lines about what such a job does, for the customer to confirm. Null: no model could write them. */
  writeDuties?(job: PastJob, opts: { pool: BudgetPool }): Promise<string[] | null>;
  /** How to apply for the job they chose, read from the ad again; null when it closed or shows no safe way. */
  applyRoute?(vacancyId: string): Promise<{ url: string | null; email: string | null } | null>;
  buildMasterDraft?(opts: { dataClass: 'customer' | 'public'; source?: CvPart[]; years?: number | null }): Promise<MasterDraftOutcome>;
  readMasterDraft?(): Promise<MasterDraftOutcome>;
  correctMasterDraft?(opts: { text: string; answer: string; gap: MasterGap; inboundId: string;
    approvedLines?: string[]; years?: number | null }): Promise<MasterDraftOutcome>;
  suggestMaster?(gap: MasterGap, years: number | null): Promise<string[] | null>;
  /** DECISIONS #108: rewrite the draft's headline, summary and bullets once, from its own facts, before the review PDF.
   * Counts and violation codes only — never line text. */
  polishMaster?(years: number | null): Promise<{ ok: true; polished: boolean; counts?: Record<string, number> } | { ok: false }>;
  interviewReminded?(): Promise<boolean>;
  renderCurrent?(): Promise<MasterReplyOutcome>;
  /** Confirm only a reply after this question was delivered, optionally quoting that same question. */
  controlQuestionDelivered?(pending: NonNullable<FunnelState['pendingControl']>, atMs: number, quotedRef?: string): Promise<boolean>;
  /** Phase C: «اربط الإيميل» / «افصل الإيميل». Returns the reply text. */
  gmailCommand?(kind: 'connect' | 'disconnect', applyConsent?: ConsentSnapshot & { decision: 'granted' }): Promise<string>;
  gmailConnected?(): Promise<boolean>;
  /** Phase C: a Gmail client + KMS are configured. */
  gmailAvailable?(): boolean;
  /** Next working-day list strictly after nowMs (Cairo); null means the schedule is unavailable. */
  nextListTime?(nowMs: number): Promise<number | null>;
  /** Today's reserved list is still awaiting delivery before its acknowledgement deadline. */
  listPreparing?(nowMs: number): Promise<boolean>;
  summary?(summaryId: string): Promise<import('../daily/types').Summary | null>;
  replyToDaily?(text: string, inboundAtMs: number, inboundId: string, quotedRef?: string): Promise<import('../daily/replies').DailyReply | null>;
  digestItems?(digestId: string): Promise<import('../daily/types').DigestItem[] | null>;
  digestReconnect?(digestId: string): Promise<string | null>;
  replyToDigest?(selection: import('../daily/types').DigestSelection, inboundAtMs: number, quotedRef?: string): Promise<import('../daily/types').DigestReply>;
  /** DECISIONS #83: kits approved in the current digest turn, ready for immediate delivery. */
  approvedKits?(): Promise<import('../daily/types').SummaryKit[]>;
  /** DECISIONS #85: confirms this conversation's digest is stalled on the translation review. */
  digestDelayed?(digestId: string): Promise<boolean>;
  buildMaster(opts: { pool: 'paid'; dataClass: 'customer' | 'public';
    /** A recovered source extracted in this same, not-yet-committed turn. */
    source?: CvPart[];
    /** Includes a profile confirmed in this same turn. */
    years?: number | null }): Promise<MasterReplyOutcome>;
  correctMaster(opts: { text: string; inboundId: string; dutyExperienceId?: string }): Promise<MasterReplyOutcome>;
  approveMaster(opts: { hash: string; inboundId: string }): Promise<{ ok: true } | { ok: false; error: 'stale_hash' | 'unavailable' }>;
  masterApproved(): Promise<{ currentEmployers?: string[]; hash: string; version: number;
    /** Audit #16: skills/certificates the approved master still evidences (text-detected). */
    matchFacts?: { skills: SanadSkillId[]; certificates: SanadCertificateId[] } } | null>;
  recordForward(input: { kind: 'text'; text: string; inboundId: string }
    | { kind: 'image'; file: InboundFile; inboundId: string }):
    Promise<{ ok: true; status: 'pooled' | 'private' | 'rejected'; partial?: boolean }
      | { ok: false; error?: 'daily_limit'; notify?: boolean }>;
  /** Peek (no write): 'mine' = this conversation holds the number's claimed attempt. */
  previewAvailability(): Promise<'available' | 'mine' | 'used'>;
  /** A definite terminal delivery failure permits a fresh card/preview; ambiguous sends never replay. */
  previewDeliveryFailed?(): Promise<boolean>;
  /**
   * Atomic, before every extraction or correction-free re-extraction call: claims the number's one preview
   * attempt on first use and counts one extraction attempt (≤ 2; a replacement upload ≤ 1).
   */
  claimExtraction(opts: { replacement: boolean }): Promise<{ ok: true } | { ok: false; reason: 'used' | 'attempts' | 'replacements' }>;
  /** Gives an attempt back when no provider ran (budget exhausted before any call). */
  releaseExtraction(opts: { replacement: boolean }): Promise<void>;
  transcribe(file: InboundFile, opts: { pool: BudgetPool }): Promise<TranscribeOutcome>;
  extractCv(parts: CvPart[], opts: { pool: BudgetPool; dataClass: 'customer' | 'public' }): Promise<ExtractOutcome>;
  applyCorrection(profile: ExtractedProfile, correction: string, opts: { pool: BudgetPool; dataClass: 'customer' | 'public' }): Promise<ExtractOutcome>;
  /** Read-only ranking (H1/H2, preview mode); may run budgeted searches for missing pairs. */
  buildPreview(profile: SanadMatchProfile, opts: { pool: BudgetPool; remoteOnly?: boolean; avoid?: Avoid }): Promise<PreviewOutcome>;
  /** Checks the claim before building a reply; commit/delivery owns consumption. */
  markPreviewUsed(result: { status: 'shown' | 'none'; vacancyIds: string[] }): Promise<void>;
  /** Active priced plans for the customer's track (both tracks when unknown). */
  /** `subscribedBefore` leaves the one-time trial out. */
  priceTextAr(track: SanadTrack | null, subscribedBefore?: boolean): Promise<string | null>;
  /** The trial week and the month a first-time customer chooses between, or null when no trial is on sale for the track (every track when unknown). */
  offerTerms?(track: SanadTrack | null): Promise<OfferTerms | null>;
  /** Track prices (or `headline`, what they chose) + owner instructions + receipt request, or null for the legacy staff flow. */
  paymentInstructionsAr?(track: SanadTrack | null, subscribedBefore?: boolean, headline?: string | null): Promise<string | null>;
  /** The ways to pay, one account each (#140), or null when the owner set none: then `paymentInstructionsAr` answers. */
  paymentMethods?(track: SanadTrack | null, subscribedBefore?: boolean): Promise<{ methods: PaymentMethod[]; priceAr: string } | null>;
  /** Is a moderator on shift now (decides the handoff line, E3)? */
  moderatorActive(): Promise<boolean>;
  /** False: nobody takes chats over on this number, so Sanad stays and the owner gets the alert. Absent: staff answer. */
  staffAnswers?(): boolean | Promise<boolean>;
  /** Opaque, stable id for the match profile (no '|'). */
  profileId(): string;
}
