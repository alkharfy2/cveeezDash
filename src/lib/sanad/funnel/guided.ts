/**
 * The guided conversation (#171): what is asked next and what each answer does. engine.ts still owns the state, the consent record, the
 * payment, the files and everything after the activation, and hands a turn over here while a guided step waits for the customer.
 *
 * `turn` runs before the shared answers (price, trust, privacy, «عايز أكلم حد»…) and takes what answers its own question; whatever nobody
 * understood comes back through `otherwise`, before the classic steps can read it.
 */
import { normalizeLoose } from '../../funnel/arabic';
import type { BudgetPool } from '../budget/ledger';
import { parseContactDetails } from '../cv/master';
import { nextCairoYmd, cairoAt } from '../alloc/config';
import { businessYmd } from '@/lib/tz';
import { SANAD_ROLES, type SanadRoleId } from '../jobs/roles';
import { formatYearsAr, GOVERNORATE_LABEL_AR, METRO_LABEL_AR, ROLE_LABEL_AR } from '../match/reasons';
import { sharedNumber } from './copy';
import * as copy from './copy';
import type { OfferTerms } from '../plans/config';
import type { PaymentMethod, PaymentMethodId } from '../plans/types';
import { erasureActive } from './erasure';
import { SANAD_TRACK_LABEL_AR } from '../tracks';
import { personFits, type Degree } from './ad-details';
import { customerPlace, refusesPlace } from './customer-place';
import * as say from './guided-copy';
import * as hear from './guided-hear';
import type { GuidedAsk, GuidedCv, GuidedJob, GuidedState } from './guided-state';
import type { ReadingAct } from './reader';
import { ANY_FIELD, anyWork, asksForWork, avoidsRole, chosenRoles, namedRoles, outsideCurrentFields, saysSearch, searchChoices, starter } from './job-search';
import * as grammar from './grammar';
import { askHash, type OpenAsk } from './open-ask';
import { consentNoticeVersion, lastSeenAt, resentQuestion } from './question-dispatch';
import { FUNNEL_LIMITS, type Avoid, type CvPart, type FunnelEventName, type FunnelServices, type FunnelStage, type FunnelState, type HandoffReason,
  type InboundMessage, type JobSearch, type OutboundReply, type QuestionDispatch } from './types';

export interface GuidedContext {
  state(): FunnelState;
  now: number;
  message: InboundMessage | null;
  services: FunnelServices;
  service<T>(operation: keyof FunnelServices, call: () => T | Promise<T>, unavailable: T): Promise<T>;
  entitled(): boolean;
  pool: BudgetPool;
  reply(text: string): void;
  /** Say nothing: the answer to this message is already on its way. */
  silent(): void;
  /** The one line somebody under 18 gets (#185). */
  tooYoung(): void;
  /** The question of the stage they are at, whoever owns it. */
  stagePrompt(): string;
  /** A LinkedIn order at the offer reaches the owner and Sanad keeps the chat (true). A CV order reaches him too, and is part of the offer (false). */
  orderAtOffer(text: string): boolean;
  event(name: FunnelEventName, meta?: Record<string, string | number | boolean | string[]>): void;
  go(stage: FunnelStage): void;
  handoff(reason: HandoffReason, text?: string, person?: boolean): Promise<void>;
  unknown(prompt: string, limit?: number): Promise<void>;
  searchQuery(js: NonNullable<FunnelState['jobSearch']>): JobSearch | null;
  hearWishes(text: string): Avoid | null;
  offerTerms(): Promise<OfferTerms | null>;
  /** The price follows the field of the job they chose. */
  forgetTerms(): void;
  waysToPay(): Promise<{ methods: PaymentMethod[]; priceAr: string } | null>;
  paymentOffer(plan: 'trial' | 'month' | null): Promise<{ text: string; choosing?: true; method?: PaymentMethodId; either?: true } | null>;
  showMethods(offer: { text: string; choosing?: true; method?: PaymentMethodId; either?: true }, plan: 'trial' | 'month' | null): void;
  answerDoubt(text: string): Promise<boolean>;
  answerByAi(text: string): Promise<boolean>;
  consentCurrent(): boolean;
  privacyDetails(): string;
  grantProcessing(text: string): Promise<void>;
  refuseProcessing(text: string): void;
  acceptFile(m: InboundMessage): CvPart | null;
  queueFile(part: CvPart): void;
  runExtraction(): Promise<void>;
  transcribeVoice(m: InboundMessage): Promise<string | null>;
  /** This message is a voice note's words. */
  spoken(): boolean;
  textPart(text: string): CvPart;
  /** The job a model read in this message and Sanad does not have. */
  closedJob(): string | null;
  /** The jobs a model read in this message that they do not want. */
  turnedDown(): Avoid | null;
  /** What the model heard in this message, when it read it. */
  readAs(): ReadingAct | null;
}

const DAY_MS = 24 * 3_600_000;
const WATCH_DAYS = 14;
/** A number typed this soon after a question that has not arrived yet answers something else. */
const EARLY_MS = 180_000;
const MAX_JOBS = 4;
const cairoHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', hourCycle: 'h23' });
const hourOf = (atMs: number): number => Number(cairoHour.format(atMs));
/** Stages a guided step speaks in. The card, the CV review, a stop and an erasure keep their own questions. */
const OWN_STAGES: readonly FunnelStage[] = ['new', 'routing', 'job_search', 'consent', 'refused', 'awaiting_cv', 'paywall'];
/** Questions whose answer is whatever they write. */
const OPEN_ASKS: readonly GuidedAsk[] = ['home', 'education', 'job', 'lasted', 'duties', 'more'];

