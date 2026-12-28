import { normalizeDigits, normalizeLoose } from '../../funnel/arabic';
import { sanadLog } from '../redact';
import type { DigestItem } from '../daily/types';
import * as copy from './copy';
import { asksBeforeErasing, erasureActive } from './erasure';
import { refusesPlace } from './customer-place';
import { ANY_FIELD, anyWork, asksForWork, asksWhatIsAvailable, ENTRY_TRACKS, experienceDetail, tellsWork, menuPick, onSiteWork, outsideCurrentFields, picksListedJob, searchChoices,
  saysSearch, starter, startsWithJobDetails, chosenRoles, namedRoles, pickedField, statedYears, yearsOfWork, saidGender, addAvoid, avoidsRole, ruledOut, type SearchChoices } from './job-search';
import * as grammar from './grammar';
import { createGuided } from './guided';
import { ageNow, asksSomething, asksToSpeak, isQuestion, nameIn, notAName, notSearched, plainNames, wasYears } from './guided-hear';
import { forWomanAr, notSearchedAr } from './guided-copy';
import { customerTrack } from './guided-state';
import * as onboarding from './onboarding';
import { fileLines, fileNote, fileTurn, saidLast, talkLines, talkPairs } from './customer-file';
import { neverByModel, planTurn, readAvoid, readByRules, readGender, READ_STEPS, refusesReading, type ReadingAct, type Spot } from './reader';
import { SALES_ANSWER_PROMPT_VERSION, type SalesAnswer, type SalesQuestion } from './sales-answer';
import { scrubContacts } from './scrub';
import type { OfferTerms } from '../plans/config';
import type { ReceiptFacts } from '../plans/receipt';
import type { PaymentMethod, PaymentMethodId } from '../plans/types';
import { digestSkipReason } from '../daily/store';
import { masterReminderSkipReason } from '../daily/master-reminder-store';
import { kitCaptionAr } from '../cv/kit';
import { masterGaps, missingCore, gapKey, INTERVIEW_CAP, interviewInstruction, type MasterGap } from '../cv/gaps';
import type { MasterCv } from '../cv/types';
import { GOVERNORATE_LABEL_AR, METRO_LABEL_AR, ROLE_LABEL_AR } from '../match/reasons';
import { SANAD_TRACK_LABEL_AR } from '../tracks';
import { parseContactDetails } from '../cv/master';
import { isSyntheticFixtureText } from './fixtures';
import { cardTextAr, demographicsShown, handoffNoteAr, profileFromWords, refreshMatchFacts, toMatchProfile } from './profile';
import {
  APPLY_CONSENT_VERSION, AUTOPILOT_CONSENT_VERSION, FUNNEL_LIMITS, FUNNEL_STATE_VERSION, truncateCvText,
  type Avoid, type CvPart, type ExtractOutcome, type FunnelEventName, type FunnelInput, type FunnelServices,
  sharesWithEmployers, type FunnelStage, type FunnelState, type HandoffReason, type InboundMessage, type JobSearch, type JobSuggestion, type QuestionDispatch, type StepResult,
} from './types';

import { openAsk } from './open-ask';
import { consentNoticeVersion, lastSeenAt, methodsVersion, noticeCovers, questionReplyIsCurrent, resentQuestion } from './question-dispatch';

/** In a correction read without a model: a certificate they add, or work they say is not theirs. */
const ADDS_OR_DENIES = /(?:^| )(?:و|ب|ف)?(?:شهاده|شهادات|كورس\S*|دوره|دورات|دبلومه)(?= |$)|(?:^| )(?:و|ف)?(?:(?:مش|مو|ما|مكنتش|ماكنتش|عمري ما) (?:كنت |كنتش )?(?:شغال\S?|بشتغل|اشتغلت|اشتغل|اشتغلتش)|ما?(?:شتغلتش|اشتغلتش|بشتغلش))(?= |$)/u;
const cairoHours = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', hourCycle: 'h23' });
const cairoHour = (atMs: number): number => Number(cairoHours.format(atMs));

export function initialFunnelState(opts: { nowMs: number; synthetic?: boolean; style?: FunnelState['style']; reads?: FunnelState['reads'] }): FunnelState {
  return {
    ...(opts.style ? { style: opts.style } : {}), ...(opts.reads ? { reads: opts.reads } : {}),
    version: FUNNEL_STATE_VERSION, stage: 'new', owner: 'sanad', synthetic: opts.synthetic ?? false,
    startedAtMs: opts.nowMs, lastGenuineInboundMs: null, unknownCount: 0, awaiting: null, pendingControl: null,
    activeHelpAtMs: null, gmailConnectLinkAtMs: null, payment: null,
    consent: null, cardQuestion: null, autopilot: null, cvParts: [], cvSource: null, master: null, profile: null, profileConfirmedAtMs: null, profileDemographics: null, editRounds: 0, preview: null,
    handoff: null, paid: null, expiredAtMs: null, expiryNoticeAtMs: null, onboarding: null, applyConsent: null, stoppedAtMs: null, erasureRequestedAtMs: null, freshStartAtMs: null,
  };
}

/** Additive migration: never discard consent, entitlement or STOP when loading v1. */
export function upgradeFunnelState(state: FunnelState): FunnelState {
  // Take the nested fields from the CLONE: the caller's state must never be mutated.
  const clone = structuredClone(state);
  // Older female profiles could have received this answer automatically from unseen model output.
  if (clone.profileDemographics === undefined && clone.profile?.gender === 'female'
    && clone.onboarding?.answers.militaryStatus === 'not_applicable') clone.onboarding.answers.militaryStatus = null;
  clone.profileDemographics ??= null;
  return { ...clone, version: FUNNEL_STATE_VERSION, activeHelpAtMs: clone.activeHelpAtMs ?? null,
    gmailConnectLinkAtMs: clone.gmailConnectLinkAtMs ?? null, payment: clone.payment ?? null,
    pendingControl: clone.pendingControl ?? null, autopilot: clone.autopilot ?? null, cvSource: clone.cvSource ?? null, master: clone.master ?? null };
}

/** The digest's items could not be read; the turn must not commit, so a later tick retries it. */
export class DigestReadUnavailable extends Error { constructor() { super('Digest items unavailable'); this.name = 'DigestReadUnavailable'; } }
/** Catch only the invocation boundary: engine/programming errors must still surface. */
async function service<T>(operation: keyof FunnelServices, call: () => T | Promise<T>, unavailable: T): Promise<T> {
  try { return await call(); } catch (error) {
    let errorClass = 'UnknownError', errorCode = 'unknown';
    // Only fixed classifications cross the log boundary; error text may contain customer data.
    try {
      const name = error instanceof Error ? error.name : null;
      if (typeof name === 'string' && ['Error', 'TypeError', 'RangeError', 'SyntaxError', 'AbortError', 'TimeoutError'].includes(name)) errorClass = name;
      const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : null;
      if (typeof code === 'string' && ['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN',
        'unavailable', 'deadline-exceeded', 'permission-denied', 'resource-exhausted'].includes(code)) errorCode = code;
    } catch { /* Untrusted exception properties must not change fallback behaviour. */ }
    sanadLog.warn('funnel', 'service_failed', { operation, errorClass, errorCode });
    return unavailable;
  }
}
const unavailable = { ok: false, error: 'unavailable' } as const;
/** How a finished search is written into the text the analysis reads. */
const WANTED_LINE = 'بدوّر على شغل. المجال: ';
/** An automatic (silent, 3-hour) return answers a held message only while it is this fresh. */
const HELD_REPLAY_MAX_AGE_MS = 24 * 3_600_000;
/** A suggestion choice sent this soon after the prompt was emitted predates reading it (#92). */
export const SUGGESTION_GRACE_MS = 5_000;
/** Model-facing context for a bare reply to a section guide; never sent to the customer. */
const ADD_GUIDE_INSTRUCTION: Record<grammar.AddGuideSection, string> = {
  contact: 'ضيف بيانات التواصل contact.email / contact.phone',
  experience: 'ضيف خبرة', course: 'ضيف كورس', activity: 'ضيف نشاط', certification: 'ضيف شهادة',
  skill: 'ضيف مهارة', education: 'ضيف مؤهل دراسي', project: 'ضيف مشروع', language: 'ضيف لغة', generic: 'ضيف',
};