export function createGuided(c: GuidedContext) {
  const s = (): FunnelState => c.state();
  const g = (): GuidedState => s().guided!;
  const f = (): boolean => (s().profile?.gender ?? s().heardGender) === 'female';
  const active = (): boolean => s().style === 'guided' && !!s().guided && s().guided!.step !== 'done' && s().expiredAtMs == null;
  /** A guided question is what the customer is looking at. */
  const owns = (): boolean => active() && OWN_STAGES.includes(s().stage) && g().step !== 'pay';
  const asked = new Set<string>();

  function begin(): boolean {
    const st = s();
    if (st.style === 'guided' && !st.guided && !st.paid && ['new', 'routing'].includes(st.stage)) st.guided = { step: 'ask' };
    return active();
  }
  /** A message that ends with the question the step waits for. */
  const ask = (text: string): void => { asked.add(text); c.reply(text); };
  const next = (step: GuidedState['step'], one?: GuidedAsk): void => {
    const state = g(); state.step = step;
    if (one) state.ask = one; else delete state.ask;
  };
  /** «يا فندم انا مدير حركه سيارات» chose the job at «العالمية لبلاستيك السيارات» and got its price (Dec 26): a word of an ad is a choice only when the model heard no search in it. */
  const picked = (text: string, jobs: readonly GuidedJob[]): ReturnType<typeof hear.pickedJob> => {
    const pick = hear.farForMe(text) ? null : hear.pickedJob(text, jobs);
    if (pick && pick !== 'many' && pick.named && hear.wishesForWork(text)) return null;
    // With nobody to read it, «انا مدير حركة سيارات» says so by itself; «انا عايز التانية» does not.
    // «أنا هقدم على رقم 2» names the job by its number; «أنا مهتم بالمبيعات» names a kind of work.
    const value = normalizeLoose(text), chooses = / \S{0,2}(?:عايز|عاوز|محتاج|اختار|اخترت|عاجب|يناسب|مناسب)/u.test(value) || !!pick && pick !== 'many' && !pick.named && / (?:\S{0,2}ختار\S*|[هح]?ا?قدم|\S{0,2}(?:مهتم|رقم|وظيفه|ناوي|شايف|عجب)\S*)(?= |$)/u.test(value) && !/(?:^| )(?:قدمت|مقدم\S?|اترفض\S*|رفضو\S*|اتقبل\S*)(?= |$)/u.test(value);
    const themselves = ['tell', 'search', 'other_jobs'].includes(c.readAs() ?? '') || c.readAs() === null && /^(?:يا \S+ )?(?:(?:و|ف)?انا|بشتغل|شغال\S?|اشتغلت|كنت)(?= )/u.test(value) && !chooses;
    return pick && pick !== 'many' && !pick.digit && themselves ? null : pick;
  };
  /** The job is named in a question, not chosen (#181): what its ad says, and the same open question. Null = nobody here can explain it («يعني ايه مودريتور»). */
  const asksOnly = (text: string): boolean => hear.asksAboutJob(text) || c.readAs() === 'ask' && !hear.choosesJob(text);
  const adBlock = (text: string, jobs: readonly GuidedJob[], at: number): string | null => /(?:^| )يعني (?:ايه|اي)(?= |$)/u.test(normalizeLoose(text)) ? null : say.jobBlockAr(jobs[at], at, jobs.length === 1);
  const tell = (one: GuidedAsk): void => { g().told = [...new Set([...g().told ?? [], one])]; };

  // ── what is known, in their words ─────────────────────────────────────────
  const search = (): NonNullable<FunnelState['jobSearch']> => s().jobSearch ?? {};
  const fieldAr = (field: JobSearch['field']): string => field.roleId ? ROLE_LABEL_AR[field.roleId] : field.track === 'engineering' ? 'هندسة' : field.track === 'accounting' ? 'حسابات' : SANAD_TRACK_LABEL_AR[field.track];
  const workAr = (): string => { const { field } = search(); return field ? fieldAr(field) : 'أي شغل متاح'; };
  const placeAr = (): string | null => { const { place, remoteOnly } = search();
    return remoteOnly ? 'من البيت' : !place ? null : place.governorate ? GOVERNORATE_LABEL_AR[place.governorate] : place.metro ? METRO_LABEL_AR[place.metro] : 'أي مكان في مصر'; };
  const whereAr = (): string | null => { const place = placeAr(); return place && (search().remoteOnly ? place : `في ${place}`); };
  const yearsAr = (): string | null => { const { years } = g(); return years === undefined ? null : years === 0 ? 'من غير خبرة' : formatYearsAr(years); };
  const knownAr = (): string[] => { const js = search();
    return [js.field || js.any ? workAr() : null, yearsAr(), whereAr()].filter((one): one is string => !!one); };
  function missing(): say.SearchAsk[] {
    const js = search();
    return [...(!js.field && !js.any ? ['work' as const] : []), ...(g().years === undefined && !g().told?.includes('years') ? ['years' as const] : []),
      ...(!js.place && !js.remoteOnly ? ['place' as const] : [])];
  }
  const hello = (): string => say.helloAr(((hour) => hour >= 4 && hour < 12)(hourOf(c.now)));

  // ── the question a step waits for ─────────────────────────────────────────
  function askPrompt(): string {
    const one = g().ask;
    const text = one === 'kind' ? say.askKindAr : one === 'licence' ? say.askLicenceAr : one === 'work' && search().place ? say.askOtherWorkAr(f())
      : one === 'work' || one === 'years' || one === 'place' ? say.askAr([one], f()) : say.askAr(missing(), f());
    return g().greeted ? text : `${hello()}\n\n${text}`;
  }
  function prompt(): string | null {
    if (!begin() || !owns() || s().fieldPick) return null;
    const state = g();
    switch (state.step) {
      case 'ask': return askPrompt();
      case 'closed': return say.closedPromptAr(f());
      case 'confirm': return say.confirmPromptAr(f());
      case 'jobs': return say.jobsPromptAr(state.jobs?.length ?? 0, !!state.farther, f());
      case 'why': return state.ask === 'place' ? say.askOtherPlaceAr(f()) : state.ask === 'salary' ? say.askSalaryAr(f()) : state.ask === 'work' ? say.askOtherWorkAr(f()) : say.whyPromptAr(f());
      case 'none': return say.nonePromptAr(f(), g().nudge?.kind === 'watch');
      case 'offer': return say.offerPromptAr(f());
      case 'plans': return say.plansPromptAr(f());
      case 'method': return s().stage === 'refused' ? say.refusedPromptAr(f()) : say.methodPromptAr(f());
      case 'questions': return question();
      case 'together': return say.togetherPromptAr(f());
      case 'old_cv': return say.oldCvAr(f());
      default: return null;
    }
  }
  /** The whole message again: after an hour with the staff, or when a reply never left. */
  async function again(): Promise<string | null> {
    const text = begin() ? await full() : null;
    if (text) asked.add(text);
    return text;
  }
  async function full(): Promise<string | null> {
    if (!owns()) return null;
    const { step, jobs, chosen, farther } = g();
    if (step === 'confirm') return confirmText();
    if (step === 'jobs' && jobs?.length) return jobsText(jobs, !!farther);
    if (step === 'offer' && chosen) { const terms = await c.offerTerms(); if (terms) return say.offerAr(chosen, terms, f()); }
    if (step === 'method' && s().stage !== 'refused') return say.methodAr(!!s().cvParts.length, f());
    if (step === 'together') return say.togetherAr(!f(), f());
    if (step === 'closed') return say.closedAr(g().closed ?? null, [], f());
    return prompt();
  }
  /** Which question is on the screen: the same one sent twice keeps the proof that its first copy arrived. */
  function stamp(replies: readonly OutboundReply[], at: Pick<QuestionDispatch, 'atMs' | 'inboundId'>): void {
    if (!active()) return;
    if (replies.some(r => r.kind === 'text' && r.text.includes(hello().split('\n')[1]))) { g().greeted = true; c.event('started'); }
    if (!owns()) return;
    const waits = prompt(), index = replies.map(r => r.kind === 'text' && ([...asked].some(text => r.text.endsWith(text)) || !!waits && r.text.endsWith(waits))).lastIndexOf(true);
    if (index < 0) return;
    const { step, ask: one, jobs, chosen, cv, question: before } = g(), js = search();
    const version = [step, one, jobs?.[0]?.vacancyId, step === 'jobs' ? null : chosen?.vacancyId, cv?.jobs.length, step === 'confirm' && [js.field?.roleId ?? js.field?.track, js.place?.governorate, g().years].join('/')].map(part => part ?? '').join(':');
    g().question = { ...resentQuestion({ ...at, index }, before?.version === version ? before : null), version };
  }
  /** The same question for the send queue (open-ask.ts), after `stamp`. A summary, a list of questions and the ways to go on are asked as a whole:
   * none of their lines is an answer that would be missed. */
  function openAsk(text: string): OpenAsk | null {
    if (!owns() || !g().question) return null;
    const { step, cv } = g(), put = (one: string): string => f() ? say.forWomanAr(one) : one;
    const whole = step === 'confirm' ? confirmText() : step === 'together' ? say.togetherAr(!f(), f()) : step === 'method' && s().stage !== 'refused' ? say.methodAr(!!s().cvParts.length, f()) : null;
    const short = prompt(), two = step === 'ask' && text.includes(say.TWO_LEFT) ? text.slice(text.lastIndexOf(say.TWO_LEFT)) : null;
    const found = [whole, two, short].find(one => one && text.endsWith(put(one)));
    // It asks, in words that belong to the answer above: it stands for a newer question and nothing of it is cut.
    if (!found) return [...asked].some(one => text.endsWith(one) || text.endsWith(put(one))) ? { topic: 'inside', at: text.length, weight: 1 } : null;
    const version = consentNoticeVersion(text);
    const topic = version !== null || step === 'method' && s().stage !== 'refused' ? 'consent' : ['guided', step, g().ask ?? '', cv?.jobs.length ?? ''].join(':');
    // «شغلك ومحافظتك إيه؟» and «في أنهي محافظة؟» are one step and two questions: the words decide.
    return { topic, at: text.length - put(found).length, weight: !whole || found === whole ? 2 : 1, version: version ?? askHash(put(found)) };
  }
  /** They wrote this before our last question reached them: a reply waits 15 to 80 seconds for its turn on the number. */
  function unseen(): boolean {
    const q = g().question;
    return !!q && !!c.message && !c.message.quotedRef && lastSeenAt(q, c.message.atMs) === null && c.now - q.atMs < EARLY_MS;
  }
  /** So it answers nothing: passed over, the question is on its way. With no word yet that it was sent, only for a minute after the first: that proof may be late. */
  function early(): boolean {
    const q = g().question;
    if (!q || !unseen() || q.sentAtMs == null && g().earlyFor === q.atMs && c.now - q.atMs >= 60_000) return false;
    g().earlyFor = q.atMs; c.silent(); return true;
  }
  /** What the search goes by. The same before and after a message: it said nothing new. */
  const facts = (): string => { const { field, any, place, remoteOnly, excluded, languages, arabicOnly } = search(), { years, age, degree, licence, minSalary } = g();
    return JSON.stringify([field, any, place, remoteOnly, excluded, languages, arabicOnly, years, age, degree, licence, minSalary, s().avoid]); };
  let before: string | null = null;
  const nothingNew = (): boolean => facts() === before;
  /** What they say of their own age and degree counts at every step (#182), whatever else the message says and before a model puts it in other words: «الأولى كويسة بس سني 17»
   * became a bare «1». In the CV questions `take` hears the answers. */
  function remember(text: string): void {
    if (!begin() || !owns()) return;
    before ??= facts();
    const state = g(), { step, cv: data } = state;
    if (c.entitled() || step === 'pay' || step === 'done' || grammar.looksLikeJobPost(text) && !grammar.seeksWork(text)) return;
    if (minor() && hear.wasYears(text, s().toldAge ?? who().age!)) { delete s().toldAge; delete state.age; if (data) delete data.age; }
    // «سني 16 ادفع ازاي» in the middle of the questions: only what names itself an age, or what they say when it is the question. The rest is their answer.
    if (step === 'questions' || step === 'old_cv') {
      const told = hear.labelledAge(text), here = told ?? hear.myAge(text) ?? (step !== 'questions' ? null : state.ask === 'age' ? hear.youngFirst(text)
        : (state.ask ?? 'name') === 'name' && text.includes('\n') ? text.split('\n').map(line => /^\D*\d{2}\D*$/u.test(line) ? hear.youngFirst(line) : null).find(one => one !== null) ?? null : null);
      if (here !== null) s().toldAge = here; if (told !== null) cv().age = told; return;
    }
    const lines = step === 'together' ? text.split('\n') : [text];
    const was = s().toldAge ?? who().age, age = lines.map(line => hear.ageNow(line, was) ?? (step === 'together' ? hear.listedAge(line, c.now) : null)).find(one => one !== null), degree = lines.map(line => hear.saidDegree(line)).find(one => one !== null);
    if (age != null) { s().toldAge = state.age = age; if (data?.age !== undefined) data.age = age; }
    if (degree != null) state.degree = degree;
  }
  const who = (): { age?: number; degree?: Degree } => { const { age, degree, cv: data } = g(); return { age: data?.age ?? age, degree }; };
  const keepNote = (text: string): void => { cv().notes = [...cv().notes ?? [], text.slice(0, 2000)].slice(-12); };
  const minor = (): boolean => !c.entitled() && (s().toldAge ?? who().age ?? 18) < 18;
  /** Under 18 nothing is sold and no list is shown: how to apply comes with the subscription (#185). Another age they say opens the search again. */
  function tooYoung(said = c.message?.text.trim()): void {
    const state = g();
    // Their answers stay, for the day they say another age.
    if (state.step === 'together' && said) keepNote(said);
    const listed = new Set([...state.jobs ?? [], ...state.chosen ? [state.chosen] : []].map(job => job.vacancyId)); state.seen = (state.seen ?? []).filter(id => !listed.has(id));
    delete state.jobs; delete state.chosen; state.nudge = null; next('none'); c.tooYoung();
  }
  /** An ad that turns this person away. Whoever paid keeps the job they paid to reach. */
  const misfit = (jobs: readonly GuidedJob[]): boolean => !c.entitled() && jobs.some(({ ad }) => !personFits(ad, who()));

  // ── before the jobs ───────────────────────────────────────────────────────
  interface Heard { field?: JobSearch['field']; place?: JobSearch['place']; years?: number; age?: number; degree?: Degree; licence?: NonNullable<GuidedState['licence']>; salary?: number;
    any?: true; home?: true; abroad?: true; closed?: string | null; out?: true }
  function listen(text: string): Heard {
    if (grammar.looksLikeJobPost(text) && !grammar.seeksWork(text)) return {};
    const heard: Heard = {}, one = g().ask, js = search(), choices = { ...searchChoices(text), place: hear.saidPlace(text).place ?? undefined }, out = c.hearWishes(text);
    if (choices.field) heard.field = choices.field;
    else if (one === 'kind' || js.field?.track === 'engineering' && !js.field.roleId) {
      const kind = searchChoices(`مهندس ${text}`).field;
      if (kind?.track === 'engineering' && kind.roleId) heard.field = kind;
    }
    // «شغل في مصر» after they named their city is no other place.
    if (choices.place && (!js.place || choices.place.governorate || choices.place.metro || !/(?:^| )(?:في|ف|داخل|جوه|جوا) مصر(?: (?!كلها)|$)/u.test(normalizeLoose(text)))) heard.place = choices.place;
    if (choices.abroad) heard.abroad = true;
    if (grammar.homeJob(text)) heard.home = true;
    const licence = hear.saidLicence(text, one === 'licence'), salary = hear.saidSalary(text, one === 'salary'), age = hear.saidAge(text), degree = hear.saidDegree(text);
    const years = one === 'licence' || one === 'salary' ? null : hear.saidYears(text, one === 'years') ?? (g().years === undefined && (!one && g().step === 'ask' || g().step === 'confirm' && grammar.menuChoice(text) === null) ? hear.listedYears(text) : null);
    if (licence) heard.licence = licence;
    if (salary !== null) heard.salary = salary;
    if (age !== null) heard.age = age;
    if (degree !== null) heard.degree = degree;
    if (years !== null) heard.years = years;
    if (!heard.field && hear.clinicDesk(text)) heard.field = { track: 'hr_admin', roleId: 'adm_reception' };
    const askedForWork = g().step === 'ask' && !js.field && !js.any || g().step === 'why' && one === 'work' || g().step === 'closed';
    if (!heard.field && c.closedJob()) heard.closed = c.closedJob();
    else if (!heard.field && (outsideCurrentFields(text) || askedForWork && !heard.home && hear.closedJob(text))) heard.closed = hear.closedField(text);
    else if (!heard.field && (anyWork(text) || starter(text) && !js.field)) heard.any = true;
    if (out) heard.out = true;
    return heard;
  }
  const samePlace = (place: JobSearch['place']): boolean => { const at = search().place; return !!at && at.governorate === place.governorate && at.metro === place.metro; };
  const heardWork = (h: Heard): boolean => !!(h.field || h.place || h.any || h.home || h.salary !== undefined || h.licence || h.out);
  function apply(h: Heard, text: string): void {
    const st = s(), js = { ...search() }, state = g(), { excluded, languages, arabicOnly } = searchChoices(text);
    if (h.field) {
      if (js.field && js.field.track !== h.field.track) delete state.licence;
      js.field = h.field; delete js.any;
    } else if (h.any) { js.any = true; delete js.field; }
    if (h.place) { if (!samePlace(h.place)) delete state.near; js.place = h.place; delete js.remoteOnly; }
    if (h.home) js.remoteOnly = true;
    const left = [...new Set([...js.excluded ?? [], ...excluded ?? [], ...c.turnedDown()?.tracks ?? []])].filter(track => track !== h.field?.track);
    if (left.length) js.excluded = left; else delete js.excluded;
    if (js.field && left.includes(js.field.track)) { delete js.field; js.any = true; }
    if (languages) js.languages = [...new Set([...js.languages ?? [], ...languages])];
    if (arabicOnly) js.arabicOnly = true;
    st.jobSearch = js;
    if (h.years !== undefined) state.years = h.years;
    if (h.age !== undefined) s().toldAge = state.age = h.age;
    if (h.degree !== undefined) state.degree = h.degree;
    // «20 سنة», then «خبرة 20 سنة»: the first was no age either.
    if (state.age !== undefined && state.years !== undefined && state.age - state.years < 10) { if (h.age !== undefined && h.years === undefined) delete state.years; else delete state.age; }
    if (h.licence) state.licence = h.licence;
    if (h.salary !== undefined) state.minSalary = h.salary;
    delete state.closed;
    if (!state.routed && (h.field || h.place || h.any)) { state.routed = true; c.event('routed_job'); }
  }
  /** The next thing the search needs, or the data to confirm. */
  async function advance(lead = '', straight = false): Promise<void> {
    const js = search(), state = g(), need = missing(), told = state.told ?? [];
    c.go('job_search');
    const intro = (body: string): string => [state.greeted ? '' : hello(), lead, body].filter(Boolean).join('\n\n');
    if (need.length) {
      const one = need.length === 1 ? need[0] : undefined;
      if (need.includes('years') && need.length < 3) tell('years');
      next('ask', one);
      ask(intro(need.length === 3 ? say.askAr(need, f()) : [say.understoodAr(knownAr()), one === 'work' && state.years === 0 ? say.askOtherWorkAr(f()) : say.askAr(need, f())].filter(Boolean).join('\n'))); return;
    }
    const kind = js.field?.track === 'engineering' && !js.field.roleId && !told.includes('kind') ? 'kind' as const
      : js.field?.track === 'driving' && js.field.roleId !== 'drv_delivery' && !state.licence && !told.includes('licence') ? 'licence' as const : null;
    if (kind) { tell(kind); next('ask', kind); ask(intro(kind === 'kind' ? say.askKindAr : say.askLicenceAr)); return; }
    if (straight) { await runSearch(lead); return; }
    next('confirm'); ask(intro(confirmText()));
  }
  const confirmText = (): string => say.confirmAr(workAr(), placeAr() ?? '', yearsAr(), search().field?.track === 'driving' ? g().licence ?? null : null, f());
  function toClosed(field: string | null): void {
    // Not the work they named before: «فهمت: عامل بوفيه. للأسف المجال ده لسه مش عندي» was said of a field that is searched.
    const about = [yearsAr(), whereAr()].filter((one): one is string => !!one), lead = g().greeted ? '' : hello() + '\n\n';
    if (field) g().closed = field; else delete g().closed;
    c.event('outside_field'); c.go('job_search'); next('closed');
    ask(lead + say.closedAr(field, about, f()));
  }

  // ── the list ──────────────────────────────────────────────────────────────
  const jobsText = (jobs: readonly GuidedJob[], far: boolean): string => say.jobsAr(jobs, far ? { work: workAr(), where: whereAr() ?? 'في مكانك' } : null, f());
  async function find(): Promise<{ jobs: GuidedJob[]; far: boolean; query: JobSearch } | null> {
    const query = c.searchQuery(search()), { seen, years, licence, minSalary } = g(), { age, degree } = who();
    if (!query) return null;
    const items = await c.service('suggestJobs', () => c.services.suggestJobs?.(query, null, { exclude: seen ?? [], ...(years !== undefined ? { years } : {}),
      ...(age !== undefined ? { age } : {}), ...(degree !== undefined ? { degree } : {}), ...(licence ? { licence } : {}), ...(minSalary ? { minSalary } : {}) }) ?? null, null);
    if (g().near && items?.[0]?.elsewhere) return { query, far: false, jobs: [] };
    return items && { query, far: !!items[0]?.elsewhere, jobs: items.flatMap(({ found, titleAr, employerAr, placeAr: at, onlyFor }) => found
      ? [{ ...found, titleAr, employerAr, placeAr: at, ...(onlyFor ? { onlyFor } : {}) }] : []) };
  }
  async function runSearch(lead = ''): Promise<void> {
    if (minor()) { tooYoung(); return; }
    if (!c.searchQuery(search())) { await advance(lead); return; }
    const result = await find();
    c.go('job_search');
    if (!result) { next('confirm'); ask([lead, say.searchDownAr(f())].filter(Boolean).join('\n\n')); return; }
    const { jobs, far, query } = result;
    c.event('jobs_listed', { field: query.any ? 'any' : query.field.track, count: jobs.length, remote: !!query.remoteOnly, elsewhere: far, guided: true });
    if (!jobs.length) {
      delete g().jobs; next('none');
      // Under 18 almost every ad is for somebody older: said, so «مفيش إعلان» is not a riddle.
      if (!lead && (who().age ?? 18) < 18) lead = say.ageAppliedAr;
      ask([lead, say.noneAr(query.any ? 'شغل' : workAr(), whereAr(), !!g().seen?.length, f())].filter(Boolean).join('\n\n')); return;
    }
    show(jobs, far, lead);
  }
  function show(jobs: GuidedJob[], far: boolean, lead: string): void {
    const state = g();
    state.jobs = jobs; state.seen = [...new Set([...state.seen ?? [], ...jobs.map(job => job.vacancyId)])].slice(-30);
    if (far) state.farther = true; else delete state.farther;
    c.go('job_search'); next('jobs');
    ask([lead, jobsText(jobs, far)].filter(Boolean).join('\n\n'));
  }
  /** «الأولى مناسبة بس السن 42», the ad: up to 30. The ads that turn them away go, the others on their screen may come back; the search itself leaves out what does not take
   * them, so nothing is marked as seen for it: an age they correct brings it back. */
  async function refit(also = ''): Promise<void> {
    const { jobs = [], seen, chosen } = g(), all = chosen ? [...jobs, chosen] : jobs, { age } = who(), listed = new Set(all.map(job => job.vacancyId));
    const lead = [all.some(({ ad }) => !personFits(ad, { age })) ? say.ageAppliedAr : 'تمام.', also].filter(Boolean).join('\n\n');
    if (chosen && misfit([chosen])) delete g().chosen;
    s().awaiting = null; s().offerQuestion = null;
    g().seen = seen?.filter(id => !listed.has(id)); await advance(lead, true);
  }
  /** Nobody pays for a job whose own ad turns them away. Not for somebody who has the account on their screen or paid already. */
  async function turnedAway(): Promise<boolean> {
    const { chosen, step } = g();
    if (minor() && step !== 'pay') { tooYoung(); return true; }
    if (!chosen || step === 'pay' || !misfit([chosen])) return false;
    await refit(); return true;
  }
  async function choose(job: GuidedJob): Promise<void> {
    const st = s(), state = g();
    if (minor()) { tooYoung(); return; }
    if (misfit([job])) { await refit(); return; }
    c.forgetTerms(); state.chosen = job;
    // The offer below names the week: a month picked for the job before it would ask for another sum.
    if (st.payment && !st.payment.awaitingReceipt) st.payment = null;
    st.wantedField = { track: job.track, roleId: job.roleId };
    st.preview = { status: 'shown', atMs: c.now, vacancyIds: (state.jobs ?? [job]).map(one => one.vacancyId) };
    st.offerQuestion = null; st.awaiting = null; c.go('paywall'); next('offer');
    c.event('job_chosen', { vacancyId: job.vacancyId, track: job.track });
    const terms = await c.offerTerms();
    if (!terms) { await c.handoff('subscribe', undefined, true); return; }
    ask(say.offerAr(job, terms, f())); c.event('pitch_sent');
  }
  /** The list was from another governorate and they cannot go there. Nothing is asked again: what is true, and what they can do. */
  function tooFarAway(): void {
    g().near = true; c.go('job_search'); s().awaiting = null; next('none');
    ask(say.noneAr(search().field ? workAr() : 'شغل', whereAr(), false, f()));
  }
  /** «بعيد», «في محافظتي», «ما ينفعش القاهرة», with no new place of their own. */
  const cannotGo = (text: string): boolean => { const { place, refused } = hear.saidPlace(text);
    return (hear.tooFar(text) || refused || grammar.nearMe(text) || refusesPlace(text)) && (!place || samePlace(place)) && !searchChoices(text).field; };
  /** They want to hear about a new post: one look a day. */
  const watch = (): void => { next('none'); g().nudge = { kind: 'watch', dueAtMs: cairoAt(nextCairoYmd(businessYmd(c.now)), '11:00'), untilMs: c.now + WATCH_DAYS * DAY_MS }; c.reply(say.watchingAr); };
  const toWhy = (): void => { c.go('job_search'); s().awaiting = null; next('why'); ask(say.whyAr(f())); };
  /** New words about the work, the place or the pay: the next list follows them. */
  const noHousing = (text: string): string => hear.alsoWantsHousing(text) ? say.notSearchedAr(false) : '';
  async function searchAgain(text: string): Promise<boolean> {
    const h = listen(text);
    if (h.closed !== undefined && !h.field) { toClosed(h.closed); return true; }
    if (h.abroad && !h.place) { ask(`بدوّر في مصر بس.\n\n${prompt()}`); return true; }
    if (h.place && samePlace(h.place) && g().farther && !h.field && g().step !== 'ask') g().near = true;
    const late = unseen(), wrong = misfit(g().jobs ?? []);
    if (!heardWork(h) && !wrong) {
      if (h.age === undefined && h.years === undefined && h.degree === undefined) return false;
      apply(h, text); s().unknownCount = 0;
      // Nothing was found for the age they gave first: another one is another search.
      if (g().step === 'none' && !nothingNew()) { await advance('', true); return true; }
      ask(`${await askedAr(text) ?? 'تمام.'}\n\n${prompt()}`); return true;
    }
    apply(h, text); s().unknownCount = 0;
    if (late && nothingNew() && early()) return true;
    // The list they never saw gives way to the new one, and its jobs may be in it.
    if (late && g().step === 'jobs') { const lost = new Set(g().jobs?.map(job => job.vacancyId)); g().seen = g().seen?.filter(id => !lost.has(id)); }
    if (wrong) await refit(noHousing(text)); else await advance(noHousing(text), true);
    return true;
  }
  /** The fixed answer to what people ask before they agree (no model may read it yet). A field, a place or a pay in the same words is a search. */
  async function askedAr(text: string): Promise<string | null> {
    if (grammar.trustQuestion(text) || grammar.asksIfBot(text)) return null;
    const early = grammar.earlyQuestion(text), kind = hear.asked(text);
    if (early === 'office' && hear.adQuestion(text) !== 'contact' || early === 'licence') return copy.EARLY_ANSWERS[early];
    if (kind && !heardWork(listen(text))) return say.askedAr(kind, ['in_parts', 'refund', 'few_jobs'].includes(kind) ? await c.offerTerms() : null, !!g().chosen, f());
    return early === 'age' && (hear.isQuestion(text) || /ينفع/u.test(text)) ? copy.EARLY_ANSWERS.age : null;
  }
  /** «عايز شغل في الجيزة بمرتب كام» under a list from Cairo is a search, no question about the list. */
  const newWish = (text: string): boolean => { if (!hear.wishesForWork(text)) return false; const { field, place } = listen(text), js = search();
    return !!place && !samePlace(place) || !!field && (field.track !== js.field?.track || field.roleId !== js.field?.roleId) && hear.pickedJob(text.replace(/[?؟]/gu, ' '), g().jobs ?? []) === null; };
  function aboutAds(text: string): string | null {
    const kind = hear.adQuestion(text), { jobs = [], chosen, step } = g();
    if (!kind || newWish(text)) return null;
    if (kind === 'contact') return say.howToApplyAr(f());
    if (kind === 'payer') return null;
    const one = hear.pickedJob(text.replace(/[?؟]/gu, ' '), jobs), named = one && one !== 'many' ? one : null;
    const about = step === 'offer' && chosen && (!named || named.named) ? [chosen] : named ? [jobs[named.at]] : jobs;
    // «ممكن رقم واحد اعرف المكان فين بالظبط والتفاصيل»: all of it.
    if (named && /تفاصيل/u.test(text)) return say.jobBlockAr(jobs[named.at], named.at, jobs.length === 1);
    return about.length ? say.adAnswerAr(kind, about) : null;
  }

  // ── orders and the consent ────────────────────────────────────────────────
  async function order(kind: 'cv' | 'linkedin'): Promise<void> { await c.handoff(kind === 'cv' ? 'cv_request' : 'linkedin_request', say.orderAr(kind)); }
  async function toMethod(lead = 'تمام.'): Promise<void> {
    const st = s(); st.awaiting = null; st.offerQuestion = null;
    if (st.consent && !erasureActive(st)) { await resume(lead); return; }
    c.go('consent'); next('method'); c.event('consent_asked');
    ask([lead, say.methodAr(!!st.cvParts.length, f())].filter(Boolean).join(' '));
  }
  /** They agreed before: go on from the first question without an answer. */
  async function resume(lead = ''): Promise<void> {
    const state = g();
    if (state.ready) { await toPay(); return; }
    state.cv ??= { jobs: [] }; c.go('awaiting_cv');
    if (state.method === 2) next('together'); else if (state.method === 3 && !state.at) next('old_cv'); else next('questions', state.at ?? 'name');
    ask([lead, state.method === 2 && !state.cv.notes?.length ? say.togetherAr(!f(), f()) : prompt()].filter(Boolean).join('\n'));
  }
  /** Called by the engine once the consent is on record. */
  async function consented(): Promise<void> {
    const state = g(), { age, chosen } = state, st = s();
    state.cv = { jobs: [], ...(age !== undefined ? { age } : {}) }; st.cvDraft = null;
    st.wantedField = chosen ? { track: chosen.track, roleId: chosen.roleId } : st.wantedField ?? search().field ?? null;
    await collect(state.method ?? 1);
  }
  async function collect(method: 1 | 2 | 3, lead = ''): Promise<void> {
    const state = g(); state.method = method; state.cv ??= { jobs: [] };
    c.event('guided_method', { method }); c.go('awaiting_cv');
    if (method === 2) { next('together'); ask([lead, say.togetherAr(!f(), f())].filter(Boolean).join('\n\n')); return; }
    if (method === 3) {
      next('old_cv');
      if (s().cvParts.length) await c.runExtraction(); else ask(say.oldCvAr(f()));
      return;
    }
    s().fieldPick = false; next('questions', 'name'); state.at = 'name';
    ask([lead, question()].filter(Boolean).join('\n\n'));
  }
  /** Their file could not be read on the free attempts: the same data, asked in the chat. */
  const readRefused = async (): Promise<void> => { s().cvParts = []; await collect(1, say.unreadCvAr); };

  // ── the data of the CV ────────────────────────────────────────────────────
  const cv = (): GuidedCv => g().cv ??= { jobs: [] };
  const known = (): GuidedAsk[] => g().age !== undefined ? ['age'] : [];
  const question = (): string => say.questionAr(g().ask ?? 'name', cv(), known(), f());
  const closing = (): GuidedAsk => f() || cv().military ? 'phone' : 'military';
  function following(one: GuidedAsk, added: boolean): GuidedAsk | null {
    switch (one) {
      case 'name': return known().includes('age') ? 'home' : 'age';
      case 'age': return 'home';
      case 'home': return 'education';
      case 'education': return 'job';
      case 'job': case 'more': return added ? 'lasted' : closing();
      case 'lasted': return 'duties';
      case 'duties': return cv().draft ? 'check' : cv().jobs.length >= MAX_JOBS ? closing() : 'more';
      case 'check': return cv().jobs.length >= MAX_JOBS ? closing() : 'more';
      case 'military': return 'phone';
      default: return null;
    }
  }
  /** `again`: unreadable the first time. `false`: a no («أول مرة», «لأ»). */
  async function take(one: GuidedAsk, lines: string[], retried: boolean): Promise<{ left: string[]; added?: boolean } | 'again'> {
    const data = cv(), first = lines[0], left = lines.slice(1), value = normalizeLoose(first), last = data.jobs.at(-1);
    switch (one) {
      case 'name': {
        while (left.length && !/\d/u.test(left[0]) && first.split(/\s+/u).length < 2 && lines.length > 1) { lines = [`${lines[0]} ${left.shift()}`, ...left]; break; }
        const name = hear.nameIn(lines[0]);
        if (!retried && name.split(' ').length < 2 || name.length < 2 || hear.notAName(name)) return 'again';
        data.name = name.slice(0, 80); return { left };
      }
      case 'age': {
        const age = hear.saidAge(first, true, c.now);
        if (age === null) return retried ? { left } : 'again';
        data.age = age; s().toldAge = age; return { left };
      }
      case 'home': {
        if (hear.saysNothing(first) || !retried && !customerPlace(lines.join(' ')).place) return 'again';
        const place = left.length && customerPlace(left[0]).place && !/\d/u.test(left[0]) ? left.shift() : null;
        data.home = [first.trim(), place].filter(Boolean).join('، ').slice(0, 120); return { left };
      }
      case 'education': {
        if (hear.saysNothing(first) || !retried && !hear.namesStudy(lines.join(' '))) return 'again';
        const year = left.length && /^\D{0,12}(?:19|20)\d\d\D{0,6}$/u.test(left[0]) ? left.shift() : null;
        data.education = [first.trim(), year].filter(Boolean).join('، ').slice(0, 200); return { left };
      }
      case 'job': case 'more': {
        if (hear.neverWorked(first) || grammar.firstJob(first) || grammar.yesNo(first) === 'no' || starter(first) || hear.wantsNone(first)
          || /^(?:اول مره|دي اول مره|لا\S? ?(?:اول مره|مشتغلتش|لسه|خالص|كفايه|بس كده|شكرا)?|مفيش(?: \S+){0,2}|بس كده|خلاص|كفايه)$/u.test(value)) return { left: [], added: false };
        if (hear.saysNothing(first)) return 'again';
        data.jobs.push({ work: first.replace(/^\s*(?:ايوه|أيوه|اه|آه|نعم)[\s،,]+/u, '').trim().slice(0, 160) }); return { left, added: true };
      }
      case 'lasted': {
        if (!hear.namesTime(first) && (!retried || hear.saysNothing(first))) return 'again';
        if (last) last.lasted = first.trim().slice(0, 80);
        return { left };
      }
      case 'duties': {
        if (!last) return { left: [] };
        const text = lines.join('\n');
        if (hear.writeItForMe(text) || grammar.yesNo(text) === 'no') {
          const drafted = await c.service('writeDuties', () => c.services.writeDuties?.({ work: last.work, ...(last.lasted ? { lasted: last.lasted } : {}) }, { pool: c.pool }) ?? null, null);
          if (drafted) data.draft = drafted;
          return { left: [] };
        }
        if (hear.saysNothing(text)) return 'again';
        last.duties = text.split(/\n|•|[،,؛;](?=\s*\p{L})/u).map(line => line.replace(/^[\s\d.)\-–*]+/u, '').trim()).filter(line => line.length > 2).slice(0, 8).map(line => line.slice(0, 200));
        return { left: [] };
      }
      case 'check': {
        const draft = data.draft ?? [], text = lines.join(' ');
        const all = grammar.menuChoice(text) === 1 || grammar.isAcknowledgement(text) || grammar.yesNo(text) === 'yes' || /^(?:(?:اه|ايوه|ايوا|نعم) )?(?:كله|كلها|كلهم)(?: (?:حصل\S*|صح|صحيح|مظبوط\S*|تمام|عملت\S*))?$|^(?:صح كده|مظبوط|مظبوطه|صح|صحيح)$/u.test(value);
        const struck = all ? [] : hear.struckLines(text, draft);
        if (!all && !struck.length && hear.denies(text) && !retried) return 'again';
        const kept = draft.filter((_, i) => !struck.includes(i));
        // Nothing we can point at, twice: a line they may not have done is worse than no line.
        if (last && (all || struck.length || !hear.denies(text))) last.duties = [...kept, ...(!all && !struck.length && text.length > 5 && !hear.saysNothing(text) ? [text.slice(0, 200)] : [])];
        delete data.draft;
        if (struck.length) lead = say.removedAr;
        return { left: [] };
      }
      case 'military': {
        const status = hear.saidMilitary(lines.join(' '));
        if (!status) return retried ? { left: [] } : 'again';
        if (status === 'not_applicable') s().heardGender = 'female';
        data.military = status; return { left };
      }
      case 'phone': {
        const typed = parseContactDetails(lines.join(' ')).phone;
        const same = !typed && (grammar.menuChoice(first) === 1 || grammar.yesNo(first) === 'yes' || /(?:^| )(?:ده|دا|دة|نفسه|نفس|واتساب|الواتساب|واتس|هو)(?: |$)/u.test(value));
        const phone = typed ?? (same ? await c.service('customerPhone', () => c.services.customerPhone?.() ?? null, null) : null);
        if (!phone) return retried ? { left: [] } : 'again';
        data.phone = phone; return { left: [] };
      }
      default: return { left: [] };
    }
  }
  let lead = '';
  async function answer(text: string): Promise<void> {
    let lines = text.split('\n').map(line => line.trim()).filter(Boolean);
    const misses = s().unknownCount; s().unknownCount = 0; lead = '';
    while (lines.length) {
      const one = g().ask ?? 'name', retried = !!g().retried, got = await take(one, lines, retried);
      if (got === 'again') {
        if (await turnedAway()) return;
        const text = (say.againAr[one] ?? (() => question()))(f());
        // Twice the same hint, then a person.
        if (retried) { s().unknownCount = misses; asked.add(text); await c.unknown(text, FUNNEL_LIMITS.unknownBeforeSearchHandoff); return; }
        g().retried = true; ask(text); return;
      }
      delete g().retried; c.event('guided_answer', { ask: one });
      const after = following(one, !!got.added);
      if (!after) { await complete(); return; }
      g().before = one; g().ask = after; g().at = after;
      const studied = one === 'education' ? hear.saidDegree(cv().education ?? '', true) : null;
      if (studied !== null) g().degree = studied;
      lines = got.left;
    }
    // Before the money: the job they chose turns them away. Another one, and the questions go on from here.
    if (await turnedAway()) return;
    ask([lead, question()].filter(Boolean).join('\n'));
  }
  /** Several answers in one message with «17» among them: the others are taken first, for the day they say another age. */
  async function stopMinor(text: string): Promise<void> {
    const { step, ask: one = 'name' } = g(), lines = text.split('\n').filter(line => line.trim());
    if (step !== 'questions' || lines.length < 2 || aside(text)) { tooYoung(text); return; }
    const rest = ['name', 'age'].includes(one) ? lines : lines.filter(line => hear.labelledAge(line) === null && hear.myAge(line) === null);
    if (rest.length) await answer(rest.join('\n')); else tooYoung(text);
  }
  /** What they typed while the next question was still on its way belongs to the one before it. */
  function addToLast(text: string): boolean {
    const data = cv(), before = g().before, more = text.trim(), last = data.jobs.at(-1);
    if (!before || !OPEN_ASKS.includes(g().ask ?? 'name') && (g().ask !== 'age' || hear.saidAge(text, true, c.now) !== null)) return false;
    if (before === 'name' && data.name) data.name = `${data.name} ${more}`.slice(0, 80);
    else if (before === 'home' && data.home) data.home = `${data.home}، ${more}`.slice(0, 120);
    else if (before === 'education' && data.education) data.education = `${data.education}، ${more}`.slice(0, 200);
    else if (['job', 'more'].includes(before) && last) last.work = `${last.work}، ${more}`.slice(0, 200);
    else if (before === 'duties' && last?.duties) last.duties = [...last.duties, more.slice(0, 200)].slice(0, 8);
    else return false;
    return true;
  }
  /** Not an answer: a person, money, privacy, a goodbye or a question of their own. */
  function aside(text: string): boolean {
    const one = g().ask, no = grammar.yesNo(text) === 'no' || grammar.menuChoice(text) !== null;
    if (grammar.humanHandoffRequest(text) || grammar.privacyRequest(text, false) || grammar.dataQuestion(text) || grammar.paidUs(text) || grammar.paymentClaim(text) || grammar.refundOrCancel(text)
      || grammar.asksHowToPay(text) || grammar.asksWhereToPay(text) || grammar.asksIfBot(text) || grammar.trustQuestion(text)) return true;
    if (no) return false;
    // A greeting, a thanks or an OK is not their name nor their address.
    if (grammar.isGreeting(text) || grammar.isCourtesy(text) && !(one === 'check' && grammar.isAcknowledgement(text)) || one !== 'duties' && grammar.looksLikeJobPost(text) || grammar.gmailConnectRequest(text) || grammar.gmailHelpRequest(text)) return true;
    if (grammar.comesLater(text) || grammar.waits(text)) return true;
    if (grammar.refusesTheTool(text) || grammar.leaves(text) && (one !== 'job' && one !== 'more' || /مش (?:عايز|عاوز|ه?[اك]?كمل|مكمل)/u.test(normalizeLoose(text))) || grammar.complaintRequest(text)) return true;
    return hear.isQuestion(one === 'name' ? hear.plainNames(text) : text) && !(one === 'duties' && hear.writeItForMe(text)) || grammar.paywallIntent(text) === 'price' && text.length < 40;
  }
  async function complete(): Promise<void> {
    const st = s(), data = cv(), state = g(), js = search();
    const at = data.home ? customerPlace(data.home).place : null, place = at ?? js.place ?? { governorate: null, metro: null };
    const field = state.chosen ? { track: state.chosen.track, roleId: state.chosen.roleId } : st.wantedField ?? js.field ?? ANY_FIELD, track = field.track;
    const same = [field, js.field].flatMap(one => one?.track === track ? namedRoles(one) : []);
    const roles = [...new Set<SanadRoleId>([...(field.roleId ? [field.roleId] : []), ...same])].filter(id => !avoidsRole(st.avoid, id));
    const all = roles.length ? roles : chosenRoles(field).length ? chosenRoles(field) : (Object.keys(SANAD_ROLES) as SanadRoleId[]).filter(id => SANAD_ROLES[id].track === track);
    const years = state.years ?? null, gender = st.heardGender ?? (data.military && data.military !== 'not_applicable' ? 'male' as const : null);
    st.profile = { track, roleIds: all.slice(0, 4), years, cityText: data.home ?? null, governorate: place.governorate, metro: place.metro, gender,
      militaryStatus: data.military ?? (gender === 'female' ? 'not_applicable' : null), nationality: null, certificates: [], skills: js.languages ?? [], currentEmployer: null,
      summaryAr: `${ROLE_LABEL_AR[all[0]]}${years ? `، خبرة ${formatYearsAr(years)}` : ''}`, facts: [] };
    st.profileDemographics = { gender, militaryStatus: st.profile.militaryStatus, nationality: null, confirmed: true };
    st.profileConfirmedAtMs = c.now; st.profileCorrections = [];
    st.cvSource = [c.textPart(cvTextAr(data, ROLE_LABEL_AR[all[0]]))]; st.cvParts = []; st.cvDraft = null;
    await ready();
  }
  /** The CV can be written now: an old CV they confirmed, or their answers. */
  async function ready(): Promise<void> {
    g().ready = true; c.event('guided_ready', { method: g().method ?? 1 });
    if (c.entitled()) { startCv(); c.reply(say.readyAr(f())); return; }
    await toPay();
  }

  // ── the payment and after it ──────────────────────────────────────────────
  async function toPay(done = true): Promise<void> {
    if (await turnedAway()) return;
    const st = s(), plan = st.payment?.plan ?? 'trial'; next('pay'); c.go('paywall'); st.awaiting = null; st.offerQuestion = null;
    const terms = await c.offerTerms(), ways = await c.waysToPay(), number = ways && sharedNumber(ways.methods);
    const text = terms && number ? say.payAr(terms, plan, number, ways.methods.length > 2, f()) : null;
    if (text && number) { c.showMethods({ text: done ? `${say.dataDoneAr}\n${text}` : text, method: number.id, either: true }, plan); return; }
    const offer = await c.paymentOffer(plan);
    if (offer) c.showMethods({ ...offer, text: done ? `${say.dataDoneAr}\n\n${offer.text}` : offer.text }, plan); else await c.handoff('subscribe', undefined, true);
  }
  /** «أدفع إزاي؟», «عايز أشترك» before the payment step. True = answered here. */
  async function wantsToPay(reason: 'payment' | 'subscribe'): Promise<boolean> {
    if (!owns()) return false;
    const { chosen, step } = g();
    s().unknownCount = 0;
    if (!chosen) ask(`${say.jobFirstAr}\n\n${prompt()}`);
    else if (reason === 'payment') await toPay(false);
    else if (step === 'offer' || step === 'plans') await toMethod();
    else ask(prompt()!);
    return true;
  }
  /** They say the money is sent: from here the receipt is what counts. */
  const paying = (): void => { if (owns()) next('pay'); };
  /** The subscription is on. True = the guided customer was told what happens now. */
  async function activated(firstList: (atMs: number | null) => string): Promise<boolean> {
    if (!active()) return false;
    const { ready: done, cv: data, chosen, step } = g();
    if (!done) {
      c.reply(say.activatedNoDataAr(data?.name));
      // Their old CV is being read, or its card waits for them.
      if (step === 'old_cv' && ['collecting', 'card', 'editing'].includes(s().stage)) c.reply(c.stagePrompt()); else await toMethod('');
      return true;
    }
    const at = await c.service('nextListTime', () => c.services.nextListTime?.(c.now) ?? null, null);
    c.reply(say.activatedAr(data?.name, chosen, firstList(at), f())); startCv(); return true;
  }
  /** The CV is built by the next tick, so the good news does not wait a minute for it. */
  function startCv(): void {
    const st = s(), data = g().cv, { governorate = null, metro = null } = st.profile ?? {};
    st.onboarding = { step: 'apply_consent', retries: 0, answers: { ...(governorate || metro ? { residency: { governorate, metro, text: (data?.home ?? '').slice(0, 80) } } : {}),
      ...(st.profile?.militaryStatus ? { militaryStatus: st.profile.militaryStatus } : {}) } };
    // Their answers are the interview; after an old CV or one long message the paid one still asks for what is missing.
    const complete = g().method === 1 && !!data?.jobs.every(job => job.duties?.length);
    st.master = { status: 'failed', version: null, hash: null, editRounds: 0, failures: 0, ...(complete ? { interviewDone: true } : {}) };
    st.outageRetry = { kind: 'master', attempt: 0, dueAtMs: c.now };
    c.go('cv_review'); next('done');
  }
  /** The CV is approved: the way to apply for the job they paid to reach. Once. */
  async function approved(): Promise<void> {
    const state = s().style === 'guided' ? s().guided : null;
    if (!state?.chosen || state.routeSent || !c.services.applyRoute) return;
    const route = await c.service<{ url: string | null; email: string | null } | null | undefined>('applyRoute', () => c.services.applyRoute!(state.chosen!.vacancyId), undefined);
    if (route === undefined) return;
    state.routeSent = true; c.reply(say.applyRouteAr(state.chosen, route, f()));
  }

  // ── a message ─────────────────────────────────────────────────────────────
  async function opening(text: string): Promise<boolean> {
    const st = s();
    // A person, trust, the price or money already paid have their own answers, with our first question under them.
    if (grammar.humanHandoffRequest(text) || grammar.trustQuestion(text) || grammar.asksIfBot(text) || grammar.paidUs(text) || grammar.complaintRequest(text)
      || grammar.privacyRequest(text, false) || grammar.paywallIntent(text) === 'price') return false;
    const intent = grammar.saysOnlyCv(text) ? null : grammar.routingIntent(text), h = listen(text);
    if (st.stage === 'new') c.event('started');
    if ((intent === 'cv' || intent === 'linkedin') && !heardWork(h) && !hear.withoutCv(text)) { await order(intent); return true; }
    if (intent === null && (grammar.refusesJob(text) || grammar.leaves(text))) { c.go('routing'); c.reply(copy.JOB_SEARCH_DONE); return true; }
    if (h.closed !== undefined && !h.field) { apply({ ...h, closed: undefined }, text); toClosed(h.closed); return true; }
    apply(h, text);
    if (h.abroad && !h.place) { c.go('job_search'); ask(`${hello()}\n\nبدوّر في مصر بس. لو يناسبك شغل هنا، ${say.askAr(missing(), f())}`); return true; }
    if (!heardWork(h) && h.years === undefined) remindGreeting();
    await advance(await askedAr(text) ?? noHousing(text)); return true;
  }
  const remindGreeting = (): void => { g().nudge = { kind: 'greeting', dueAtMs: cairoAt(nextCairoYmd(businessYmd(c.now)), '11:00') }; };
  async function turn(m: InboundMessage): Promise<boolean> {
    if (!begin() || !owns()) return false;
    if (g().nudge?.kind === 'greeting') g().nudge = null;
    if (m.kind !== 'text') return media(m);
    const text = m.text.trim();
    if (!text) return false;
    remember(text);
    if (['new', 'routing'].includes(s().stage) && !g().greeted) return opening(text);
    return hearText(text);
  }
  async function hearText(text: string): Promise<boolean> {
    before ??= facts();
    const state = g(), choice = grammar.menuChoice(text) ?? hear.saidNumber(text), yes = grammar.yesNo(text) === 'yes' || grammar.isAcknowledgement(text);
    const done = (): true => { s().unknownCount = 0; return true; };
    if (grammar.humanHandoffRequest(text) || grammar.paidUs(text) || grammar.refusesSharing(text) && !(state.step === 'method' && grammar.agreesButNotToSharing(text) === 'no')) return false;
    // «انا عندي 45 سنة ينفع؟» about a job for people up to 35: no «السن مش شرط», and no price for it.
    if (state.chosen && ['offer', 'plans', 'method', 'together'].includes(state.step) && s().stage !== 'refused' && misfit([state.chosen])) {
      if (state.step === 'together') keepNote(text); else apply(listen(text), text);
      await refit(); return done();
    }
    // A CV or a LinkedIn profile ordered in so many words, before they are giving us the data for one.
    if (!['method', 'questions', 'together', 'old_cv'].includes(state.step) && !grammar.saysOnlyCv(text)) {
      const offered = ['offer', 'plans'].includes(state.step), refuses = hear.withoutCv(text) && !grammar.lacksCv(text);
      if (!heardWork(listen(text)) && (refuses || grammar.offersCv(text))) { ask(`${!refuses ? say.cvLaterAr(offered) : offered ? say.cvInsideAr : say.cvNotNeededYetAr}\n\n${prompt()}`); return done(); }
      const intent = grammar.routingIntent(text);
      if ((intent === 'cv' || intent === 'linkedin') && !refuses && !offered) { await order(intent); return true; }
      // Their age or years in the question go to the search first (`searchAgain`).
      const h = listen(text);
      const told = h.age === undefined && h.years === undefined || offered ? await askedAr(text) : null;
      if (told) { ask(`${told}\n\n${prompt()}`); return done(); }
      // Before the offer nobody asked them for money.
      const held = grammar.holdsBack(text);
      if (!offered && !hear.paysTooLittle(text) && !heardWork(h)) {
        if (held === 'later') { c.reply(copy.LATER); return done(); }
        if (held === 'money' || held === 'after_work' || grammar.budgetObjection(text)) { ask(`${copy.EARLY_ANSWERS.no_pay}\n\n${prompt()}`); return done(); }
      }
    }
    switch (state.step) {
      case 'ask': {
        if (grammar.lacksCv(text) && !searchChoices(text).field) { ask(`${say.noCvAr}\n\n${prompt()}`); return done(); }
        const h = listen(text);
        if (h.abroad && !h.place) { ask(`بدوّر في مصر بس.\n\n${prompt()}`); return done(); }
        if (h.closed !== undefined && !h.field) { apply({ ...h, closed: undefined }, text); toClosed(h.closed); return true; }
        if (!heardWork(h) && h.years === undefined && h.age === undefined && (h.degree === undefined || nothingNew())) {
          if (choice !== null && early()) return true;
          if (hear.notSearched(text)) { ask(`${say.notSearchedAr(false)}\n\n${prompt()}`); return done(); }
          if (choice === null && (grammar.isAcknowledgement(text) || grammar.isCourtesy(text) || grammar.isGreeting(text))) return false;
          // «مش عارف» to a question that only narrows the search: go on without it.
          if ((state.ask === 'years' || state.ask === 'kind' || state.ask === 'licence') && !hear.isQuestion(text) && text.length < 40) { await advance(); return done(); }
          return false;
        }
        apply(h, text);
        if (nothingNew() && early()) return done();
        await advance(noHousing(text), !!state.jobs); return done();
      }
      case 'closed': {
        const h = listen(text);
        if (h.field || h.any) { apply(h, text); await advance('', false); return done(); }
        const said = normalizeLoose(text), pick = choice ?? (/شبكه|مواهب|سجل/u.test(said) ? 1 : grammar.saysOnlyCv(text) || /سيره/u.test(said) ? 2 : /لينك|linked/iu.test(said) ? 3 : grammar.anotherField(text) || /مجال تاني|شغل تاني/u.test(said) ? 4
          // Nothing is searched for them here, so what tells them later is the network the companies look in.
          : hear.asksToWatch(text) ? 1 : null);
        // The same trade in other words («مبيض محارة ونقاش», «مبيض محارة») is nothing new: the menu is not sent again for it.
        if (pick === null && h.closed && !hear.sameTrade(h.closed, state.closed ?? '')) { apply({ ...h, closed: undefined }, text); toClosed(h.closed); return done(); }
        // «انا في القليوبية», «٨ آلاف على الأقل» got «اكتب رقم الاختيار من 1 لـ4» time after time, and the city was asked again later: it is kept, and the next question is the work.
        if (pick === null) { apply(h, text); if (nothingNew()) return false; ask(say.askOtherWorkAr(f())); return done(); }
        if (pick > 4) return false;
        if (choice && early()) return true;
        if (pick === 1) { c.event('talent_offered'); next('ask', 'work'); ask(say.talentAr(f())); return done(); }
        if (pick < 4) { await order(pick === 2 ? 'cv' : 'linkedin'); return true; }
        next('ask', 'work'); ask(say.askOtherWorkAr(f())); return done();
      }
      case 'confirm': {
        const h = listen(text), changes = heardWork(h) || h.years !== undefined || (h.age !== undefined || h.degree !== undefined) && !nothingNew();
        if (h.closed !== undefined && !h.field && !yes) { toClosed(h.closed); return true; }
        if (changes && choice === null) {
          const late = unseen(); apply(h, text);
          if (late && nothingNew() && early()) return done();
          // They have not seen the data yet, so this is no yes to it: the data again, with what they added.
          await advance('', !late); return done();
        }
        if (choice === 1 || yes || grammar.leadingYes(text)) { if (early()) return true; await runSearch(); return done(); }
        if (hear.notSearched(text)) { ask(`${say.notSearchedAr(false)}\n\n${prompt()}`); return done(); }
        if (grammar.yesNo(text) === 'no' || /^(?:لا )?(?:غلط|مش صح|فيها غلط|مش مظبوط)$/u.test(normalizeLoose(text))) { ask(say.whatIsWrongAr(f())); return done(); }
        return false;
      }
      case 'jobs': {
        if (hear.asksToWatch(text)) { watch(); return done(); }
        if (hear.paysTooLittle(text) && !heardWork(listen(text))) { next('why', 'salary'); ask(prompt()!); return done(); }
        const jobs = state.jobs ?? [], pick = picked(text, jobs), no = hear.wantsNone(text) || grammar.yesNo(text) === 'no';
        // «سني 17 وعايز رقم 2»: the second takes them, so what the first asks for does not matter.
        if (misfit(jobs) && !(pick && pick !== 'many' && !misfit([jobs[pick.at]]) && hear.choosesJob(text))) return searchAgain(text);
        const answerAr = aboutAds(text);
        if (hear.adQuestion(text) === 'payer') { ask(`${say.paysWhomAr(await c.offerTerms(), f())}\n\n${prompt()}`); return done(); }
        if (answerAr) { ask(`${answerAr}\n\n${prompt()}`); return done(); }
        if (pick && pick !== 'many' && !pick.digit && asksOnly(text)) { const block = adBlock(text, jobs, pick.at); if (!block) return false; ask(`${block}\n\n${prompt()}`); return done(); }
        if (unseen() && (pick || no || yes || choice !== null)) {
          if (heardWork(listen(text))) return searchAgain(text);
          if (early()) return true;
        }
        if (pick === 'many') { ask(`نبدأ بواحدة. ${say.whichJobAr(f())}`); return done(); }
        if (pick) { await choose(jobs[pick.at]); return done(); }
        if (hear.notSearched(text) && !heardWork(listen(text))) { ask(`${say.notSearchedAr(false)}\n\n${prompt()}`); return done(); }
        if (cannotGo(text) && (state.farther || hear.tooFar(text))) { if (state.farther) tooFarAway(); else { next('why', 'place'); ask(say.askOtherPlaceAr(f())); } return done(); }
        if (hear.wrongKind(text)) { next('why', 'work'); ask(prompt()!); return done(); }
        if (no) { toWhy(); return done(); }
        if (yes) { if (jobs.length !== 1) { ask(say.whichJobAr(f())); return done(); } await choose(jobs[0]); return done(); }
        return searchAgain(text);
      }
      case 'why': {
        if (hear.asksToWatch(text)) { watch(); return done(); }
        // «ولا وظيفة» again, while «إيه اللي مش مناسب؟» was on its way: its «وظيفة» is no «نوع الشغل».
        if (hear.wantsNone(text) && !/(?:^| )(?:تاني|تانيه|غير\S*)(?: |$)/u.test(normalizeLoose(text)) && !heardWork(listen(text))) { if (early()) return true; ask(prompt()!); return done(); }
        if (state.farther && (!state.ask || state.ask === 'place') && cannotGo(text)) { tooFarAway(); return done(); }
        if (!state.ask) {
          const said = normalizeLoose(text), pick = choice ?? (/مكان|بعيد|مواصلات|محافظه/u.test(said) ? 1 : /مرتب|راتب|فلوس|قليل/u.test(said) ? 2 : /نوع|شغل|مجال|وظيفه/u.test(said) ? 3 : null);
          if (await searchAgain(text)) return true;
          if (pick !== 1 && hear.notSearched(text)) { ask(`${say.notSearchedAr(false)}\n\n${prompt()}`); return done(); }
          if (pick === null || pick > 3) return false;
          if (choice && early()) return true;
          if (pick === 1 && state.farther) { tooFarAway(); return done(); }
          next('why', pick === 1 ? 'place' : pick === 2 ? 'salary' : 'work'); ask(prompt()!); return done();
        }
        if (await searchAgain(text)) return true;
        // «ماشى» and «تمام» got «عايز المرتب يبدأ من كام؟» three times (Dec 26): a pay or a place nobody names does not hold the search back.
        if (state.ask !== 'work' && (yes || hear.noMatter(text))) { if (yes && early()) return true; await advance('', true); return done(); }
        return false;
      }
      case 'none':
        if (yes && state.nudge?.kind === 'watch') { c.reply(copy.CHAT_COURTESY); return done(); }
        if (hear.wantsWatch(text) || hear.asksToWatch(text) || yes) { watch(); return done(); }
        return searchAgain(text);
      case 'offer': return atOffer(text, choice, yes, done);
      case 'plans': {
        const terms = await c.offerTerms(), prices = terms && { trial: terms.trial.priceEgp, month: terms.month?.priceEgp ?? null };
        const named = prices && grammar.planNamed(text, prices), plan = choice === 1 ? 'trial' as const : choice === 2 && terms?.month ? 'month' as const : named;
        // Anything else is still about the offer: a question, another job, «لأ».
        if (!terms || !plan) return atOffer(text, choice, yes, done);
        if (choice && early()) return true;
        setPlan(plan); await toMethod(say.chosenPlanAr(terms, plan)); return done();
      }
      case 'method': return atMethod(text, choice, yes, done);
      case 'questions': {
        if (aside(text)) return false;
        if (grammar.lacksCv(text) && !['job', 'more', 'duties'].includes(state.ask ?? '')) { ask(`${say.noCvAr}\n${question()}`); return done(); }
        if (hear.wantsEdit(text)) { ask(`${say.reviewLaterAr(f())}\n\n${question()}`); return done(); }
        const q = state.question, late = !!q && !!c.message && !c.message.quotedRef && lastSeenAt(q, c.message.atMs) === null && c.now - q.atMs < EARLY_MS && state.earlyFor !== q.atMs;
        if (late && addToLast(text)) { state.earlyFor = q.atMs; c.silent(); return done(); }
        if (late && ['check', 'phone'].includes(state.ask ?? '') && (choice || yes)) { early(); return true; }
        await answer(text); return true;
      }
      case 'together': {
        if (aside(text) || grammar.isGreeting(text) || grammar.isCourtesy(text) || !g().cv?.notes?.length && grammar.isAcknowledgement(text)) return false;
        const data = cv();
        if (hear.finished(text) || grammar.collectDone(text)) {
          if (!data.notes?.length) { ask(say.togetherAr(!f(), f())); return done(); }
          await complete(); return true;
        }
        data.notes = [...data.notes ?? [], text.slice(0, 2000)].slice(-12); ask(say.togetherGotAr(f())); return done();
      }
      case 'old_cv': {
        if (s().stage !== 'awaiting_cv' || s().fieldPick) return false;
        const other = grammar.lacksCv(text) ? 1 : hear.saidMethod(text) ?? choice;
        if (other !== 1 && other !== 2) return false;
        await collect(other, grammar.lacksCv(text) ? say.noCvAr : ''); return done();
      }
      default: return false;
    }
  }
  async function atOffer(text: string, choice: number | null, yes: boolean, done: () => true): Promise<boolean> {
    const { jobs = [], chosen } = g(), at = jobs.findIndex(job => job.vacancyId === chosen?.vacancyId);
    if (hear.adQuestion(text) === 'payer') { ask(`${say.paysWhomAr(await c.offerTerms(), f())}\n\n${prompt()}`); return done(); }
    // Asked what holds them back: the price, the trust or the jobs, by number or in a word.
    if (s().awaiting === 'reason' && (choice !== null || /^(?:السعر|سعر|الفلوس|المبلغ)$/u.test(normalizeLoose(text)))) {
      s().awaiting = null;
      if (choice === 3) { toWhy(); return done(); }
      const terms = await c.offerTerms();
      ask([choice === 2 ? copy.TRUST_ANSWER : terms && say.priceAr(terms, f()), prompt()].filter(Boolean).join('\n\n')); return done();
    }
    if (hear.paysTooLittle(text) && !heardWork(listen(text))) { c.go('job_search'); next('why', 'salary'); ask(prompt()!); return done(); }
    const about = aboutAds(text);
    if (about && !grammar.asksHiringGuarantee(text)) { ask(`${about}\n\n${prompt()}`); return done(); }
    if (hear.notSearched(text) && !heardWork(listen(text))) { ask(`${say.notSearchedAr(true)}\n\n${prompt()}`); return done(); }
    if (hear.wantsPlans(text)) {
      const terms = await c.offerTerms();
      if (terms) { next('plans'); ask(terms.month ? say.plansAr(terms, f()) : `${say.priceAr(terms, f())}\n\n${say.plansPromptAr(f())}`); return done(); }
    }
    if (grammar.startsNow(text) || yes || choice === null && grammar.leadingYes(text) && text.length < 30 || grammar.wantsToBuy(text) || grammar.plainRequest(text, 'subscribe')) {
      if (yes && early()) return true;
      await toMethod(); return done();
    }
    const pick = picked(text, jobs);
    if (pick && pick !== 'many' && !pick.digit && asksOnly(text)) { const block = adBlock(text, jobs, pick.at); if (!block) return false; ask(`${block}\n\n${prompt()}`); return done(); }
    if (pick && pick !== 'many') {
      // The job they chose, said again before the offer reached them.
      if ((pick.digit || pick.at === at) && early()) return true;
      if (pick.at === at || jobs.length === 1) await toMethod(); else await choose(jobs[pick.at]);
      return done();
    }
    if (choice !== null) { await c.unknown(prompt()!, FUNNEL_LIMITS.unknownBeforeSearchHandoff); return true; }
    if (c.orderAtOffer(text)) { ask(`${copy.staysLineAr('linkedin_request', false, null)}\n\n${prompt()}`); return done(); }
    if (!grammar.saysOnlyCv(text) && grammar.routingIntent(text) === 'cv') { ask(`${say.cvInsideAr}\n\n${prompt()}`); return done(); }
    if (grammar.asksWhereToPay(text) || grammar.asksHowToPay(text)) { await toPay(false); return done(); }
    const terms = await c.offerTerms(), plan = terms && text.length < 60 ? grammar.planNamed(text, { trial: terms.trial.priceEgp, month: terms.month?.priceEgp ?? null }) : null;
    if (terms && plan && !/[?؟]/u.test(text)) { setPlan(plan); await toMethod(say.chosenPlanAr(terms, plan)); return done(); }
    if (terms && grammar.paywallIntent(text) === 'price' && s().awaiting !== 'reason' && !grammar.budgetObjection(text)) { ask(`${say.priceAr(terms, f())}\n\n${prompt()}`); return done(); }
    if (cannotGo(text) && (g().farther || hear.tooFar(text))) { if (g().farther) tooFarAway(); else { c.go('job_search'); next('why', 'place'); ask(say.askOtherPlaceAr(f())); } return done(); }
    if (hear.wrongKind(text)) { c.go('job_search'); next('why', 'work'); ask(prompt()!); return done(); }
    if (hear.wantsNone(text) || grammar.jobsComplaint(text)) { toWhy(); return done(); }
    if ((grammar.nextStepsRequest(text) || grammar.paywallIntent(text) === 'how') && !grammar.asksHiringGuarantee(text)) { ask(`${say.stepsAr(f())}\n\n${prompt()}`); return done(); }
    // «هدوّر بنفسي على جوجل» (#172) is a no, not a search for us to run.
    if (grammar.searchesAlone(text)) return false;
    const { field, place } = searchChoices(text);
    if (c.closedJob()) { toClosed(c.closedJob()); return done(); }
    if (c.turnedDown()) return searchAgain(text);
    if (!field && !/[?؟]/u.test(text) && text.split(/\s+/u).length <= 6 && outsideCurrentFields(text) && hear.closedField(text)) { toClosed(hear.closedField(text)); return done(); }
    return (field || place) && (saysSearch(text) || grammar.routingIntent(text) === 'job' || text.split(/\s+/u).length <= 4) && !/[?؟]/u.test(text) ? searchAgain(text) : false;
  }
  const setPlan = (plan: 'trial' | 'month'): void => { s().payment = { awaitingReceipt: false, screenshotAsked: false, plan, menu: null }; };
  async function atMethod(text: string, choice: number | null, yes: boolean, done: () => true): Promise<boolean> {
    const stopped = s().stage === 'refused';
    if (grammar.privacyRequest(text, true) || grammar.dataQuestion(text) || grammar.analysisQuestion(text) || grammar.consentClarification(text) || grammar.agreesToWhat(text)) { ask(`${c.privacyDetails()}\n\n${prompt()}`); return done(); }
    if (grammar.trustQuestion(text) || grammar.asksIfBot(text) || grammar.paywallIntent(text) === 'price' || grammar.asksHiringGuarantee(text)) return false;
    const told = await askedAr(text);
    if (told) { ask(`${told}\n\n${prompt()}`); return done(); }
    // Another job at the last question before their data: the search again, no answer to it.
    const { field, place } = searchChoices(text);
    if (c.closedJob() || c.turnedDown() || (field || place) && saysSearch(text) && !grammar.leadingYes(text) && !grammar.consentInWords(text)) return searchAgain(text);
    if (grammar.asksWhereToPay(text) || grammar.asksHowToPay(text)) { await toPay(false); return done(); }
    // A bare «2» is a way to give the data; «2 مش موافق» is a no.
    const no = grammar.refusesAnalysis(text) || grammar.refusesTheTool(text) || grammar.leaves(text) || grammar.refusesInWords(text) && !field && !place || grammar.yesNo(text) === 'no' && (choice === null || /\p{L}/u.test(text));
    // «2» after a no is that no again, not the second way.
    if (no || grammar.agreesButNotToSharing(text) === 'no' || stopped && choice === 2 && !/\p{L}/u.test(text)) {
      if (grammar.refusesSharing(text)) { s().noSharingAtMs = c.now; c.event('sharing_refused'); }
      if (stopped) { if (s().unknownCount > 0) c.silent(); else { s().unknownCount = 1; ask(say.refusedPromptAr(f())); } return true; }
      c.refuseProcessing(text); c.reply(say.refusedAr(f())); return done();
    }
    if (stopped) {
      // «تمام» right after «مش هسجّل أي بيانات» closes it.
      if (grammar.isAcknowledgement(text) && s().unknownCount === 0) { c.silent(); return true; }
      if (hear.asksToSpeak(text)) { c.reply(say.voiceLaterAr(f())); return done(); }
      if (hear.notSearched(text)) { c.reply(say.notSearchedAr(false)); return done(); }
      if (grammar.homeJob(text) && await searchAgain(text)) return true;
      if (grammar.routingIntent(text) === 'job' || asksForWork(text)) { c.go('job_search'); next('why', 'work'); ask(prompt()!); return done(); }
    }
    if ((choice === null || /\p{L}/u.test(text)) && (grammar.lacksCv(text) || hear.noOldFile(text)) && hear.saidMethod(text) === null) { ask(`${say.noCvAr}\n\n${prompt()}`); return done(); }
    if (grammar.unsaysYes(text)) return false;
    // «الوظيفة التانية» is a number of the list above, not a way to give the data.
    const ofTheList = /(?:^| )(?:ال)?(?:وظيفه|شغلانه|اعلان)(?= |$)/u.test(normalizeLoose(text));
    const way = ofTheList ? null : choice && choice <= 3 ? choice as 1 | 2 | 3 : hear.saidMethod(text);
    const pick = way ?? (yes || grammar.leadingYes(text) || grammar.consentInWords(text) ? s().cvParts.length ? 3 : 1 : null);
    if (pick === null) return false;
    if (stopped) { await toMethod(); return done(); }
    if (!c.consentCurrent()) { if (!early()) ask(say.methodAr(!!s().cvParts.length, f())); return done(); }
    if (c.spoken()) { ask(prompt()!); return done(); }
    g().method = pick; await c.grantProcessing(text); return true;
  }
  async function media(m: InboundMessage): Promise<boolean> {
    const state = g(), { step } = state, fresh = ['new', 'routing'].includes(s().stage) && !state.greeted;
    if (grammar.paidUs(m.text, m.kind === 'image') || grammar.namesReceipt(m.text)) return false;
    if (fresh) c.event('started');
    const under = (line: string): void => { if (fresh) c.go('job_search'); ask(fresh ? `${hello()}\n\n${line}\n\n${say.askAr(missing(), f())}` : `${line}\n\n${prompt()}`); };
    if (m.kind === 'voice') {
      if (step === 'old_cv') return false;
      // The very first message: «بسمع الفويسات» goes out with this reply, and the next one is heard.
      if (fresh && s().reads && s().readsToldAtMs == null) { c.go('job_search'); ask(`${hello()}\n\n${say.askAr(missing(), f())}`); return true; }
      if (step !== 'questions' && step !== 'together') { under(m.unheard && m.unheard !== copy.VOICE_FAILED ? m.unheard : say.voiceLaterAr(f())); return true; }
      // The engine hears it like typed words, ours first (`heard`), and gives back only what nobody understood.
      const said = await c.transcribeVoice(m);
      if (said !== null) await otherwise({ ...m, kind: 'text', text: said });
      return true;
    }
    if (m.kind !== 'pdf' && m.kind !== 'image' || step === 'old_cv') return false;
    const part = c.acceptFile(m);
    if (!part) { const why = prompt(); if (why) c.reply(why); return true; }
    c.queueFile(part);
    // Three photos of one CV: the same line once.
    if (step !== 'questions' && step !== 'together') {
      const again = state.fileSaid === step && c.now - (state.fileAtMs ?? 0) < EARLY_MS;
      state.fileSaid = step; state.fileAtMs = c.now;
      if (again) { c.silent(); return true; }
    }
    if (step === 'method') { ask(say.fileNeedsYesAr(f())); return true; }
    if (step !== 'questions' && step !== 'together') { under(say.fileLaterAr); return true; }
    // They agreed already, and a file in the middle of the questions is the CV itself.
    const back = { step, ask: state.ask };
    next('old_cv'); await c.runExtraction();
    if (s().stage === 'awaiting_cv' && g().step === 'old_cv') { next(back.step, back.ask); c.reply(prompt()!); }
    return true;
  }
  /** The words of a voice note. */
  const heard = async (text: string): Promise<boolean> => { if (!owns() || !text.trim()) return false; remember(text.trim()); return hearText(text.trim()); };
  /** Nobody understood it. */
  async function otherwise(m: InboundMessage): Promise<boolean> {
    if (!owns()) return false;
    const state = g(), text = m.kind === 'text' ? m.text.trim() : '';
    if (state.step === 'old_cv') return false;
    if (!state.greeted) {
      if (s().stage === 'new') c.event('started');
      const first = prompt()!; c.go('job_search'); ask(first); remindGreeting(); return true;
    }
    if (['offer', 'plans'].includes(state.step) && text && await c.answerDoubt(text)) return true;
    if (state.step === 'questions' && text) {
      if (await c.answerByAi(text)) return true;
      if (!hear.isQuestion(text)) { await answer(text); return true; }
    }
    if ((state.step === 'ask' || state.step === 'why' && (state.ask === 'work' || state.ask === 'place')) && text && !hear.isQuestion(text)) {
      const need = missing(), lost = state.ask ?? need[0];
      if (lost === 'work' && s().unknownCount > 0) { toClosed(null); return true; }
      if (lost === 'work' || lost === 'place') { await c.unknown(lost === 'work' ? say.askWorkAgainAr(f()) : say.askPlaceAgainAr(f()), FUNNEL_LIMITS.unknownBeforeSearchHandoff); return true; }
    }
    // After a no their name and their street are no answer to anything: the hint once, not a person called for it.
    if (state.step === 'method' && s().stage === 'refused' && text && s().unknownCount > 0 && !hear.asksSomething(text)) { c.silent(); return true; }
    await c.unknown(hear.isQuestion(text) ? `${say.notSureAr(f())}\n\n${prompt()}` : prompt()!, FUNNEL_LIMITS.unknownBeforeSearchHandoff); return true;
  }

  /** The tick: one reminder after a greeting nobody answered, or the daily look for a job they asked to hear about. */
  async function nudge(blocked: boolean): Promise<void> {
    const due = s().guided?.nudge;
    if (!due || c.now < due.dueAtMs) return;
    const state = g(), hour = hourOf(c.now);
    if (blocked || !owns() || s().owner !== 'sanad' || s().paid || s().stoppedAtMs != null) { state.nudge = null; return; }
    if (hour < 10 || hour >= 21) { due.dueAtMs = c.now + 3_600_000; return; }
    if (due.kind === 'greeting') {
      state.nudge = null;
      if (state.step === 'ask' && missing().length === 3) { ask(say.greetingReminderAr(f())); c.event('guided_nudged', { kind: 'greeting' }); }
      return;
    }
    if (state.step !== 'none') { state.nudge = null; return; }
    const result = await find();
    if (result?.jobs.length) { state.nudge = null; show(result.jobs, result.far, say.foundLaterAr); c.event('guided_nudged', { kind: 'watch' }); return; }
    const dueAtMs = due.dueAtMs + (result ? DAY_MS : 3_600_000);
    state.nudge = dueAtMs > (due.untilMs ?? 0) ? null : { ...due, dueAtMs: Math.max(dueAtMs, c.now + 3_600_000) };
  }

  /** Somebody else answered them: `line`, and under it the question that is still open. */
  function under(line: string, quiet: boolean): void {
    s().unknownCount = 0;
    if (g().nudge?.kind === 'greeting') g().nudge = null;
    if (g().greeted) { if (quiet) c.reply(line); else ask(`${line}\n\n${prompt()}`); return; }
    if (s().stage === 'new') c.event('started');
    c.go('job_search'); ask([hello(), line, say.askAr(missing(), f())].join('\n\n')); remindGreeting();
  }
  /** The post itself answers this one. */
  const adsAnswer = (text: string): boolean => text.split(/\s+/u).length <= 12 && (hear.adQuestion(text) === 'payer' || aboutAds(text) !== null
    || (hear.saidAge(text) !== null || hear.saidDegree(text) !== null) && misfit(g().step === 'jobs' ? g().jobs ?? [] : g().chosen ? [g().chosen!] : []));
  /** The owner's own message opened another field for them: their next words belong to the search. */
  const reopen = (): void => { if (owns()) next('ask'); };
  const priceAr = (terms: OfferTerms): string => say.priceAr(terms, f());

  /** They choose from the list after «إيه اللي مش مناسب؟». */
  const backToJobs = (): void => { if (g().jobs?.length) { c.go('job_search'); next('jobs'); } };

  return { hello, under, backToJobs, minor, stopMinor, adsAnswer, remember, begin, active, owns, prompt, again, stamp, openAsk, turn, heard, otherwise, consented, readRefused, ready, wantsToPay, paying, activated, approved, nudge, reopen, priceAr };
}
export type Guided = ReturnType<typeof createGuided>;

/** Their answers as the text the CV is written from. */
export function cvTextAr(cv: GuidedCv, wanted: string): string {
  const facts = [cv.name && `الاسم: ${cv.name}`, cv.age && `السن: ${cv.age} سنة`, cv.home && `السكن: ${cv.home}`, cv.phone && `الموبايل: ${cv.phone}`, `الوظيفة المطلوبة: ${wanted}`, cv.education && `المؤهل: ${cv.education}`,
    cv.military && cv.military !== 'not_applicable' && `الموقف من التجنيد: ${{ completed: 'أدى الخدمة', exempted: 'إعفاء نهائي', temporary_exemption: 'إعفاء مؤقت', postponed: 'مؤجل' }[cv.military]}`];
  const jobs = cv.jobs.map((job, i) => [`${i + 1}. ${job.work}`, job.lasted && `المدة: ${job.lasted}`, ...(job.duties ?? []).map(line => `- ${line}`)].filter(Boolean).join('\n'));
  return [...facts, ...(jobs.length ? ['الخبرات:', ...jobs] : cv.notes ? [] : ['الخبرات: لسه مشتغلش قبل كده']), ...(cv.notes?.length ? ['كلام العميل عن نفسه:', ...cv.notes] : [])].filter(Boolean).join('\n');
}