/** What Whisper writes for silence and music, learned from subtitles: never what a customer said («اشتركوا في القناة» would open the payment). */
const NOT_SPEECH = /نانسي قنقر|(?:اشترك\S*|لايك).*قناه|(?:^| )ل{0,2}(?:مشاهده|مشاهدتكم|متابعه|متابعتكم)$|^(?:موسيقي|تصفيق|صمت|\D|)$/u;
const speech = (text: string): boolean => !NOT_SPEECH.test(normalizeLoose(text).replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/gu, ' ').trim());
/** #177: may this voice note be heard before the consent? Only when they sent it after the message that says so had reached them: one that comes before it gets that message, and the next one is heard. */
function hearsEarly(s: FunnelState, m: InboundMessage, adLead: boolean): boolean {
  return m.kind === 'voice' && !!s.reads && !!s.hears && !s.noReading && !s.synthetic && !s.consent && !s.paid && s.owner === 'sanad'
    && !s.pendingControl && !erasureActive(s) && ['routing', 'job_search', 'consent', 'paywall'].includes(s.stage) && !adLead;
}
/** One message of theirs, or one event. A voice note that may be heard becomes the words they would have typed, and everything after that is the same for both. */
export async function step(state: FunnelState, input: FunnelInput, services: FunnelServices): Promise<StepResult> {
  if (input.kind !== 'inbound' || !hearsEarly(state, input.message, input.adLead)) return turn(state, input, services);
  const { message } = input, { file } = message, now = message.atMs;
  const day = state.voices && now - state.voices.sinceMs < 24 * 3_600_000 ? state.voices : { sinceMs: now, count: 0 };
  let text = '', unheard: string = copy.VOICE_FAILED, asked = false;
  if (state.readsToldAtMs == null || now < state.readsToldAtMs) unheard = copy.WRITE_PLEASE;
  else if (!file || file.durationBoundSec == null) unheard = copy.VOICE_FORMAT;
  else if (file.durationBoundSec > FUNNEL_LIMITS.voiceMaxSeconds) unheard = copy.VOICE_TOO_LONG;
  else if (day.count >= FUNNEL_LIMITS.maxEarlyVoicesPerDay) unheard = copy.WRITE_PLEASE;
  else {
    asked = true;
    const heard = await service('transcribe', () => services.transcribe(file, { pool: 'free' }), unavailable);
    if (heard.ok && speech(heard.text)) text = [message.text.trim(), heard.text.trim()].filter(Boolean).join('\n');
  }
  const result = await turn(state, { ...input, message: text ? { ...message, kind: 'text', text, file: null, spoken: true } : { ...message, unheard } }, services);
  if (asked) result.state.voices = { sinceMs: day.sinceMs, count: day.count + 1 };
  result.events.push({ name: text ? 'voice_heard' : 'voice_unheard', atMs: now, meta: { ...(file?.durationBoundSec != null ? { seconds: Math.round(file.durationBoundSec) } : {}) } });
  // Heard or not, the recording is kept only for a person who takes the chat over. One who is told and leaves it with Sanad has the words.
  if (asked && file && result.state.owner !== 'human' && !result.purgeFileIds.includes(file.fileId)) result.purgeFileIds.push(file.fileId);
  return result;
}
async function turn(state: FunnelState, input: FunnelInput, services: FunnelServices): Promise<StepResult> {
  const result: StepResult = {
    state: upgradeFunnelState(state), replies: [], events: [], consents: [], handoff: null, erase: false, purgeFileIds: [],
  };
  let s = result.state;
  const message = input.kind === 'inbound' ? input.message : null;
  // A job choice belongs only to the next inbound, even if a shared intent consumes it.
  const pendingDuties = s.stage === 'cv_review' && s.master?.status === 'editing' ? s.master.pendingDuties : undefined;
  if (message && s.master) delete s.master.pendingDuties;
  const now = input.kind === 'inbound' ? input.message.atMs : input.atMs;
  const inboundId = message?.id ?? null;
  let genderNow: 'male' | 'female' | null = null;
  /** The runner's turn key: a question sent by the tick's retry is delivered under it, and only a delivered card can be confirmed. */
  const questionKey = input.kind === 'retry_due' ? `retry_${input.retryId}` : input.kind === 'offer_reminder' ? `offer_${input.reminderId}` : inboundId;
  const consumedFileIds = new Set<string>();
  /** The card or the offer that follows this message is already in the queue: say nothing more. */
  let cardOnItsWay = false;
  let askedAi = false;
  /** Where the customer stood when they wrote this, once nothing above the steps took it (#176). */
  let spot: Spot | null = null;
  /** A model read this message. `words` = what the rules got instead of theirs, `closed` = a job Sanad does not have, `avoid` = the jobs they turn down. */
  let read: { own: string; words: string | null; closed: string | null; avoid: Avoid | null; act?: ReadingAct } | null = null;
  /** The answer to what they asked besides, said above the reply. */
  let aside: string | null = null;
  /** The ways to pay stay out of their file, and so out of every model's sight. */
  const accounts = new Set<StepResult['replies'][number]>();
  /** The reply is an answer in a model's words. */
  let inWords = false;
  /** The reply is the last word on it: said again as it is, never by a model. */
  let settled = false;
  let offerCache: OfferTerms | null = null;
  /** «ابعت 1 للمسح، أو 2 نكمّل» is open and this message may answer it. */
  let erasurePending: FunnelState['pendingControl'] = null;
  let waysCache: { methods: PaymentMethod[]; priceAr: string } | null | undefined;
  let methodsText: string | null = null;
  const onboardingQuestion = (step: Parameters<typeof onboarding.questionFor>[0]) => onboarding.questionFor(step,
    s.onboarding?.answers.currentEmployer !== undefined ? s.onboarding.answers.currentEmployer : s.profile?.currentEmployer);
  /** Nobody reads again what is already on their screen: 90 times in 36 hours (Dec 26) somebody wrote something new and got the very same message. They are
   * answered in words, with the open question in one line; when no model can answer, the fixed reply stands. */
  async function neverTwice(): Promise<void> {
    const [only, more] = result.replies;
    if (message?.kind !== 'text' || !spot || spot.step === 'offer' || more || only?.kind !== 'text' || result.handoff || result.consents.length || aside || inWords || settled || !/\p{L}/u.test(message.text) || neverByModel(message.text)) return;
    // A card shows what they corrected, and what happens to their data is said in the approved words only, however often they ask.
    if (spot.step === 'card' && only.text !== copy.CARD_REASK || only.text.includes(privacyDetails()) || !saidLast(s.file, womanAr(only.text))) return;
    read ??= { own: message.text.trim(), words: null, closed: null, avoid: null };
    const line = await lineByAi(read.own);
    if (line) { result.replies = []; s.unknownCount = 0; replyInWords(line); }
  }
  const womanAr = (text: string): string => s.guided && (s.profile?.gender ?? s.heardGender) === 'female' ? forWomanAr(text) : text;
  async function finish(): Promise<StepResult> {
    if (input.kind === 'inbound') await neverTwice();
    if (input.kind === 'inbound' && result.replies.length) {
      if (result.replies.some(r => r.kind === 'text' && r.text.includes('اكتب «CV»'))) s.cvInvited = true; else delete s.cvInvited;
    }
    result.replies.forEach((r, index) => {
      if (r.kind !== 'text') return;
      const question = { atMs: now, inboundId: questionKey, index };
      const resent = (delivered: QuestionDispatch | null | undefined) => resentQuestion(question, delivered);
      const i = s.master?.interview;
      if (input.kind !== 'master_reminder' && i?.current && i.prompt && r.text.endsWith(i.prompt)) {
        i.question = question;
        delete s.master!.offered;
      }
      const version = consentNoticeVersion(r.text);
      if (version !== null) {
        // Campaign 2026-12-21: «كمل» then «موافق»/«1» typed fast. Each early answer re-sent the notice and
        // the re-send replaced the already-delivered one, so every later answer was «before the notice» again: four
        // notices, then a handoff. A re-send of the same notice keeps when the first one was delivered, so a reply after
        // it still counts, and keeps the earlier refs, so a quote of any delivered copy counts too.
        s.processingNotice = { ...resent(noticeCovers(s.processingNotice?.version, version) ? s.processingNotice : null), version };
      }
      // A bare digit answers the fields menu only once a menu was delivered.
      if (s.stage === 'job_search' && r.text.includes(copy.JOB_FIELDS_MENU)) s.jobSearch = { ...s.jobSearch, menu: resent(s.jobSearch?.menu) };
      if (s.stage === 'paywall' && copy.isOfferQuestion(r.text)) {
        const version = copy.offerVersion(r.text);
        s.offerQuestion = { ...resent(s.offerQuestion?.version === version ? s.offerQuestion : null), version };
      }
      if (s.payment && r.text === methodsText) {
        const version = methodsVersion(r.text), shown = s.payment.menu;
        s.payment.menu = { ...resent(shown?.version && shown.version !== version ? null : shown), version };
      }
      if (s.stage === 'card' && r.text === copy.CARD_REASK) s.cardQuestion = resent(s.cardQuestion);
      if (s.stage === 'onboarding' && s.onboarding && r.text.endsWith(onboardingQuestion(s.onboarding.step))) {
        s.onboarding.question = question;
      }
    });
    const fileId = message?.file?.fileId;
    if (fileId && ![...result.state.cvParts, ...result.state.cvSource ?? []].some(part => part.fileId === fileId)
      && !consumedFileIds.has(fileId) && !result.handoff && result.state.owner !== 'human') {
      result.purgeFileIds.push(fileId);
    }
    result.purgeFileIds = [...new Set(result.purgeFileIds)];
    if (input.kind === 'inbound') {
      // Under staff ownership only control confirmations (STOP / erasure) reach the customer: the chat belongs to
      // staff, but a withdrawal must always be acknowledged (Phase E/K rule; emulator worker (9), funnel human-erasure),
      // and so must the return from one: STOPPED itself says «اكتب «كمّل»».
      if (state.owner === 'human') {
        result.replies = result.replies.filter(r => r.kind === 'text' && [copy.STOPPED, copy.ERASED, copy.BACK_WITH_STAFF].includes(r.text));
      } else if (!['stopped', 'erased'].includes(state.stage) && !result.replies.length && !result.handoff && !cardOnItsWay) reply(stagePrompt());
    }
    for (const r of result.replies) if (r.kind === 'text') r.text = womanAr(r.text);
    const first = result.replies.find(r => r.kind === 'text');
    if (aside && first && !result.handoff) first.text = underGreeting(first.text, aside) ?? `${aside}\n\n${first.text}`;
    guided.stamp(result.replies, { atMs: now, inboundId: questionKey });
    const askOf = (text: string) => guided.openAsk(text) ?? openAsk(text);
    keepFile();
    // Until it has reached them: they wrote again within seconds and the first reply was dropped for the newer one (4 of 153 customers, Dec 26).
    if (first && s.reads && s.readsToldAtMs == null && !s.consent && mayRead() && state.owner !== 'human' && !['stopped', 'erased', 'confirming_control'].includes(s.stage) && result.handoff?.reason !== 'distress') {
      const at = askOf(first.text)?.at ?? 0;
      first.text = underGreeting(first.text, copy.AI_NOTICE) ?? (at > 0 ? `${first.text.slice(0, at).trimEnd()}\n\n${copy.AI_NOTICE}\n\n${first.text.slice(at)}` : `${first.text}\n\n${copy.AI_NOTICE}`);
      s.hears = true;
    }
    result.asks = result.replies.map(r => r.kind === 'text' ? askOf(r.text) : null);
    return result;
  }
  /** One more paragraph right under our greeting. Null: this text does not greet. */
  function underGreeting(text: string, line: string): string | null {
    const guidedHello = guided.hello(), hello = [guidedHello, forWomanAr(guidedHello), copy.HELLO].find(one => text.includes(one));
    if (!hello) return null;
    const end = text.indexOf(hello) + hello.length, rest = text.slice(end).trimStart();
    return `${text.slice(0, end)}${hello === copy.HELLO ? '\n' : '\n\n'}${line}${rest ? `\n\n${rest}` : ''}`;
  }
  /** #176: may a model read them? The first message says so, or they agreed to the analysis; never after a no to it, nor after an erasure until they agree again. */
  const mayRead = (): boolean => !s.noReading && !entitled() && !erasureActive(s) && (!!s.reads || !!s.consent);
  /** What was said goes into their file, only for those a model may read. */
  function keepFile(): void {
    const decided = result.consents.filter(c => c.kind === 'processing').at(-1)?.decision, said = message?.kind === 'text' ? message.text : '';
    if (decided === 'granted') delete s.noReading;
    else if (decided === 'refused' || said && (refusesReading(said) || spot && (grammar.refusesAnalysis(said) || grammar.refusesTheTool(said)))) { s.noReading = true; s.file = null; }
    if (!mayRead() || (message ? !spot || state.owner === 'human' : !s.file)) return;
    const { read: used, answered = 0, ...file } = fileTurn(s.file, message && (message.kind === 'text' ? said : `(${message.kind})`), result.replies.flatMap(r => accounts.has(r) ? ['(the ways to pay)'] : r.kind === 'text' ? [r.text] : []), now);
    s.file = { ...file, ...(used ? { read: used } : {}), ...(message ? inWords ? { answered: answered + 1 } : {} : { answered }) };
  }
  // B16 (revised after the owner-review regression): entitlement rests on the paid record and
  // the fenced 'expired' input ONLY — never on s.paid.endsAtMs. That field is written solely by
  // the 'activated' input, while guarantee/free extensions (plans/expire.ts, plans/store.ts)
  // move the subscription's endsAtMs in sanad_subscriptions without any funnel turn, so the
  // funnel-side value goes stale the moment an extension lands and a still-active subscriber
  // was paywalled mid-extension. Expiry reaches this engine through deliverExpiryTurn's fenced
  // 'expired' input, and the sending side re-checks the subscription record independently.
  const entitled = () => !!s.paid && !s.expiredAtMs;
  const pool = entitled() ? 'paid' : 'free';
  // The guided chat takes typed words even in the simulator, never the fixture alone.
  const dataClass = s.synthetic && !s.guided ? 'public' : 'customer';
  /** The questions between the payment and the CV are behind them: answered after it, or (guided) before it. */
  const onboarded = (): boolean => !!s.applyConsent || !!s.guided?.ready;
  /** The plans of a guided customer follow the job they chose, before there is a profile. */
  const offerTrack = () => customerTrack(s);
  const reply = (text: string): void => { if (text.trim()) result.replies.push({ kind: 'text', text: text.trimEnd() }); };
  /** #172: they said no at the offer. */
  const declined = (): boolean => !!s.declined && !entitled() && s.stage === 'paywall';
  /** They asked about the subscription, or are on their way to pay. */
  const interested = (): void => { if (s.declined) s.declined = false; if (s.accused) s.accused = 0; };
  function stagePrompt(): string {
    const own = declined() ? null : guided.prompt();
    if (own) return own;
    switch (s.stage) {
      case 'new': case 'routing': return copy.ROUTING_QUESTION;
      case 'job_search':
        if (s.jobSearch?.offeredFor) return askedEnough() ? copy.REFUSED_HINT : copy.CONSENT_NOTICE;
        if (s.jobSearch?.field || s.jobSearch?.any || s.jobSearch?.remoteOnly) return copy.ASK_JOB_PLACE;
        if (s.jobSearch?.place) return copy.ASK_JOB_FIELD;
        return copy.ASK_JOB_SEARCH;
      case 'consent': return copy.CONSENT_REASK;
      case 'refused': return copy.REFUSED_HINT;
      case 'awaiting_cv': return s.fieldPick && !entitled() ? copy.PICK_FIELD_AGAIN : s.cvDraft ? copy.ASK_EXPERIENCE : copy.ASK_CV;
      case 'collecting': return copy.COLLECT_HINT;
      case 'card': return copy.CARD_REASK;
      case 'editing': return copy.EDIT_ASK;
      // With the payment methods out, «1» and «2» belong to them: the next step is the choice, then the receipt.
      case 'paywall': return declined() ? copy.LATER : s.payment?.awaitingReceipt && !entitled() ? payNext() : copy.paywallMenuAr(entitled() ? null : offerCache);
      case 'onboarding': return s.onboarding ? onboardingQuestion(s.onboarding.step) : copy.PAID_NEED_CV;
      case 'cv_review': return s.master?.interview ? s.master.interview.prompt ?? copy.BUSY_PAID : s.master?.contactRequest ? copy.masterContactAsk(s.master.contactRequest.missing)
        : s.master?.status === 'editing' ? copy.MASTER_EDIT_ASK : copy.MASTER_REVIEW;
      case 'active': return copy.ACTIVE_HELP;
      case 'confirming_control': return s.pendingControl?.kind === 'erasure' ? copy.CONFIRM_ERASURE : copy.CONFIRM_STOP;
      case 'stopped': return copy.STOPPED;
      case 'erased': return copy.ERASED;
    }
  }
  /** The first question is short and open; whoever did not answer it gets the numbered list, never the same words (the second copy is dropped
   * as a duplicate within a minute, and they would hear nothing). */
  /** After their no nothing is asked again, so what has a fixed answer gets that and not the question. */
  function fixedAnswer(text: string): boolean {
    const line = asksToSpeak(text) ? copy.WRITE_PLEASE : notSearched(text) ? notSearchedAr(false) : null;
    if (line) { s.unknownCount = 0; reply(line); }
    return line !== null;
  }
  /** They said no under this list and were asked once more: from here the question itself is not repeated. */
  const askedEnough = (): boolean => s.stage === 'job_search' && !!s.jobSearch?.declined && !!s.askedAgain;
  const askAgain = (): string => { const ask = stagePrompt(); return ask === copy.ASK_JOB_SEARCH ? copy.JOB_SEARCH_HELP : ask; };
  /** A lone city on the card («المنوفيه») is the missing detail, not a menu word. */
  const cityAlone = (text: string): boolean => !normalizeLoose(text).trim().includes(' ') && !!searchChoices(text).place;
  /** «مؤجل», «بنت», «سنتين», «كاشير» under the card: one word that says what to change, written out for whoever reads it. */
  const cardFact = (text: string): string | null => {
    const value = normalizeLoose(text), years = ({ 'سنه': '1 سنة', 'سنتين': '2 سنين' } as Record<string, string>)[value] ?? (/^(?:\d|1[0-5]) ?(?:سنه|سنين|سنوات)$/u.test(value) ? value : null);
    if (years) return `الخبرة ${years}`;
    if (cityAlone(text)) return `ساكن في ${text}`;
    if (/^(?:(?:جيش|تجنيد) )?(?:معفي|معافي|معاف|اعفا|موجل|موجله|تاجيل)(?: (?:من )?(?:جيش|تجنيد|نهايي|موقت))?$/u.test(value)) return `موقفي من التجنيد: ${text}`;
    if (/^(?:انا )?(?:بنت|ولد|راجل|انثي|انسه|ذكر)$/u.test(value)) return `أنا ${text}`;
    return !value.includes(' ') && (searchChoices(text).field || outsideCurrentFields(text)) ? `بدوّر على شغل: ${text}` : null;
  };
  function showCard(prefix = ''): void {
    if (!s.profile) return;
    const { gender, militaryStatus, nationality } = s.profile;
    s.profileDemographics = { gender, militaryStatus, nationality, confirmed: false };
    s.cardQuestion = { atMs: now, inboundId: questionKey, index: result.replies.length };
    reply(prefix + cardTextAr(s.profile, s.editRounds > 0));
  }
  const event = (name: FunnelEventName, meta?: Record<string, string | number | boolean | string[]>): void => {
    if (name === 'started' && s.guided) { if (s.guided.started) return; s.guided.started = true; }
    result.events.push({ name, atMs: now, ...(meta ? { meta } : {}) });
  };
  const go = (stage: FunnelStage): void => { s.stage = stage; s.unknownCount = 0; };
  // Staff/entitlement changes invalidate the question before changing the conversation.
  if (s.pendingControl && ['human_took_over', 'transferred', 'returned_to_sanad', 'activated', 'expired'].includes(input.kind)) {
    if (s.stage === 'confirming_control') s.stage = s.pendingControl.resumeStage;
    s.pendingControl = null;
  }
  // Audit Dec 21: an unanswered STOP/erasure question lapses after 24 h (any input, incl. the gateway tick), so it no
  // longer pauses daily lists and a late «1» cannot authorise erasure.
  // Lapsed by the tick: only steps where a yes commits something, and nothing else was asked since, still need the guard.
  let controlLapsed = !!s.controlLapsed && !['active', 'cv_review', 'stopped', 'erased'].includes(s.stage);
  if (s.pendingControl && now - s.pendingControl.atMs >= FUNNEL_LIMITS.controlConfirmTtlMs) {
    if (s.stage === 'confirming_control') s.stage = s.pendingControl.resumeStage;
    s.pendingControl = null; controlLapsed = true; event('control_expired');
    if (input.kind !== 'inbound') s.controlLapsed = true;
  }
  const purgePending = (): void => {
    result.purgeFileIds.push(...s.cvParts.flatMap((part) => part.fileId ? [part.fileId] : []));
    result.purgeFileIds = [...new Set(result.purgeFileIds)];
    s.cvParts = [];
  };
  /** Owner 2026-12-24: nobody takes a chat over on this number, so «هحوّلك لزميل» was the last thing 182 customers heard. The owner is told once a day per
   * reason, and Sanad goes on. Money somebody says they sent, a crisis and subscribers still wait for a person; so does whoever is on the fourth round, and two
   * bots answering each other end there. */
  async function staysWith(reason: HandoffReason): Promise<boolean> {
    if (s.paid || !copy.STAYS_REASONS.includes(reason) || s.payment?.screenshotAsked || !services.staffAnswers
      || ['stopped', 'erased', 'confirming_control'].includes(s.stage)) return false;
    if (reason === 'payment' && (message?.kind !== 'text' || grammar.paymentClaim(message.text) || grammar.claimsPaid(message.text) || grammar.paidUs(message.text)
      || grammar.namesReceipt(message.text, true) || grammar.refundOrCancel(message.text) || grammar.nobodyAnswered(message.text))) return false;
    const told = s.staffTold?.[reason], before = told && now - told.atMs < 24 * 3_600_000 ? told : null;
    if ((before?.count ?? 0) >= 3 || await service('staffAnswers', () => services.staffAnswers!(), true)) return false;
    s.staffTold = { ...s.staffTold, [reason]: { atMs: before?.atMs ?? now, count: (before?.count ?? 0) + 1 } };
    s.unknownCount = 0; s.outageRetry = null;
    const terms = await offerTerms(), own = guided.owns(), line = copy.staysLineAr(reason, !!before, s.stage === 'paywall' && !own ? terms?.trial.priceEgp ?? null : null);
    // The price line already says how to start.
    if ((s.stage === 'card' || s.stage === 'editing') && s.profile) { reply(line); go('card'); showCard(); }
    else reply(reason === 'price' && s.stage === 'paywall' && terms && !own ? line : line + '\n' + (s.stage === 'paywall' ? await nextStep() : stagePrompt()));
    if (!before) {
      result.handoff = { reason, inboundId, atMs: now, noteAr: handoffNoteAr(s, reason), priority: copy.HIGH_PRIORITY_REASONS.includes(reason) ? 'high' : 'normal', stays: true };
      event('staff_told', { reason });
    }
    return true;
  }
  /** A CV or a LinkedIn profile ordered in so many words. A bare «CV» names the file they are sending. */
  /** At the question of the consent. «موافق بس من غير ذكاء اصطناعي» is neither: it is asked again. */
  const noToAi = (text: string): boolean => refusesReading(text) && !grammar.namesTheYes(text);
  const orderOf = (text: string): 'cv' | 'linkedin' | 'mixed' | null => {
    const intent = grammar.saysOnlyCv(text) ? null : grammar.routingIntent(text);
    return intent === 'cv' || intent === 'linkedin' || intent === 'mixed' ? intent : null;
  };
  /** Owner 2026-12-25: at the offer the order reaches him too, once a day, and Sanad keeps the chat. The week itself has a CV in it, so only a LinkedIn
   * order needs its own answer (true). */
  function orderAtOffer(text: string): boolean {
    const order = entitled() ? null : orderOf(text), reason = order === 'linkedin' ? 'linkedin_request' as const : 'cv_request' as const;
    if (!order) return false;
    const told = s.staffTold?.[reason], again = !!told && now - told.atMs < 24 * 3_600_000;
    if (!again) {
      s.staffTold = { ...s.staffTold, [reason]: { atMs: now, count: 1 } };
      result.handoff = { reason, inboundId, atMs: now, noteAr: handoffNoteAr(s, reason), priority: 'normal', stays: true };
      event('staff_told', { reason });
    }
    return order === 'linkedin';
  }
  /** `person`: nothing Sanad can go on with (no way to pay is configured). */
  async function handoff(reason: HandoffReason, text?: string, person = false): Promise<void> {
    if (!person && await staysWith(reason)) return;
    // «عايز أكلم موظف» from somebody who says the money is sent is about the money: it stays with a person until it is confirmed.
    if (!s.paid && s.payment?.screenshotAsked && copy.STAYS_REASONS.includes(reason)) reason = 'payment';
    const resumeStage = s.stage;
    s.owner = 'human'; s.outageRetry = null;
    s.unknownCount = 0;
    s.handoff = { reason, atMs: now, inboundId, resumeStage };
    if (copy.CV_HANDOFF_REASONS.includes(reason)) purgePending();
    // Ad leads need no shift lookup and produce no customer message.
    const onShift = reason === 'ad_lead' ? false : await service('moderatorActive', () => services.moderatorActive(), false);
    if (reason === 'no_track' && !entitled() && !text) {
      const source = s.cvSource?.length ? s.cvSource : s.cvParts;
      const file = source.some(part => part.kind === 'pdf' || part.kind === 'image');
      const typed = source.some(part => part.kind === 'text') || resumeStage === 'job_search';
      reply(copy.talentReferralAr(file ? 'linkedin' : typed ? 'cv' : undefined));
    } else reply(text ?? copy.handoffLineAr(reason, onShift));
    result.handoff = {
      reason, inboundId, atMs: now, noteAr: handoffNoteAr(s, reason),
      priority: copy.HIGH_PRIORITY_REASONS.includes(reason) ? 'high' : 'normal',
    };
    event('handoff', { reason });
    if (copy.CV_HANDOFF_REASONS.includes(reason)) event('routed_cv');
    if (reason === 'subscribe') event('subscribe_requested');
  }
  /** #156: what the picture shows. null: nobody could read it, so a person looks as before. */
  async function readReceipt(m: InboundMessage): Promise<ReceiptFacts | null> {
    const file = m.file;
    if (!file || !s.consent || m.kind !== 'image' && m.kind !== 'pdf' || !services.readReceipt) return null;
    const facts = await service('readReceipt', () => services.readReceipt!(file, m.kind), null);
    if (facts) event('receipt_checked', { verdict: facts.verdict });
    return facts;
  }
  /** They say the money is sent, so this hand-off starts with the payment messages. */
  function checkMoney(receipt?: ReceiptFacts | null): void {
    if (result.handoff?.reason !== 'payment' || result.handoff.stays || !s.handoff) return;
    result.handoff.claim = true; s.handoff.claim = true;
    if (receipt !== undefined) result.handoff.receipt = receipt;
  }
  const transferSeen = async (): Promise<boolean> => !!services.transferSeen
    && service('transferSeen', () => services.transferSeen!(offerTrack(), s.paid !== null, s.startedAtMs), false);
  /** Three quick messages before our first line arrives are one misunderstanding, not three (Dec 26: such bursts called the owner). */
  const sameBurst = (): boolean => s.unknownCount > 0 && s.unknownAtMs !== undefined && message?.lastShownAtMs !== undefined
    && (message.lastShownAtMs <= s.unknownAtMs || message.lastShownAtMs > message.atMs);
  async function unknown(prompt: string, limit: number = FUNNEL_LIMITS.unknownBeforeHandoff): Promise<void> {
    if (sameBurst()) { reply(prompt); return; }
    s.unknownCount += 1;
    if (message?.lastShownAtMs !== undefined) s.unknownAtMs = message.atMs;
    if (s.unknownCount >= limit) await handoff('unclassified');
    else reply(prompt);
  }
  const heard = (line: string): number => s.salesTalk?.filter(turn => turn.a === line.slice(0, 320)).length ?? 0;
  /** The fixed line for what holds them back at the offer, when no model's answer can be sent. */
  async function answerDoubt(text: string): Promise<boolean> {
    const held = grammar.holdsBack(text);
    if (!held) return false;
    const line = held === 'money' || held === 'after_work' ? copy.NO_MONEY : held === 'trust' ? copy.TRUST_ANSWER : held === 'jobs' ? copy.SEARCH_ELSEWHERE : copy.LATER;
    // The same doubt a second time needs a person, not the same words.
    if (heard(line) > (held === 'later' ? 1 : 0)) { await handoff(line === copy.NO_MONEY ? 'price' : 'unclassified', line === copy.NO_MONEY ? copy.PRICE_OBJECTION : undefined); return true; }
    s.unknownCount = 0; s.awaiting = null; remember(text, line, false, line === copy.NO_MONEY); reply(line); return true;
  }
  /** The customer's own question, worded by the model from facts the code supplies. Only after the consent, and only
   * where the alternative is the same fixed line again (campaign 2026-12-22). False = the caller's fixed reply stands. */
  async function askAi(text: string): Promise<{ step: SalesQuestion['step']; answer: SalesAnswer; used: { sinceMs: number; count: number } } | null> {
    // Before the consent, and before the offer, only for a message the model has just read (#176).
    const step = s.stage === 'paywall' ? 'offer' as const : s.stage === 'awaiting_cv' ? 'describe_work' as const : s.stage === 'card' ? 'confirm_card' as const
      : read && (spot?.step === 'search' || spot?.step === 'jobs' || spot?.step === 'consent') ? spot.step : null;
    if (askedAi || !step || s.noReading || entitled() || !s.consent && !read || erasureActive(s) || !services.answerQuestion || grammar.looksLikeJobPost(text)) return null;
    const used = s.aiAnswers && now - s.aiAnswers.sinceMs < 24 * 3_600_000 ? s.aiAnswers : { sinceMs: now, count: 0 };
    if (used.count >= FUNNEL_LIMITS.maxAiAnswersPerDay) return null;
    const p = s.profile, roles = (p?.roleIds ?? []).map(id => ROLE_LABEL_AR[id]);
    const track = p?.track ?? s.wantedField?.track ?? s.jobSearch?.field?.track ?? null;
    const situation = [step === 'offer' && s.payment?.awaitingReceipt && (s.payment.choosing ? 'وصلته قايمة طرق الدفع في الشات ولسه ما اختارش منها' : 'طرق الدفع وصلته قبل كده في الشات'),
      step === 'offer' && declined() && copy.SAID_NO_FACT];
    const customer = (read && !p ? [...fileLines(s), ...situation] : [roles.length ? `المجال: ${roles.join('، ')}` : track && `المجال: ${SANAD_TRACK_LABEL_AR[track]}`, p?.cityText && `المدينة: ${p.cityText}`, p?.years && `الخبرة: ${p.years} سنة`,
      p?.gender && (p.gender === 'female' ? 'female' : 'male'),
      ...situation,
      s.avoid && `قال إنه مش عايز: ${[...(s.avoid.tracks ?? []).map(id => SANAD_TRACK_LABEL_AR[id]), ...(s.avoid.roleIds ?? []).map(id => ROLE_LABEL_AR[id]), ...(s.avoid.english ? ['شغل بالإنجليزي'] : [])].join('، ')}`, ...(s.file?.notes ?? [])]).filter((line): line is string => !!line);
    const early = !s.consent, talk = (s.salesTalk ?? []).map(({ q, a }) => ({ q, a }));
    // Counted before the call and asked once per message: a rejected wording costs the same as a sent one.
    askedAi = true; s.aiAnswers = { sinceMs: used.sinceMs, count: used.count + 1 };
    const answer = await service('answerQuestion', () => services.answerQuestion!({ question: early ? scrubContacts(theirs(text)) : theirs(text), step, customer, returning: s.paid !== null, ...(early ? { early } : {}),
      vacancyIds: step === 'offer' ? s.preview?.vacancyIds ?? [] : step === 'jobs' ? s.guided?.jobs?.map(job => job.vacancyId) ?? [] : [], track,
      history: step !== 'offer' && s.file?.talk.length || !talk.length ? talkPairs(s.file) : talk }, { pool, dataClass }), null);
    if (!answer) return null;
    const trace = { step, v: SALES_ANSWER_PROMPT_VERSION, ...(answer.by ? { by: answer.by } : {}), ...(early ? { early } : {}) };
    if (answer.kind === 'rejected') event('ai_rejected', { reason: answer.reason ?? 'invalid_output', ...trace });
    else if (answer.kind !== 'down') event('ai_answered', { kind: answer.kind, ...trace });
    return { step, answer, used };
  }
  /** Only the answer itself, for a message that asks and wants something done as well. */
  async function lineByAi(text: string): Promise<string | null> {
    const asked = await askAi(text);
    return asked?.answer.kind === 'answer' ? asked.answer.text : null;
  }
  async function answerByAi(text: string): Promise<boolean> {
    const asked = await askAi(text);
    if (!asked) return false;
    const { step, answer, used } = asked;
    // The fixed reply stands. Counted with its reason: a guard that drops good answers looks from outside like a model that never answers.
    if (answer.kind === 'rejected') {
      // Dec 24: «انا مش معيا اتفع انا ظروفي وحشه جدا» got «ممكن تكتبها بطريقة تانية؟» and the offer again, because the guard dropped the model's answer.
      return step === 'offer' && await answerDoubt(text);
    }
    if (answer.kind === 'down') {
      // Nobody can read the question now. «ممكن تكتبها بطريقة تانية؟» would blame their wording, so they get what the service is and a way to a person.
      s.aiAnswers = used;
      if (step !== 'offer') return false;
      // «ظروفي متسمحش» and «مش واثق فيكم» have a line of their own in the caller; the steps under them read like nobody listened.
      if (grammar.wantsToBuy(text) || s.payment?.awaitingReceipt && grammar.methodTrouble(text)) {
        if (s.payment?.awaitingReceipt) await handoff('payment'); else await startNow(text);
        return true;
      }
      // Money already paid, or whether it comes back: the policy for a question, a person for a demand.
      if (grammar.refundOrCancel(text)) {
        if (/[?؟]|(?:^| )(?:لو|هل|ينفع|ممكن) /u.test(text)) { const said = copy.refundAnswerAr(await offerTerms()); s.unknownCount = 0; s.awaiting = null; remember(text, said); reply(said); }
        else await handoff('payment');
        return true;
      }
      if (grammar.refusesToPay(text)) { closeOffer(text, copy.OFFER_GOODBYE); return true; }
      if (grammar.methodTrouble(text) && !grammar.budgetObjection(text)) { await handoff('payment'); return true; }
      if (grammar.budgetObjection(text) || grammar.trustQuestion(text) || grammar.paidElsewhere(text)) return false;
      const early = grammar.earlyQuestion(text);
      if (early && early !== 'degree' && early !== 'others' && early !== 'no_pay') {
        const line = copy.EARLY_ANSWERS[early];
        if (heard(line)) { await handoff('unclassified'); return true; }
        s.unknownCount = 0; remember(text, line); reply(line + '\n' + await nextStep()); return true;
      }
      if (await answerDoubt(text)) return true;
      // After a no, how it works and how to pay are not what they are waiting for.
      if (declined()) {
        if (grammar.accuses(text)) return false;
        if (isQuestion(text)) await handoff('unclassified'); else rest(text);
        return true;
      }
      // Once. Campaign 2026-12-23: with the model down for hours somebody who asked for a person and how to pay got the same text six times.
      if (toldHow()) { await handoff(s.payment?.awaitingReceipt ? 'payment' : 'unclassified'); return true; }
      s.toldHowAtMs = now; s.unknownCount = 0; reply(copy.howItWorksAr(await offerTerms()) + '\n\n' + copy.ASK_A_PERSON); s.awaiting = 'pitch'; return true;
    }
    // Before the offer there is nothing to buy or to thank for yet: those keep the stage's own next question.
    if (step !== 'offer' && !['answer', 'goodbye'].includes(answer.kind)) return false;
    // They said no after choosing: their reason is not followed by «ابعت الإيصال». Before that, the answer to «إيه اللي موقّفك؟» may name the next step once.
    const reason = state.awaiting === 'reason', gaveReason = reason && !s.payment?.awaitingReceipt && !grammar.searchesAlone(text) && !grammar.refusesToPay(text) && !grammar.accuses(text);
    const refused = reason && !!s.payment?.awaitingReceipt || declined() && !gaveReason;
    s.unknownCount = 0; s.awaiting = null;
    if (answer.kind === 'subscribe') await startNow(text);
    else if (answer.kind === 'staff') await handoff(s.payment?.awaitingReceipt ? 'payment' : 'unclassified');
    else if (answer.kind === 'goodbye') { if (step === 'offer') closeOffer(text, copy.OFFER_GOODBYE); else reply(step === 'describe_work' || step === 'confirm_card' ? copy.PAYWALL_COURTESY : copy.JOB_SEARCH_DONE); }
    else if (answer.kind === 'discount') await handoff('price', copy.PRICE_OBJECTION);
    else if (answer.kind === 'refund') { const said = copy.refundAnswerAr(await offerTerms()); remember(text, said); reply(said); }
    else if (answer.kind === 'noted' && declined()) rest(text);
    // «وصلني ✅» after the payment details reads as «the money arrived».
    else if (answer.kind === 'noted' && s.payment?.awaitingReceipt) { remember(text, payNext(), true); reply(payNext()); }
    else if (answer.kind === 'noted') {
      const invited = !refused && !s.preview?.unsuited && !s.salesTalk?.at(-1)?.invited;
      remember(text, copy.PAYWALL_NOTED, invited); reply(invited ? copy.PAYWALL_NOTED + '\n' + await nextStep() : copy.PAYWALL_NOTED);
    }
    else {
      // How to start is said where it is the natural next step, and never under two answers in a row (the same line under every answer
      // read like a machine that does not listen). A question of their own leaves room for the reply.
      const invited = step === 'offer' && !refused && answer.invite !== false && !s.preview?.unsuited && !s.salesTalk?.at(-1)?.invited && !/[?؟][^\p{L}\p{N}]*$/u.test(answer.text);
      if (step === 'search' || step === 'jobs' || step === 'consent') { replyInWords(answer.text); return true; }
      remember(text, answer.text, invited, answer.invite === false);
      if (step !== 'offer') replyInWords(answer.text); else reply(invited ? answer.text + '\n' + await nextStep(true) : answer.text);
    }
    return true;
  }
  /** The answer, then the question that is still open. Never under two answers in a row: the same question again reads like nobody listens. */
  function replyInWords(line: string): void {
    const quiet = (s.file?.answered ?? 0) % 2 === 1;
    inWords = true;
    if (guided.owns()) guided.under(line, quiet);
    else if (s.stage === 'new') { go('routing'); event('started'); event('routing_asked'); reply(`${copy.HELLO}\n${line}\n\n${copy.ROUTING_ASK}`); }
    else reply(quiet ? line : `${line}\n\n${s.stage === 'job_search' && s.jobSearch?.offeredFor && processingReplyIsCurrent() ? copy.CONSENT_REASK : s.stage === 'routing' ? copy.ROUTING_ASK : stagePrompt()}`);
  }
  /** What the customer wrote, where the rules were given other words for it. */
  const theirs = (text: string): string => read?.words && text.trim() === read.words.trim() ? read.own : text.trim();
  const toldHow = (): boolean => s.toldHowAtMs != null && now - s.toldHowAtMs < 24 * 3_600_000;
  function remember(question: string, said: string, invited = false, quiet = false): void {
    s.salesTalk = [...(s.salesTalk ?? []), { q: scrubContacts(theirs(question)).slice(0, 200), a: said.slice(0, 320), ...(invited ? { invited } : {}), ...(quiet ? { quiet } : {}) }].slice(-4);
  }
  /** Under 18 nothing is sold (owner, Dec 29, #185): one line, no list and no price, until they say another age. */
  function tooYoung(): void {
    s.unknownCount = 0; s.awaiting = null; s.offerQuestion = null; s.payment = null; if (s.jobSearch) delete s.jobSearch.offeredFor;
    go('job_search'); settled = true; remember(message?.text ?? '', copy.TOO_YOUNG, false, true); reply(copy.TOO_YOUNG); event('too_young');
  }
  /** Before anything else reads the message. A person, their data, a complaint, money they sent and a CV order are answered as always; so is whoever has the account already. */
  async function underAge(text: string): Promise<boolean> {
    // A menu of ways to pay is no account yet.
    const account = !!s.payment?.screenshotAsked || paying() && !s.payment?.choosing;
    if (entitled() || account || !text.trim()) return false;
    const post = grammar.looksLikeJobPost(text) && !grammar.seeksWork(text), own = guided.begin() && guided.owns();
    if (own) guided.remember(text); else { const age = post ? null : ageNow(text, s.toldAge); if (age !== null) s.toldAge = age; else if ((s.toldAge ?? 18) < 18 && wasYears(text, s.toldAge!)) delete s.toldAge; }
    if (own ? !guided.minor() : (s.toldAge ?? 18) >= 18) return false;
    if (post || grammar.humanHandoffRequest(text) || grammar.complaintRequest(text) || grammar.paidUs(text) || grammar.paymentClaim(text) || grammar.refundOrCancel(text)) return false;
    // Their data, who we are, a bot or not: the answer as always, with the line under it. The fixed answers of the offer name the price.
    const pays = grammar.asksHowToPay(text) || grammar.asksWhereToPay(text) || grammar.paywallIntent(text) !== null, asked = pays ? null
      : grammar.privacyRequest(text, true) || grammar.dataQuestion(text) ? privacyDetails() : grammar.trustQuestion(text) || grammar.asksIfBot(text) ? copy.TRUST_ANSWER : null;
    if (!pays && ['cv', 'linkedin'].includes(grammar.routingIntent(text) ?? '')) return false;
    if (!asked && heard(copy.TOO_YOUNG) && (grammar.isAcknowledgement(text) || grammar.isCourtesy(text))) return rest(text);
    if (own) await guided.stopMinor(text.trim()); else tooYoung();
    if (asked) { const last = result.replies.at(-1); if (last?.kind === 'text') last.text = `${asked}\n\n${last.text}`; }
    return true;
  }
  /** The payment text is out: a receipt is asked only from somebody who has an account to pay to. */
  const payNext = (): string => s.payment?.choosing ? copy.PICK_METHOD_AGAIN : copy.RECEIPT_PROMPT;
  /** What to send next at the offer: the receipt once the payment details are out, else 1 or 2. */
  async function nextStep(once = false): Promise<string> {
    if (declined() && !once) return '';
    if (guided.owns()) return stagePrompt();
    if (s.payment?.awaitingReceipt) return payNext();
    s.awaiting = 'pitch';
    return copy.startPromptAr(await offerTerms());
  }
  /** After a no, to something that asks nothing: one line that leaves the door open, then quiet. */
  function rest(text: string): true {
    s.unknownCount = 0; s.awaiting = null;
    if (heard(copy.LATER)) cardOnItsWay = true; else { remember(text, copy.LATER, false, true); reply(copy.LATER); }
    return true;
  }
  /** Thanks or a no at the offer: ask once what holds them back, then say goodbye. */
  function closeOffer(text: string, goodbye: string): void {
    const ask = !s.reasonAsked && s.preview?.status === 'shown' && !s.preview.unsuited && !s.paid && !grammar.insults(text);
    s.unknownCount = 0; s.awaiting = ask ? 'reason' : null;
    // The first thanks is only thanks.
    if (!ask || goodbye === copy.OFFER_GOODBYE) s.declined = true;
    if (!ask && s.accused) s.accused = 2;
    // After a goodbye nobody is waiting for a receipt, unless they said the money is on its way.
    if (!ask && s.payment && !s.payment.screenshotAsked) s.payment.awaitingReceipt = false;
    if (ask) { s.reasonAsked = true; remember(text, copy.ASK_REASON); }
    reply(ask ? copy.ASK_REASON : goodbye);
  }
  async function receiveForward(forward: Parameters<FunnelServices['recordForward']>[0], notScreened?: () => Promise<void>): Promise<void> {
    if (!s.consent) { reply(copy.CONSENT_REASK); return; }
    const r = await service('recordForward', () => services.recordForward(forward), { ok: false } as const);
    if (r.ok && forward.kind === 'image') consumedFileIds.add(forward.file.fileId);
    event('forward_received', { kind: forward.kind, status: r.ok ? r.status : 'failed' });
    // A payment-shaped text that turned out not to be a screenable job post keeps the V4 human route.
    if (!r.ok && notScreened) { await notScreened(); return; }
    if (!r.ok && 'error' in r && r.error === 'daily_limit') {
      reply(copy.FORWARD_DAILY_LIMIT);
      return;
    }
    reply(!r.ok ? copy.FORWARD_FAILED : r.status === 'rejected' ? copy.FORWARD_REJECTED : r.partial ? copy.FORWARD_ACK_UNVERIFIED : copy.FORWARD_ACK);
  }
  function toConsent(): void {
    const earlyFile = s.cvParts.length > 0 && !s.jobSearch?.noticeAtMs && !s.jobSearch?.infoAtMs && !entitled()
      && !erasureActive(s) && ['new', 'routing', 'job_search'].includes(s.stage);
    if (earlyFile) s.jobSearch = { ...s.jobSearch, infoAtMs: now };
    go('consent');
    event('consent_asked'); reply(earlyFile ? copy.EARLY_FILE_NOTICE : copy.CONSENT_NOTICE);
  }
  /** What the search still needs is null; a home-work search needs no city and, without a field, takes the open ones. */
  function searchQuery(js: NonNullable<FunnelState['jobSearch']>): JobSearch | null {
    const any = !js.field && (js.any || js.remoteOnly);
    const field = js.field ?? (any ? ANY_FIELD : null), place = js.remoteOnly ? { governorate: null, metro: null } : js.place;
    return field && place ? { field, place, ...(js.remoteOnly ? { remoteOnly: true } : {}), ...(any ? { any: true } : {}),
      ...(js.excluded ? { excluded: js.excluded } : {}), ...(js.languages ? { languages: js.languages } : {}),
      ...(js.arabicOnly ? { arabicOnly: true } : {}), ...(s.heardGender ? { gender: s.heardGender } : {}), ...(s.avoid ? { avoid: s.avoid } : {}) } : null;
  }
  /** Their words about work, kept for the analysis they may agree to next, so nobody types the same CV twice. */
  function keepDraft(text: string): void {
    if (!s.synthetic) s.cvDraft = [s.cvDraft, theirs(text)].filter(Boolean).join('\n').slice(-FUNNEL_LIMITS.maxCvDraftChars);
  }
  const describesWork = (text: string): boolean => experienceDetail(text) || !!searchChoices(text).field || !!searchChoices(text).place;
  /** After the yes, a few words about their work are kept and only the rest is asked for: «دليفري 19 الجيزة» got the whole question again (Dec 26). False: nothing of their work is in them. */
  async function partOfTheirWork(text: string): Promise<boolean> {
    if (entitled() || s.synthetic || s.fieldPick || text.trim().length >= FUNNEL_LIMITS.minCvTextChars || asksSomething(text) || grammar.looksLikeJobPost(text) || !describesWork(text)) return false;
    const asked = !!s.cvDraft; keepDraft(text);
    if ((s.wantedField || searchChoices(s.cvDraft!).field) && experienceDetail(s.cvDraft!)) { s.cvParts.push(textPart(s.cvDraft!, 'text')); await runExtraction(false); }
    else if (asked) await unknown(copy.ASK_EXPERIENCE_REASK);
    else { s.unknownCount = 0; reply(copy.ASK_EXPERIENCE); }
    return true;
  }
  function searchFacts(): string | null {
    const js = s.jobSearch;
    if (s.synthetic || !js?.offeredFor) return null;
    const field = js.field ? js.field.roleId ? ROLE_LABEL_AR[js.field.roleId] : SANAD_TRACK_LABEL_AR[js.field.track]
      : ENTRY_TRACKS.filter(track => !js.excluded?.includes(track)).map(track => SANAD_TRACK_LABEL_AR[track]).join(' أو ');
    const place = js.place?.governorate ? GOVERNORATE_LABEL_AR[js.place.governorate] : js.place?.metro ? METRO_LABEL_AR[js.place.metro] : null;
    return [WANTED_LINE + field, place && `المدينة: ${place}`, js.remoteOnly && 'من البيت'].filter(Boolean).join('، ');
  }
  /** The free list and the consent question in ONE message (campaign 2026-12-22: «ابعت كمّل» between them lost most customers).
   * The search itself needs no consent; only a reply to the delivered notice grants the analysis. */
  async function runSearch(hello = ''): Promise<void> {
    const js = s.jobSearch!, query = searchQuery(js)!, offeredBefore = !!js.offeredFor;
    const items = await service('suggestJobs', () => services.suggestJobs?.(query) ?? null, null);
    delete js.offeredFor; delete js.retry; delete js.remoteNone; delete js.told; delete js.unseen; delete js.onlyFor; delete js.declined; delete s.askedAgain;
    if (!items) { js.retry = true; reply(hello + copy.SEARCH_UNAVAILABLE); return; }
    event('jobs_listed', { field: query.any ? 'any' : query.field.track, count: items.length, remote: !!query.remoteOnly, elsewhere: !!items[0]?.elsewhere });
    const list = hello + copy.jobSuggestionsAr(items, { remoteOnly: query.remoteOnly, any: query.any });
    if (!items.length) {
      if (query.remoteOnly) {
        js.remoteNone = true;
        reply(list + '\n' + (js.field ? copy.ON_SITE_INSTEAD : copy.ON_SITE_FIELD)); return;
      }
      reply(list + '\n' + copy.ANOTHER_SEARCH); return;
    }
    js.offeredFor = query.field.track;
    const onlyFor = [...new Set(items.flatMap(item => item.onlyFor ?? []))];
    if (onlyFor.length) js.onlyFor = onlyFor;
    if (s.consent && !erasureActive(s)) { if (js.field && !js.any) s.wantedField = js.field; s.wantedRemote = !!js.remoteOnly; s.cvDraft = [searchFacts(), s.cvDraft].filter(Boolean).join('\n') || null; go('awaiting_cv'); reply(list + '\n\n' + stagePrompt()); return; }
    if (!offeredBefore) event('consent_asked');
    // Said in full once: under a second list it would be the same speech again.
    const intro = js.introduced ? copy.NEXT_STEP_FREE : copy.introAr(await offerTerms());
    js.introduced = true;
    reply(list + '\n\n' + intro + '\n\n' + copy.CONSENT_NOTICE);
  }
  async function jobSearch(input: string, entering = false): Promise<void> {
    const agreed = entering ? null : grammar.leadingYes(input);
    // The question on their screen when they typed owns a bare digit: «1» after the consent notice is a yes, after the menu it is
    // accounting. A copy delivered after they typed counts only by its first delivery.
    const onScreen = (q: QuestionDispatch | null | undefined) => [q?.sentAtMs, q?.firstSentAtMs].find(at => at != null && at < (message?.atMs ?? Infinity)) ?? 0;
    const consentLast = !!s.processingNotice && onScreen(s.processingNotice) >= onScreen(s.jobSearch?.menu);
    if (agreed && s.jobSearch?.offeredFor && (consentLast || !/^\s*[1١۱]/u.test(input)) && processingReplyIsCurrent()) { s.unknownCount = 0; keepDraft(agreed.rest); await grantProcessing('موافق'); return; }
    const text = agreed ? agreed.rest : input;
    const jobPost = grammar.looksLikeJobPost(text) && !grammar.seeksWork(text);
    // «أنا راجل» under a list with a post for women: that list was wrong for them.
    const corrected = !!genderNow && !!s.jobSearch?.offeredFor && !!s.jobSearch.onlyFor?.some(gender => gender !== genderNow);
    const js = s.jobSearch ?? {}, offered = !!js.offeredFor, value = normalizeLoose(text);
    const hello = entering && state.stage === 'new' ? copy.HELLO + '\n' : '';
    const consentOpen = offered && consentLast;
    const pick = entering || jobPost || !js.menu ? null : menuPick(text);
    const picked = pick && (!pick.alone || !!message && questionReplyIsCurrent(js.menu, message) && !(consentOpen && pick.n <= 2)) ? pick : null;
    if (!entering && ['كمل', 'نكمل', 'عايز اكمل', 'عاوز اكمل', 'كملي', 'اكمل'].includes(value)) { if (offered && processingReplyIsCurrent()) { s.unknownCount = 0; reply(copy.CONSENT_REASK); } else toConsent(); return; }
    if (!entering && !jobPost && grammar.offersCv(text) && !searchChoices(text).field) { s.unknownCount = 0; reply(copy.SEND_CV_HERE); return; }
    const answer = entering || jobPost || picked ? null : offered && (saysNo || noToAi(text) || grammar.refusesAnalysis(text) || grammar.leaves(text) || grammar.refusesTheTool(text) || grammar.refusesInWords(text) && !saysSearch(text) && !searchChoices(text).arabicOnly) ? 'no' : grammar.yesNo(text);
    if (answer === 'yes') {
      if (offered && afterTheirNo(message?.text ?? text)) return;
      s.unknownCount = 0;
      // «موافق» under the talent-network referral accepts that offer.
      if (!offered && js.unseen && searchQuery(js)) await runSearch();
      else if (!offered) reply(js.outside && !js.field ? copy.talentReferralAr('cv') : askAgain());
      else if (processingReplyIsCurrent()) await grantProcessing(text);
      else toConsent();
      return;
    }
    if (answer === 'no') {
      s.unknownCount = 0;
      if (!offered) { reply(askAgain()); return; }
      s.cvDraft = null;
      if (processingReplyIsCurrent()) {
        result.consents.push({ kind: 'processing', version: processingVersion(), decision: 'refused', reply: value.slice(0, 40), inboundId: inboundId!, atMs: now });
        event('consent_refused');
      }
      // «مش هحلّل بياناتك» is said here, so it holds from here, delivered notice or not.
      if (s.jobSearch) s.jobSearch.declined = true;
      s.noReading = true; s.file = null;
      reply(copy.SEARCH_CONSENT_REFUSED); return;
    }
    const choices: SearchChoices = jobPost ? {} : searchChoices(picked ? picked.rest : text);
    if (picked) choices.field ??= picked.field;
    if (read?.avoid?.tracks) choices.excluded = [...choices.excluded ?? [], ...read.avoid.tracks];
    // «شغل في مصر» after they named their city is no request for Cairo.
    if (js.place && choices.place && !choices.place.governorate && /(?:^| )(?:في|ف|داخل|جوه|جوا) مصر(?: (?!كلها)|$)/u.test(value)) delete choices.place;
    // «مدني» alone answers «هندسة إيه؟».
    if (!choices.field && js.field?.track === 'engineering' && !js.field.roleId && !jobPost) {
      const kind = searchChoices('مهندس ' + text).field;
      if (kind?.track === 'engineering' && kind.roleId) choices.field = kind;
    }
    if (choices.abroad) {
      const { place: _place, offeredFor: _offered, ...rest } = js;
      s.unknownCount = 0; s.jobSearch = { ...rest, ...(choices.field ? { field: choices.field } : {}) };
      reply(copy.LOCAL_ONLY); return;
    }
    if (!jobPost && !choices.field && !choices.place && grammar.asksIfHome(text)) {
      s.unknownCount = 0; reply([copy.HOME_OR_OFFICE, offered ? consentAsk() : stagePrompt()].join('\n\n')); return;
    }
    const fromHome = !jobPost && grammar.homeJob(text);
    const onSite = !jobPost && !fromHome && (onSiteWork(text) || (!!js.remoteNone || offered && !!js.remoteOnly && !choices.field) && !!choices.place);
    const detail = !jobPost && experienceDetail(text);
    // «كنت شغال أمن في مول» after they chose a field is their history, not a new request.
    // «ابعت 1 لو موافق أو 2 لو مش موافق» three times under a name and a degree, after «مش موافق»: the whole question once more, then only a new search or a question gets a reply.
    const saidNo = (): boolean => {
      if (!offered || !js.declined) return false;
      if (grammar.routingIntent(text) === 'job' || asksForWork(text)) {
        // The question, the list of fields, the list once more; then they know what to write, and nobody asks them for the consent again.
        if (js.told?.includes('field')) { if (++s.unknownCount < FUNNEL_LIMITS.unknownBeforeSearchHandoff) reply(copy.ASK_JOB_FIELD_LIST); else cardOnItsWay = true; }
        else { s.unknownCount = 0; reply(copy.ASK_OTHER_FIELD); s.jobSearch = { ...js, told: [...js.told ?? [], 'field'] }; }
        return true;
      }
      if (s.askedAgain && fixedAnswer(text)) return true;
      if (asksSomething(text)) return false;
      s.unknownCount = 0;
      if (s.askedAgain) cardOnItsWay = true; else { s.askedAgain = true; reply(copy.NEXT_STEP_FREE + '\n\n' + copy.CONSENT_NOTICE); }
      return true;
    };
    const otherWork = !jobPost && !choices.field && (outsideCurrentFields(text) || !!read?.closed), outside = otherWork && !(js.field && detail);
    const anyJob = !jobPost && !choices.field && anyWork(text) && !(outside && /(?:^| )(?:في |ف )?(?:مجالي|مجالى|تخصصي)(?: |$)/u.test(value));
    const beginner = !jobPost && !choices.field && !outside && starter(text);
    // «عندي خبرة ٥ سنين … وبعرف مرتبات» after they chose a field describes them; it does not change the search.
    if (choices.field && js.field && !picked && detail && value.split(' ').length > 6) delete choices.field;
    if (choices.field || choices.place || beginner || outside || detail) keepDraft(text);
    if (outside && !anyJob) {
      const { offeredFor: _offered, ...rest } = js;
      s.unknownCount = 0; s.jobSearch = { ...rest, ...(choices.place ? { place: choices.place } : {}), outside: true };
      event('outside_field');
      reply(js.outside ? copy.OUTSIDE_AGAIN : [hello.trim(), copy.talentReferralAr('cv'), copy.TRY_ANOTHER_FIELD].filter(Boolean).join('\n\n')); return;
    }
    // «أعمل مدرسة، خبرة ١٦ سنة» after they chose accounting: said now, not after the whole review. What they used to do is only history.
    if (offered && otherWork && detail && !choices.place && js.field && !/(?:^| )(?:و)?(?:كنت|اشتغلت|سابقا|زمان|قبل كده)(?: |$)/u.test(value)) {
      s.unknownCount = 0; reply(copy.workNowAr(SANAD_TRACK_LABEL_AR[js.field.track]) + '\n\n' + consentAsk()); return;
    }
    if (offered && !picked && !choices.place && picksListedJob(text)) {
      s.unknownCount = 0; reply(copy.JOB_PICK + '\n\n' + copy.NEXT_STEP_FREE + '\n\n' + consentAsk()); return;
    }
    if (offered && grammar.translationRequest(text)) {
      s.unknownCount = 0; s.jobSearch = { ...js, arabicOnly: true };
      reply(copy.JOB_TITLES_AS_POSTED + '\n\n' + consentAsk()); return;
    }
    // «شغل داخل محافظة قنا», asked for the field, and again: any work there (campaign 2026-12-23: three times the same menu).
    const insists = !offered && !jobPost && !choices.field && !js.field && !!choices.place && JSON.stringify(choices.place) === JSON.stringify(js.place) && /(?:^| )(?:شغل|وظيفه|وظايف|عمل|فرصه)(?: |$)/u.test(value);
    const anyField = anyJob || insists || beginner && !js.field;
    const searched = offered && !corrected ? JSON.stringify(searchQuery(js)) : null;
    const out = jobPost ? null : hearWishes(text);
    if (choices.field) openField(choices.field);
    if (!choices.field && !choices.place && !anyField && !fromHome && !onSite && !choices.excluded && !choices.arabicOnly && !choices.languages && !beginner && !out && !corrected) {
      if (js.retry && searchQuery(js)) { s.unknownCount = 0; await runSearch(); return; }
      if (entering) { reply(hello + stagePrompt()); return; }
      const next = offered ? copy.NEXT_STEP_FREE + '\n\n' + copy.CONSENT_NOTICE : askAgain();
      // Each line once; the same words again count as not understood, so nobody hears one question for ever.
      const once = async (told: NonNullable<NonNullable<FunnelState['jobSearch']>['told']>[number], line: string, other: string): Promise<void> => {
        if (s.jobSearch?.told?.includes(told)) { await unknown(other, FUNNEL_LIMITS.unknownBeforeSearchHandoff); return; }
        s.unknownCount = 0; s.jobSearch = { ...(s.jobSearch ?? {}), told: [...s.jobSearch?.told ?? [], told] }; reply(line);
      };
      if (!jobPost && grammar.anotherField(text)) { await once('field', copy.ASK_OTHER_FIELD, copy.ASK_JOB_FIELD_LIST); return; }
      // «عايزة في محافظتي», «قريب من البيت»: nobody asked them where home is.
      if (!jobPost && refusesPlace(text)) { await once('place', copy.ASK_JOB_PLACE, copy.ASK_JOB_PLACE_HELP); return; }
      if (!jobPost && grammar.nearMe(text) && (offered || !js.place)) {
        const ask = js.place && !/(?:^| )\S{0,2}محافظتي(?: |$)/u.test(value) ? copy.CITY_LEVEL + '\n\n' + copy.CONSENT_REASK : offered || js.field || js.any ? copy.ASK_JOB_PLACE : stagePrompt();
        await once('near', ask, ask === copy.ASK_JOB_PLACE ? copy.ASK_JOB_PLACE_HELP : copy.ASK_JOB_PLACE); return;
      }
      if (!asksWhatIsAvailable(text) && saidNo()) return;
      if (!jobPost && grammar.waits(text)) { await once('wait', offered && processingReplyIsCurrent() ? copy.CONSENT_REASK : next, next); return; }
      if (!jobPost && asksWhatIsAvailable(text)) { s.unknownCount = 0; reply(offered ? copy.SAME_SEARCH + '\n\n' + consentAsk() : next); return; }
      // Age, years or a salary wish is an answer to a later question, not a misunderstanding.
      if (detail) { s.unknownCount = 0; reply(offered ? copy.DETAIL_NOTED + '\n\n' + consentAsk() : next); return; }
      const first = s.unknownCount === 0;
      // The notice is above it: one line first, the whole of it only when that was no help, and never the same words twice.
      await unknown(offered ? first === processingReplyIsCurrent() ? copy.CONSENT_REASK : next
        : (js.field || js.any || js.remoteOnly) && !js.place ? first ? copy.ASK_JOB_PLACE_HELP : copy.JOB_SEARCH_HELP
        : js.place && !js.field ? first ? copy.ASK_JOB_FIELD_LIST : copy.JOB_SEARCH_HELP
        : first ? copy.JOB_SEARCH_HELP : copy.ASK_JOB_FIELD_LIST, FUNNEL_LIMITS.unknownBeforeSearchHandoff);
      return;
    }
    s.unknownCount = 0;
    const next = { ...js };
    if (choices.field) { next.field = choices.field; delete next.any; } else if (anyField) { next.any = true; delete next.field; }
    if (choices.place) next.place = choices.place;
    const excluded = [...new Set([...js.excluded ?? [], ...choices.excluded ?? []])].filter(track => track !== choices.field?.track);
    if (excluded.length) next.excluded = excluded; else delete next.excluded;
    if (next.field && excluded.includes(next.field.track)) delete next.field;
    if (choices.languages) { next.languages = [...new Set([...js.languages ?? [], ...choices.languages])]; delete next.arabicOnly; }
    if (choices.arabicOnly) next.arabicOnly = true;
    if (fromHome) next.remoteOnly = true;
    else if (onSite) { delete next.remoteOnly; delete next.remoteNone; if (!next.field && next.place) next.any = true; }
    const lead = hello + (beginner && js.field ? copy.BEGINNER_OK + '\n' : '');
    // Asked once, together with the city when that is missing too.
    const askKind = next.field?.track === 'engineering' && !next.field.roleId && !js.kindAsked;
    if (askKind) next.kindAsked = true;
    const query = searchQuery(next);
    if (askKind || !query) {
      const info = next.infoAtMs == null && next.noticeAtMs == null ? copy.SEARCH_PRIVACY + '\n\n' : '';
      if (info) next.infoAtMs = now;
      delete next.offeredFor; s.jobSearch = next;
      reply(lead + info + (askKind ? copy.ASK_ENGINEERING + (query ? '' : '\n' + copy.ASK_JOB_PLACE) : stagePrompt())); return;
    }
    if (JSON.stringify(query) === searched) {
      s.jobSearch = next;
      if (!choices.field && !choices.place && saidNo()) return;
      reply(lead + (lead ? '' : copy.SAME_SEARCH + '\n\n') + (processingReplyIsCurrent() ? '' : copy.NEXT_STEP_FREE + '\n\n') + consentAsk()); return;
    }
    s.jobSearch = next; await runSearch(lead);
  }
  async function usedPreview(): Promise<void> {
    s.preview = { status: 'used_before', atMs: now, vacancyIds: [] };
    go('paywall'); s.awaiting = 'pitch';
    s.offerQuestion = null; reply(copy.PREVIEW_USED_BEFORE + '\n' + copy.pitchAr(await offerTerms()));
    event('preview_used_before'); event('pitch_sent');
  }
  async function route(intent: grammar.RoutingIntent | null): Promise<boolean> {
    if (intent === null) return false;
    s.unknownCount = 0;
    if (intent === 'job') {
      event('routed_job');
      if (s.cvParts.length || entitled() || erasureActive(s)) toConsent();
      else { go('job_search'); await jobSearch(read?.words ?? message?.text ?? '', true); }
    } else await handoff(intent === 'cv' ? 'cv_request' : intent === 'linkedin' ? 'linkedin_request' : intent === 'price' ? 'price_cv' : intent);
    return true;
  }
  async function routeEntry(m: InboundMessage, withMenu: boolean): Promise<boolean> {
    if (m.kind !== 'text' && m.kind !== 'pdf' && m.kind !== 'image') return false;
    const choice = withMenu ? grammar.menuChoice(m.text) : null;
    const intent = choice === 1 ? 'job' : choice === 2 ? 'cv' : grammar.routingIntent(m.text);
    if (intent === null && m.kind === 'text' && (grammar.refusesJob(m.text) || grammar.leaves(m.text))) { s.unknownCount = 0; reply(copy.JOB_SEARCH_DONE); return true; }
    if (intent === null) {
      if (m.kind !== 'text' || grammar.looksLikeJobPost(m.text)) return false;
      // After the first question a bare «مبيعات», «الجيزة» or «أي شغل» already answers it.
      const { field, place } = withMenu ? searchChoices(m.text) : {};
      return field || place || withMenu && (anyWork(m.text) || starter(m.text) || outsideCurrentFields(m.text) || grammar.homeJob(m.text)
          || /(?:^| )(?:شغل|وظيفه|وظايف)(?= |$)/u.test(normalizeLoose(m.text)))
        || startsWithJobDetails(m.text) ? route('job') : false;
    }
    if (m.kind === 'pdf' || m.kind === 'image') {
      if (intent === 'job') {
        const part = acceptFile(m); if (part) queueFile(part);
      } else if (m.file?.fileId) result.purgeFileIds.push(m.file.fileId);
    }
    return route(intent);
  }

  /** Returns a part without appending it; callers decide whether it replaces prior uploads. */
  function acceptFile(m: InboundMessage): CvPart | null {
    if (s.synthetic) { reply(copy.FILE_UNSUPPORTED); return null; }
    const file = m.file;
    if (!file) { reply(copy.FILE_UNREADABLE); return null; }
    if (m.kind === 'pdf') {
      if (file.bytes > FUNNEL_LIMITS.pdfMaxBytes) { reply(copy.PDF_TOO_BIG); return null; }
      if (file.pages == null) { reply(copy.FILE_UNREADABLE); return null; }
      if (file.pages > FUNNEL_LIMITS.pdfMaxPages) { reply(copy.PDF_TOO_MANY_PAGES); return null; }
    } else {
      if (file.bytes > FUNNEL_LIMITS.imageMaxBytes) { reply(copy.IMAGE_TOO_BIG); return null; }
      if (s.cvParts.some((part) => part.kind === 'pdf')) return null;
      if (s.cvParts.filter((part) => part.kind === 'image').length >= FUNNEL_LIMITS.maxPhotos) return null;
    }
    s.unknownCount = 0;
    return {
      kind: m.kind === 'pdf' ? 'pdf' : 'image', fileId: file.fileId, text: null,
      mimeType: file.mimeType, bytes: file.bytes, pages: m.kind === 'pdf' ? file.pages ?? null : null,
      inboundId: m.id, atMs: m.atMs,
    };
  }
  function queueFile(part: CvPart, replacePhotos = false): void {
    if (part.kind === 'pdf' || replacePhotos) purgePending();
    s.cvParts.push(part);
  }
  function textPart(text: string, kind: 'text' | 'voice_transcript'): CvPart {
    const bounded = truncateCvText(text, FUNNEL_LIMITS.maxCvTextChars);
    return { kind, text: bounded.text, ...(bounded.truncated ? { truncated: true } : {}), fileId: null, mimeType: null,
      bytes: 0, pages: null, inboundId: inboundId!, atMs: now };
  }
  async function askToWrite(): Promise<false> { await unknown(copy.ASK_EXPERIENCE_REASK); return false; }
  async function transcribeVoice(m: InboundMessage, cvIntake = false, replacement = false): Promise<string | null> {
    // «مش عايز ذكاء اصطناعي» holds after the consent as well: nothing of theirs goes to a model that listens.
    if (s.synthetic || s.noReading) { reply(copy.WRITE_PLEASE); return null; }
    if (!s.consent) { reply(copy.CONSENT_REASK); return null; }
    if (!m.file || m.file.durationBoundSec == null) { reply(copy.VOICE_FORMAT); return null; }
    if (m.file.durationBoundSec > FUNNEL_LIMITS.voiceMaxSeconds) { reply(copy.VOICE_TOO_LONG); return null; }
    // At the limit what they write is enough (`runExtraction`), so they are asked to write it.
    if (cvIntake && !await claimExtraction(replacement, s.stage === 'awaiting_cv' ? askToWrite : undefined)) return null;
    const r = await service('transcribe', () => services.transcribe(m.file!, { pool }), unavailable);
    // Audit #14 (Dec 21): a free intake's claim is for reading a CV. A voice note that yields no CV text (no transcript
    // for any reason, or a transcript that is a command/question) gives it back, so two outages cannot burn both
    // attempts before the customer's real PDF arrives.
    const release = async () => {
      if (cvIntake && !entitled()) await service('releaseExtraction', () => services.releaseExtraction({ replacement }), undefined);
    };
    if (r.ok) {
      consumedFileIds.add(m.file.fileId);
      // Under the card a voice note may say nothing we can use: applyEdit decides whether it counts.
      if (s.stage !== 'card' && s.stage !== 'editing') s.unknownCount = 0;
      if (grammar.gmailDisconnectRequest(r.text)) { await release(); await disconnectGmail(); return null; }
      if (!(s.master?.interview && grammar.interviewEnd(r.text)) && (await answersErasure(r.text) || handleControl(r.text)) || await distressed(r.text) || await underAge(r.text) || await guided.heard(r.text) || dropsEarlyAnswer(r.text) || await interceptPayment(r.text) || await answerConversation(r.text) || await interceptCvRequest(r.text)) {
        await release(); return null;
      }
      return r.text;
    }
    await release();
    // «ابعت 1 بعد شوية» would be a «1» in the CV, and the recording is gone by then: they are asked to write it.
    reply(copy.VOICE_FAILED);
    return null;
  }
  async function extractionFailed(error: string): Promise<void> {
    event('extraction_failed', { error }); await handoff('extraction_failed');
  }
  /** Owner 5-أ: a subscriber's build/read outage is retried by the gateway tick (outage-retry.ts), with ONE waiting
   * message per build. 'none' = not an outage, or a build before the subscription; 'exhausted' = every retry failed (hand off).
   * Before the subscription only the reading of a CV is retried, over a day (leadRetryMinutes). */
  function outageRetry(kind: 'master' | 'extraction', error: string, replacement = false): 'retry' | 'exhausted' | 'none' {
    const lead = !entitled();
    if (lead && (kind === 'master' || s.synthetic) || !['unavailable', 'budget_exhausted', 'no_provider', 'timeout'].includes(error)) { clearRetry(kind); return 'none'; }
    const last = s.outageRetry?.kind === kind ? s.outageRetry.attempt : 0;
    // What the customer writes while waiting is one more try, not one of the day's scheduled ones.
    const attempt = lead && last && input.kind === 'inbound' ? last : last + 1;
    if (attempt > (lead ? FUNNEL_LIMITS.leadRetryMinutes.length : FUNNEL_LIMITS.outageRetries)) { s.outageRetry = null; return 'exhausted'; }
    s.outageRetry = { kind, attempt, dueAtMs: now + (lead ? FUNNEL_LIMITS.leadRetryMinutes[attempt - 1] * 60_000 : FUNNEL_LIMITS.outageRetryDelayMs), ...(replacement ? { replacement: true } : {}) };
    event('outage_retry_scheduled', { kind, attempt });
    // Silent on the tick's own retries; a customer who writes meanwhile is still answered.
    if (attempt === 1 && input.kind !== 'retry_due' || input.kind === 'inbound') reply(kind === 'master' ? copy.MASTER_PREPARING : lead ? copy.CV_WAITING : copy.CV_READING);
    return 'retry';
  }
  function clearRetry(kind: 'master' | 'extraction'): void { if (s.outageRetry?.kind === kind) s.outageRetry = null; }
  async function claimExtraction(replacement: boolean, /** At the limit of free readings, before there is a card. */ instead?: () => Promise<boolean>): Promise<boolean> {
    // A subscriber's CV is read on the paid budget: the free preview's attempt limits don't apply.
    if (entitled()) return true;
    const claim = await service('claimExtraction', () => services.claimExtraction({ replacement }), null);
    if (!claim) { await extractionFailed('unavailable'); return false; }
    if (!claim.ok) {
      clearRetry('extraction'); // A refusal is final: the same retry would come due on every tick.
      if (guided.active() && !s.profile) { await guided.readRefused(); return false; }
      if (claim.reason === 'used') await usedPreview();
      else if (s.profile) {
        purgePending(); showCard(copy.ATTEMPTS_USED + '\n'); go('card');
      }
      else if (claim.reason === 'attempts' && instead) return instead();
      else await extractionFailed(claim.reason);
      return false;
    }
    return true;
  }
  /** Their CV names none of the fields Sanad searches, but they searched in (or just picked) one. */
  function useWantedField(): boolean {
    // «أنا محاسبة» and a CV read as something else: the role they named, not «مجالك مش عندنا» (campaign 2026-12-23).
    const roles = !entitled() && s.wantedField ? namedRoles(s.wantedField).filter(id => !avoidsRole(s.avoid, id)) : [];
    if (!s.profile || !roles.length) return false;
    s.profile = { ...s.profile, track: s.wantedField!.track, roleIds: roles }; return true;
  }
  /** What they turn down is remembered for the whole chat; a field they name is open again. */
  function hearWishes(text: string): Avoid | null {
    const { field, languages } = searchChoices(text), out = ruledOut(text, s.profile?.roleIds) ?? read?.avoid ?? null, one = s.jobSearch?.field;
    if (field) openField(field);
    if (languages?.includes('lang_english') && s.avoid?.english) s.avoid = { ...s.avoid, english: false };
    if (out) s.avoid = addAvoid(s.avoid, out);
    // The one job they searched is the one they turn down now: the rest of its field.
    if (one?.roleId && !field && read?.avoid?.roleIds?.includes(one.roleId)) s.jobSearch!.field = { ...one, roleId: null };
    return out;
  }
  function openField(field: JobSearch['field']): void {
    if (s.avoid) s.avoid = { ...s.avoid, tracks: s.avoid.tracks?.filter(id => id !== field.track), roleIds: s.avoid.roleIds?.filter(id => id !== field.roleId && !(field.track === 'sales' && id === 'cs_telesales')) };
  }
  /** False = nothing they do is left to search in. */
  function keepWanted(): boolean {
    if (!s.profile || !s.avoid) return true;
    const roleIds = s.profile.roleIds.filter(id => !avoidsRole(s.avoid, id));
    if (roleIds.length && roleIds.length < s.profile.roleIds.length) s.profile = { ...s.profile, roleIds };
    return roleIds.length > 0;
  }
  async function otherField(lead: string): Promise<void> {
    if (entitled()) { await handoff('no_track'); return; }
    s.cvParts = []; s.fieldPick = true; event('outside_field'); go('awaiting_cv'); reply(lead + '\n' + copy.pickOtherFieldAr(s.avoid));
  }
  /** Outside those fields: ask for a field they would also take. A subscriber still goes to the team. */
  async function outsideFields(): Promise<void> {
    if (entitled()) { await handoff('no_track'); return; }
    const again = !!s.fieldPick;
    s.cvParts = []; s.fieldPick = true; event('outside_field');
    go('awaiting_cv'); reply(again ? copy.OUTSIDE_AGAIN : copy.pickFieldAr());
  }
  async function runExtraction(replacement: boolean, preClaimed = false): Promise<void> {
    if (!s.consent) { toConsent(); return; }
    const recoveringMaster = entitled() && onboarded() && s.master?.status === 'failed' && !s.cvSource?.length;
    event('cv_received', { parts: s.cvParts.length });
    // The card from their own words, when no model reads them: an outage, the limit of free readings, or a second «this is no CV» about what they wrote.
    // Only when they told their work: a question typed after a search is no card of the field they searched in.
    const typedOnly = s.cvParts.length > 0 && s.cvParts.every(part => part.kind === 'text' || part.kind === 'voice_transcript'), said = typedOnly ? s.cvParts.map(part => part.text ?? '').join('\n') : '';
    const describing = typedOnly && s.stage === 'awaiting_cv' && !replacement && !entitled() && !s.synthetic && !s.fieldPick && !guided.active();
    const ownWords = () => describing && experienceDetail(said) && !asksSomething(said.split('\n').at(-1)!) ? profileFromWords(s.cvParts, s.wantedField ?? null) : null;
    let limit = false;
    if (!preClaimed && !await claimExtraction(replacement, describing ? async () => { if (ownWords()) return limit = true; if (describesWork(said)) s.cvDraft = said.slice(-FUNNEL_LIMITS.maxCvDraftChars); purgePending(); return askToWrite(); } : undefined)) return;
    // An attempt counts only when a provider produced something (an answer, or an invalid one). An outage
    // («unavailable», e.g. an overloaded provider), a budget denial, no provider or a local precheck gives the
    // claim back — except a voice intake's own claim, whose transcription already ran.
    const outage = (e: string): boolean => ['unavailable', 'budget_exhausted', 'no_provider', 'precheck'].includes(e);
    const giveBack: boolean[] = [];
    let r: ExtractOutcome = limit ? { ok: false, error: 'not_cv' } : await service('extractCv', () => services.extractCv(s.cvParts, { pool, dataClass }), unavailable);
    if (!r.ok && outage(r.error) && !preClaimed && !entitled()) giveBack.push(replacement);
    // Only an invalid answer is retried. An outage is not: each attempt already walks the whole provider ladder,
    // and retrying timeouts kept a customer waiting ~4 min before «فيه ضغط» (production test, 2026-11-22).
    if (!r.ok && r.error === 'invalid_output') {
      const retry = entitled() ? { ok: true as const } : await service('claimExtraction', () => services.claimExtraction({ replacement: false }), null);
      if (!retry?.ok) { clearRetry('extraction'); await extractionFailed(r.error); return; }
      r = await service('extractCv', () => services.extractCv(s.cvParts, { pool, dataClass }), unavailable);
      if (!r.ok && outage(r.error) && !entitled()) giveBack.push(false);
    }
    for (const rep of giveBack) await service('releaseExtraction', () => services.releaseExtraction({ replacement: rep }), undefined);
    const fromWords = r.ok ? null : outage(r.error) && r.error !== 'precheck' && !entitled() && !s.synthetic ? profileFromWords(s.cvParts, s.wantedField ?? null)
      : r.error === 'not_cv' && (limit || s.cvDraft) ? ownWords() : null;
    if (fromWords) { r = { ok: true, profile: fromWords }; event('card_from_words'); }
    if (!r.ok) {
      if (r.error === 'budget_exhausted' || r.error === 'no_provider' || r.error === 'unavailable') {
        const retry = outageRetry('extraction', r.error, replacement);
        if (retry === 'exhausted') { await extractionFailed(r.error); return; }
        if (retry === 'none') reply(entitled() ? copy.BUSY_PAID : copy.FREE_BUSY);
        go('collecting');
      } else if (r.error === 'precheck' || r.error === 'not_cv' || r.error === 'unreadable') {
        clearRetry('extraction');
        if (replacement && s.profile && s.cvSource?.length) {
          // Live test Dec 21: a transfer screenshot after the card threw the accepted CV and the card away. Only the
          // rejected upload is dropped; stage, profile, master and the accepted CV stay.
          purgePending(); event('replacement_rejected', { error: r.error });
          if (s.stage === 'collecting') s.stage = s.master?.status && s.master.status !== 'building' ? 'cv_review'
            : s.profileConfirmedAtMs !== null && entitled() ? 'active' : 'card';
          reply([copy.REPLACEMENT_REJECTED, stagePrompt()].filter(Boolean).join('\n'));
          return;
        }
        if (describing && r.error === 'not_cv' && !s.cvDraft && !asksSomething(said) && !grammar.looksLikeJobPost(said) && describesWork(said)) {
          // They named their work and nothing more: it is kept, and what is missing is asked for.
          keepDraft(said); purgePending(); go('awaiting_cv'); event('extraction_failed', { error: r.error }); reply(copy.ASK_EXPERIENCE); return;
        }
        reply(typedOnly ? copy.NOT_CV_TEXT : r.error === 'not_cv' ? copy.NOT_CV : copy.FILE_UNREADABLE);
        purgePending(); go('awaiting_cv'); event('extraction_failed', { error: r.error });
      } else { clearRetry('extraction'); await extractionFailed(r.error); }
      return;
    }
    clearRetry('extraction');
    s.cvParts.forEach(part => { if (part.fileId) consumedFileIds.add(part.fileId); });
    s.cvSource = structuredClone(s.cvParts);
    s.master = { status: 'building', version: null, hash: null, editRounds: 0, failures: 0,
      ...(s.master?.interviewDone || s.master?.interview || s.master?.version ? { interviewDone: true } : {}) };
    s.profile = structuredClone(r.profile); s.profileCorrections = []; s.profileConfirmedAtMs = null; s.profileDemographics = null;
    if ((s.profile.track === null || !s.profile.roleIds.length) && !useWantedField()) { await outsideFields(); return; }
    s.cvParts = []; s.cvDraft = null; s.fieldPick = false;
    if (!recoveringMaster && !keepWanted()) { await otherField(copy.avoidedAr({ tracks: s.profile.track ? [s.profile.track] : [] })); return; }
    if (recoveringMaster) { await sendMaster(s.cvSource); return; }
    showCard(); go('card'); event('card_shown');
  }
  /** `written` = they already described their experience, so the analysis starts from it. */
  async function afterConsent(written = false): Promise<void> {
    if (guided.active()) { await guided.consented(); return; }
    if (entitled()) { startOnboarding(); return; }
    const availability = await service('previewAvailability', () => services.previewAvailability(), null);
    if (availability === null) { await extractionFailed('unavailable'); return; }
    if (availability === 'used') await usedPreview();
    else if (s.cvParts.length) await runExtraction(false);
    else if (written) { s.cvParts.push(textPart(s.cvDraft!, 'text')); await runExtraction(false); }
    else { go('awaiting_cv'); reply(stagePrompt()); }
  }
  /** «مش موافق», «تمام، مش هحلّل بياناتك», «تمام»: that closes it. After a no only their own «موافق» counts, or the «1» of our «1 لو موافق أو 2 لو مش موافق»: 30 of the first 73 who changed their mind wrote just that. */
  function afterTheirNo(text: string): boolean {
    if (s.stage !== 'refused' && !s.jobSearch?.declined || grammar.namesTheYes(text) || grammar.menuChoice(text) === 1) return false;
    if (grammar.isAcknowledgement(text) && !s.askedAgain || s.unknownCount > 0) cardOnItsWay = true; else { s.unknownCount = 1; reply(copy.REFUSED_HINT); }
    return true;
  }
  async function grantProcessing(text: string): Promise<void> {
    // Whisper can drop the «مش» of «مش موافق»: a yes is typed.
    if (message?.spoken) { reply(guided.owns() ? stagePrompt() : consentAsk()); return; }
    // Whoever heard the yes, the message itself has the last word. The question goes out again and nothing is recorded.
    if (afterTheirNo(message?.text ?? text)) return;
    if (grammar.unsaysYes(message?.text ?? text) && !grammar.agreesButNotToSharing(message?.text ?? text)) { s.unknownCount = 0; reply(guided.active() ? privacyDetails() + '\n\n' + stagePrompt() : copy.CONSENT_DETAILS); return; }
    const snapshot = { version: processingVersion(), atMs: now, inboundId: inboundId!, reply: normalizeLoose(theirs(text)).slice(0, 40) };
    if (erasureActive(s)) s.freshStartAtMs = now;
    const typed = s.cvDraft ?? '', written = typed.length >= FUNNEL_LIMITS.minCvTextChars && experienceDetail(typed);
    s.cvDraft = [searchFacts(), typed].filter(Boolean).join('\n') || null;
    if (s.jobSearch?.field && !s.jobSearch.any) s.wantedField = s.jobSearch.field;
    if (s.jobSearch) s.wantedRemote = !!s.jobSearch.remoteOnly;
    s.consent = snapshot; s.unknownCount = 0; if (!guided.active()) s.jobSearch = null;
    result.consents.push({ ...snapshot, kind: 'processing', decision: 'granted' });
    event('consent_granted'); await afterConsent(written);
  }
  // Notices already sent before versioning the question used the previous wording.
  function processingVersion(): string { return s.processingNotice?.version ?? 'consent-v2'; }
  /** What holds for this person: a yes to a notice that names no company, the same notice still waiting for its answer, or a no to the sharing
   * means their data stays with the job search. */
  function privacyDetails(): string {
    const told = s.consent?.version ?? s.processingNotice?.version;
    return s.noSharingAtMs != null || told != null && !sharesWithEmployers(told) ? copy.PRIVACY_DETAILS_JOBS_ONLY : copy.PRIVACY_DETAILS;
  }
  function processingReplyIsCurrent(): boolean {
    return !!message && questionReplyIsCurrent(s.processingNotice, message);
  }
  /** The whole notice once: while it is the question on their screen it is asked again in one line (a customer got it under every reply, Dec 25). */
  const consentAsk = (): string => askedEnough() ? copy.REFUSED_HINT : processingReplyIsCurrent() ? copy.CONSENT_REASK : copy.CONSENT_NOTICE;
  async function applyEdit(text: string): Promise<void> {
    if (!s.profile) return;
    if (!s.consent) { toConsent(); return; }
    // «الخبره 10 سنين» needs no model and no edit round: it was refused four times after three other edits (campaign 2026-12-22).
    const years = statedYears(text);
    const saveCorrection = () => {
      // The newest years replace the older ones, and later notes give way before the edits the model already applied.
      const saved = [...(s.profileCorrections ?? []).filter(old => years === null || statedYears(old) === null), text.slice(0, FUNNEL_LIMITS.maxCorrectionChars)];
      if (saved.length > FUNNEL_LIMITS.maxSavedCorrections) {
        const [firstNote] = saved.flatMap((old, i) => statedYears(old) === null ? [i] : []).slice(FUNNEL_LIMITS.maxEditRounds);
        saved.splice(firstNote, 1);
      }
      s.profileCorrections = saved;
    };
    if (years !== null) {
      s.profile = { ...s.profile, years }; saveCorrection(); s.profileConfirmedAtMs = null;
      showCard(); go('card'); event('card_edited'); return;
    }
    // «مش عايزه مبيعات» needs no model and no edit round either: the search categories change here, or the next list repeats them.
    const out = hearWishes(text), said = out && searchChoices(text), lastRound = s.editRounds >= FUNNEL_LIMITS.maxEditRounds;
    if (out && said && (lastRound || !said.field && !said.place && !experienceDetail(text) && !/\p{N}/u.test(text))) {
      saveCorrection(); s.profileConfirmedAtMs = null; s.unknownCount = 0;
      if (!keepWanted()) { await otherField(copy.avoidedAr(out)); return; }
      showCard(copy.avoidedAr(out) + '\n\n'); go('card'); event('card_edited'); return;
    }
    if (lastRound) { saveCorrection(); reply(copy.EDIT_NOTED); go('card'); return; }
    const unread = s.unknownCount;
    s.unknownCount = 0; s.editRounds += 1;
    const cardBefore = cardTextAr(s.profile), asked = s.cardQuestion, shown = s.profileDemographics;
    const r = await service('applyCorrection', () => services.applyCorrection(s.profile!, text.slice(0, FUNNEL_LIMITS.maxCorrectionChars), { pool, dataClass: 'customer' }), unavailable);
    if (r.ok) {
      saveCorrection();
      s.profile = structuredClone(r.profile); s.profileConfirmedAtMs = null; s.profileDemographics = null;
      if ((s.profile.track === null || !s.profile.roleIds.length) && !useWantedField()) { await outsideFields(); return; }
      if (!keepWanted()) { await otherField(copy.avoidedAr(out ?? { tracks: s.profile.track ? [s.profile.track] : [] })); return; }
      const same = cardTextAr(s.profile) === cardBefore;
      // The same card for the third time is no answer (campaign 2026-12-23: five in a row): the note is kept and the search offered, then a person.
      if (same && unread >= FUNNEL_LIMITS.unknownBeforeHandoff) { await handoff('unclassified'); return; }
      if (same && unread) { s.profileDemographics = shown; reply(copy.EDIT_NOTED); } else showCard();
      go('card'); event('card_edited');
      if (!same) return;
      s.unknownCount = unread + 1;
      // «دور حسب الـCV» changed nothing: a «1» to the card already on their screen confirms the same data.
      s.cardQuestion = resentQuestion(s.cardQuestion!, asked);
    } else {
      if (['budget_exhausted', 'no_provider', 'unavailable'].includes(r.error)) s.editRounds -= 1;
      if (!entitled() && !s.synthetic && ['budget_exhausted', 'no_provider', 'unavailable'].includes(r.error)) editWithoutModel(text, saveCorrection);
      else if (r.error === 'budget_exhausted') reply(copy.FREE_BUSY);
      else { reply(copy.EDIT_FAILED); go('editing'); }
    }
  }
  /** No model to read the correction: a field or a city is taken as it stands, anything else is kept for the CV, and the search goes on. */
  function editWithoutModel(text: string, saveCorrection: () => void): void {
    // «عندي شهادة سلامة مهنية» adds a certificate and «مش شغال محاسب» denies the work: neither part names their field. «أنا محاسب» does.
    const work = text.split(/[.،,؛;!\n]+|(?:^|\s)و\s?(?=عند|معا|حاصل|واخد|مش|لسه)|\s(?:بس|لكن)\s|\s(?=(?:معايا|معاي|عندي|حاصل|حاصله|واخد|واخده)\s+(?:على\s+)?(?:ال)?(?:شهاد|كورس|دور|دبلوم))/u).filter((part): part is string => !!part?.trim() && !ADDS_OR_DENIES.test(normalizeLoose(part))).join(' ');
    const { place } = searchChoices(text), { field } = searchChoices(work), years = yearsOfWork(text);
    const works = /(?:^| )(?:انا|شغال\S?|بشتغل|اشتغلت|مجالي|شغلي|وظيفتي)(?= |$)/u.test(normalizeLoose(work));
    const roleIds = !field ? [] : works ? namedRoles(field) : chosenRoles(field);
    saveCorrection();
    if (!s.profile || !place && !roleIds.length && years === null) { reply(copy.EDIT_NOTED); go('card'); return; }
    s.profile = { ...s.profile, ...(roleIds.length ? { track: field!.track, roleIds, summaryAr: ROLE_LABEL_AR[roleIds[0]] } : {}), ...(years !== null ? { years } : {}),
      ...(place ? { cityText: null, governorate: place.governorate, metro: place.metro } : {}) };
    s.profileConfirmedAtMs = null; showCard(); go('card'); event('card_edited');
  }
  async function confirmCard(): Promise<void> {
    if (!s.profile) return;
    if (!s.consent) { toConsent(); return; }
    if (!message || !questionReplyIsCurrent(s.cardQuestion, message, true)) {
      const waiting = s.cardQuestion;
      // Campaign Dec 22: «المنوفيه», «صح», «اه» typed while the corrected card was still queued brought two more copies
      // of it. It asks this very question when it arrives.
      if (message && !message.quotedRef && waiting && waiting.sentAtMs == null && waiting.firstSentAtMs == null
        && now - waiting.atMs < FUNNEL_LIMITS.queuedCardMs) { cardOnItsWay = true; go('card'); return; }
      showCard(); s.cardQuestion = resentQuestion(s.cardQuestion!, waiting); go('card'); return;
    }
    // A reply to an older card cannot confirm demographics it never displayed.
    if (!demographicsShown(s)) { showCard(); go('card'); return; }
    s.profileDemographics!.confirmed = true;
    s.profile.facts = s.profile.facts.map((fact) => ({ ...fact, confirmed: true }));
    s.profileConfirmedAtMs = now; s.unknownCount = 0; event('card_confirmed');
    // They chose a job from the free list already: what is left is the payment.
    if (guided.active()) { await guided.ready(); return; }
    // A subscriber gets no free preview: the confirmed profile goes straight to the paid service.
    if (entitled()) {
      if (onboarded()) await enterActive(); else startOnboarding();
      return;
    }
    const id = await service('profileId', () => services.profileId(), null);
    if (id === null) { await handoff('preview_failed'); return; }
    const mp = toMatchProfile(s, id);
    if (!mp) { await handoff(s.profile.track === null ? 'no_track' : 'preview_failed'); return; }
    const remoteOnly = !!(s.jobSearch?.remoteOnly ?? s.wantedRemote);
    const p = await service('buildPreview', () => services.buildPreview(mp.gender === null && s.heardGender ? { ...mp, gender: s.heardGender } : mp, { pool, ...(remoteOnly ? { remoteOnly } : {}), ...(s.avoid ? { avoid: s.avoid } : {}) }), unavailable);
    if (!p.ok) { await handoff('preview_failed'); return; }
    const vacancyIds = p.result.items.map((item) => item.vacancyId);
    const marked = await service('markPreviewUsed', async () => {
      await services.markPreviewUsed({ status: p.result.status, vacancyIds }); return true;
    }, false);
    if (!marked) { await handoff('preview_failed'); return; }
    const shown = p.result.status === 'shown', unsuited = shown && p.result.suited === 0;
    s.preview = { status: p.result.status, atMs: now, vacancyIds, ...(unsuited ? { unsuited } : {}) };
    const text = copy.previewMessageAr(p.result, remoteOnly) + (shown ? '' : '\n\n' + copy.talentInsteadAr(false));
    result.replies.push({ kind: 'text', text, preview: { status: p.result.status, vacancyIds } });
    go('paywall'); s.awaiting = shown && !unsuited ? 'pitch' : null;
    event(shown ? 'preview_shown' : 'preview_none', shown ? { count: p.result.items.length } : undefined);
    if (!shown || unsuited) { event('talent_offered'); if (unsuited) { s.offerQuestion = null; reply(copy.talentInsteadAr(true)); } }
    else await sendPitch();
  }
  async function sendPitch(): Promise<void> {
    interested(); s.awaiting = 'pitch'; s.offerQuestion = null; reply(copy.pitchAr(await offerTerms())); event('pitch_sent');
  }
  async function receiveCv(m: InboundMessage, replacement: boolean): Promise<void> {
    if (m.kind === 'pdf' || m.kind === 'image') {
      const part = acceptFile(m);
      if (!part) return;
      if (m.kind === 'pdf') { queueFile(part); await runExtraction(replacement); }
      else {
        // A first replacement photo begins a fresh collection, subsequent ones append.
        queueFile(part, replacement && s.stage !== 'collecting');
        if (s.cvParts.filter((p) => p.kind === 'image').length >= FUNNEL_LIMITS.maxPhotos) await runExtraction(replacement);
        else { reply(copy.PHOTO_ACK); go('collecting'); }
      }
    } else if (m.kind === 'voice') {
      const text = await transcribeVoice(m, true, replacement);
      if (text === null) return;
      const describing = !replacement && s.stage === 'awaiting_cv' && !entitled(), short = text.trim().length < FUNNEL_LIMITS.minCvTextChars;
      // «ألو» and «دليفري من الجيزة» are no CV to read, spoken or typed: neither costs one of the two free readings.
      if (describing && short && !(s.cvDraft && experienceDetail(text))) {
        await service('releaseExtraction', () => services.releaseExtraction({ replacement }), undefined);
        if (!await partOfTheirWork(text)) await unknown(copy.NOT_CV_TEXT);
        return;
      }
      if (describing && s.cvDraft) keepDraft(text);
      s.cvParts.push(textPart(describing && s.cvDraft || text, 'voice_transcript')); await runExtraction(replacement, true);
    }
  }

  /** After onboarding (or a moderator's return): active with a confirmed profile, else the card or a CV request. */
  async function resumeAfterOnboarding(silentWhenActive = false): Promise<void> {
    if (s.profileConfirmedAtMs !== null) await enterActive(silentWhenActive);
    else if (s.profile) { showCard(copy.PAID_REVIEW_CARD + '\n\n'); go('card'); }
    else { reply(copy.PAID_NEED_CV); go('awaiting_cv'); }
  }
  const gmailConnected = () => service('gmailConnected', () => services.gmailConnected?.() ?? false, false);
  async function jobsSchedule(): Promise<string> {
    const preparing = await service('listPreparing', () => services.listPreparing?.(now) ?? false, false);
    const nextAtMs = await service('nextListTime', () => services.nextListTime?.(now) ?? null, null);
    return copy.jobsScheduleAr(nextAtMs, now, await gmailConnected(), preparing);
  }
  async function doneCopy(): Promise<string> {
    if (s.applyConsent?.decision === 'refused') return copy.ONBOARDING_DONE_NO_APPLY;
    const recentLink = s.gmailConnectLinkAtMs !== null && now - s.gmailConnectLinkAtMs < 24 * 60 * 60_000;
    const nextAtMs = await service('nextListTime', () => services.nextListTime?.(now) ?? null, null);
    const first = copy.firstListAr(nextAtMs, now);
    const done = copy.ONBOARDING_DONE + (first ? `\n${first}` : '');
    return services.gmailAvailable?.() && !recentLink && !await gmailConnected()
      ? `${done}\n${copy.GMAIL_CONNECT_HINT}` : done;
  }
  async function connectGmail(applyConsent?: Parameters<NonNullable<FunnelServices['gmailCommand']>>[1]): Promise<void> {
    const text = await service('gmailCommand', () => services.gmailCommand!('connect', applyConsent), copy.GMAIL_UNAVAILABLE);
    if (/https?:\/\/\S+\/connect\/\S+/u.test(text)) s.gmailConnectLinkAtMs = now;
    reply(text || copy.GMAIL_UNAVAILABLE);
  }
  function updateDraft(master: MasterCv): void {
    if (!s.master) return;
    s.master.hash = master.hash; s.master.version = master.version; s.master.status = 'awaiting';
  }
  async function endInterview(): Promise<void> {
    const m = s.master!, i = m.interview!;
    if (!m.interviewDone) {
      m.interviewDone = true;
      event('interview_done', { asked: i.asked, answered: i.answered, skipped: i.skipped,
        suggestionsAccepted: i.suggestionsAccepted, endedEarly: i.endedEarly });
    }
    delete m.offered; delete i.current; delete i.draft; delete i.editingSuggestion;
    i.prompt = copy.BUSY_PAID;
    // DECISIONS #108: the review PDF shows the professionally rewritten draft; a failure keeps the draft as is.
    if (services.polishMaster) {
      const years = s.profileConfirmedAtMs != null ? s.profile?.years ?? null : null;
      const polished = await service('polishMaster', () => services.polishMaster!(years), { ok: false as const });
      // Counts and codes only; a gate-failed polish is reported too (polished: false).
      if (polished.ok && (polished.polished || polished.counts)) event('master_polished', { ...polished.counts, polished: polished.polished });
    }
    const rendered = await service('renderCurrent', () => services.renderCurrent!(), unavailable);
    if (!rendered.ok) {
      if (rendered.error === 'master_pdf_gate') await handoff('master_pdf_gate');
      else {
        event('master_failed', { error: rendered.error });
        const retry = outageRetry('master', rendered.error);
        if (retry === 'retry') { i.prompt = copy.MASTER_PREPARING; return; }
        m.failures++;
        if (retry === 'exhausted' || m.failures >= 3) await handoff('extraction_failed'); else reply(copy.BUSY_PAID);
      }
      return;
    }
    clearRetry('master');
    m.hash = rendered.hash; m.version = rendered.version; m.failures = 0; m.unclearEdits = 0; m.status = 'awaiting';
    m.contactChecked = true; delete m.interview;
    if (rendered.missingCore?.length) event('master_thin', { missing: rendered.missingCore });
    result.replies.push({ kind: 'document', ...rendered.document,
      masterReview: { hash: rendered.hash, version: rendered.version }, caption: copy.MASTER_CAPTION });
    reply(rendered.polished ? copy.MASTER_REVIEW_POLISHED : copy.MASTER_REVIEW); event('master_sent', { hash: rendered.hash, version: rendered.version });
  }
  async function advanceInterview(snapshot?: MasterCv): Promise<void> {
    const m = s.master!, i = m.interview!;
    let master = snapshot;
    if (!master) {
      const current = await service('readMasterDraft', () => services.readMasterDraft!(), unavailable);
      if (!current.ok) {
        const retry = outageRetry('master', current.error);
        if (retry === 'exhausted') { await handoff('extraction_failed'); return; }
        i.prompt = retry === 'retry' ? copy.MASTER_PREPARING : copy.BUSY_PAID;
        if (retry === 'none') reply(i.prompt);
        return;
      }
      master = current.master;
    }
    updateDraft(master);
    // #184: whoever stops the questions early is still asked for the name; the CV is not made without one.
    const over = i.endedEarly || i.asked >= INTERVIEW_CAP, nameGap: MasterGap = { kind: 'name' };
    if (m.interviewDone || over && (master.sections.name || i.offered.includes(gapKey(nameGap)))) { await endInterview(); return; }
    let candidates = over ? [nameGap] : masterGaps(master, { years: s.profile?.years ?? null, freshGrad: i.freshGrad ?? (s.profile?.years ?? 1) < 1 });
    const pending = i.pendingTasks; delete i.pendingTasks;
    if (!over && pending && (master.sections.experiences.find(x => x.id === pending.itemId)?.bullets.length ?? 2) < 2)
      candidates = [{ ...pending, suggestion: true }, ...candidates];
    // Core gate: an unoffered missing core field must get a chance before rendering.
    // Graduates without jobs and mixed CVs still need the #94 summary offer.
    const canDraftSummary = services.polishMaster && master.lang !== 'mixed' && master.sections.experiences.length > 0;
    if (canDraftSummary) candidates = candidates.filter(g => g.kind !== 'summary');
    for (const kind of over ? [] : missingCore(master)) {
      if (kind === 'summary' && canDraftSummary) continue;
      const gap = { kind, ...(kind === 'summary' ? { suggestion: true } : {}) } as MasterGap;
      if (!candidates.some(g => g.kind === kind) && !i.offered.includes(gapKey(gap))) candidates.push(gap);
    }
    // The years-summary replacement is optional polish: it always follows the core gate.
    candidates = [...candidates.filter(g => g.label !== 'years'), ...candidates.filter(g => g.label === 'years')];
    const core = missingCore(master), unofferedCore = candidates.filter(g => core.includes(g.kind) && !i.offered.includes(gapKey(g)));
    // reserve the remaining budget for core gaps (#94).
    if (unofferedCore.length && INTERVIEW_CAP - i.asked <= unofferedCore.length) candidates = unofferedCore;
    for (let gap of candidates) {
      if (i.offered.includes(gapKey(gap))) continue;
      i.offered.push(gapKey(gap));
      let lines: string[] | null = null;
      if (gap.suggestion) {
        lines = await service('suggestMaster', () => services.suggestMaster?.(gap, s.profile?.years ?? null) ?? null, null);
        if (!lines?.length) {
          if (gap.kind !== 'summary' || gap.label === 'years') continue;
          gap = { kind: 'summary' }; lines = null;
        }
      }
      i.current = gap; i.attempts = 0; delete i.editingSuggestion; delete i.split;
      if (lines) i.draft = lines; else delete i.draft;
      const first = i.asked === 0;
      i.asked++;
      const role = s.profile?.roleIds[0] ? ROLE_LABEL_AR[s.profile.roleIds[0]] : '';
      i.prompt = lines ? copy.interviewSuggestion(lines, gap) : copy.interviewPrompt(gap, role);
      delete i.promptAtMs; delete i.promptMessageRef;
      // The intro rides only the first prompt; re-asks and reminders repeat the prompt alone.
      event('interview_prompt', { gap: gap.kind }); reply(first ? `${copy.INTERVIEW_INTRO}\n\n${i.prompt}` : i.prompt); return;
    }
    await endInterview();
  }
  const refusesName = (text: string): boolean => notAName(nameIn(text)) || isQuestion(plainNames(text)) || grammar.yesNo(text) !== null || nameIn(text).length < 2
    || /^(?:كمل|تم|مفيش|اي اسم)$/u.test(normalizeLoose(text));
  async function interviewAnswer(text: string): Promise<void> {
    const m = s.master!, i = m.interview!, gap = i.current;
    const naming = gap?.kind === 'name' && !m.interviewDone, contact = /@|(?:\d[\s-]?){8}/u.test(normalizeDigits(text));
    if (grammar.interviewEnd(text)) {
      i.endedEarly = true;
      if (naming) { reply(i.prompt = copy.interviewPrompt(gap, '')); return; }
      if (i.current) i.skipped++;
      await advanceInterview(); return;
    }
    if (!gap || m.interviewDone) { await advanceInterview(); return; }
    if (i.question !== undefined && !questionReplyIsCurrent(i.question, message!)) {
      reply(i.prompt!); return;
    }
    const choice = i.draft && !i.editingSuggestion ? grammar.suggestionReply(text) : null;
    // Only pre-dispatch legacy prompts use the previous inbound timestamp and optional quote.
    const sent = i.question?.sentAtMs ?? i.promptAtMs;
    if (choice !== null && sent != null && (message!.atMs <= sent + SUGGESTION_GRACE_MS
      || !i.question && message?.quotedRef && i.promptMessageRef && message.quotedRef !== i.promptMessageRef)) {
      reply(i.prompt!); return;
    }
    // The name is the one question nobody skips (owner, Dec 29, #184), and «تخطي», «بلاش» or «ليه؟» is no name.
    if (naming && (grammar.interviewSkip(text) || !contact && refusesName(text))) {
      event('interview_name_asked_again'); reply(i.prompt = copy.interviewPrompt(gap, '')); return;
    }
    if (grammar.interviewSkip(text) || choice === 3) {
      i.skipped++;
    } else {
      if (i.draft && !i.editingSuggestion) {
        if (choice === 2) { i.editingSuggestion = true; i.prompt = copy.INTERVIEW_SUGGESTION_EDIT; reply(i.prompt); return; }
        if (choice !== 1) {
          if (++i.attempts < 2) { reply(i.prompt!); return; }
          i.skipped++; delete i.current; await advanceInterview(); return;
        }
      }
      const approvedLines = choice === 1 ? i.draft : undefined;
      const answer = approvedLines ? approvedLines.join('\n') : naming && !contact ? nameIn(text) : text;
      // Audit #23 (Dec 21): over the correction limit is not a failed answer — no retry spent; take it in two parts.
      if (!approvedLines && answer.length > FUNNEL_LIMITS.maxCorrectionChars) {
        i.split = i.split ?? 'first'; reply(copy.INTERVIEW_TOO_LONG); return;
      }
      const applied = await service('correctMasterDraft', () => services.correctMasterDraft!({
        text: `${interviewInstruction(gap)}: ${answer}`, answer, gap, inboundId: inboundId!, years: s.profile?.years ?? null,
        ...(approvedLines ? { approvedLines } : {}) }), unavailable);
      if (!applied.ok) {
        event('interview_answer_failed', { gap: gap.kind, error: applied.error });
        const retry = gap.kind === 'contact' && grammar.malformedEmail(answer) ? copy.EMAIL_TYPO_HINT : naming ? copy.INTERVIEW_RETRY_NAME : copy.INTERVIEW_RETRY;
        // Only a fault of ours that lasts lets a CV go on without a name.
        if (applied.error === 'unavailable' || naming && contact || ++i.attempts < (naming ? 4 : 2)) { reply(`${retry}\n\n${i.prompt}`); return; }
        // Final test, Dec 16: the languages answer failed twice and vanished; the customer thought it was saved.
        i.skipped++; reply(copy.INTERVIEW_GAVE_UP);
      } else {
        updateDraft(applied.master);
        if ((gap.kind === 'headline' || gap.kind === 'name') && !applied.master.sections[gap.kind]) {
          if (naming || ++i.attempts < 2) { reply(i.prompt!); return; }
          i.skipped++;
        } else if (i.split === 'first') {
          // Part one is saved; the same question stays open for part two.
          i.split = 'second'; i.answered++; i.attempts = 0; reply(copy.INTERVIEW_SECOND_PART); return;
        } else {
          if (i.split !== 'second') i.answered++;
          if (approvedLines) i.suggestionsAccepted++;
        }
      }
    }
    if (gap.kind === 'tasks' && !gap.suggestion) i.pendingTasks = gap;
    delete i.current; delete i.draft; delete i.editingSuggestion; delete i.split;
    await advanceInterview();
  }
  async function sendMaster(source?: CvPart[]): Promise<void> {
    if (!s.consent) { toConsent(); return; }
    go('cv_review');
    s.master ??= { status: 'building', version: null, hash: null, editRounds: 0, failures: 0 };
    if (s.master.interview) {
      if (s.master.interview.current && !s.master.interviewDone) reply(stagePrompt()); else await advanceInterview();
      return;
    }
    if (!s.master.version && !s.master.interviewDone && !s.master.contactRequest && !s.master.contactChecked
      && services.buildMasterDraft && services.readMasterDraft && services.correctMasterDraft && services.renderCurrent) {
      const draft = await service('buildMasterDraft', () => services.buildMasterDraft!({ dataClass,
        years: s.profileConfirmedAtMs !== null ? s.profile?.years ?? null : null, ...(source ? { source } : {}) }), unavailable);
      if (!draft.ok) {
        s.master.status = 'failed'; event('master_failed', { error: draft.error });
        const retry = draft.error === 'no_source' ? 'none' : outageRetry('master', draft.error);
        if (retry === 'retry') return;
        s.master.failures++;
        if (draft.error === 'no_source') { clearRetry('master'); reply(copy.PAID_NEED_CV); go('awaiting_cv'); }
        else if (retry === 'exhausted' || s.master.failures >= 3) await handoff('extraction_failed'); else reply(copy.BUSY_PAID);
        return;
      }
      clearRetry('master');
      if (draft.eligible !== false) {
        s.master.interview = { startedAtMs: now, freshGrad: (s.profile?.years ?? 1) < 1 || !draft.master.sections.experiences.length, offered: [], asked: 0, answered: 0, skipped: 0,
          suggestionsAccepted: 0, endedEarly: false, attempts: 0 };
        event('interview_started'); await advanceInterview(draft.master); return;
      }
      s.master.interviewDone = true;
      updateDraft(draft.master);
    }
    s.master.status = 'building';
    const built = await service('buildMaster', () => services.buildMaster({ pool: 'paid', dataClass,
      years: s.profileConfirmedAtMs !== null ? s.profile?.years ?? null : null,
      ...(source ? { source } : {}) }), unavailable);
    if (built.ok) {
      clearRetry('master');
      s.master = { ...s.master, status: 'awaiting', hash: built.hash, version: built.version, failures: 0, unclearEdits: 0 };
      delete s.master.offered;
      if (built.polishCounts) event('master_polished', { ...built.polishCounts, polished: !!built.polished });
      // The guided chat asked for the number that goes in the CV (#171): an e-mail that is missing does not hold the file back.
      const reachable = !!s.guided && !built.missingContact?.includes('phone');
      if (!s.master.contactChecked && !reachable && built.missingContact?.length) {
        s.master.contactRequest = { missing: built.missingContact, attempts: 0, document: built.document, ...(built.polished ? { polished: true } : {}),
          ...(built.missingCore?.length ? { missingCore: built.missingCore } : {}) };
        reply(copy.masterContactAsk(built.missingContact)); return;
      }
      s.master.contactChecked = true;
      if (built.missingCore?.length) event('master_thin', { missing: built.missingCore });
      result.replies.push({ kind: 'document', ...built.document, masterReview: { version: built.version, hash: built.hash }, caption: copy.MASTER_CAPTION });
      reply(built.polished ? copy.MASTER_REVIEW_POLISHED : copy.MASTER_REVIEW); event('master_sent', { version: built.version, hash: built.hash });
    } else if (built.error === 'master_pdf_gate') { await handoff('master_pdf_gate');
    } else if (built.error === 'no_source') {
      clearRetry('master'); s.master.status = 'failed'; reply(copy.PAID_NEED_CV); go('awaiting_cv');
    } else {
      s.master.status = 'failed'; event('master_failed', { error: built.error });
      const retry = outageRetry('master', built.error);
      if (retry === 'retry') return;
      s.master.failures += 1;
      if (retry === 'exhausted' || s.master.failures >= 3) await handoff('extraction_failed'); else reply(copy.BUSY_PAID);
    }
  }
  /** The single gate into active: approval must still match the stored current master. */
  async function enterActive(silent = false): Promise<void> {
    if (!entitled()) { go('paywall'); reply(copy.PAYWALL_MENU); return; }
    if (!s.consent) { toConsent(); return; }
    const approved = await service<Awaited<ReturnType<FunnelServices['masterApproved']>> | typeof unavailable>(
      'masterApproved', () => services.masterApproved(), unavailable);
    // A failed read is not a missing approval: never rebuild and re-send an approved CV over an outage.
    if (approved && 'error' in approved) { reply(copy.DAILY_REPLY_RETRY); return; }
    if (approved && (s.master === null || s.master.hash === approved.hash && s.master.version === approved.version)) {
      if (approved.currentEmployers) {
        s.masterEmployers = [...new Set([...s.masterEmployers ?? [], ...approved.currentEmployers])];
      }
      // Audit #16 (Dec 21): Python removed from the master must stop Python vacancies — matching reads the profile.
      if (approved.matchFacts && s.profile) {
        const next = refreshMatchFacts(s.profile, approved.matchFacts);
        if (next.skills.join() !== s.profile.skills.join() || next.certificates.join() !== s.profile.certificates.join()) {
          s.profile = { ...s.profile, ...next };
        }
      }
      s.master = { status: 'approved', hash: approved.hash, version: approved.version,
        editRounds: s.master?.editRounds ?? 0, failures: 0, unclearEdits: 0, ...(s.master?.interviewDone ? { interviewDone: true } : {}) };
      s.cvSource = null;
      go('active'); if (!silent) { reply(await doneCopy()); await guided.approved(); }
    } else await sendMaster();
  }
  function resetEditCounters(master: NonNullable<FunnelState['master']>): void {
    master.failures = 0;
    master.unclearEdits = 0;
  }
  async function masterAnswer(text: string, dutyExperienceId?: string): Promise<void> {
    if (s.master?.interview) { await interviewAnswer(text); return; }
    if (s.master?.status === 'failed' || !s.master) { await sendMaster(); return; }
    if (s.master.contactRequest) {
      const request = s.master.contactRequest;
      const skip = ['تخطي', 'تخطى', 'مش عايز', 'مش عاوز', 'لا شكرا'].map(normalizeLoose).includes(normalizeLoose(text));
      const contacts = parseContactDetails(text);
      const supplied = request.missing.filter(kind => contacts[kind]);
      if (!skip && supplied.length) {
        const edited = await service('correctMaster', () => services.correctMaster({
          text: `${ADD_GUIDE_INSTRUCTION.contact}: ${supplied.map(kind => contacts[kind]).join(' ')}`, inboundId: inboundId!,
        }), unavailable);
        if (edited.ok) {
          s.master.hash = edited.hash; s.master.version = edited.version; delete s.master.offered;
          request.document = edited.document; request.attempts = 0;
          if (edited.missingCore) request.missingCore = edited.missingCore;
          request.missing = request.missing.filter(kind => !supplied.includes(kind));
          if (request.missing.length) { reply(copy.masterContactAsk(request.missing)); return; }
        } else request.attempts++;
      } else if (!skip) request.attempts++;
      if (!skip && request.missing.length && request.attempts < 2) {
        reply([request.missing.includes('email') && grammar.malformedEmail(text) ? copy.EMAIL_TYPO_HINT : '',
          copy.masterContactAsk(request.missing)].filter(Boolean).join('\n')); return;
      }
      if (!skip && request.missing.length) reply(copy.MASTER_CONTACT_FALLBACK);
      s.master.contactChecked = true; delete s.master.contactRequest;
      s.master.status = 'awaiting';
      if (request.missingCore?.length) event('master_thin', { missing: request.missingCore });
      result.replies.push({ kind: 'document', ...request.document, masterReview: { version: s.master.version!, hash: s.master.hash! }, caption: copy.MASTER_CAPTION });
      reply(request.polished ? copy.MASTER_REVIEW_POLISHED : copy.MASTER_REVIEW); event('master_sent', { version: s.master.version!, hash: s.master.hash! }); return;
    }
    if (s.master.status === 'editing') {
      if (!text.trim()) { await unknown(copy.MASTER_EDIT_ASK); return; }
      if (!s.consent) { toConsent(); return; }
      const leave = grammar.leaveMasterEditing(text);
      if (leave) {
        resetEditCounters(s.master);
        s.master.status = 'awaiting'; delete s.master.pendingAdd; s.unknownCount = 0;
        const offered = s.master.offered;
        if (!offered || offered.hash !== s.master.hash || offered.version !== s.master.version) { await sendMaster(); return; }
        reply([copy.MASTER_KEEP, leave.jobs ? copy.MASTER_JOBS_AFTER_APPROVAL : '', copy.MASTER_REVIEW].filter(Boolean).join('\n')); return;
      }
      const ordering = grammar.stripExperienceReorder(text);
      if (ordering.reordered) {
        reply(copy.MASTER_EXPERIENCE_ORDER); text = ordering.rest;
        if (!text) { reply(copy.MASTER_EDIT_ASK); return; }
      }
      const addIntent = grammar.addIntentOnly(text);
      if (addIntent) { s.unknownCount = 0; s.master.pendingAdd = addIntent; reply(copy.masterAddGuideAr(addIntent)); return; }
      if (grammar.correctionIntentOnly(text)) { s.unknownCount = 0; delete s.master.pendingAdd; reply(copy.MASTER_EDIT_ASK); return; }
      if (s.master.editRounds >= FUNNEL_LIMITS.maxEditRounds) { await handoff('edit_rounds'); return; }
      s.unknownCount = 0;
      // A bare factual reply to a section guide («ضيف مهارة» → «Docker») carries the
      // guide's section to the model; a complete correction sentence goes as written.
      const pending = s.master.pendingAdd;
      const guided = pending && !grammar.cvEditRequest(text) ? `${ADD_GUIDE_INSTRUCTION[pending]}: ${text}` : text;
      const instruction = guided.length <= FUNNEL_LIMITS.maxCorrectionChars ? guided : text.slice(0, FUNNEL_LIMITS.maxCorrectionChars);
      const edited = await service('correctMaster', () => services.correctMaster({ text: instruction, inboundId: inboundId!,
        ...(dutyExperienceId ? { dutyExperienceId } : {}) }), unavailable);
      const asks = copy.masterEditAsks(edited.unapplied, edited.languageAsk);
      if (!edited.ok) {
        if (edited.dutyChoices?.length && !dutyExperienceId) {
          delete s.master.pendingAdd;
          s.master.pendingDuties = { text: instruction, choices: edited.dutyChoices };
          reply(copy.masterDutyQuestion(edited.dutyChoices)); return;
        }
        if (edited.unapplied?.length) {
          delete s.master.pendingAdd;
          if (edited.languageAsk || edited.unapplied.some(kind => !['skills_layout', 'photo', 'other'].includes(kind))) {
            reply(asks); return;
          }
        }
        const unclear = !!edited.languageAsk || ['missing_item', 'ambiguous_target', 'language_mismatch', 'no_change'].includes(edited.error);
        s.master.unclearEdits = unclear ? (s.master.unclearEdits ?? 0) + 1 : 0;
        const n = unclear ? s.master.unclearEdits : ++s.master.failures;
        event('master_edit_failed', { error: edited.error, counter: unclear ? 'unclear' : 'failure', n });
        if (edited.error === 'master_pdf_gate') { await handoff('master_pdf_gate'); return; }
        if (n >= 3) await handoff(unclear ? 'master_edit_unclear' : 'master_edit_failed');
        else if (edited.unapplied?.length) reply(asks);
        else if (n >= 2) reply(copy.MASTER_EDIT_EXIT);
        else if (edited.languageAsk) reply(edited.languageAsk);
        else if (edited.error === 'missing_item') reply(copy.MASTER_ITEM_NOT_FOUND);
        else {
          const addHint = grammar.failedAddSectionHint(text);
          if (addHint) s.master.pendingAdd = addHint;
          reply(addHint ? copy.masterAddGuideAr(addHint) : copy.MASTER_EDIT_REASK);
        }
        return;
      }
      s.master = { ...s.master, status: asks ? 'editing' : 'awaiting', version: edited.version, hash: edited.hash,
        editRounds: s.master.editRounds + 1, failures: 0, unclearEdits: 0 };
      delete s.master.pendingAdd;
      delete s.master.offered;
      if (edited.missingCore?.length) event('master_thin', { missing: edited.missingCore });
      result.replies.push({ kind: 'document', ...edited.document, masterReview: { version: edited.version, hash: edited.hash }, caption: [copy.MASTER_CAPTION, edited.changes].filter(Boolean).join('\n') });
      reply(asks || copy.MASTER_REVIEW);
      event('master_edited', { version: edited.version, hash: edited.hash, ...(edited.translated ? { translated: edited.translated } : {}) }); return;
    }
    const action = grammar.masterReply(text);
    if (action === 'confirm') {
      if (!s.master.hash) { await sendMaster(); return; }
      const offered = s.master.offered;
      if (offered && (offered.hash !== s.master.hash || offered.version !== s.master.version)) { await sendMaster(); return; }
      if (!offered || offered.interviewQuestion || now <= offered.sentAtMs) {
        reply(copy.MASTER_APPROVAL_WAITING); return;
      }
      // Offers recorded before message references existed cannot be compared; they keep the time/hash binding.
      if (message?.quotedRef && offered.messageRef && message.quotedRef !== offered.messageRef) {
        reply(copy.MASTER_APPROVAL_CLARIFY); return;
      }
      const approved = await service('approveMaster', () => services.approveMaster({ hash: s.master!.hash!, inboundId: inboundId! }), unavailable);
      if (approved.ok) {
        if (s.profile && s.profileConfirmedAtMs === null) {
          s.profile.facts = s.profile.facts.map(fact => ({ ...fact, confirmed: true }));
          s.profileConfirmedAtMs = now; event('card_confirmed');
        }
        resetEditCounters(s.master);
        s.master.status = 'approved'; event('master_approved', { version: s.master.version!, hash: s.master.hash });
        await enterActive();
      } else if (approved.error === 'stale_hash') await sendMaster();
      else reply(copy.BUSY_PAID);
    } else if (action === 'edit' || grammar.cvEditRequest(text)) {
      s.unknownCount = 0;
      if (s.master.editRounds >= FUNNEL_LIMITS.maxEditRounds) await handoff('edit_rounds');
      else {
        s.master.status = 'editing'; resetEditCounters(s.master); delete s.master.pendingAdd;
        if (action === 'edit' || grammar.correctionIntentOnly(text)) reply(copy.MASTER_EDIT_ASK);
        else await masterAnswer(text);
      }
    } else {
      const addIntent = grammar.addIntentOnly(text);
      if (addIntent) {
        s.unknownCount = 0;
        if (s.master.editRounds >= FUNNEL_LIMITS.maxEditRounds) await handoff('edit_rounds');
        else { s.master.status = 'editing'; resetEditCounters(s.master); s.master.pendingAdd = addIntent; reply(copy.masterAddGuideAr(addIntent)); }
      } else await unknown(copy.MASTER_REVIEW);
    }
  }
  function startOnboarding(): void {
    const first = onboarding.firstStep(s);
    if (!first) return;
    s.onboarding = { step: first, retries: 0, answers: onboarding.skippedAnswers(s) };
    go('onboarding'); reply(onboardingQuestion(first));
  }
  async function onboardingAnswer(text: string): Promise<void> {
    const o = s.onboarding;
    if (!o) return;
    const current = o.step;
    if (!message || !questionReplyIsCurrent(o.question, message, true)) { reply(onboardingQuestion(current)); return; }
    const residency = current === 'residency' ? null : onboarding.residencyCorrection(text);
    if (residency) {
      // A corrected earlier answer: store it, drop a restrict answer that no longer applies, re-ask the open question.
      s.unknownCount = 0; o.answers = { ...o.answers, residency };
      if (!onboarding.stepApplies(s, 'restrict')) delete o.answers.restrictToGovernorate;
      if (!onboarding.stepApplies(s, current)) {
        const next = onboarding.nextStep(s, current);
        if (!next) { reply(copy.residencyCorrectedAr(residency.text)); await resumeAfterOnboarding(); return; }
        o.step = next;
      }
      reply(`${copy.residencyCorrectedAr(residency.text)}\n${onboardingQuestion(o.step)}`); return;
    }
    const parsed = current === 'residency' ? onboarding.parseResidency(text)
      : current === 'restrict' ? onboarding.parseRestrict(text)
      : current === 'military' ? onboarding.parseMilitary(text)
      : current === 'notice' ? onboarding.parseNotice(text)
      : current === 'salary' ? onboarding.parseSalary(text)
      : current === 'current_employer' ? onboarding.parseCurrentEmployer(text)
      : current === 'excluded' ? onboarding.parseExcluded(text) : onboarding.parseApplyConsent(text);
    // S2#15: an oversized exclusion list is refused with its reason and never spends a retry, so it is never dropped.
    if (!parsed.ok && parsed.reason === 'too_many') { reply(copy.ONBOARDING_EXCLUDED_TOO_MANY + onboardingQuestion(current)); return; }
    if (!parsed.ok && o.retries < FUNNEL_LIMITS.onboardingRetries) {
      if (current === 'military') o.answers.militaryStatus = null;
      if (current === 'notice') o.answers.noticePeriod = null;
      o.retries += 1; reply(copy.ONBOARDING_REASK_PREFIX + onboardingQuestion(current)); return;
    }
    s.unknownCount = 0; o.retries = 0;
    if (current === 'apply_consent') {
      const decision = parsed.ok && parsed.value === 'granted' ? 'granted' : 'refused';
      const snapshot = {
        version: APPLY_CONSENT_VERSION, atMs: now, inboundId: inboundId!,
        // An unparseable reply is not retained as raw customer text.
        reply: parsed.ok ? normalizeLoose(text).slice(0, 40) : '', decision,
      } as const;
      s.applyConsent = snapshot;
      result.consents.push({ ...snapshot, kind: 'apply' });
      event(decision === 'granted' ? 'apply_consent_granted' : 'apply_consent_refused'); event('onboarding_done');
      if (snapshot.decision === 'granted' && entitled() && services.gmailAvailable?.() && services.gmailCommand && !await gmailConnected()) {
        await connectGmail({ ...snapshot, decision: 'granted' });
      }
      await resumeAfterOnboarding();
      return;
    }
    const key = { residency: 'residency', restrict: 'restrictToGovernorate', military: 'militaryStatus',
      notice: 'noticePeriod', salary: 'salaryFloorEgp', current_employer: 'currentEmployer', excluded: 'excludedEmployers' }[current];
    o.answers = { ...o.answers, [key]: parsed.ok ? parsed.value : null };
    o.answers = onboarding.skippedAnswers(s);
    const next = onboarding.nextStep(s, current);
    if (next) {
      o.step = next;
      const echo = current === 'salary' && parsed.ok && onboarding.salaryShorthand(text)
        ? `تمام، اعتبرته ${String(parsed.value).replace(/\B(?=(\d{3})+(?!\d))/g, ',')} جنيه 👍\n`
        // Audit #19: echo the split list so a wrong split is visible.
        : current === 'excluded' && parsed.ok && Array.isArray(parsed.value) && parsed.value.length
          ? copy.excludedSavedAr(parsed.value as string[]) + '\n' : '';
      reply(echo + onboardingQuestion(next));
    }
  }

  const guided = createGuided({
    state: () => s, now, message, services, service, entitled, pool, reply, silent: () => { cardOnItsWay = true; }, tooYoung, stagePrompt, event, go, handoff, unknown, orderAtOffer,
    searchQuery, hearWishes, offerTerms, forgetTerms: () => { offerCache = null; waysCache = undefined; }, waysToPay, paymentOffer: plan => paymentOffer(null, plan), showMethods,
    answerDoubt, answerByAi, consentCurrent: () => processingReplyIsCurrent() && /^consent-g/u.test(processingVersion()), privacyDetails, grantProcessing, acceptFile, queueFile, runExtraction: () => runExtraction(false),
    refuseProcessing: text => {
      result.consents.push({ kind: 'processing', version: processingVersion(), decision: 'refused', reply: normalizeLoose(theirs(text)).slice(0, 40), inboundId: inboundId!, atMs: now });
      event('consent_refused'); go('refused'); purgePending();
    },
    transcribeVoice: m => transcribeVoice(m), spoken: () => !!message?.spoken, textPart: text => textPart(text, 'text'), closedJob: () => read?.closed ?? null, turnedDown: () => read?.avoid ?? null, readAs: () => read?.act ?? null,
  });
  if (input.kind === 'human_took_over') {
    if (s.owner === 'human' || s.stage === 'stopped') return finish();
    s.owner = 'human';
    s.handoff = { reason: 'moderator', atMs: now, inboundId: null, resumeStage: s.stage };
    s.unknownCount = 0; s.awaiting = null;
    event('handoff', { reason: 'moderator' });
    return finish();
  }
  if (input.kind === 'transferred') {
    if (s.stage === 'stopped') return finish();
    if (s.owner === 'human') return step(state, { ...input, kind: 'returned_to_sanad' }, services);
    if (s.stage === 'erased') {
      s = result.state = { ...initialFunnelState({ nowMs: now, synthetic: s.synthetic, style: s.style, reads: s.reads }),
        lastGenuineInboundMs: s.lastGenuineInboundMs, preview: s.preview, erasureRequestedAtMs: s.erasureRequestedAtMs,
        stoppedAtMs: s.stoppedAtMs };
    }
    if (s.stage === 'new') {
      reply(stagePrompt()); go('routing'); event('transferred'); event('routing_asked');
    }
    return finish();
  }
  if (input.kind === 'activated') {
    if (s.paid?.activationId === input.activationId || s.stage === 'erased' || s.stage === 'stopped') return finish();
    const renewal = s.paid !== null;
    s.paid = { activationId: input.activationId, atMs: now, by: input.by, endsAtMs: input.endsAtMs ?? null };
    s.expiredAtMs = null; s.expiryNoticeAtMs = null;
    s.owner = 'sanad'; s.handoff = null; s.awaiting = null; s.unknownCount = 0;
    s.payment = null; interested();
    event(renewal ? 'renewed' : 'activated');
    if (await guided.activated(atMs => copy.firstListAr(atMs, now))) return finish();
    reply(renewal ? copy.renewedAr(input.endsAtMs)
      : input.startsWithFirstList ? copy.ACTIVATED_TRIAL : copy.ACTIVATED);
    if (!s.consent) toConsent();
    else if (renewal && onboarded()) await resumeAfterOnboarding(true);
    else if (renewal && s.onboarding) { go('onboarding'); reply(onboardingQuestion(s.onboarding.step)); }
    else startOnboarding();
    return finish();
  }
  if (input.kind === 'expired') {
    // Record expiry for any paid record not already expired — the 'expired' input is the one
    // authoritative expiry signal for the funnel (see the entitled() note above).
    if (!s.paid || s.expiredAtMs) return finish();
    s.expiredAtMs = now; s.awaiting = null; event('expired');
    // STOP and erasure are control barriers: expiry records itself but never lifts them.
    if (s.owner === 'sanad' && s.stage !== 'stopped' && s.stage !== 'erased') go('paywall');
    return finish();
  }
  if (input.kind === 'prompt_again') {
    // Their message was read but its reply never left: say where the conversation stands, once.
    if (s.owner !== 'sanad' || ['active', 'stopped', 'erased', 'confirming_control'].includes(s.stage)) return finish();
    s.unknownCount = 0; event('prompt_repeated', { stage: s.stage });
    const own = await guided.again();
    if (own) reply(own);
    else if (s.stage === 'job_search' && s.jobSearch && searchQuery(s.jobSearch)) await runSearch();
    else if (s.stage === 'card' && s.profile) showCard();
    else if (s.stage === 'consent') reply(copy.CONSENT_NOTICE);
    else reply(stagePrompt());
    const first = result.replies[0];
    if (first?.kind === 'text') first.text = `${copy.LATE_REPLY}\n${first.text}`;
    return finish();
  }
  if (input.kind === 'returned_to_sanad') {
    if (s.owner !== 'human' || s.stage === 'stopped') return finish();
    if (s.stage === 'erased') {
      // An erasure while a moderator held the chat: hand it back as a fresh start (no message; the
      // customer's next message begins the funnel). The number's free preview stays used.
      s = result.state = { ...initialFunnelState({ nowMs: now, synthetic: s.synthetic, style: s.style, reads: s.reads }),
        lastGenuineInboundMs: s.lastGenuineInboundMs, preview: s.preview, erasureRequestedAtMs: s.erasureRequestedAtMs,
        stoppedAtMs: s.stoppedAtMs };
      event('returned_to_sanad'); return finish();
    }
    const resume = s.handoff?.resumeStage ?? s.stage;
    const handoffAtMs = s.handoff?.atMs ?? 0;
    const held = s.heldInbound ?? null;
    s.heldInbound = null;
    if (s.handoff?.reason === 'no_track' && s.profile?.track === null && !entitled()) s.fieldPick = true;
    const askedPrice = s.handoff?.reason === 'price' || s.handoff?.reason === 'price_cv';
    s.owner = 'sanad'; s.handoff = null; s.unknownCount = 0; s.awaiting = null; event('returned_to_sanad');
    // Owner 2-أ (Dec 21): the customer's last message that nobody answered while staff held the chat is
    // processed now, exactly as if it had just arrived, instead of the generic stage prompt. The live
    // test lost a CV-details message this way. An automatic (silent) return replays only a fresh one.
    if (held && input.customerWaiting !== false && held.atMs >= handoffAtMs && !s.expiredAtMs
      && (!input.automatic || now - held.atMs < HELD_REPLAY_MAX_AGE_MS)) {
      go(resume);
      const missingMedia = held.kind !== 'text' && !held.file;
      event('held_message_replayed', { kind: held.kind, ageMinutes: Math.max(0, Math.round((now - held.atMs) / 60_000)) });
      if (!missingMedia) {
        const replay = await step(result.state, { kind: 'inbound', message: { ...held, atMs: Math.max(held.atMs, now) }, adLead: false }, services);
        return { ...replay, events: [...result.events, ...replay.events], consents: [...result.consents, ...replay.consents],
          purgeFileIds: [...new Set([...result.purgeFileIds, ...replay.purgeFileIds])] };
      }
      if (!input.automatic) reply(copy.HELD_MEDIA_RESEND);
    }
    // Silent; the next daily/customer turn resumes work.
    if (input.automatic || (input.replayQueued && s.expiredAtMs == null && !entitled())) { go(resume); return finish(); }
    if (guided.active()) {
      go(resume);
      const own = await guided.again();
      if (own) { reply(own); return finish(); }
    }
    if (s.expiredAtMs != null) {
      go('paywall');
      if (s.expiryNoticeAtMs == null) {
        reply(copy.expiredNoticeAr(s.expiredAtMs)); s.expiryNoticeAtMs = now; s.awaiting = 'pitch';
      } else reply(copy.PAYWALL_MENU);
    }
    else if (entitled() && !s.consent) toConsent();
    else if (entitled() && onboarded()) await resumeAfterOnboarding(true);
    else if (entitled()) {
      if (resume === 'active' || s.stage === 'active') await enterActive(true);
      else if (s.onboarding) { go('onboarding'); reply(onboardingQuestion(s.onboarding.step)); }
      else startOnboarding();
    } else if (resume === 'job_search') { go(resume); reply(stagePrompt()); }
    else if (s.preview) {
      // «بكام» waited hours for a person: the answer, not «اكتب بكام للسعر».
      go('paywall'); const terms = await offerTerms();
      if (terms) s.awaiting = 'pitch';
      reply(terms && askedPrice ? copy.offerPriceAr(terms, true) : copy.paywallMenuAr(terms));
    }
    else if (resume === 'new' || resume === 'routing') { go('routing'); reply(copy.ROUTING_QUESTION); }
    else if (resume === 'consent') { go('consent'); reply(copy.CONSENT_NOTICE); }
    else if (resume === 'card' || resume === 'editing') {
      if (s.profile) { go('card'); showCard(); }
      else { go('awaiting_cv'); reply(copy.ASK_CV); }
    } else if (resume === 'awaiting_cv' || resume === 'collecting') { go('awaiting_cv'); reply(s.fieldPick ? copy.PICK_FIELD : copy.ASK_CV); }
    return finish();
  }

  // One construction for every kit delivery: the evening summary and the immediate
  // approval-turn delivery (DECISIONS #83) send byte-identical document + cover replies.
  const pushKitReplies = (kits: import('../daily/types').SummaryKit[]): void => {
    for (const kit of kits) {
      const caption = kitCaptionAr(kit, kit.n);
      result.replies.push({ kind: 'document', fileId: kit.fileId, fileName: 'CV.pdf', mimeType: 'application/pdf',
        caption, kitApplicationId: kit.applicationId });
      result.replies.push({ kind: 'text', text: copy.kitDeliveryTextAr(kit, caption), kitApplicationId: kit.applicationId });
    }
  };

  if (input.kind === 'summary') {
    if (digestSkipReason(s) === null) {
      const summary = await service<Awaited<ReturnType<NonNullable<FunnelServices['summary']>>> | null | undefined>('summary',
        () => services.summary?.(input.summaryId) ?? null, undefined);
      // Audit #13 (Dec 21): a failed read is not "nothing to say". Committing it would mark the report sent and later
      // runs would skip it with its kits; the daily runner catches this and retries on the next tick (S3#7 pattern).
      if (summary === undefined) throw new DigestReadUnavailable();
      if (summary) {
        if (summary.offers?.includes('autopilot') && !summary.weekly) s.autopilot = { status: 'off', onAtMs: null, offAtMs: null,
          consent: null, ...s.autopilot, offeredAtMs: now, offerSummaryId: input.summaryId };
        reply(copy.summaryTextAr(summary));
        pushKitReplies(summary.kits);
      }
    }
    return finish();
  }
  if (input.kind === 'retry_due') {
    const due = s.outageRetry;
    if (!due || now < due.dueAtMs) { await guided.nudge(!!input.blocked); return finish(); }
    // «امسح بياناتي» or «وقف» is saved and waits for its own turn: nothing of theirs goes to a model before it.
    if (input.blocked) { s.outageRetry = null; return finish(); }
    const runnable = s.owner === 'sanad' && (entitled() || due.kind === 'extraction') && !!s.consent && s.stage !== 'stopped' && s.stage !== 'erased'
      && (due.kind === 'master' ? s.stage === 'cv_review' && !!s.master : s.stage === 'collecting' && s.cvParts.length > 0);
    if (!runnable) { s.outageRetry = null; return finish(); }
    // A lead's card may wait for the morning; nobody is woken for it.
    if (!entitled() && cairoHour(now) < 8) { due.dueAtMs = now + 30 * 60_000; return finish(); }
    // Audit #12: the review PDF was lost before sending (gateway dispatch). Re-render and resend up to twice; a third
    // loss goes to the team instead of «النسخة الجديدة في الطريق» forever.
    const lost = due.kind === 'master' ? s.master?.deliveryLost : undefined;
    if (lost && lost.hash === s.master?.hash && lost.count > FUNNEL_LIMITS.masterDeliveryResends) {
      s.outageRetry = null; delete s.master!.deliveryLost;
      event('master_failed', { error: 'delivery_lost' }); await handoff('extraction_failed'); return finish();
    }
    if (due.kind === 'master') await sendMaster(); else await runExtraction(!!due.replacement);
    const failed = !!result.handoff || result.events.some(e => ['master_failed', 'extraction_failed'].includes(e.name));
    event('outage_retry_result', { kind: due.kind, attempt: due.attempt, ok: !failed });
    return finish();
  }
  if (input.kind === 'offer_reminder' && input.subscriber) {
    if (s.owner === 'sanad' && s.paid && s.stage === 'active' && input.text && s.stoppedAtMs == null && !s.pendingControl && !erasureActive(s)) { reply(input.text); event('subscriber_told'); }
    return finish();
  }
  if (input.kind === 'offer_reminder') {
    if (s.owner !== 'sanad' || s.paid || s.stoppedAtMs != null || s.pendingControl || erasureActive(s) || ['stopped', 'erased', 'confirming_control'].includes(s.stage)) return finish();
    interested();
    // Words the owner approved for this one customer (#147). With the number in them they are the payment details, so the next picture is the receipt.
    if (input.text !== undefined) {
      const offer = copy.mobilesIn(input.text).length ? await paymentOffer() : null;
      // Their own field opened since they took another one: the jobs, the price and the paid search follow it. Ways to pay with no account sent yet are asked again after it.
      const roleIds = input.field && s.profile ? chosenRoles(input.field) : [];
      if (s.profile && roleIds.length) {
        s.profile = { ...s.profile, track: input.field!.track, roleIds }; s.offerSearch = { ...s.offerSearch, field: input.field, unseen: true };
        if (s.payment && !s.payment.method && !s.payment.screenshotAsked && !offer) { s.payment = null; s.planAsked = false; s.awaiting = null; }
      }
      // Still searching, or asked for their experience after another field's list: their answer may name the city only, and nothing of this field was shown yet.
      else if (input.field && !s.profile && ['job_search', 'awaiting_cv'].includes(s.stage)) {
        const { offeredFor: _offered, any: _any, remoteOnly: _remote, remoteNone: _none, outside: _outside, retry: _retry, told: _told, onlyFor: _onlyFor, ...known } = s.jobSearch ?? {};
        s.jobSearch = { ...known, field: input.field, unseen: true }; s.fieldPick = false;
        s.cvDraft = s.cvDraft?.split('\n').filter(line => !line.startsWith(WANTED_LINE)).join('\n') || null;
        go('job_search');
      }
      if (input.field) guided.reopen();
      if (offer?.method) showMethods({ ...offer, text: input.text }); else reply(input.text);
      event('offer_reminded'); return finish();
    }
    // Its numbers are the plans; the guided chat's own numbers are the jobs.
    if (guided.owns()) return finish();
    // «1» and «2» belong to this message from now on; a chosen account and a receipt still on its way stay as they are.
    if (s.payment) s.payment = { ...s.payment, menu: s.payment.menu ?? null };
    s.offerQuestion = null; go('paywall'); s.awaiting = 'pitch';
    reply(copy.OFFER_REMINDER); event('offer_reminded'); return finish();
  }
  if (input.kind === 'master_reminder') {
    if (masterReminderSkipReason(s) === null && !s.master?.contactRequest && s.master?.hash === input.hash && s.master.version === input.version) {
      if (s.master.interview) {
        if (!s.master.interview.reminderSent && !await service('interviewReminded', () => services.interviewReminded?.() ?? false, true)) {
          s.master.interview.reminderSent = true; reply(stagePrompt());
        }
      } else reply(copy.MASTER_APPROVAL_REMINDER);
    }
    return finish();
  }
  if (input.kind === 'digest') {
    if (digestSkipReason(s) === null) {
      const items = await service<DigestItem[] | null | undefined>('digestItems', () => services.digestItems?.(input.digestId) ?? null, undefined);
      // S3#7: a failed read is not an empty list. Committing it would skip the digest and release every prepared job.
      if (items === undefined) throw new DigestReadUnavailable();
      const reconnect = await service('digestReconnect', () => services.digestReconnect?.(input.digestId) ?? null, null);
      if (items?.length || reconnect) reply([items?.length ? copy.digestTextAr(items) : 'وظايف النهارده: مفيش ملفات جاهزة للتقديم بنفسك دلوقتي.', reconnect].filter(Boolean).join('\n'));
    }
    return finish();
  }
  if (input.kind === 'digest_delayed') {
    if (digestSkipReason(s) === null) {
      const delayed = await service('digestDelayed', () => services.digestDelayed?.(input.digestId) ?? false, false);
      if (delayed) reply(copy.DIGEST_DELAYED_AR);
    }
    return finish();
  }
  if (input.kind === 'gmail_connected') {
    if (digestSkipReason(s) === null) reply(copy.gmailConnectedAr(input.email));
    return finish();
  }

  // WhatsApp captions a document with its own file name: «new cv.pdf» was read as «عايز أعمل CV» and handed off (Dec 22).
  // A file captioned «CV» is the CV as well, no order for one.
  let m = input.message.kind !== 'text' && (grammar.saysOnlyCv(input.message.text) || /^[^\n]{1,200}\.(?:pdf|docx?|jpe?g|png|webp|heic)\s*$/iu.test(input.message.text))
    ? { ...input.message, text: '' } : input.message;
  s.lastGenuineInboundMs = Math.max(s.lastGenuineInboundMs ?? m.atMs, m.atMs);
  // Heard wherever it is said: «انا ست وعندي ٤٠ سنة» is answered before the search reads it. An erasure clears it with the rest.
  genderNow = m.kind === 'text' && s.owner === 'sanad' && !entitled() && !erasureActive(s) && !['stopped', 'erased', 'refused', 'confirming_control'].includes(s.stage)
    && (!grammar.looksLikeJobPost(m.text) || grammar.seeksWork(m.text)) ? saidGender(m.text) : null;
  if (genderNow) s.heardGender = genderNow;
  function handleControl(text: string, confirmed?: 'stop' | 'erasure'): boolean {
    const wantsErasure = grammar.isErasureRequest(text);
    // Whisper heard «امسح بياناتي» or «وقف»: neither can be taken back, so it is asked, and the answer is typed.
    if (message?.spoken && !confirmed && s.owner === 'sanad' && (wantsErasure || grammar.isStopRequest(text))) {
      if (wantsErasure) askErasure(); else askStop();
      return true;
    }
    if (wantsErasure && !confirmed && !s.paid && s.owner === 'sanad' && asksBeforeErasing(s.stage) && !(input.kind === 'inbound' && input.erasureSaved)
      && !(s.erasureAskedAtMs != null && now - s.erasureAskedAtMs < FUNNEL_LIMITS.controlConfirmTtlMs)) { askErasure(); return true; }
    if (confirmed === 'erasure' || wantsErasure) {
      purgePending();
      Object.assign(s, { stage: 'erased', erasureRequestedAtMs: now, handoff: s.owner === 'human' ? s.handoff : null,
        cvSource: null, master: null, masterEmployers: [], profile: null, profileCorrections: [], profileConfirmedAtMs: null, profileDemographics: null, editRounds: 0, onboarding: null, unknownCount: 0, awaiting: null, pendingControl: null, erasureAskedAtMs: null,
        activeHelpAtMs: null, gmailConnectLinkAtMs: null, payment: null, processingNotice: null, file: null, salesTalk: [], toldHowAtMs: null, reasonAsked: false, planAsked: false, declined: false, accused: 0, offerQuestion: null, earlyAnswerFor: null, jobSearch: null, cvDraft: null, wantedField: null, wantedRemote: false, heardGender: null, toldAge: null, avoid: null, fieldPick: false, heldInbound: null, outageRetry: null, guided: null });
      result.erase = true; reply(copy.ERASED); event('erased'); return true;
    }
    if (confirmed === 'stop' || grammar.isStopRequest(text)) {
      if (s.stage !== 'stopped') { reply(copy.STOPPED); s.stoppedFrom = s.stage === 'confirming_control' && s.pendingControl ? s.pendingControl.resumeStage : s.stage; delete s.stopHintSent; }
      // The field and city they named are kept for a return; the list and the consent question under it are not.
      const { field, place } = s.jobSearch ?? {};
      s.jobSearch = field || place ? { ...(field ? { field } : {}), ...(place ? { place } : {}) } : null;
      go('stopped'); s.stoppedAtMs = Math.max(s.stoppedAtMs ?? 0, now); s.awaiting = null; s.pendingControl = null; s.cvDraft = null; s.heldInbound = null; s.outageRetry = null; event('stopped'); return true;
    }
    const mention = grammar.controlMention(text);
    // Stopped stays stopped; the exact words erase from there too.
    if (mention === 'erasure' && s.stage === 'stopped' && s.owner === 'sanad') { reply(copy.ERASE_WHILE_STOPPED); return true; }
    if (mention === 'erasure' && s.stage !== 'stopped' && s.stage !== 'erased' && s.owner === 'sanad') { askErasure(); return true; }
    if (mention && s.stage !== 'stopped' && s.stage !== 'erased' && s.owner === 'sanad') {
      askStop();
      return true;
    }
    return false;
  }
  function askStop(): void {
    s.pendingControl = { kind: 'stop', inboundId: m.id, atMs: now, resumeStage: s.stage };
    go('confirming_control');
    reply(copy.CONFIRM_STOP);
  }
  function askErasure(again = false): void {
    s.pendingControl = { kind: 'erasure', inboundId: m.id, atMs: now, resumeStage: s.pendingControl?.resumeStage ?? s.stage, ...(again ? { again } : {}) };
    s.erasureAskedAtMs = now; go('confirming_control');
    reply(again ? copy.CONFIRM_ERASURE_AGAIN : copy.CONFIRM_ERASURE);
  }
  /** Their answer to the erasure question. False = an ordinary message, which goes on to the step they were at. */
  async function answersErasure(text: string): Promise<boolean> {
    const asked = erasurePending, answer = asked && grammar.erasureAnswer(text);
    erasurePending = null;
    // «وقف» and the request itself, sent again, need no question: handleControl.
    if (!asked || !answer || asked.inboundId === m.id || grammar.isStopRequest(text) || grammar.isErasureRequest(text)) return false;
    if (answer !== 'no') {
      // A receipt that never came must not cost them the erasure: the second question needs none.
      const seen = asked.again && !m.quotedRef
        || await service('controlQuestionDelivered', () => services.controlQuestionDelivered?.(asked, now, m.quotedRef) ?? false, false);
      if (seen && (answer === 'yes' || asked.again && grammar.yesNo(text) === 'yes')) { handleControl('', 'erasure'); return true; }
      // Never the consent, a purchase or a list number of the step underneath.
      if (!asked.again) { askErasure(true); return true; }
    } else s.erasureAskedAtMs = null;
    // (A stage that contradicts entitlement — paid on the paywall, unpaid in active — keeps the normal path that fixes it.)
    if (answer === 'no' && (s.stage === 'active' ? !entitled() : s.stage === 'paywall' && entitled())) return false;
    if (s.stage === 'paywall') await offerTerms();
    reply(stagePrompt()); return true;
  }
  /** A message after «وقف». True = the turn is over. */
  async function afterStop(): Promise<boolean> {
    // Written before the stop and read after it: the stop came last. While the staff hold the chat only «كمّل» itself is read.
    const staff = s.owner === 'human';
    if (now <= (s.stoppedAtMs ?? 0) || staff && (m.kind !== 'text' || grammar.comesBack(m.text) !== 'resume')) return false;
    const receipt = !entitled() && s.payment?.awaitingReceipt && (m.kind === 'image' || m.kind === 'pdf');
    // A subscriber's daily messages start again only when they ask for exactly that, to subscribe, or say they paid.
    const quiet = m.kind === 'text' && (!/\p{L}/u.test(m.text) || grammar.isCourtesy(m.text) || grammar.isAcknowledgement(m.text) || grammar.yesNo(m.text) !== null
        || grammar.menuChoice(m.text) !== null || grammar.declinesOffer(m.text) || grammar.isStopRequest(m.text) || grammar.controlMention(m.text) !== null
        || grammar.gmailDisconnectRequest(m.text) || grammar.foundJob(m.text) || !/[?؟]/u.test(m.text) && /(?:^| )و?(?:مش|بلاش|كفايه|خلاص|بطل\S*|م\S{3,}ش)(?: |$)/u.test(normalizeLoose(m.text)));
    const asks = m.kind === 'text' ? grammar.comesBack(m.text) : null;
    const back = receipt ? 'request' : m.kind !== 'text' || s.paid && asks === 'request' && !['subscribe', 'payment'].includes(grammar.paywallIntent(m.text, true) ?? '') ? null
      : asks ?? (!quiet && !s.paid && searchChoices(m.text).field && !grammar.refundOrCancel(m.text) ? 'request' : null);
    if (!back) {
      if (m.kind === 'text' && (grammar.humanHandoffRequest(m.text) || grammar.complaintRequest(m.text) || grammar.refundOrCancel(m.text))) { await handoff('human_request'); return true; }
      if (!quiet && !s.stopHintSent) { s.stopHintSent = true; reply(copy.STOPPED_HINT); }
      return false;
    }
    // A state saved before `stoppedFrom` existed: the entitlement repair below moves a subscriber on from the paywall.
    const from = receipt ? 'paywall' : s.stoppedFrom ?? (s.paid || s.preview?.status === 'shown' ? 'paywall' : !s.consent || erasureActive(s) ? 'job_search' : s.profile ? 'card' : 'awaiting_cv');
    go(from); s.stoppedAtMs = null; delete s.stoppedFrom; delete s.stopHintSent; event('stop_lifted');
    if (staff) {
      if (s.handoff?.resumeStage === 'stopped') s.handoff.resumeStage = from;
      reply(copy.BACK_WITH_STAFF); return true;
    }
    if (s.stage === 'erased' || s.stage === 'new' || (entitled() ? s.stage === 'paywall' : ['active', 'cv_review', 'onboarding'].includes(s.stage))) return false;
    const vague = back === 'request' && s.stage === 'job_search' && grammar.routingIntent(m.text) === 'job' && !searchChoices(m.text).field && !searchChoices(m.text).place;
    if (back === 'request' && !vague) return false;
    await currentStep(copy.BACK_AFTER_STOP); return true;
  }
  /** One line, then the step they are on; a search that already has its field and city runs again. */
  async function currentStep(line: string): Promise<void> {
    s.unknownCount = 0;
    const own = await guided.again();
    if (own) { reply(line + '\n\n' + own); return; }
    if (s.stage === 'job_search' && s.jobSearch && !s.jobSearch.offeredFor && searchQuery(s.jobSearch)) { await runSearch(line + '\n\n'); return; }
    if (s.stage === 'paywall' && !entitled()) await offerTerms();
    reply(line + '\n\n' + (s.stage === 'consent' ? copy.CONSENT_NOTICE : stagePrompt()));
  }
  /** «موافق» written under the CV itself answers the consent question on their screen. */
  const captionAgrees = (caption: string): boolean => !!caption.trim() && processingReplyIsCurrent() && (grammar.yesNo(caption) === 'yes' || consents(caption));
  /** «عايز أعدل الـCV ده» under a file is work for the CV team. */
  const ordersCv = (caption: string): boolean => ['cv', 'mixed', 'both'].includes(grammar.routingIntent(caption) ?? '') && /(?:^| )(?:عايز\S*|عاوز\S*|محتاج\S*|ممكن|ياريت|\S?عدل\S*|\S?ظبط\S*|\S?عمل\S*|\S?صمم\S*|\S?كتب\S*|need|make|edit|fix|update|write)(?: |$)/u.test(normalizeLoose(caption));
  /** This message turned down the analysis beside something else that was answered first. */
  let saysNo = false;
  /** The consent question answered in a sentence. «موافق على التانية» picks a job from the list instead. */
  const consents = (text: string): boolean => grammar.consentInWords(text) && !picksListedJob(text) && !(s.stage === 'job_search' && normalizeLoose(text) === 'واحد');
  /** The last thing we said was «is this a receipt, or a CV?». */
  const fileAsked = (): boolean => s.salesTalk?.at(-1)?.a === copy.OFFER_FILE_ASK;
  /** They say it is paid, name the receipt, or wait for somebody to look at it: the payment details never go out again on this. */
  function saysPaid(text: string): boolean {
    if (entitled() || s.stage !== 'paywall') return false;
    const waiting = !!s.payment?.awaitingReceipt;
    return grammar.namesReceipt(text, waiting || fileAsked()) || waiting && (grammar.claimsPaid(text) || grammar.noReceipt(text) || !s.payment?.choosing && grammar.nobodyAnswered(text));
  }
  /** Before anything else that reads the message: «دفعت ومحدش رد عليا، أنا هنتحر» is not about the receipt. */
  async function distressed(text: string): Promise<boolean> { if (!grammar.despair(text)) return false; await handoff('distress', copy.DISTRESS); return true; }
  async function interceptPayment(text: string): Promise<boolean> {
    if (!entitled() && grammar.paidElsewhere(text) && !(s.stage === 'paywall' && grammar.claimsPaid(text))) return false;
    // «بعد ما دفعت محدش رد عليا», «سددت الاشتراك من يومين»: before any offer it is still money somebody has to look for.
    if (!entitled() && s.stage !== 'paywall' && grammar.paidUs(text)) { await handoff('payment'); return true; }
    // «هشوف», then «2» for the month: the only numbers on their screen are the plans. It is no «لا», and «1» may still mean «السعر».
    if (!entitled() && s.stage === 'paywall' && s.awaiting === 'reason' && !paying() && !guided.owns() && /^[^\p{L}\p{N}]*[12١٢۱۲][^\p{L}\p{N}]*$/u.test(text)) {
      const terms = await offerTerms();
      if (terms?.month) { interested(); s.unknownCount = 0; s.awaiting = 'pitch'; reply(copy.choosePlanAr(terms)); return true; }
    }
    if (saysPaid(text)) { await requestPayment('payment', text); return true; }
    // Corrections and onboarding answers are not CV texts, so a longer payment question is still caught there.
    const cap = s.stage === 'card' || s.stage === 'editing' || s.stage === 'onboarding' || s.stage === 'cv_review' ? 300 : 80;
    if (s.stage === 'new' || s.stage === 'routing' || text.trim().length >= cap || grammar.looksLikeJobPost(text)) return false;
    if (!entitled() && (grammar.serviceQuestion(text) || s.stage === 'paywall' && grammar.asksHiringGuarantee(text))) return false;
    if (!entitled() && s.stage === 'paywall') {
      if (await planPick(text)) { await requestPayment('subscribe', text); return true; }
      if (await answersOlderMessage(text)) return true;
      if (grammar.startsNow(text)) { await startNow(text); return true; }
      if ((s.awaiting !== 'reason' || s.payment?.choosing || s.payment?.method) && !grammar.asksWhereToPay(text)) {
        const pick = grammar.pickedMethod(text);
        // The name says it all, even before the list; a digit needs the list on their screen.
        if (pick !== null && (typeof pick === 'string' ? s.payment?.awaitingReceipt || await waysToPay() : paying() && methodsOnScreen()) && await sendMethod(pick, text)) return true;
        // The list is still on its way and no other numbered one is on their screen: «2» is no goodbye.
        if (typeof pick === 'number' && s.payment?.choosing && !message?.quotedRef && !methodsOnScreen()) { await listMethods(); return true; }
      }
      // The payment methods are a numbered list too: «2» there is Vodafone Cash, not a no.
      if (s.payment?.awaitingReceipt && s.awaiting !== 'reason' && methodsOnScreen() && grammar.paymentMethodPick(text) && !grammar.asksWhereToPay(text)) { interested(); s.unknownCount = 0; reply(copy.METHOD_NOTED); return true; }
      // «هحول بكره» after a goodbye: the account is on their screen, so the wait for the receipt starts again.
      if (s.payment && (s.payment.awaitingReceipt || s.declined && s.payment.method) && grammar.promisesPayment(text)) {
        interested(); s.payment.awaitingReceipt = true;
        const said = await planSaid(text), changed = said !== null && said !== s.payment.plan, named = grammar.namedMethod(text) ?? (changed ? s.payment.method : undefined);
        if (named && (changed || named !== s.payment.method) && await sendMethod(named, text)) return true;
        if (changed) { await requestPayment('payment', text); return true; }
        s.unknownCount = 0; s.awaiting = null; reply(payNext()); return true;
      }
      if (grammar.asksWhereToPay(text) || s.payment?.method && grammar.asksTheNumber(text)) { await requestPayment('payment', text); return true; }
      if (s.payment?.awaitingReceipt && s.payment.method && grammar.wantsOtherMethod(text) && await waysToPay()) { await listMethods(); return true; }
    }
    if (!entitled() && s.stage === 'paywall' && grammar.budgetObjection(text)) {
      // The first time they hear what the smallest offer buys; the second time a person looks at the price.
      if (!s.salesTalk?.some(turn => grammar.budgetObjection(turn.q)) && await answerByAi(text)) return true;
      s.awaiting = null; await handoff('price', copy.PRICE_OBJECTION); return true;
    }
    if (!entitled() && grammar.freeServiceQuestion(text)) return false;
    // In the search «2» is a menu number or the answer to the consent question, and a plain «لا» there answers that question.
    const searchAnswer = s.stage === 'job_search' && (/^[2٢۲]/u.test(text.trim()) || !!s.jobSearch?.offeredFor && (grammar.yesNo(text) === 'no' || grammar.leaves(text)));
    // «لما تلاقى شغل قريب أبقى احدد البيانات» got «بالتوفيق» and lost its search (Dec 26): who will think about it has refused nothing.
    if (!entitled() && !searchAnswer && s.stage === 'job_search' && grammar.holdsBack(text) === 'later' && !describesWork(text)) { s.unknownCount = 0; reply(copy.LATER); return true; }
    if (!entitled() && !searchAnswer && (s.stage === 'paywall' || s.stage === 'job_search') && grammar.declinesOffer(text)) {
      if (s.stage === 'paywall') { closeOffer(text, copy.OFFER_GOODBYE); return true; }
      s.awaiting = null; s.unknownCount = 0;
      // What they told the guided chat stays: «لا شكرا» today, «القاهرة» tomorrow.
      if (!guided.owns()) { s.jobSearch = null; go('routing'); }
      reply(copy.JOB_SEARCH_DONE); return true;
    }
    if (!entitled() && grammar.declinesPaidPlan(text)) return false;
    const intent = grammar.paywallIntent(text, entitled());
    if (intent !== 'payment' && intent !== 'subscribe') return false;
    // «كنت شغال في محل فودافون كاش» and «معايا فيزا وعايز شغل» name no way to pay; «لو دفعت هتضمنولي شغل» asks before there is anything to pay.
    if (!entitled() && s.stage !== 'paywall' && (grammar.asksIfPaid(text) || intent === 'payment' && !grammar.paymentClaim(text) && !grammar.claimsPaid(text) && (/(?:^| )و?(?:عايز|عاوز|محتاج|بدور)\S? (?:علي )?(?:شغل|وظيفه)(?: |$)/u.test(normalizeLoose(text)) || tellsWork(text) || saysSearch(text) || searchChoices(text).abroad || grammar.routingIntent(text) === 'job'))) return false;
    if (!entitled() && s.stage === 'paywall' && intent === 'payment' && !grammar.claimsPaid(text) && grammar.methodTrouble(text) && await answerByAi(text)) return true;
    if (!entitled() && s.stage === 'paywall' && (intent === 'subscribe' && !grammar.plainRequest(text, 'subscribe') || grammar.asksIfPaid(text)) && await answerByAi(text)) return true;
    await requestPayment(intent, text); return true;
  }
  type PaymentText = { text: string; choosing?: true; method?: PaymentMethodId; either?: true };
  async function waysToPay(): Promise<{ methods: PaymentMethod[]; priceAr: string } | null> {
    if (waysCache === undefined) waysCache = await service('paymentMethods', () => services.paymentMethods?.(offerTrack(), s.paid !== null) ?? null, null);
    return waysCache?.methods.length ? waysCache : null;
  }
  const accountOf = (method: PaymentMethod, terms: OfferTerms | null, plan: 'trial' | 'month' | null): PaymentText =>
    ({ text: copy.paymentDetailsAr(method, copy.paymentAmountAr(terms, plan)), method: method.id });
  /** What opens the payment: the list of ways to pay, the only one there is, or the owner's one text with every account. */
  async function paymentOffer(headline: string | null = null, plan = s.payment?.plan ?? null, list = false): Promise<PaymentText | null> {
    const ways = await waysToPay(), terms = ways && await offerTerms();
    // #145: one number for the two ways most people pay goes out at once. «طريقة تانية» opens the list.
    const number = ways && !list ? copy.sharedNumber(ways.methods) : null;
    if (ways && number) return { text: copy.paymentNumberAr(terms, plan, ways.priceAr, number, ways.methods), method: number.id, either: true };
    if (ways) return ways.methods.length === 1 ? accountOf(ways.methods[0], terms, plan) : { text: copy.paymentMenuAr(terms, plan, ways.priceAr, ways.methods), choosing: true };
    const text = await service('paymentInstructionsAr', () => services.paymentInstructionsAr?.(offerTrack(), s.paid !== null, headline) ?? null, null);
    return text ? { text } : null;
  }
  /** The account behind their choice. False: it answers the older text, which has every account in it. */
  async function sendMethod(pick: number | PaymentMethodId, text = ''): Promise<boolean> {
    const ways = await waysToPay(), plan = await planSaid(text) ?? s.payment?.plan ?? null;
    if (ways) {
      const terms = await offerTerms();
      // The number counts only in the list they have: the owner may have changed the order since, and the older text had another one.
      const listed = s.payment?.menu?.version === methodsVersion(copy.paymentMenuAr(terms, plan, ways.priceAr, ways.methods));
      const method = typeof pick === 'string' ? ways.methods.find(({ id }) => id === pick) : listed ? ways.methods[pick - 1] : undefined;
      if (method) { s.unknownCount = 0; showMethods(accountOf(method, terms, plan), plan); return true; }
      if (typeof pick === 'number' && !listed && !s.payment?.choosing && !s.payment?.method) return false;
    } else if (!s.payment?.choosing && !s.payment?.method) return false;
    // The same number or name that leads nowhere, for the third time: a person.
    const misses = s.unknownCount + 1;
    if (misses > 2) await handoff('payment'); else { await listMethods(plan); s.unknownCount = misses; }
    return true;
  }
  async function listMethods(plan = s.payment?.plan ?? null): Promise<void> {
    const terms = await offerTerms(), offer = await paymentOffer(terms && copy.paymentHeadlineAr(terms, plan), plan, true);
    if (offer) showMethods(offer, plan); else await handoff('payment', undefined, true);
  }
  /** The period named inside a longer message about paying. */
  async function planSaid(text: string): Promise<'trial' | 'month' | null> { const o = text ? await offerTerms() : null; return o && grammar.planNamed(text, { trial: o.trial.priceEgp, month: o.month?.priceEgp ?? null }); }
  /** The week and the month, for a customer who never subscribed. */
  async function offerTerms(): Promise<OfferTerms | null> {
    if (s.paid) return null;
    return offerCache ??= await service('offerTerms', () => services.offerTerms?.(offerTrack()) ?? null, null);
  }
  /** «250 جنيه» alone under a picture: the sum of a transfer. */
  async function captionIsPrice(caption: string): Promise<boolean> {
    const sum = caption.trim().length <= 20 ? grammar.claimedAmount(caption) : null, terms = sum === null ? null : await offerTerms();
    return !!terms && (sum === terms.trial.priceEgp || sum === terms.month?.priceEgp);
  }
  /** Was an offer question delivered before they typed this? */
  const offerArrived = (): boolean => { const since = s.offerQuestion?.firstSentAtMs ?? s.offerQuestion?.sentAtMs; return since != null && now > since; };
  /** It arrived, and they did not swipe on something else. */
  const offerOnScreen = (): boolean => !!message && questionReplyIsCurrent(s.offerQuestion, message);
  /** The payment methods arrived. A state saved before they were tracked has no `menu` and counts as arrived. */
  const methodsOnScreen = (): boolean => !!message && questionReplyIsCurrent(s.payment?.menu, message, true);
  /** The list or an account is out. «هفكر» ends the wait for the receipt, not what is on their screen. */
  const paying = (): boolean => !!(s.payment?.awaitingReceipt || s.payment?.choosing || s.payment?.method);
  /** The last numbered list they can see is the offer, or they swiped on it. A newer copy still on its way does not count yet. */
  const offerIsNumbered = (): boolean => {
    if (!offerOnScreen() || s.offerQuestion?.version !== 'choice' || s.awaiting === 'reason') return false;
    if (message?.quotedRef || !paying() || !methodsOnScreen()) return true;
    const methods = lastSeenAt(s.payment?.menu, now);
    return methods === null ? s.awaiting === 'pitch' : (lastSeenAt(s.offerQuestion, now) ?? 0) > methods;
  };
  /** «2» swiped on the profile card («2️⃣ عدّل») is no month: ask which one. */
  async function answersOlderMessage(text: string): Promise<boolean> {
    if (!message?.quotedRef || !/^[^\p{L}\p{N}]*[12١٢۱۲][^\p{L}\p{N}]*$/u.test(text) || offerOnScreen() || paying() && methodsOnScreen()) return false;
    const terms = await offerTerms();
    if (!terms?.month) return false;
    interested(); s.unknownCount = 0; s.awaiting = 'pitch'; reply(copy.choosePlanAr(terms)); return true;
  }
  /** Campaign 2026-12-23: «1» then «صح» to the same card. The second one arrived while the free matches were on their way and bought the subscription.
   * Past three minutes the offer is lost, not late: then it is read as usual. */
  const answersBeforeOffer = (text: string): boolean => s.stage === 'paywall' && s.awaiting === 'pitch' && !!s.offerQuestion && !offerArrived()
    && now - s.offerQuestion.atMs < 180_000 && (grammar.yesNo(text) !== null || grammar.menuChoice(text) !== null || grammar.isAcknowledgement(text));
  /** Once. If the offer did arrive and only its proof is late, the second answer is asked about instead of lost. */
  function dropsEarlyAnswer(text: string): boolean {
    if (entitled() || s.earlyAnswerFor === s.offerQuestion?.atMs || !answersBeforeOffer(text)) return false;
    s.earlyAnswerFor = s.offerQuestion!.atMs; cardOnItsWay = true; return true;
  }
  async function planPick(text: string): Promise<'trial' | 'month' | null> {
    const offer = /[\p{L}\p{N}]/u.test(text) && text.length <= 60 ? await offerTerms() : null;
    return offer && grammar.planChoice(text, { trial: offer.trial.priceEgp, month: offer.month?.priceEgp ?? null }, offerIsNumbered());
  }
  /** Yes to the offer. Two durations need one more word first; asked once, then the payment details carry both. */
  async function startNow(text: string): Promise<void> {
    interested();
    if (await guided.wantsToPay('subscribe')) return;
    const terms = await offerTerms();
    s.unknownCount = 0;
    if (terms?.month && !s.planAsked && !s.payment?.plan) { s.planAsked = true; s.awaiting = 'pitch'; reply(copy.choosePlanAr(terms)); return; }
    s.awaiting = null; await requestPayment('subscribe', text);
  }
  /** Every time the ways to pay go out we wait for the receipt, and «1»/«2» belong to them. */
  function showMethods({ text, choosing, method, either }: PaymentText, plan = s.payment?.plan ?? null): void {
    interested(); guided.paying();
    s.payment = { awaitingReceipt: true, screenshotAsked: s.payment?.screenshotAsked ?? false, ...(plan ? { plan } : {}), ...(s.payment?.menu ? { menu: s.payment.menu } : {}),
      // One account is no numbered list: with none before it, «2» still means the month.
      ...(choosing ? { choosing } : {}), ...(method ? { method, ...(either ? { either } : {}), ...(s.payment ? {} : { menu: null }) } : {}) };
    go('paywall'); s.awaiting = null; reply(text); accounts.add(result.replies.at(-1)!);
    if (method) event('payment_method_sent', { method }); else methodsText = text;
  }
  async function requestPayment(reason: 'payment' | 'subscribe', text: string): Promise<void> {
    if (!entitled() && guided.owns() && !grammar.paymentClaim(text) && !saysPaid(text) && !(s.stage === 'paywall' && grammar.claimsPaid(text)) && await guided.wantsToPay(reason)) return;
    if (reason === 'subscribe' && text.trim().length < 60 && !entitled() && !s.subscribeEarly && ['job_search', 'consent', 'refused', 'awaiting_cv', 'card'].includes(s.stage)) {
      s.subscribeEarly = true; await currentStep(copy.SUBSCRIBE_FIRST); return;
    }
    interested();
    // «حوّلت ومحدش رد» before the payment details went out is a payment all the same.
    const claimed = grammar.paymentClaim(text) || saysPaid(text) || s.stage === 'paywall' && !entitled() && grammar.claimsPaid(text), again = fileAsked();
    // «ازاي أدفع» before there is an offer asks to subscribe; «حوّلت ٢٥٠» is money a person has to look for.
    if (entitled() || s.stage !== 'paywall') { await handoff(entitled() || claimed ? reason : 'subscribe'); return; }
    const terms = await offerTerms(), sent = terms && claimed ? grammar.claimedAmount(text) : null;
    // «حوّلت 900» says more than the «1» before it. An amount that is neither price leaves the plan open for the staff.
    // An amount that was heard changes no plan: «٢٥٠» and «٩٠٠» are one sound apart from the wrong bill.
    const plan = claimed && message?.spoken ? s.payment?.plan ?? null : sent !== null && terms ? sent === terms.trial.priceEgp ? 'trial' as const : sent === terms.month?.priceEgp ? 'month' as const : null
      : await planPick(text) ?? (claimed ? null : await planSaid(text)) ?? s.payment?.plan ?? null;
    const otherWay = !!s.payment?.method && [grammar.wantsOtherMethod, grammar.methodTrouble].some(says => says(text));
    const offer = await paymentOffer(terms && copy.paymentHeadlineAr(terms, plan), plan, otherWay);
    if (!offer) { await handoff(reason, undefined, true); return; }
    const menu = s.payment?.menu ? { menu: s.payment.menu } : {};
    if (claimed) {
      guided.paying();
      // Said twice, or nothing to show for it: a person looks for the transfer. When its message is already here, no picture is needed.
      const asked = s.payment?.screenshotAsked || grammar.noReceipt(text) || await transferSeen();
      const method = grammar.namedMethod(text) ?? s.payment?.method;
      s.payment = { awaitingReceipt: true, screenshotAsked: true, ...(plan ? { plan } : {}), ...menu, ...(method ? { method, ...(s.payment?.either && method === s.payment.method ? { either: true as const } : {}) } : {}) };
      // The staff note reads the plan: it must carry the sum of this message, not the choice before it.
      if (asked) { await handoff('payment'); if (!grammar.refundOrCancel(text)) checkMoney(); return; }
      go('paywall'); s.awaiting = null; reply(again ? copy.RECEIPT_AGAIN : copy.PAYMENT_SCREENSHOT); return;
    }
    // They named one («هدفع فودافون كاش»), or changed only the period after they had an account: that account, no list.
    const named = grammar.paysBy(text), moved = plan !== (s.payment?.plan ?? null) || !!await planPick(text);
    // Campaign 2026-12-24: «الرقم اللي أبعت عليه» under the InstaPay address got the list of ways back, twice. They chose already: the same account, explained.
    // «إنستاباي مش شغال» needs the other ways, and «لو دفعت هشتغل امتى» asks about something else.
    const stuck = named === null && !moved && !!s.payment?.method && !otherWay && !grammar.asksIfPaid(text);
    const id = named ?? (moved || stuck ? s.payment?.method : undefined), ways = id && await waysToPay();
    const number = ways && named === null && (id === 'vodafone_cash' || id === 'instapay') ? copy.sharedNumber(ways.methods) : null;
    const method = number ?? (ways ? ways.methods.find(one => one.id === id) : undefined);
    if (stuck && ways && method) {
      // Asked again after the explanation: they are ready to pay and cannot, so a person hears about it too.
      if (s.payment?.explained && message?.kind === 'text') { await handoff('payment'); if (s.owner === 'human') return; }
      const other = ways.methods.length < 2 ? null : !number && method.id !== 'vodafone_cash' && ways.methods.some(one => one.id === 'vodafone_cash') ? 'wallet' : 'any';
      showMethods({ text: copy.accountAgainAr(method, copy.paymentAmountAr(terms, plan), other), method: method.id, ...(number ? { either: true as const } : {}) }, plan);
      s.payment = { ...s.payment!, explained: true };
    } else showMethods(method ? { ...accountOf(method, terms, plan), ...(number ? { either: true as const } : {}) } : offer, plan);
    if (reason === 'subscribe') event('subscribe_requested');
  }
  async function interceptCvRequest(text: string): Promise<boolean> {
    if (s.master?.interview || s.stage !== 'cv_review' || text.trim().length >= 120) return false;
    if (grammar.cvEditRequest(text) || grammar.addIntentOnly(text)) return false;
    const intent = grammar.routingIntent(text);
    return intent && ['cv', 'no_cv', 'mixed', 'both'].includes(intent) ? route(intent) : false;
  }
  /** «السكرتارية دي بنات صح؟» asks about the jobs on their screen. */
  const asksAboutOwnField = (text: string): boolean => { const { field, place } = searchChoices(text);
    return /[?؟]/u.test(text) && !place && !!field && field.track === s.profile?.track && !/(?:^| )(?:عايز\S*|عاوز\S*|محتاج\S*|في|فيه|مفيش|شوف\S*|دور\S*|هات\S*)(?: |$)/u.test(normalizeLoose(text)); };
  /** «شغل مبيعات في طنطا» is a search even after the payment methods; anything vaguer there is about the payment. */
  function namesFieldAndPlace(text: string): boolean { const { field, place } = searchChoices(text); return !!field && !!place; }
  /** The step the reader knows this one by. Null: their words are no request (the CV's own questions, a file being collected). */
  function readSpot(): Spot | null {
    const own = guided.owns(), at = (step: Spot['step'], picks = 0): Spot => ({ step, picks, guided: own, fresh: s.stage === 'new' || own && !s.guided!.greeted, works: !!s.jobSearch?.field, paying: s.stage === 'paywall' && paying() });
    if (own) {
      const { step, jobs = [], ask } = s.guided!;
      return step === 'ask' ? at('search') : step === 'none' ? { ...at('search'), listed: 0 } : step === 'closed' ? at('search', 4) : step === 'confirm' ? at('search', 1) : step === 'why' ? { ...at('search', ask ? 0 : 3), listed: jobs.length } : step === 'jobs' ? at('jobs', jobs.length)
        : step === 'offer' ? at('offer', s.awaiting === 'reason' ? 3 : jobs.length) : step === 'plans' ? at('offer', 2) : step === 'method' && s.stage !== 'refused' ? at('consent') : null;
    }
    switch (s.stage) {
      case 'new': return at('search');
      case 'routing': return at('search', 2);
      case 'job_search': return s.jobSearch?.offeredFor ? at('consent') : at('search', s.jobSearch?.menu ? 9 : 0);
      case 'consent': return at('consent');
      case 'awaiting_cv': return at('data');
      case 'card': return at('card');
      case 'paywall': return at('offer', 2);
      default: return null;
    }
  }
  /** Words with an exact rule at this very step: agreeing, refusing, paying, and what the ads on their screen say. */
  function knownHere(text: string, { step, paying: out }: Spot): boolean {
    if (step === 'consent') return !!grammar.leadingYes(text) || consents(text) || grammar.refusesInWords(text) || grammar.leaves(text);
    if (step === 'card') return grammar.cardReply(text) !== null || !!cardFact(text);
    if (step === 'offer' && (grammar.insults(text) || grammar.accuses(text) || grammar.startsNow(text) || grammar.refusesToPay(text))) return true;
    if (out && (saysPaid(text) || grammar.promisesPayment(text) || grammar.pickedMethod(text) !== null || grammar.asksTheNumber(text) || grammar.asksWhereToPay(text))) return true;
    return guided.owns() && (step === 'jobs' || step === 'offer') && guided.adsAnswer(text);
  }
  /** #176: a model says what the message means. The rules get that in words they know, unless they hear the same in the customer's own; a question is answered
   * right here. True = the turn is over. */
  async function readIt(): Promise<boolean> {
    if (m.kind === 'text') { guided.begin(); guided.remember(m.text.trim()); }
    spot = readSpot();
    const text = m.text.trim();
    // Before the consent question nobody answered «بياناتي بتروح لمين؟»: it was «السؤال ده مش عندي إجابته» or the menu again.
    if (spot && m.kind === 'text' && (spot.step === 'search' || spot.step === 'jobs' || (spot.step === 'data' || spot.step === 'card') && text.split(/\s+/u).length <= 8) && grammar.dataQuestion(text)) { replyInWords(privacyDetails()); return true; }
    if (!spot || m.kind !== 'text' || !text || !services.readTurn || !mayRead() || readByRules(text) || knownHere(text, spot)) return false;
    const file = s.file ?? { talk: [], notes: [] }, used = file.read && now - file.read.sinceMs < 24 * 3_600_000 ? file.read : { sinceMs: now, count: 0 };
    if (used.count >= FUNNEL_LIMITS.maxReadingsPerDay) return false;
    const jobs = guided.owns() ? (s.guided!.jobs ?? []).map((job, i) => `${i + 1}. ${[job.titleAr, job.employerAr, job.placeAr].filter(Boolean).join(' — ')}`) : [];
    const reading = await service('readTurn', () => services.readTurn!({ message: scrubContacts(text), step: READ_STEPS[spot!.step], file: fileLines(s), jobs, talk: talkLines(s.file),
      question: spot!.fresh ? '(none: this is their first message)' : spot!.step === 'consent' && !guided.owns() ? copy.CONSENT_REASK : stagePrompt() }, { pool, dataClass }), null);
    if (!reading) return false;
    const { act, note } = reading, plan = planTurn(reading, spot, text), kept = { ...file, read: { sinceMs: used.sinceMs, count: used.count + 1 } };
    s.file = note ? fileNote(kept, note) : kept;
    read = { own: text, words: null, closed: null, avoid: null, act };
    const gender = !s.heardGender && !s.profile?.gender ? readGender(reading, text) : null;
    if (gender) { s.heardGender = gender; genderNow = gender; }
    event('message_read', { act, step: spot.step, did: plan.do, ...(reading.asks ? { asks: true } : {}) });
    if (plan.do === 'answer') {
      if (!guided.owns() && spot.step !== 'offer' && spot.step !== 'card' && describesWork(text)) keepDraft(text);
      return answerByAi(text);
    }
    if (plan.do === 'own') return false;
    if (plan.do === 'data') { replyInWords(privacyDetails()); return true; }
    if (plan.also) aside = await lineByAi(text);
    if (plan.agree && !aside) return false;
    if (plan.back) guided.backToJobs();
    read = { own: text, words: plan.text, closed: reading.job === 'other' ? reading.jobAr ?? null : null, avoid: readAvoid(reading), act };
    m = { ...m, text: plan.text };
    return false;
  }
  /** Shared deterministic intents run before stage-specific free-text intake. */
  async function answerConversation(text: string): Promise<boolean> {
    if (grammar.looksLikeJobPost(text)) return false;
    if (grammar.humanHandoffRequest(text)) { await handoff('human_request'); return true; }
    if (s.stage === 'cv_review' && s.master?.contactRequest) return false;
    if (pendingDuties && (message?.kind === 'text' || message?.kind === 'voice')) {
      const selected = grammar.dutyChoice(text, pendingDuties.choices);
      if (selected) { await masterAnswer(pendingDuties.text, selected); return true; }
    }
    if (s.stage === 'cv_review' && s.master?.status === 'editing'
      && (grammar.leaveMasterEditing(text) || grammar.stripExperienceReorder(text).reordered || parseContactDetails(text).email || parseContactDetails(text).phone)) {
      await masterAnswer(text); return true;
    }
    const shortCommand = text.trim().length < 120;
    const say = (line: string) => { s.unknownCount = 0; reply(line); return true; };
    const consentAsked = s.stage === 'consent' || s.stage === 'job_search' && !!s.jobSearch?.offeredFor;
    if (s.stage !== 'new' && grammar.refusesSharing(text)) {
      s.noSharingAtMs = now; event('sharing_refused');
      const besides = grammar.agreesButNotToSharing(text);
      if (consentAsked && !guided.owns() && besides === 'no') { saysNo = true; return false; }
      if (!consentAsked || guided.owns()) return say(s.stage === 'active' ? copy.NO_SHARING : copy.NO_SHARING + '\n\n' + stagePrompt());
      // «موافق بس ماتبعتوش رقمي لشركات»: the yes to everything else counts now. «لحد» may mean the outside servers too: asked again.
      if (besides !== 'yes' || !/شرك|طرف|جه[اة]|موقع/u.test(text) || !processingReplyIsCurrent()) return say(copy.NO_SHARING + '\n\n' + consentAsk());
      s.unknownCount = 0; reply(copy.NO_SHARING); await grantProcessing(text); return true;
    }
    // A no in their own words: the consent question itself records it.
    if (consentAsked && grammar.refusesAnalysis(text)) return false;
    if (s.stage === 'paywall' && !entitled() && grammar.asksHiringGuarantee(text)) {
      const said = copy.hiringAnswerAr(await offerTerms());
      remember(text, said, true); return say(said + '\n' + await nextStep());
    }
    if (s.stage === 'paywall' && fileAsked() && grammar.namesFile(text)) { remember(text, copy.OFFER_FILE_LATER, true); return say(copy.OFFER_FILE_LATER + '\n' + await nextStep()); }
    if (!entitled() && shortCommand && grammar.serviceQuestion(text)) {
      return say(s.stage === 'job_search' ? copy.SERVICE_BRIEF + '\n\n' + stagePrompt() : copy.SERVICE_BRIEF);
    }
    // «موافق وعندي خبرة ٥ سنين», «موافق بس معنديش CV»: the yes comes first, whatever else the sentence has.
    if ((consentAsked || s.stage === 'refused') && (consents(text) || grammar.leadingYes(text))) return false;
    if (!entitled() && grammar.lacksCv(text) && !experienceDetail(text)) {
      if (s.stage === 'awaiting_cv') return say(copy.NO_CV_WRITE);
      if (consentAsked) return say(copy.NO_CV_NEEDED + '\n\n' + consentAsk());
    }
    if (!entitled() && grammar.foundWork(text)) return say(copy.FOUND_WORK);
    if (!entitled() && grammar.comesLater(text) && !searchChoices(text).field && !searchChoices(text).place) return say(copy.LATER);
    // «لا خلاص» or «مش موافق على استخدام بياناتي» once they had agreed: they leave, and nothing more is asked of them.
    if (!entitled() && ['awaiting_cv', 'collecting', 'card', 'editing'].includes(s.stage) && (grammar.refusesTheTool(text) || grammar.searchObjection(text) || ['awaiting_cv', 'card'].includes(s.stage) && grammar.leaves(text))) return say(copy.LEFT);
    // «لا خلاص» after «ابعت باقي الصفحات» means that was all of it, and under «إيه اللي نعدّله؟» that nothing is to change.
    if (s.stage === 'editing' && !entitled() && s.profile && grammar.leaves(text)) { go('card'); showCard(); return true; }
    if (s.stage === 'paywall' && !entitled() && shortCommand && (grammar.insults(text) || grammar.accuses(text))) {
      // They say the money is sent: a person answers that, never a goodbye.
      if (s.payment?.screenshotAsked || grammar.refundOrCancel(text) || grammar.paidUs(text) || grammar.wantsMoneyBack(text)) { await handoff('payment'); return true; }
      // #172: one honest answer, one goodbye, then quiet. No jobs, no «1 أو 2», and nobody asks them for their reason: they gave it.
      const before = s.accused ?? 0;
      s.declined = true; s.reasonAsked = true; s.awaiting = null; s.unknownCount = 0;
      if (before > 1) { cardOnItsWay = true; return true; }
      if (before || grammar.insults(text)) { s.accused = 2; closeOffer(text, copy.OFFER_GOODBYE); return true; }
      s.accused = 1; if (s.payment) s.payment.awaitingReceipt = false;
      if (await answerByAi(text)) return true;
      remember(text, copy.TRUST_ANSWER, false, true); return say(copy.TRUST_ANSWER);
    }
    const alone = s.stage === 'paywall' && !entitled() && grammar.searchesAlone(text);
    if (s.stage === 'paywall' && !entitled()) {
      if (alone || grammar.refusesToPay(text)) s.declined = true;
      else if (s.awaiting !== 'reason' && ['price', 'how', 'subscribe', 'payment'].includes(grammar.paywallIntent(text) ?? '') && !grammar.budgetObjection(text) && !grammar.declinesPaidPlan(text)) interested();
    }
    if (s.stage === 'paywall' && !entitled() && !alone && !s.payment?.awaitingReceipt && shortCommand && !/[?؟]/u.test(text) && (!experienceDetail(text) || /(?:^| )و?(?:عايز|عاوز|محتاج|بدور|ادور)\S?(?: |$)/u.test(normalizeLoose(text))) && (outsideCurrentFields(text) || !!read?.closed) && !searchChoices(text).field) {
      s.awaiting = null; remember(text, copy.OUTSIDE_AT_OFFER); return say(copy.OUTSIDE_AT_OFFER);
    }
    if (s.stage === 'paywall' && !entitled() && !alone && (!s.payment?.awaitingReceipt || namesFieldAndPlace(text)) && shortCommand && s.profile?.track
      && (grammar.routingIntent(text) === 'job' || saysSearch(text) && !asksAboutOwnField(text) || grammar.homeJob(text) || ruledOut(text, s.profile.roleIds)) && !grammar.trustQuestion(text) && !grammar.asksIfHome(text)
      // «السعر والوظايف مش مناسبة، عايزة كول سنتر من البيت»: the wish can be served now.
      && (!grammar.paywallIntent(text) || (s.awaiting === 'reason' || normalizeLoose(text).includes('مش مناسب')) && grammar.paywallIntent(text) === 'price' && grammar.homeJob(text))) {
      const { place, field: named, abroad, languages, arabicOnly } = searchChoices(text);
      // Asking for a job is interest; «مقيم حاليا في القاهرة» after a goodbye is not.
      if (grammar.routingIntent(text) === 'job') interested();
      if (abroad) { s.awaiting = null; return say(copy.LOCAL_ONLY); }
      const own = s.profile.governorate || s.profile.metro ? { governorate: s.profile.governorate, metro: s.profile.metro } : null;
      const remoteOnly = grammar.homeJob(text), out = hearWishes(text), left = keepWanted();
      // «في الجيزة» after «شغل مبيعات في طنطا» is about sales: what they named here lasts until they name something else.
      const before = s.offerSearch?.field, field = named ?? (before && !s.avoid?.tracks?.includes(before.track) && !(before.roleId && s.avoid?.roleIds?.includes(before.roleId)) ? before : undefined);
      const where = place ?? s.offerSearch?.place ?? s.jobSearch?.place ?? (remoteOnly ? { governorate: null, metro: null } : field || out ? own : null);
      // «الوظايف دي بعيدة عن بني سويف» names the city they already gave: a complaint, not a new search.
      const here = !!place && place.governorate === s.profile.governorate;
      // «مصانع» from somebody whose city we never learned went to the model, and it said the field is not open (2026-12-24).
      if (!where && named) {
        s.offerSearch = { ...s.offerSearch, field: named }; s.awaiting = null;
        remember(text, copy.ASK_JOB_PLACE, true); return say(copy.ASK_JOB_PLACE);
      }
      const sameSearch = !s.offerSearch?.unseen && !out && !remoteOnly && ((here || !place) && grammar.jobsComplaint(text) || here && !named && grammar.routingIntent(text) !== 'job');
      if (where && !sameSearch) {
        const last = s.offerSearch?.unseen ? [] : s.offerSearch?.shown ?? s.preview?.vacancyIds ?? [];
        s.awaiting = null; s.offerSearch = { ...(field ? { field } : {}), ...(place ?? s.offerSearch?.place ? { place: place ?? s.offerSearch?.place } : {}) };
        // The lists after payment follow the profile: a field named now replaces one they no longer want at all.
        if (field && !left && chosenRoles(field).length) s.profile = { ...s.profile, track: field.track, roleIds: chosenRoles(field) };
        const any = !field && !left, target = field ?? (any ? ANY_FIELD : { track: s.profile.track!, roleId: s.profile.roleIds[0] ?? null });
        const search = (wanted: JobSearch['field']) => service('suggestJobs', () => services.suggestJobs?.({ field: wanted, place: where, remoteOnly, ...(languages ? { languages } : {}), ...(arabicOnly ? { arabicOnly } : {}),
          ...(any ? { any } : {}), ...(s.heardGender ? { gender: s.heardGender } : {}), ...(s.avoid ? { avoid: s.avoid } : {}) }, toMatchProfile(s, 'search')) ?? null, null);
        // #170: «كافيهات أو تنضيف» got the same three restaurants again and again, and the cleaning jobs were never looked for.
        // Another city with nothing near it: «مفيش فرص قريبة منك» is the news, even above the same jobs.
        const same = (list: JobSuggestion[]) => list.length > 0 && !(place && list[0].elsewhere) && list.every(item => !!item.vacancyId && last.includes(item.vacancyId));
        let items = await search(target);
        if (items && named && (!items.length || same(items))) {
          const second = text.split(/\s(?:أو|او)\s/u).map(part => searchChoices(part).field)
            .find(f => f && (f.track !== named.track || f.roleId !== named.roleId) && !s.avoid?.tracks?.includes(f.track) && !(f.roleId && s.avoid?.roleIds?.includes(f.roleId)));
          const others = second ? await search(second) : null;
          if (second && others?.length && !same(others)) { items = others; s.offerSearch.field = second; }
        }
        const shown = items?.flatMap(item => item.vacancyId ?? []) ?? [];
        if (shown.length) s.offerSearch.shown = shown;
        if (items && !out && same(items)) {
          remember(text, copy.SAME_AT_OFFER, true);
          return say(copy.SAME_AT_OFFER + '\n\n' + (s.preview?.unsuited ? copy.SEARCH_ELSEWHERE : await offerTerms() ? await nextStep() : copy.PAYWALL_MENU));
        }
        const listed = (out ? copy.avoidedAr(out) + '\n\n' : '') + copy.jobSuggestionsAr(items, { remoteOnly, afterPreview: true, ...(any ? { any } : {}) });
        const found = !(items && !items.length);
        remember(text, listed, found);
        if (s.preview?.unsuited && items?.length) {
          // The first jobs that suit them: now the offer has something behind it.
          if (items[0].elsewhere) return say(listed);
          delete s.preview.unsuited; reply(listed); await sendPitch(); return true;
        }
        return say(listed + '\n\n' + (any ? copy.WHICH_FIELD : !found ? copy.SEARCH_ELSEWHERE : await offerTerms() ? await nextStep() : copy.PAYWALL_MENU));
      }
    }
    if (s.stage === 'awaiting_cv' && !guided.owns() && grammar.cvServiceQuestion(text)) return say(copy.CV_QUESTION);
    if (shortCommand && s.stage === 'awaiting_cv' && grammar.firstJob(text)) { keepDraft(text); return say(s.jobSearch || s.cvDraft?.includes('المدينة: ') ? copy.FIRST_JOB_SHORT : copy.FIRST_JOB); }
    const contextual = (line = '', gap = s.stage === 'job_search' ? '\n\n' : '\n', listed = false) => {
      if (s.stage === 'new') { go('routing'); event('started'); event('routing_asked'); }
      if (s.stage === 'active') s.activeHelpAtMs = now;
      // They said no and were asked once more: the answer goes out without the question.
      if (line && askedEnough()) return say(line);
      // «؟» after a no: the stage says its hint once, and then nothing.
      if (!line && (s.stage === 'refused' || s.stage === 'job_search' && !!s.jobSearch?.declined)) return false;
      // The full consent notice is already right above: only its two choices again.
      const prompt = s.stage === 'job_search' && s.jobSearch?.offeredFor && processingReplyIsCurrent() ? copy.CONSENT_REASK : line && !listed ? stagePrompt() : askAgain();
      return say([line, prompt].filter(Boolean).join(gap));
    };
    /** Unreadable under the card counts: the second time a person answers, never the same question for ever. */
    const unread = async () => { if (s.stage !== 'card' && s.stage !== 'editing') return contextual(); await unknown(stagePrompt()); return true; };
    if (!entitled() && (consentAsked || ['new', 'routing', 'job_search', 'awaiting_cv'].includes(s.stage)) && !experienceDetail(text) && grammar.offersCv(text) && !(['new', 'routing', 'job_search'].includes(s.stage) && searchChoices(text).field)) return ['new', 'routing'].includes(s.stage) ? contextual(copy.SEND_CV_HERE) : say(copy.SEND_CV_HERE);
    // A bare «CV» asks for a CV we write only right after we offered one; before that most of them meant the CV they were about to send.
    if (!entitled() && grammar.saysOnlyCv(text) && message?.kind !== 'pdf' && message?.kind !== 'image' && (consentAsked || s.stage === 'job_search' || s.stage === 'awaiting_cv')) {
      return state.cvInvited ? route('cv') : s.stage === 'awaiting_cv' ? say(copy.CV_WHICH) : contextual(copy.CV_WHICH, '\n\n');
    }
    if (grammar.trustQuestion(text) || !entitled() && grammar.paidElsewhere(text)) return s.stage === 'paywall' && await answerByAi(text) || contextual(copy.TRUST_ANSWER);
    const early = !entitled() && !s.consent && (consentAsked || s.stage === 'job_search' || s.stage === 'refused') ? grammar.earlyQuestion(text) : null;
    // «عندي ٤٥ سنة», «شغل ٨ ساعات»: kept for the review too; a field or a city in the same message is the search itself.
    const saysMore = (early === 'age' || early === 'hours' || early === 'others' || early === 'degree' && s.stage === 'job_search' && !consentAsked && !!searchChoices(text).field) && (early === 'degree' || saysSearch(text) || outsideCurrentFields(text) || grammar.homeJob(text));
    if (early && !saysMore && (early !== 'others' || consentAsked)) {
      if ((early === 'age' || early === 'hours') && !/[?؟]/u.test(text)) keepDraft(text);
      // They did answer the open question, with neither field nor city: the numbered list, not the same question again.
      return contextual(copy.EARLY_ANSWERS[early], '\n\n', true);
    }
    if (!s.master?.interview && (s.stage === 'active' || s.stage === 'cv_review') && grammar.stripExperienceReorder(text).reordered) {
      const rest = grammar.stripExperienceReorder(text).rest;
      if (!rest) return contextual(copy.MASTER_EXPERIENCE_ORDER);
      reply(copy.MASTER_EXPERIENCE_ORDER);
      if (await answerConversation(rest)) return true;
      if (s.master) {
        if (s.master.status !== 'editing') resetEditCounters(s.master);
        go('cv_review'); s.master.status = 'editing';
        await masterAnswer(rest); return true;
      }
      return contextual(copy.PAID_NEED_CV);
    }
    if (!entitled() && grammar.nobodyAnswered(text) && !saysSearch(text)) return contextual(copy.NOBODY_ANSWERED);
    if (shortCommand && s.stage === 'job_search' && consentAsked && (grammar.moreDetails(text) || grammar.consentClarification(text))) {
      return say(copy.LIST_DETAILS + '\n\n' + consentAsk());
    }
    if (grammar.asksIfBot(text)) return contextual(copy.BOT_ANSWER);
    if (shortCommand && (grammar.privacyRequest(text, consentAsked) || !entitled() && (consentAsked || s.stage === 'paywall') && grammar.dataQuestion(text))) {
      if (consentAsked) return say(copy.CONSENT_DETAILS);
      // Typed right after «موافق»: the details must not be the last thing they read, or they lose the step they were on.
      if (s.stage === 'paywall') await offerTerms();
      return contextual(privacyDetails(), '\n\n');
    }
    // The guided chat has its own words for it: under «1 موافق 2 مش موافق» its next «2» would be a way to give the data.
    if (shortCommand && consentAsked && !guided.owns() && grammar.agreesToWhat(text)) return say(copy.CONSENT_DETAILS);
    if (shortCommand && (consentAsked || s.stage === 'refused') && grammar.analysisQuestion(text)) {
      return say(consentAsked ? copy.CONSENT_DETAILS : privacyDetails() + '\n\n' + copy.REFUSED_HINT);
    }
    if (shortCommand && s.stage === 'consent' && grammar.consentClarification(text)) {
      // Canned help/how questions never escalate (audit I5); other «explain» wording counts toward a human.
      if (grammar.nextStepsRequest(text) || grammar.paywallIntent(text) === 'how') return say(copy.CONSENT_DETAILS);
      await unknown(copy.CONSENT_DETAILS); return true;
    }
    if (!entitled() && shortCommand && (grammar.freeServiceQuestion(text) || grammar.declinesPaidPlan(text))) {
      if (s.stage === 'paywall' && await answerByAi(text)) return true;
      return contextual(copy.freeExplainedAr(await offerTerms()));
    }
    if (grammar.inventCvDetails(text)) return say(copy.MASTER_REAL_DETAILS);
    if (!guided.owns() && grammar.isVagueCorrection(text)) return say(copy.MASTER_VAGUE_ASK);
    // Numbered and affirmative answers stay bound to the question the customer actually saw.
    if (['consent', 'refused', 'job_search', 'awaiting_cv'].includes(s.stage) && grammar.yesNo(text)) return false;
    if ((s.stage === 'card' || s.stage === 'editing') && grammar.cardReply(text)) return false;
    if (s.stage === 'cv_review' && s.master?.status !== 'editing' && grammar.masterReply(text)) return false;
    if (s.stage === 'collecting' && grammar.collectDone(text)) return false;
    if (s.stage === 'onboarding' && s.onboarding?.step === 'apply_consent' && grammar.yesNo(text)) return false;
    if (s.stage === 'paywall' && s.awaiting === 'pitch' && (grammar.yesNo(text) === 'yes' || grammar.isAcknowledgement(text))) return false;
    // «خبرة ٥ سنين محاسب تكلفة», «مساعدة مدير»: the words of a question inside a sentence about their work.
    const work = !entitled() && tellsWork(text);
    if (grammar.gmailConnectRequest(text) || !work && grammar.gmailHelpRequest(text)) {
      if (entitled() && s.applyConsent?.decision === 'granted') {
        if (grammar.gmailConnectRequest(text) && services.gmailCommand) await connectGmail();
        else say(await gmailConnected() ? copy.GMAIL_ALREADY_CONNECTED : copy.GMAIL_CONNECT_HINT);
        return true;
      }
      // The guided chat asked nothing about applying from their own email before the first list: it is asked when they want it.
      if (entitled() && s.stage === 'active' && s.guided?.ready && !s.applyConsent && s.onboarding) {
        s.onboarding.step = 'apply_consent'; go('onboarding'); return say(onboardingQuestion('apply_consent'));
      }
      return contextual(copy.GMAIL_BEFORE_APPLY);
    }
    const intent = text.trim().length < 160 && !work ? grammar.paywallIntent(text) : null;
    if ((s.stage === 'onboarding' || s.stage === 'cv_review' && s.master?.interview) && grammar.onboardingStatusQuestion(text)) return contextual(copy.ONBOARDING_STATUS);
    if (intent === 'price') {
      // «السعر» answers «إيه اللي موقّفك؟»: they know the price, it is the reason. «السعر عالي ليه» is no price question either.
      if (s.stage === 'paywall' && (s.awaiting === 'reason' || !grammar.plainRequest(text, 'price')) && await answerByAi(text)) return true;
      s.awaiting = null;
      const terms = entitled() ? null : await offerTerms();
      if (terms) {
        if (guided.owns()) return contextual(guided.priceAr(terms));
        if (s.stage !== 'paywall') return contextual(copy.offerPriceAr(terms, false));
        s.awaiting = 'pitch'; return say(copy.offerPriceAr(terms, true));
      }
      const track = s.profile?.track ?? s.jobSearch?.offeredFor ?? s.jobSearch?.field?.track ?? null;
      const price = await service('priceTextAr', () => services.priceTextAr(track, s.paid !== null), null);
      if (price) return s.stage === 'paywall' ? say(price + '\n' + copy.SUBSCRIBE_PROMPT) : contextual(price);
      if (s.stage === 'new' || s.stage === 'routing') return false;
      await handoff('price'); return true;
    }
    if (grammar.jobsWhenQuestion(text)) {
      // Typed active questions must reach replyToDaily / digestSelection first, including nextSteps phrasings.
      // Voice turns do not accept list selections; this strict question can be answered after transcription.
      if (s.stage === 'active') return message?.kind === 'voice' ? say(await jobsSchedule()) : false;
      // Before onboarding free text or masterAnswer: this is never an employer, CV fact or correction,
      // even while the master is editing/failed. Keep that state and repeat the approval prompt.
      if (s.stage === 'onboarding' || s.stage === 'cv_review') {
        return say(await jobsSchedule() + '\n' + (s.stage === 'cv_review' && !s.master?.interview ? copy.MASTER_REVIEW : stagePrompt()));
      }
      return contextual(copy.JOBS_HELP + '\n' + (entitled() ? copy.PAID_NEXT_STEPS : copy.SERVICE_EXPLAINED));
    }
    // «مشتريات ومخازن يعني إيه؟» under the list of fields: the jobs of that field answer it better than how Sanad works.
    const asksField = s.stage === 'job_search' && !s.jobSearch?.offeredFor && intent === 'how' && !!searchChoices(text).field;
    if ((!work && grammar.nextStepsRequest(text) || intent === 'how') && !asksField && !(s.stage === 'job_search' && (onSiteWork(text) || grammar.homeJob(text)))) {
      const jobs = grammar.jobsQuestion(text) ? copy.JOBS_HELP + '\n' : '';
      if (s.stage === 'active') return say(jobs + copy.NEXT_STEPS + (!await gmailConnected() ? '\n' + copy.GMAIL_CONNECT_HINT : ''));
      if (entitled()) return contextual(jobs + copy.PAID_NEXT_STEPS);
      // The menu word itself keeps the full fixed explanation; a question in their own words gets its own answer.
      if (s.stage === 'paywall' && !['ازاي', 'ازي'].includes(normalizeLoose(text)) && await answerByAi(text)) return true;
      // They have the steps already: «إزاي» again asks how to pay.
      if (s.stage === 'paywall' && toldHow() && !jobs) { await startNow(text); return true; }
      if (s.stage === 'paywall') { s.awaiting = 'pitch'; s.toldHowAtMs = now; return say(jobs + copy.howItWorksAr(await offerTerms())); }
      return contextual(jobs + copy.SERVICE_EXPLAINED);
    }
    if (s.master?.interview) return false;
    // In the search «شغل غير التسويق» names the job wanted («غير» is also the verb of a CV edit).
    const wantsJob = !entitled() && grammar.routingIntent(text) === 'job';
    const searching = s.stage === 'job_search' && (saysSearch(text) || grammar.homeJob(text)) || wantsJob && (['new', 'routing', 'paywall', 'refused'].includes(s.stage) || !!s.jobSearch?.declined);
    const add = searching ? null : grammar.addIntentOnly(text) ?? grammar.bareSectionIntentOnly(text), editOnly = searching ? null : grammar.correctionIntentOnly(text);
    if (add || editOnly) {
      if (s.stage === 'active' || s.stage === 'cv_review') {
        event('master_edit_requested');
        if (!s.master) { go('awaiting_cv'); return say(copy.PAID_NEED_CV); }
        if (s.master.editRounds >= FUNNEL_LIMITS.maxEditRounds) { await handoff('edit_rounds'); return true; }
        go('cv_review');
        if (s.master.status !== 'editing') resetEditCounters(s.master);
        s.master.status = 'editing';
        if (add) s.master.pendingAdd = add; else delete s.master.pendingAdd;
        return say(add ? copy.masterAddGuideAr(add) : copy.MASTER_EDIT_ASK);
      }
      if ((s.stage === 'card' || s.stage === 'editing') && s.profile && !wantsJob) {
        go('editing'); return say(add ? copy.masterAddGuideAr(add) : copy.EDIT_ASK);
      }
      // «شغل تاني» at the offer asks for other jobs, not for a part of a CV.
      if (s.stage === 'paywall' && await answerByAi(text)) return true;
      return contextual();
    }
    // «مفيش حاجة عدلة» at the offer is a complaint, not «عدّل»; the model reads it.
    if (!searching && grammar.cvEditRequest(text) && !['card', 'editing', 'cv_review', 'active'].includes(s.stage)) return s.stage === 'paywall' && await answerByAi(text) || contextual();
    if (grammar.isCourtesy(text)) {
      if (s.stage === 'active') return say(copy.ACTIVE_COURTESY);
      if (s.stage === 'paywall') {
        const last = s.salesTalk?.at(-1);
        // «معيش فلوس» then «شكرا»: no receipt is asked for, and the reason is known already.
        if (last?.a === copy.NO_MONEY && !grammar.isAcknowledgement(text)) {
          if (s.payment && !s.payment.screenshotAsked) s.payment.awaitingReceipt = false;
          return say(copy.PAYWALL_COURTESY);
        }
        if (declined() && s.awaiting !== 'reason' && grammar.isAcknowledgement(text)) return rest(text);
        if (s.payment?.awaitingReceipt && s.awaiting !== 'reason' && !last?.quiet && !declined()) { s.awaiting = null; return say(payNext()); }
        // «تمام» under an answer means they understood it; only thanks or a no asks what holds them back.
        // «معيش فلوس» then «تمام»: they closed it; asking for money again right there is what pushes people away.
        if (grammar.isAcknowledgement(text) && last && !last.invited && s.awaiting !== 'reason') { last.invited = true; return say(last.quiet ? copy.PAYWALL_NOTED : '👌 ' + await nextStep()); }
        closeOffer(text, copy.PAYWALL_COURTESY); return true;
      }
      return contextual(copy.CHAT_COURTESY);
    }
    if (grammar.isGreeting(text)) return contextual(['new', 'routing'].includes(s.stage) ? '' : copy.CHAT_ACK);
    if (grammar.complaintRequest(text)) return contextual(copy.COMPLAINT_ACK);
    if (grammar.isVague(text) && !(s.stage === 'job_search' && /\p{L}/u.test(text))) {
      if (s.stage === 'paywall' && /\p{L}/u.test(text) && await answerByAi(text)) return true;
      if (s.stage === 'paywall' && declined()) return rest(text);
      return unread();
    }
    // Only short isolated words are menu ambiguity; long bodies must reach the correction length bound.
    if ((s.stage === 'editing' || s.stage === 'card' || s.stage === 'cv_review' && s.master?.status === 'editing')
      && ((shortCommand && !normalizeLoose(text).includes(' ') && !cardFact(text) && !(s.stage === 'cv_review' && s.master?.pendingAdd))
        || grammar.digestSelection(text) || grammar.menuChoice(text))) return unread();
    // An explicit creation request is not a correction to the current CV.
    const routing = grammar.routingIntent(text);
    if (shortCommand && !grammar.cvEditRequest(text) && ['card', 'editing'].includes(s.stage)
      && routing && ['cv', 'linkedin', 'no_cv', 'both', 'mixed'].includes(routing)) {
      if (entitled() && routing !== 'linkedin') { go('awaiting_cv'); return say(copy.PAID_NEED_CV); }
      await route(routing); return true;
    }
    return false;
  }
  if (m.kind === 'text' && (input.searchWithdrawal && grammar.searchObjection(m.text)
    || grammar.withdrawSearch(m.text, s.jobSearch?.noticeAtMs, m.atMs))) {
    if (m.spoken) askErasure(); else handleControl('', 'erasure');
    return finish();
  }
  const pending = s.pendingControl;
  delete s.controlLapsed;
  if (pending) {
    // A delayed inbound cannot answer or dismiss a later control question. Explicit withdrawal still wins.
    if (s.stage === 'confirming_control' && now <= pending.atMs) {
      if (grammar.isStopRequest(m.text) || grammar.isErasureRequest(m.text)) handleControl(m.text);
      else reply(stagePrompt());
      return finish();
    }
    // A voice note under «ابعت 1 للمسح»: the question stays open, or their typed «1» would answer the one underneath.
    if (s.stage === 'confirming_control' && s.hears && m.kind === 'voice' && s.owner === 'sanad' && now - pending.atMs <= FUNNEL_LIMITS.controlConfirmTtlMs) { reply(copy.WRITE_PLEASE + '\n\n' + stagePrompt()); return finish(); }
    if (s.stage === 'confirming_control' && pending.kind === 'stop' && m.quotedRef
      && !await service('controlQuestionDelivered', () => services.controlQuestionDelivered?.(pending, now, m.quotedRef) ?? false, false)) {
      if (grammar.isStopRequest(m.text) || grammar.isErasureRequest(m.text)) handleControl(m.text);
      else reply(stagePrompt());
      return finish();
    }
    s.pendingControl = null;
    // Restore only our temporary pause; never lift a later STOP/erasure or ownership change.
    const awaitingControl = s.stage === 'confirming_control';
    if (awaitingControl) s.stage = pending.resumeStage;
    if (awaitingControl && pending.kind === 'erasure' && s.owner === 'sanad') {
      erasurePending = pending; s.erasureAskedAtMs ??= pending.atMs;
      if (m.kind === 'text' && await answersErasure(m.text)) return finish();
    }
    const stopAsked = awaitingControl && pending.kind === 'stop';
    // Audit #2: a yes/no word answers the control question, never the step underneath («موافق» was taken as apply consent).
    const answer = m.kind === 'text' ? (grammar.controlConfirmationReply(m.text) || grammar.confirmsControl(m.text, pending.kind) ? 'yes' : grammar.yesNo(m.text)) : null;
    // (A stage that contradicts entitlement — paid on the paywall, unpaid in active — keeps the normal path that fixes it.)
    const consistent = s.stage === 'active' ? entitled() : s.stage === 'paywall' ? !entitled() : true;
    if (stopAsked && s.owner === 'sanad' && answer === 'no' && consistent && !grammar.isStopRequest(m.text) && !grammar.isErasureRequest(m.text)) {
      reply(stagePrompt()); return finish();
    }
    if (stopAsked && s.owner === 'sanad' && answer === 'yes') {
      if (m.id !== pending.inboundId && now > pending.atMs
        && await service('controlQuestionDelivered', () => services.controlQuestionDelivered?.(pending, now, m.quotedRef) ?? false, false)) {
        handleControl('', pending.kind);
      } else reply(copy.CONTROL_REPLY_CLARIFY);
      // An unbound yes must not become a purchase or numbered-list selection after resuming.
      return finish();
    }
    // «1» and more under it, joined into one turn: a yes to the control question, never to the consent or the offer underneath.
    if (stopAsked && s.owner === 'sanad' && m.kind === 'text' && (grammar.leadingYes(m.text) || grammar.consentInWords(m.text)) && !grammar.isStopRequest(m.text) && !grammar.isErasureRequest(m.text)) {
      reply(copy.CONTROL_REPLY_CLARIFY); return finish();
    }
  }
  if (controlLapsed && s.owner === 'sanad' && m.kind === 'text' && !grammar.isStopRequest(m.text) && !grammar.isErasureRequest(m.text)
    && (grammar.controlConfirmationReply(m.text) || grammar.yesNo(m.text) === 'yes' || grammar.leadingYes(m.text) || grammar.consentInWords(m.text) || (['erasure', 'stop'] as const).some(kind => grammar.confirmsControl(m.text, kind)))) {
    if (s.stage === 'paywall') await offerTerms();
    reply(copy.CONTROL_EXPIRED + '\n\n' + stagePrompt()); return finish();
  }
  if (!(s.master?.interview && grammar.interviewEnd(m.text)) && handleControl(m.text)) return finish();
  if (s.stage === 'stopped' && s.owner === 'sanad' && m.text.trim() && await distressed(m.text)) return finish();
  if (s.stage === 'stopped' && await afterStop()) return finish();
  const wasPaywall = s.stage === 'paywall';
  // Repair stale entitlement stages without consuming the customer's text or losing control barriers.
  if (s.owner === 'sanad' && !['stopped', 'erased'].includes(s.stage)) {
    if (!entitled() && ['active', 'cv_review', 'onboarding'].includes(s.stage)) go('paywall');
    else if (entitled() && s.stage === 'paywall') {
      if (!s.consent) { toConsent(); return finish(); }
      if (onboarded() && s.master?.status === 'approved') {
        await enterActive(true);
        // The approval read failed and a retry reply is queued; never answer a paid customer with the paywall menu.
        if (s.stage === 'paywall') return finish();
      } else go(s.guided?.ready && s.master ? 'cv_review' : s.onboarding && !onboarded() ? 'onboarding' : s.profile ? 'card' : 'awaiting_cv');
    }
  }
  // Audit #7 (Dec 21): the gateway also recognises «افصل الإيميل» as an image/file CAPTION and marks the conversation
  // gmailDisconnectPending; handle it for every message kind (after the entitlement repair, before media handling)
  // so the flag clears.
  if (m.text && grammar.gmailDisconnectRequest(m.text)) {
    await disconnectGmail();
    return finish();
  }
  if (wasPaywall && entitled() && s.owner === 'sanad' && ['pdf', 'image', 'voice', 'file'].includes(m.kind)) {
    await handoff('paywall_media'); return finish();
  }
  // «افصل الإيميل» is a withdrawal: the revoke runs from any stage; Sanad replies only where it speaks.
  async function disconnectGmail() {
    if (!services.gmailCommand) { reply(copy.GMAIL_UNAVAILABLE); return; }
    const text = await service('gmailCommand', () => services.gmailCommand!('disconnect'), copy.GMAIL_UNAVAILABLE);
    s.gmailConnectLinkAtMs = null;
    if (s.stage !== 'stopped' && s.owner !== 'human') { s.unknownCount = 0; reply(text || copy.GMAIL_UNAVAILABLE); }
  }
  /** #178: «مش عايز ذكاء اصطناعي» is answered in the owner's words, and only where they are true. */
  function aiOff(text: string): boolean {
    if (entitled() || !refusesReading(text) || /[?؟]/u.test(text) || grammar.humanHandoffRequest(text) || grammar.paidUs(text)) return false;
    if (s.stage === 'new') { aside = copy.AI_OFF; return false; }
    // What they write from here is for their CV, and a model reads that: nothing goes on unless they want it.
    if (['awaiting_cv', 'collecting', 'card', 'editing'].includes(s.stage)) { reply(copy.LEFT); return true; }
    // Under the question of the consent the same words are a no to the analysis, which has its own answer.
    if (!s.noReading && (s.stage === 'consent' || s.stage === 'job_search' && !!s.jobSearch?.offeredFor)) return false;
    s.unknownCount = 0; reply(s.noReading ? copy.AI_OFF : `${copy.AI_OFF}\n\n${s.stage === 'routing' ? copy.ROUTING_REASK : stagePrompt()}`);
    return true;
  }
  if (s.stage === 'stopped') return finish();
  if (s.owner === 'human') {
    // Kept (one slot, newest wins) so «رجّع لسند» can answer it; the file stays stored under staff ownership.
    s.heldInbound = { ...m, text: m.text.slice(0, FUNNEL_LIMITS.maxHeldTextChars) };
    // They said the money is sent, and the receipt comes now: it is checked like the first one, in silence (#156).
    // «عايز فلوسي» while they wait: nothing is activated any more, a person answers.
    if (s.handoff?.claim && grammar.refundOrCancel(m.text)) delete s.handoff.claim;
    if (s.handoff?.claim && !entitled()) {
      const receipt = await readReceipt(m);
      if (receipt?.verdict === 'receipt') {
        s.handoff = { ...s.handoff, atMs: now, inboundId };
        result.handoff = { reason: 'payment', inboundId, atMs: now, noteAr: handoffNoteAr(s, 'payment'), priority: 'high', claim: true, receipt };
      }
    }
    return finish();
  }
  s.heldInbound = null;
  if (s.stage === 'erased') {
    s = result.state = { ...initialFunnelState({ nowMs: now, synthetic: s.synthetic, style: s.style, reads: s.reads }),
      lastGenuineInboundMs: s.lastGenuineInboundMs, preview: s.preview, erasureRequestedAtMs: s.erasureRequestedAtMs };
    if (grammar.isCourtesy(m.text)) return finish();
  }
  if (s.stage === 'new' && input.adLead) { await handoff('ad_lead'); event('ad_lead'); return finish(); }
  if (m.kind === 'file' && guided.begin() && guided.owns()) { reply(copy.FILE_UNSUPPORTED + '\n\n' + stagePrompt()); return finish(); }
  if (m.kind === 'file' && ['new', 'routing', 'job_search', 'consent'].includes(s.stage)) {
    reply(copy.FILE_UNSUPPORTED + (s.stage === 'consent' ? '\n' + copy.CONSENT_REASK : ''));
    return finish();
  }
  // stagePrompt() names the two choices, and it cannot wait for the plans.
  if (s.stage === 'paywall' && !entitled()) await offerTerms();
  if (m.text.trim() && await distressed(m.text)) return finish();
  // After a no, «تمام» only closes the talk; «نبدأ», a job or the price opens it again.
  if (declined() && guided.owns() && m.kind === 'text' && grammar.isAcknowledgement(m.text) && !grammar.startsNow(m.text)) { rest(m.text); return finish(); }
  if (m.kind === 'text' && aiOff(m.text)) return finish();
  if (m.kind === 'text' && await underAge(m.text)) return finish();
  // «سني 17» under a picture counts from the next message on; the picture itself is taken as always.
  if (m.kind !== 'text' && !entitled() && m.text.trim()) { const age = ageNow(m.text, s.toldAge); if (age !== null) s.toldAge = age; }
  if (await readIt()) return finish();
  if (await guided.turn(m)) { interested(); return finish(); }
  if (m.kind === 'text' && (dropsEarlyAnswer(m.text) || await interceptPayment(m.text))) return finish();
  // Recover before shared replies (including greetings) can bypass the paywall branch.
  if (s.stage === 'paywall' && !entitled() && !s.guided && s.preview?.status === 'shown' && services.previewDeliveryFailed
    && await service('previewDeliveryFailed', () => services.previewDeliveryFailed!(), false)) {
    s.preview = null; showCard(); go('card'); return finish();
  }
  // Audit #15 (Dec 21): media on the paywall is the transfer screenshot Sanad asked for; a caption such as «السلام عليكم»
  // must not answer it as chat and drop the image — the paywall branch below routes it.
  const paywallMedia = s.stage === 'paywall' && m.kind !== 'text';
  // «السلام عليكم» under a CV greets us; the file is what they sent, and an answer to the greeting alone would throw it away.
  const politeCaption = m.kind !== 'text' && (grammar.isGreeting(m.text) || grammar.isCourtesy(m.text) || grammar.isAcknowledgement(m.text));
  // «محتاج شغل» or «خبرتي» under a CV says what the file is for. The file goes on, and only a question or a CV order is answered as well.
  const sentFile = (m.kind === 'pdf' || m.kind === 'image') && !!m.file && !entitled() && !paywallMedia;
  const beforeConsent = ['new', 'routing', 'job_search', 'consent'].includes(s.stage), orders = ordersCv(m.text), human = grammar.humanHandoffRequest(m.text), asks = /[?؟]/u.test(m.text) || orders;
  const captionOnly = sentFile && !human && (beforeConsent ? !asks : !orders);
  // «بعته» and «تم» under it say the CV is sent (second reader, 2026-12-23).
  if (sentFile && (grammar.paidUs(m.text, m.kind === 'image') || m.kind === 'image' && grammar.namesReceipt(m.text))) { await handoff('payment'); return finish(); }
  // «مش موافق تحللوه» under the file takes the yes back for it.
  if (sentFile && !beforeConsent && (grammar.refusesAnalysis(m.text) || grammar.refusesTheTool(m.text) || /(?:^| )(?:بلاش|من غير|بدون) (?:(?!شغل|وظيفه|مجال)\S+ )?(?:ذكا|ai|تحليل)(?: |$)/iu.test(normalizeLoose(m.text)))) {
    if (m.file?.fileId) result.purgeFileIds.push(m.file.fileId);
    reply(copy.LEFT); return finish();
  }
  if (sentFile && !beforeConsent && orders && ['awaiting_cv', 'collecting', 'card', 'editing'].includes(s.stage)) { await route('cv'); return finish(); }
  if (['text', 'pdf', 'image'].includes(m.kind) && m.text.trim() && !paywallMedia && !politeCaption && !captionOnly && await answerConversation(m.text)) {
    if (sentFile && s.owner === 'sanad' && ['new', 'routing', 'job_search', 'consent'].includes(s.stage)) { const part = acceptFile(m); if (part) queueFile(part); }
    return finish();
  }
  if (await interceptCvRequest(m.text)) return finish();
  if (declined() && guided.owns() && m.kind === 'text' && !isQuestion(m.text) && !heard(copy.LATER)) { rest(m.text); return finish(); }
  if (await guided.otherwise(m)) return finish();

  switch (s.stage) {
    case 'new': {
      event('started');
      if (await routeEntry(m, false)) break;
      // «بسمع الفويسات» goes out with this reply: no «اكتبلي» beside it.
      if (m.kind === 'voice') reply(s.reads && s.readsToldAtMs == null ? copy.ROUTING_QUESTION : copy.WRITE_PLEASE + '\n' + copy.ROUTING_QUESTION);
      else {
        if (m.kind === 'pdf' || m.kind === 'image') {
          const part = acceptFile(m); if (!part) break; queueFile(part);
        }
        reply(copy.ROUTING_QUESTION);
      }
      go('routing');
      if (m.kind !== 'file' && m.kind !== 'other') event('routing_asked');
      break;
    }
    case 'routing': {
      if (await routeEntry(m, true)) break;
      if (m.kind === 'text') await unknown(copy.ROUTING_REASK);
      else if (m.kind === 'pdf' || m.kind === 'image') {
        const part = acceptFile(m); if (!part) break; queueFile(part);
        reply(copy.ROUTING_REASK);
      } else await unknown(m.kind === 'voice' ? m.unheard ?? copy.WRITE_PLEASE : copy.ROUTING_REASK);
      break;
    }
    case 'job_search': {
      const intent = grammar.routingIntent(m.text);
      if (m.kind === 'text' && s.jobSearch?.offeredFor && grammar.yesNo(m.text) === null && !grammar.leadingYes(m.text) && consents(m.text)) {
        if (!processingReplyIsCurrent()) { toConsent(); break; }
        s.unknownCount = 0; if (describesWork(m.text)) keepDraft(m.text);
        await grantProcessing(m.text);
      } else if (intent && ['cv', 'linkedin', 'no_cv', 'mixed', 'both'].includes(intent)
        && !(intent === 'no_cv' && s.jobSearch?.offeredFor && grammar.leadingYes(m.text) && !grammar.wantsCvMade(m.text))) await route(intent);
      else if (m.kind === 'pdf' || m.kind === 'image') {
        const part = acceptFile(m); if (!part) break;
        queueFile(part);
        if (s.jobSearch?.offeredFor && captionAgrees(m.text)) await grantProcessing(m.text); else toConsent();
      } else if (m.kind === 'text') await jobSearch(m.text);
      else if (m.kind === 'voice' && m.unheard) { s.unknownCount = 0; reply(m.unheard + '\n\n' + (s.jobSearch?.offeredFor ? consentAsk() : stagePrompt())); }
      else if (m.kind === 'voice' && !s.synthetic) {
        s.unknownCount = 0; if (!s.jobSearch?.offeredFor) go('consent');
        event('consent_asked'); reply(copy.VOICE_NEEDS_CONSENT + '\n\n' + copy.CONSENT_NOTICE);
      } else reply(copy.WRITE_PLEASE + '\n' + stagePrompt());
      break;
    }
    case 'consent': {
      const agreed = m.kind === 'text' ? grammar.leadingYes(m.text) : null;
      if (agreed) keepDraft(agreed.rest);
      const answer = m.kind === 'text' ? saysNo || noToAi(m.text) || grammar.refusesAnalysis(m.text) || grammar.leaves(m.text) || grammar.refusesTheTool(m.text) || grammar.refusesInWords(m.text) && !saysSearch(m.text) && !describesWork(m.text) ? 'no' : grammar.yesNo(m.text) : null, inWords = !agreed && answer === null && m.kind === 'text' && consents(m.text);
      if (inWords && describesWork(m.text)) keepDraft(m.text);
      const decision = agreed || inWords ? 'yes' : answer;
      if (decision !== null && !processingReplyIsCurrent()) toConsent();
      else if (decision === 'yes') await grantProcessing(m.text);
      else if (decision === 'no') {
        s.jobSearch = null; s.cvDraft = null; s.wantedField = null; s.wantedRemote = false; delete s.heardGender; delete s.toldAge;
        result.consents.push({ kind: 'processing', version: processingVersion(), decision: 'refused',
          reply: normalizeLoose(theirs(m.text)).slice(0, 40), inboundId: m.id, atMs: now });
        event('consent_refused'); reply(copy.CONSENT_REFUSED); go('refused'); purgePending();
      } else if (m.kind === 'pdf' || m.kind === 'image') {
        const part = acceptFile(m); if (!part) break; queueFile(part);
        if (captionAgrees(m.text)) await grantProcessing(m.text); else reply(copy.CONSENT_FILE_WAITING);
      } else if (m.kind === 'voice') reply(m.unheard ? m.unheard + '\n\n' + copy.CONSENT_REASK : copy.VOICE_NEEDS_CONSENT);
      // Describing the experience here is not a misunderstanding: keep it and repeat the question.
      else if (m.kind === 'text' && (!grammar.looksLikeJobPost(m.text) || /^\s*موافق/u.test(m.text)) && (describesWork(m.text) || anyWork(m.text) || starter(m.text))) { keepDraft(m.text); s.unknownCount = 0; reply(copy.DETAIL_NOTED + '\n' + copy.CONSENT_REASK); }
      else if (m.kind === 'text' && grammar.waits(m.text)) reply(copy.CONSENT_REASK);
      else if (m.kind === 'text' && orderOf(m.text)) await route(orderOf(m.text));
      else await unknown(copy.CONSENT_REASK);
      break;
    }
    case 'refused':
      if (m.kind === 'text' && (grammar.yesNo(m.text) === 'yes' || grammar.yesNo(m.text) === null && consents(m.text))) {
        if (afterTheirNo(m.text)) break;
        if (processingReplyIsCurrent()) await grantProcessing(m.text); else toConsent();
      }
      else if (m.kind === 'text' && orderOf(m.text) && !grammar.cvEditRequest(m.text)) await route(orderOf(m.text));
      // «لو حابب نكمل ابعت «موافق»» five times to somebody who sent their name, degree and phone, and asked «ابعت موافق على اى» (Dec 26): the hint once, then
      // the question itself, which says what they agree to. After a second no nobody is asked again.
      // A free search needs no consent, a yes with more words around it gets the question itself, and so does «موافق على ايه».
      else if (m.kind === 'text' && (grammar.routingIntent(m.text) === 'job' || namesFieldAndPlace(m.text) || grammar.homeJob(m.text) || asksForWork(m.text))) await route('job');
      else if (m.kind === 'text' && fixedAnswer(m.text)) break;
      else if (m.kind === 'text' && (grammar.leadingYes(m.text) || grammar.agreesToWhat(m.text))) toConsent();
      else if (m.kind === 'text' && !s.askedAgain && (s.unknownCount > 0 || /(?:^| )موافق\S?(?= |$)/u.test(normalizeLoose(m.text)) && !/(?:^| )(?:مش|لا|غير|ولا)(?= |$)/u.test(normalizeLoose(m.text)))) { s.askedAgain = true; toConsent(); }
      else if (m.kind === 'text' && s.unknownCount > 0) { if (asksSomething(m.text)) await handoff('unclassified'); else cardOnItsWay = true; }
      else { reply(copy.REFUSED_HINT); s.unknownCount += 1; }
      break;
    case 'awaiting_cv': {
      const field = m.kind === 'text' && s.fieldPick && !entitled() ? pickedField(m.text) : null;
      if (field) {
        s.unknownCount = 0; openField(field);
        if (!chosenRoles(field).length) { reply(copy.PICK_FIELD_PRO); break; }
        s.wantedField = field; s.fieldPick = false;
        if (useWantedField()) { s.cvDraft = null; showCard(); go('card'); event('card_shown'); }
        else { keepDraft(WANTED_LINE + SANAD_TRACK_LABEL_AR[field.track]); reply(copy.ASK_EXPERIENCE); }
        break;
      }
      if (m.kind === 'text') {
        const intent = grammar.routingIntent(m.text);
        // «معنديش CV بس أنا محاسب خبرة ٥ سنين» describes the work; only a wish to have a CV made goes to the CV team.
        if (intent && ['cv', 'linkedin', 'mixed', 'both'].includes(intent) || intent === 'no_cv' && grammar.wantsCvMade(m.text)) await route(intent!);
        else if (grammar.yesNo(m.text) === 'yes') { s.unknownCount = 0; reply(s.cvDraft ? copy.ASK_EXPERIENCE_REASK : copy.ASK_CV_REASK); }
        // The field and the city are known from the search, so «٣ سنين كاشير» completes the text.
        else if (s.cvDraft && !/[?؟]/u.test(m.text) && (experienceDetail(m.text) || m.text.trim().length >= 20)) {
          keepDraft(m.text); s.cvParts.push(textPart(s.cvDraft, 'text')); await runExtraction(false);
        } else if (!entitled() && m.text.trim().length < FUNNEL_LIMITS.minCvTextChars && outsideCurrentFields(m.text)
          && !searchChoices(m.text).field && !/[?؟]/u.test(m.text)) { keepDraft(m.text); await outsideFields(); }
        else if (await partOfTheirWork(m.text)) break;
        else if (m.text.trim().length >= FUNNEL_LIMITS.minCvTextChars) {
          if (s.synthetic && !isSyntheticFixtureText(m.text)) { reply(copy.SYNTHETIC_FIXTURES_ONLY); break; }
          s.cvParts.push(textPart(m.text.trim(), 'text')); await runExtraction(false);
        } else if (!await answerByAi(m.text)) await unknown(s.fieldPick ? copy.PICK_FIELD_AGAIN : s.cvDraft ? copy.ASK_EXPERIENCE_REASK : copy.ASK_CV_REASK);
      } else if (['pdf', 'image', 'voice'].includes(m.kind)) await receiveCv(m, false);
      else if (m.kind === 'file') reply(copy.FILE_UNSUPPORTED);
      else await unknown(copy.ASK_CV_REASK);
      break;
    }
    case 'collecting': {
      const replacement = s.profile !== null;
      if (['pdf', 'image', 'voice'].includes(m.kind)) await receiveCv(m, replacement);
      else if (m.kind === 'text' && (grammar.collectDone(m.text) || grammar.nothingMore(m.text))) await runExtraction(replacement);
      // «مش عايز», «بلاش»: they stop. Nothing of theirs goes to the model.
      else if (m.kind === 'text' && grammar.leaves(m.text)) reply(copy.LEFT);
      else if (m.kind === 'text' && !entitled() && orderOf(m.text)) await route(orderOf(m.text));
      else if (m.kind === 'text' && m.text.trim().length >= FUNNEL_LIMITS.minCvTextChars) {
        if (s.synthetic && !isSyntheticFixtureText(m.text)) { reply(copy.SYNTHETIC_FIXTURES_ONLY); break; }
        s.cvParts.push(textPart(m.text.trim(), 'text')); await runExtraction(replacement);
      } else {
        s.unknownCount += 1;
        if (s.unknownCount >= FUNNEL_LIMITS.unknownBeforeHandoff) await runExtraction(replacement);
        else reply(copy.COLLECT_HINT);
      }
      break;
    }
    case 'card':
    case 'editing': {
      if (m.kind === 'pdf' || m.kind === 'image') { await receiveCv(m, true); break; }
      const received = m.kind === 'voice' ? await transcribeVoice(m) : m.kind === 'text' ? m.text : null;
      if (received === null) break;
      const text = received.trim();
      const action = grammar.cardReply(text), correction = grammar.cardCorrection(text);
      if (action === 'confirm') await confirmCard();
      else if (action === 'edit') {
        if (s.stage === 'card' && s.editRounds >= FUNNEL_LIMITS.maxEditRounds) reply(copy.EDITS_DONE);
        else { reply(copy.EDIT_ASK); go('editing'); }
      } else if (grammar.isCourtesy(text)) s.unknownCount = 0;
      else if (s.stage === 'card' && text.length < 4 && !cardFact(text)) await unknown(copy.CARD_REASK);
      // «لو روحت القاهرة فيه سكن؟» got the same card back as if it were a correction (campaign 2026-12-23).
      else if (s.stage === 'card' && /[?؟]\s*$|^(?:هو|هل|كام|ايه|اية|بكام|ليه|يعني ايه|ولا مجان\S*|لم يتم|انت بت\S*|انتو بت\S*)(?:[\s.]|$)|^ايه ال/u.test(text) && !entitled()
        // «ليه القاهرة انا في الجيزة» opens like a question and corrects the card.
        && !(!/[?؟]\s*$|^\s*هل /u.test(text) && (/(?:^| )(?:انا|خبرتي|عندي|معايا)(?: |$)/u.test(normalizeLoose(text)) && describesWork(text) || !/^\s*(?:انت|انتو) /u.test(text) && /(?:^| )(?:غلط|ناقص\S*|اضافه|\S?ضيف\S*|تضاف)(?: |$)/u.test(normalizeLoose(text))))
        && await answerByAi(text)) break;
      else if (text) await applyEdit(cardFact(text) ?? correction);
      break;
    }
    case 'paywall': {
      if (['pdf', 'image', 'file'].includes(m.kind) || m.kind === 'voice' && (entitled() || !s.consent)) {
        s.awaiting = null;
        // A CV or a job ad from somebody who has no payment details yet is no transfer (campaign 2026-12-23).
        // «هفكر» after the account went out ends the waiting, but a photo that follows is still most likely the transfer.
        const isReceipt = s.payment?.awaitingReceipt || s.payment?.method || grammar.paidUs(m.text, true) || grammar.namesReceipt(m.text) || await captionIsPrice(m.text);
        if (!entitled() && (m.kind === 'pdf' || m.kind === 'image') && !isReceipt) {
          s.unknownCount = 0; remember(m.text.trim() || 'ملف', copy.OFFER_FILE_ASK, true);
          reply(copy.OFFER_FILE_ASK + '\n' + await nextStep()); break;
        }
        // Audit #15: «استلمنا صورة التحويل» only for a file that was actually stored (a failed download arrives fileless).
        if (!entitled() && (m.kind === 'pdf' || m.kind === 'image') && await paymentOffer()) {
          // Owner 2026-12-24 (#156): «أي صورة بعد وسائل الدفع بيعتبرها دفع». A CV or a selfie is answered; only a transfer, or a picture nobody can read, is checked.
          const receipt = await readReceipt(m);
          if (receipt?.verdict === 'not_receipt' && !await transferSeen()) {
            const last = s.notReceiptAtMs; s.notReceiptAtMs = now;
            // The rest of an album: one answer. Another one later: the owner hears that they are stuck.
            if (last !== undefined && now - last < 2 * 60_000) cardOnItsWay = true;
            else if (last !== undefined && now - last < 24 * 3_600_000) await handoff('paywall_media');
            else { s.unknownCount = 0; reply(copy.notReceiptAr(m.kind)); }
            if (result.handoff) result.handoff.receipt = receipt;
            checkMoney();
            break;
          }
          // «900 جنيه» under the receipt says which plan was paid, whatever was chosen before.
          const terms = await offerTerms(), sent = grammar.claimedAmount(m.text);
          if (terms && sent !== null) {
            const { plan: _chosen, ...payment } = s.payment ?? { awaitingReceipt: true, screenshotAsked: true };
            const plan = sent === terms.trial.priceEgp ? 'trial' as const : sent === terms.month?.priceEgp ? 'month' as const : null;
            s.payment = { ...payment, ...(plan ? { plan } : {}) };
          }
          await handoff('payment', m.file ? copy.PAYMENT_RECEIVED : copy.PAYMENT_MEDIA_MISSING);
          checkMoney(receipt);
        } else await handoff('paywall_media');
        break;
      }
      // People who write little answer an offer by voice. The commands and questions in it are read like typed ones (transcribeVoice), so
      // «امسح بياناتي» in a voice note comes before the renewal notice.
      const said = m.kind === 'voice' ? await transcribeVoice(m) : m.kind === 'text' ? m.text : null;
      if (said === null) break;
      if (s.expiredAtMs != null && s.expiryNoticeAtMs == null) {
        const intent = said.trim().length < 80 ? grammar.paywallIntent(said) : null;
        if (intent === 'payment' || intent === 'subscribe') { await requestPayment(intent, said); break; }
        reply(copy.expiredNoticeAr(s.expiredAtMs)); s.expiryNoticeAtMs = now; s.awaiting = 'pitch'; break;
      }
      if (s.awaiting === 'pitch' && (grammar.yesNo(said) === 'yes' || grammar.menuChoice(said) === 1 || grammar.isAcknowledgement(said))) {
        await startNow(said); break;
      }
      s.awaiting = null;
      const intent = said.trim().length < 80 ? grammar.paywallIntent(said) : null, linkedin = orderAtOffer(said);
      if (intent) s.unknownCount = 0;
      if (intent === 'status') {
        reply(copy.PAYWALL_STATUS);
        if (grammar.asksHowToPay(said)) { const offer = await paymentOffer(); if (offer) showMethods(offer); }
      } else if (intent === 'payment' || intent === 'subscribe') await requestPayment(intent, said);
      // «بكام اللينكدان» is not a question about the week.
      else if (linkedin) { s.unknownCount = 0; reply(copy.staysLineAr('linkedin_request', false, null) + '\n' + await nextStep()); }
      else if (intent === 'price') {
        const price = await service('priceTextAr', () => services.priceTextAr(offerTrack(), s.paid !== null), null);
        if (price) reply(price + '\n' + copy.SUBSCRIBE_PROMPT); else await handoff('price');
      } else if (intent === 'how' && toldHow()) await startNow(said);
      else if (intent === 'how') { s.toldHowAtMs = now; reply(copy.howItWorksAr(await offerTerms())); s.awaiting = 'pitch'; }
      else if (intent === 'courtesy') reply(copy.PAYWALL_COURTESY);
      else if (!await answerByAi(said)) {
        if (declined() && (grammar.searchesAlone(said) || !isQuestion(said) && !heard(copy.LATER))) rest(said);
        else await unknown(declined() ? copy.WRITE_AGAIN : s.payment?.awaitingReceipt ? copy.WRITE_AGAIN + payNext() : copy.paywallUnclearAr(await offerTerms()));
      }
      break;
    }
    case 'onboarding': {
      if (!s.onboarding) break;
      if (m.kind === 'text') await onboardingAnswer(m.text);
      else if (m.kind === 'voice') { const text = await transcribeVoice(m); if (text !== null) await onboardingAnswer(text); }
      // S1#13: an unused file is named as unused; the question still ends the reply, so it stays the resume point.
      else if (m.kind === 'pdf' || m.kind === 'image') reply(copy.ONBOARDING_FILE_NOT_USED + onboardingQuestion(s.onboarding.step));
      else reply(copy.ONBOARDING_REASK_PREFIX + onboardingQuestion(s.onboarding.step));
      break;
    }
    case 'cv_review': {
      if (m.kind === 'pdf' || m.kind === 'image') { await receiveCv(m, true); break; }
      if (m.kind === 'text' && isSyntheticFixtureText(m.text)) {
        s.cvParts = [textPart(m.text.trim(), 'text')]; await runExtraction(true); break;
      }
      const text = m.kind === 'voice' ? await transcribeVoice(m) : m.kind === 'text' ? m.text : null;
      if (text !== null) await masterAnswer(text);
      else if (s.stage === 'cv_review' && s.owner === 'sanad') {
        if (s.master?.status === 'failed') await sendMaster(); else if (m.kind !== 'voice') await unknown(copy.MASTER_REVIEW);
      }
      break;
    }
    case 'active': {
      if (m.kind === 'voice') {
        if (!s.consent) { reply(copy.CONSENT_REASK); break; }
        const text = await transcribeVoice(m);
        if (text !== null) { await handoff('unclassified'); reply(copy.ACTIVE_VOICE_CONTROL_HINT); }
        break;
      }
      // Payment first (V4): a payment or subscription message goes to a human, the cheap mistake. A job post is
      // screened first (final test, Dec 16): «رسوم تسجيل 500 جنيه تتدفع فودافون كاش» is a scam fee to warn about,
      // and it had become a payment handoff («الفريق هيأكد معاك تفاصيل الاشتراك»). Not a job post → the human route.
      if (m.kind === 'text' && ['payment', 'subscribe'].includes(grammar.paywallIntent(m.text, true) ?? '')) {
        if (grammar.looksLikeJobPost(m.text) && !grammar.customerPaymentLine(m.text)) {
          await receiveForward({ kind: 'text', text: m.text, inboundId: m.id }, () => handoff('payment'));
        } else await handoff('payment');
        break;
      }
      if (m.kind === 'text' && grammar.cvEditRequest(m.text)) {
        event('master_edit_requested');
        s.unknownCount = 0;
        if (!s.master) { reply(copy.PAID_NEED_CV); go('awaiting_cv'); }
        else if (s.master.editRounds >= FUNNEL_LIMITS.maxEditRounds) await handoff('edit_rounds');
        else { go('cv_review'); s.master.status = 'editing'; resetEditCounters(s.master); delete s.master.pendingAdd; await masterAnswer(m.text); }
        break;
      }
      if (m.kind === 'text' && grammar.nextStepsRequest(m.text) && !grammar.jobsWhenQuestion(m.text)) {
        s.unknownCount = 0;
        reply(copy.NEXT_STEPS + (!await gmailConnected() ? '\n' + copy.GMAIL_CONNECT_HINT : ''));
        break;
      }
      if (m.kind === 'text') {
        // One open number list: explicit bounce (or its clarification), then delivered weekly after today's
        // summary committed, otherwise the open digest. The daily service returns null only to fall through.
        const dailyReply = await service('replyToDaily', () => services.replyToDaily?.(m.text, m.atMs, m.id, m.quotedRef) ?? null, undefined);
        // An outage must not reinterpret this answer against a different open list.
        if (dailyReply === undefined) { reply(copy.DAILY_REPLY_RETRY); break; }
        if (dailyReply) {
          s.unknownCount = 0;
          if (typeof dailyReply === 'string') reply(dailyReply);
          else {
            const previous = s.autopilot ?? { status: 'off' as const, offeredAtMs: null, offerSummaryId: null, onAtMs: null, offAtMs: null, consent: null };
            if (dailyReply.autopilot === 'on') {
              const snapshot = { kind: 'autopilot' as const, version: AUTOPILOT_CONSENT_VERSION, atMs: now, inboundId: m.id, reply: grammar.autopilotReply(m.text)! };
              s.autopilot = { ...previous, status: 'on', onAtMs: now, consent: snapshot };
              result.consents.push({ ...snapshot, kind: 'autopilot', decision: 'granted' }); event('autopilot_on');
            } else { s.autopilot = { ...previous, status: 'off', offAtMs: now }; event('autopilot_off'); }
            reply(dailyReply.text);
          }
          break;
        }
        const selection = grammar.digestSelection(m.text);
        if (selection) {
          const answer = await service('replyToDigest', () => services.replyToDigest?.(selection, m.atMs, m.quotedRef) ?? { kind: 'clarify' as const }, null);
          if (!answer) { reply(copy.DAILY_REPLY_RETRY); break; }
          if (answer.kind === 'closed') { s.unknownCount = 0; reply(copy.DIGEST_CLOSED); }
          else if (answer.kind === 'clarify') await unknown(copy.DIGEST_CLARIFY);
          else { s.unknownCount = 0;
            // DECISIONS #83: kits approved in this reply are delivered in the same turn, and the
            // acknowledgement says so instead of promising them for the evening summary.
            const kits = answer.approved.length ? await service('approvedKits', () => services.approvedKits?.() ?? [], []) : [];
            reply(copy.digestReplyAr(answer, kits.map(kit => kit.n)));
            if (kits.length) pushKitReplies(kits);
          }
          break;
        }
        // Open daily lists and digest selections own their replies. Only their null/non-selection fallthrough
        // can answer a schedule question, so this cannot consume approval, rejection or numbered answers.
        if (grammar.jobsWhenQuestion(m.text)) {
          s.unknownCount = 0;
          reply(await jobsSchedule());
          break;
        }
      }
      if (m.kind === 'text' && grammar.isCourtesy(m.text)) { reply(copy.ACTIVE_COURTESY); break; }
      if (m.kind === 'image') {
        if (m.file) await receiveForward({ kind: 'image', file: m.file, inboundId: m.id });
        else {
          reply(copy.FORWARD_FAILED); event('forward_received', { kind: 'image', status: 'failed' });
        }
      } else if (m.kind === 'pdf') {
        // S1#13: never purge a PDF in silence; «عدّل الـ CV» opens cv_review, where a PDF replaces the source.
        reply(copy.ACTIVE_PDF_NOT_USED);
      } else if (m.kind === 'text') {
        if (grammar.looksLikeJobPost(m.text)) await receiveForward({ kind: 'text', text: m.text, inboundId: m.id });
        else if (s.unknownCount === 0 && s.activeHelpAtMs === null) { reply(copy.ACTIVE_ACK); s.unknownCount = 1; }
        else { reply(copy.ACTIVE_HELP); s.activeHelpAtMs = now; s.unknownCount = 1; }
      }
      break;
    }
  }
  return finish();
}
