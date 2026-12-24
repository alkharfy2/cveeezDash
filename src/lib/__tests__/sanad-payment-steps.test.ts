import './sanad-test-guard';
/**
 * The two-step payment message (#140), tested from its specification: first the numbered list of ways to pay, then one account.
 * Every conversation starts at the profile card, so the offer, its delivery and the clock are the ones a customer has. A scenario stops at its
 * first wrong reply; all failures are printed together. `--full` prints every one, `--only=<rule>` runs one rule, `--legacy` prints the legacy table,
 * and `--say="1|بكام|2"` prints one conversation (a leading `voice:` is a voice note, `[image]` a picture).
 */
import { questionDispatchPatch } from '../sanad/funnel/question-dispatch';
import { isDeepStrictEqual } from 'node:util';
import { initialFunnelState, step } from '../sanad/funnel/engine';
import * as copy from '../sanad/funnel/copy';
import type { OfferTerms } from '../sanad/plans/config';
import type { PaymentMethod, PaymentMethodId } from '../sanad/plans/types';
import type { ExtractedProfile, FunnelInput, FunnelServices, FunnelState, InboundFile, InboundKind, StepResult } from '../sanad/funnel/types';

const ARG = (name: string): string | undefined => process.argv.find(a => a === `--${name}` || a.startsWith(`--${name}=`))?.replace(/^--\w+=?/u, '');
const PICK = ((copy as Record<string, unknown>).PICK_METHOD_AGAIN as string | undefined) ?? '«copy.PICK_METHOD_AGAIN is missing»';
type Payment = NonNullable<FunnelState['payment']> & { choosing?: boolean; method?: PaymentMethodId };
const paymentOf = (s: FunnelState): Payment | null => s.payment as Payment | null;

// ───────────────────────── the shop
const M: Record<PaymentMethodId, PaymentMethod> = {
  vodafone_cash: { id: 'vodafone_cash', labelAr: 'فودافون كاش', textAr: 'حوّل {amount} فودافون كاش على الرقم ده 👇\n01000000001' },
  instapay: { id: 'instapay', labelAr: 'انستا باي', textAr: 'حوّل {amount} على انستا باي 👇\ntest@instapay' },
  card: { id: 'card', labelAr: 'فيزا أو ماستر كارد', textAr: 'ادفع {amount} بالكارت من اللينك ده 👇\nhttps://pay.example/x\nالمبلغ المطلوب: {amount}' },
  bank: { id: 'bank', labelAr: 'تحويل بنكي', textAr: 'حوّل {amount} على الحساب ده 👇\n1234567890' },
};
const ACCOUNTS: Record<PaymentMethodId, string> = { vodafone_cash: '01000000001', instapay: 'test@instapay', card: 'https://pay.example/x', bank: '1234567890' };
const IDS = Object.keys(M) as PaymentMethodId[];
const V = M.vodafone_cash, I = M.instapay, C = M.card, B = M.bank;
const ORDERS: Record<string, PaymentMethod[]> = { 'V I': [V, I], 'C V': [C, V], 'B I': [B, I], 'V I C B': [V, I, C, B], 'B C I V': [B, C, I, V], 'I V B C': [I, V, B, C] };
const FOUR = ORDERS['V I C B'];
const OFFER: OfferTerms = { trial: { durationAr: 'أسبوع', priceEgp: 250, guarantee: { jobs: 7, extensionAr: 'أسبوع' } }, month: { durationAr: 'شهر', priceEgp: 900 } } as OfferTerms;
const PRICE = 'سعر الاشتراك في سند 👇\n• سند محاسبين: 900 جنيه لمدة 30 يوم';
const OLD_TAIL = `طريقة الدفع 👇\n1) فودافون كاش: ${ACCOUNTS.vodafone_cash}\n2) انستا باي: ${ACCOUNTS.instapay}\n3) فيزا: ${ACCOUNTS.card}\n4) بنك: ${ACCOUNTS.bank}\n\nبعد التحويل ابعت صورة الإيصال هنا عشان الفريق يراجع الدفع ويفعّل اشتراكك.`;
type Plan = 'trial' | 'month' | null;
const old = (plan: Plan, offer: OfferTerms | null = OFFER): string => `${offer ? copy.paymentHeadlineAr(offer, plan) : PRICE}\n\n${OLD_TAIL}`;
/** Written out here on purpose: the sum must not be checked with the function that prints it. */
const sum = (plan: Plan, offer: OfferTerms | null = OFFER): string => !offer ? 'مبلغ الاشتراك' : plan === 'month' ? `${offer.month!.priceEgp} جنيه`
  : plan === 'trial' || !offer.month ? `${offer.trial.priceEgp} جنيه` : `${offer.trial.priceEgp} جنيه (أسبوع) أو ${offer.month.priceEgp} جنيه (شهر)`;
const menu = (plan: Plan, methods: PaymentMethod[], offer: OfferTerms | null = OFFER): string => copy.paymentMenuAr(offer, plan, PRICE, methods);
/** The same account for somebody who has it and still asks where to pay (campaign 2026-12-24). */
const explained = (m: PaymentMethod, plan: Plan, methods: readonly PaymentMethod[], offer: OfferTerms | null = OFFER): string =>
  copy.accountAgainAr(m, sum(plan, offer), methods.length < 2 ? null : m.id !== 'vodafone_cash' && methods.some(one => one.id === 'vodafone_cash') ? 'wallet' : 'any');
const details = (m: PaymentMethod, plan: Plan, offer: OfferTerms | null = OFFER): string => copy.paymentDetailsAr(m, sum(plan, offer));

type Answer = Awaited<ReturnType<NonNullable<FunnelServices['answerQuestion']>>>;
interface Shop { methods?: PaymentMethod[] | null | 'absent' | 'throws'; instructions?: boolean; offer?: OfferTerms | null; ai?: Answer; heard?: string }
const extracted: ExtractedProfile = {
  track: 'accounting', roleIds: ['acc_general', 'acc_cost'], years: 4, cityText: 'مدينة نصر', governorate: 'cairo', metro: 'greater_cairo', gender: 'male',
  militaryStatus: 'completed', nationality: 'EG', certificates: ['cma'], skills: ['excel', 'odoo'], currentEmployer: null, summaryAr: 'محاسب خبرة 4 سنين',
  facts: [{ id: 'f1', type: 'years', valueAr: '4 سنين', source: 'cv_pdf', confirmed: false }],
};
function services(shop: Shop, calls: { name: string; args: unknown[] }[]): FunnelServices {
  const note = (name: string, ...args: unknown[]): void => { calls.push({ name, args: structuredClone(args) }); };
  const items = [{ rank: 1, vacancyId: 'v1', titleAr: 'محاسب', employerAr: 'شركة', placeAr: 'القاهرة', fresh: true, channel: 'email' as const, reasonsAr: ['نفس تخصصك'], contact: null }];
  const f: FunnelServices = {
    gmailAvailable: () => false, async gmailConnected() { return false; }, async gmailCommand() { return ''; },
    async paymentInstructionsAr(track, before, headline) { note('paymentInstructionsAr', track, before); return shop.instructions === false ? null : `${headline ?? PRICE}\n\n${OLD_TAIL}`; },
    async offerTerms() { return shop.offer === undefined ? OFFER : shop.offer; },
    async controlQuestionDelivered() { return true; },
    async buildMaster() { return { ok: false, error: 'unavailable' } as never; }, async correctMaster() { throw new Error('unused'); },
    async approveMaster() { return { ok: true }; }, async masterApproved() { return { hash: 'approved-master', version: 1 }; },
    async recordForward() { return { ok: true, status: 'private' }; }, async previewAvailability() { return 'available'; },
    async suggestJobs(query) { note('suggestJobs', query); return items; },
    async claimExtraction() { return { ok: true }; }, async releaseExtraction() { /* nothing claimed */ },
    async transcribe() { note('transcribe'); return { ok: true, text: shop.heard ?? 'تمام' }; },
    async extractCv() { return { ok: true, profile: structuredClone(extracted) }; }, async applyCorrection(profile) { return { ok: true, profile }; },
    async buildPreview() { return { ok: true, result: { status: 'shown', searchedPairs: 0, cacheOnly: true, items } }; }, async markPreviewUsed() { /* once */ },
    async priceTextAr() { return PRICE; }, async moderatorActive() { return true; }, profileId: () => 'profile-1',
    async answerQuestion(input) { note('answerQuestion', input); return shop.ai ?? null; },
  };
  if (shop.methods !== undefined && shop.methods !== 'absent') f.paymentMethods = async (track, before) => {
    note('paymentMethods', track, before);
    if (shop.methods === 'throws') throw new Error('plans unavailable');
    return shop.methods ? { methods: structuredClone(shop.methods as PaymentMethod[]), priceAr: PRICE } : null;
  };
  return f;
}

// ───────────────────────── failures
interface Fail { rule: string; name: string; what: string; expected: string; got: string; talk: string }
const fails: Fail[] = [], ran = new Map<string, { all: number; ms: number; bad: Set<string> }>();
let current = { rule: '', name: '' };
class Stop extends Error {}
function fail(what: string, expected: unknown, got: unknown, talk: string): void {
  if (fails.some(f => f.rule === current.rule && f.name === current.name && f.what === what)) return;
  const show = (v: unknown): string => typeof v === 'string' ? v : JSON.stringify(v) ?? 'undefined';
  fails.push({ ...current, what, expected: show(expected), got: show(got), talk }); ran.get(current.rule)!.bad.add(current.name);
}
async function scenario(rule: string, name: string, body: () => Promise<void>): Promise<void> {
  if (ARG('only') && ARG('only') !== rule) return;
  current = { rule, name };
  const entry = ran.get(rule) ?? { all: 0, ms: 0, bad: new Set<string>() }, began = performance.now(); ran.set(rule, entry); entry.all += 1;
  try { await body(); } catch (error) { if (!(error instanceof Stop)) fail('CRASH', 'no exception', error instanceof Error ? error.stack : error, ''); }
  entry.ms += performance.now() - began;
}

// ───────────────────────── one conversation
/** now = everything arrives before the next message; late = just after the next message was read; never = the next message comes and it is still not there. */
type Delivery = 'now' | 'late' | 'never';
interface Say { kind?: InboundKind; quote?: string; delivery?: Delivery; noFile?: boolean }
const isMenu = (text: string): boolean => text.includes('تحب تدفع بإيه؟');
const START = Date.UTC(2026, 11, 23, 10, 0);
class Chat {
  state: FunnelState; last!: StepResult; before!: FunnelState; calls: { name: string; args: unknown[] }[] = [];
  /** What reached their phone, oldest first. */
  screen: { ref: string; text: string }[] = [];
  private queue: { turn: string; index: number; text: string }[] = [];
  private services: FunnelServices; private n = 0; private lines: string[] = [];
  constructor(public shop: Shop, public delivery: Delivery = 'now', public now = START) {
    const s = initialFunnelState({ nowMs: now - 60_000 }); s.stage = 'card';
    s.consent = { version: 'consent-v1', atMs: now - 50_000, inboundId: 'consent', reply: '1' };
    s.master = { status: 'building', hash: null, version: null, editRounds: 0, failures: 0 };
    s.cardQuestion = { atMs: now - 40_000, inboundId: 'card', sentAtMs: now - 39_000 };
    s.profile = structuredClone(extracted); s.profileDemographics = { gender: 'male', militaryStatus: 'completed', nationality: 'EG', confirmed: false };
    this.state = s; this.services = services(shop, this.calls);
  }
  static async atOffer(shop: Shop, delivery: Delivery = 'now'): Promise<Chat> {
    const c = new Chat(shop, 'now'); await c.say('1'); c.delivery = delivery; c.lines = [];
    if (c.state.stage !== 'paywall' || !c.state.offerQuestion?.sentAtMs || !c.texts.at(-1)?.startsWith('الترشيحات دي كانت مجانًا') && shop.offer !== null) throw new Error('harness: the offer was not reached');
    return c;
  }
  /** Subscribed once, and the subscription ended. */
  static async returning(shop: Shop): Promise<Chat> {
    const c = new Chat(shop), s = c.state; s.stage = 'active'; s.cardQuestion = null; s.profileConfirmedAtMs = START - 9_000_000;
    s.paid = { activationId: 'paid', atMs: START - 9_000_000, by: 'staff' }; s.master = { status: 'approved', hash: 'approved-master', version: 1, editRounds: 0, failures: 0 };
    s.applyConsent = { decision: 'granted', atMs: START - 9_000_000, version: 'apply', inboundId: 'apply' } as unknown as FunnelState['applyConsent'];
    await c.event({ kind: 'expired', atMs: 0 }); if (c.state.stage !== 'paywall') throw new Error('harness: not expired'); return c;
  }
  use(patch: Shop): void { Object.assign(this.shop, patch); this.services = services(this.shop, this.calls); }
  get texts(): string[] { return this.last.replies.map(r => r.kind === 'text' ? r.text : r.caption); }
  get text(): string { return this.texts.join('\n'); }
  get payment(): Payment | null { return paymentOf(this.state); }
  get talk(): string { return this.lines.join('\n'); }
  /** The newest (or first) message on their screen that fits. */
  ref(find: (text: string) => boolean, first = false): string { const all = this.screen.filter(m => find(m.text)), hit = first ? all[0] : all.at(-1); if (!hit) throw new Error('harness: nothing to swipe on'); return hit.ref; }
  async event(input: FunnelInput): Promise<this> { this.now += 20_000; return this.turn({ ...input, atMs: this.now } as FunnelInput, `[${input.kind}]`, this.delivery); }
  async say(text: string, o: Say = {}): Promise<this> {
    this.now += 20_000; this.n += 1;
    const kind = o.kind ?? 'text', id = `m${this.n}`;
    const file: InboundFile | null = kind === 'text' || o.noFile ? null : { fileId: `private-${id}`, mimeType: kind === 'pdf' ? 'application/pdf' : kind === 'image' ? 'image/jpeg' : 'audio/ogg', bytes: 1000, ...(kind === 'pdf' ? { pages: 1 } : kind === 'voice' ? { durationBoundSec: 8 } : {}) } as InboundFile;
    if (kind === 'voice') { this.use({ heard: text }); }
    return this.turn({ kind: 'inbound', adLead: false, message: { id, atMs: this.now, text: kind === 'voice' ? '' : text, kind, file, ...(o.quote ? { quotedRef: o.quote } : {}) } },
      `${kind === 'text' ? '' : `[${kind}] `}${text}${o.quote ? ` (swiped on «${this.screen.find(m => m.ref === o.quote)?.text.slice(0, 25)}…»)` : ''}`, o.delivery ?? this.delivery);
  }
  private async turn(input: FunnelInput, said: string, delivery: Delivery): Promise<this> {
    this.before = this.state; const frozen = structuredClone(this.state);
    const r = this.last = await step(this.state, input, this.services);
    this.lines.push(`   👤 ${said}`, ...this.texts.map(t => `   🤖 ${t.replace(/\n/gu, '\n      ')}`), ...(r.handoff ? [`   ➡ hand-off: ${r.handoff.reason}`] : []), ...(!r.replies.length && !r.handoff ? ['   (silence)'] : []));
    if (!isDeepStrictEqual(frozen, this.before)) fail('step changed its input', 'untouched', 'mutated', this.talk);
    this.state = r.state;
    const turn = input.kind === 'inbound' ? input.message.id : `evt${input.atMs}`, waiting = this.queue;
    this.queue = r.replies.flatMap((reply, index) => reply.kind === 'text' ? [{ turn, index, text: reply.text }] : []);
    this.invariants(input);
    if (waiting.length && delivery !== 'never') this.arrive(waiting, 500);
    if (delivery === 'now') this.arriveNow();
    return this;
  }
  arriveNow(): void { this.arrive(this.queue, 2_000); this.queue = []; }
  private arrive(messages: { turn: string; index: number; text: string }[], after: number): void {
    messages.forEach(({ turn, index, text }) => {
      const ref = `ref-${turn}-${index}`, patch = questionDispatchPatch(this.state, turn, index, this.now + after + index, ref, text), s = this.state = structuredClone(this.state);
      this.screen.push({ ref, text });
      if (patch['state.offerQuestion']) s.offerQuestion = patch['state.offerQuestion'];
      if (patch['state.cardQuestion']) s.cardQuestion = patch['state.cardQuestion'];
      if (patch['state.payment.menu'] && s.payment) s.payment.menu = patch['state.payment.menu'];
      if (patch['state.processingNotice']) s.processingNotice = patch['state.processingNotice'];
    });
  }
  /** What must hold after every turn of every conversation. */
  private invariants(input: FunnelInput): void {
    const r = this.last, p = this.payment, plan: Plan = p?.plan ?? null, offer = this.state.paid ? null : this.shop.offer === undefined ? OFFER : this.shop.offer;
    const methods = Array.isArray(this.shop.methods) && this.shop.methods.length ? this.shop.methods : null, bad = (what: string, expected: unknown, got: unknown) => fail(`ALWAYS: ${what}`, expected, got, this.talk);
    let payMessages = 0;
    for (const text of this.texts) {
      if (text.includes('{amount}')) bad('no raw {amount}', 'the sum', text);
      if (!text.trim() || /undefined|null|NaN|\[object/u.test(text)) bad('no empty or broken text', 'words', text);
      if (text.includes(OLD_TAIL)) { payMessages += 1; if (methods) bad('the old text never goes out while the methods are configured', 'menu or details', text); if (p?.choosing) bad('the old text ends the choosing', 'no choosing', p); continue; }
      const shown = IDS.filter(id => text.includes(ACCOUNTS[id]));
      if (shown.length > 1) bad('one account per message', 1, shown);
      if (isMenu(text)) {
        payMessages += 1;
        if (shown.length) bad('no account in the menu', 'none', shown);
        if (!methods || methods.length < 2) bad('no menu for fewer than two methods', methods?.length ?? 0, text);
        else if (text !== menu(plan, methods, offer)) bad('the menu fits the plan they chose', menu(plan, methods, offer), text);
        if (!p?.choosing || !p.awaitingReceipt) bad('after the menu: choosing and awaitingReceipt', { choosing: true, awaitingReceipt: true }, p);
      } else if (shown.length) {
        payMessages += 1;
        if (text !== details(M[shown[0]], plan, offer) && !(p?.explained && text === explained(M[shown[0]], plan, methods ?? [], offer))) bad('the details carry the price of the chosen plan', details(M[shown[0]], plan, offer), text);
        if (p?.method !== shown[0] || p.choosing || !p.awaitingReceipt) bad('after the details: method set, no choosing, awaitingReceipt', { method: shown[0], awaitingReceipt: true }, p);
        if (methods && !methods.some(m => m.id === shown[0])) bad('only a configured account goes out', methods.map(m => m.id), shown);
      }
      if (p?.choosing && (text.includes(copy.RECEIPT_PROMPT) || text.includes(copy.METHOD_NOTED))) bad('nothing says an account was sent while choosing', PICK, text);
      if (text.includes(PICK) && !p?.choosing) bad('PICK_METHOD_AGAIN only while choosing', 'choosing', p);
    }
    if (payMessages > 1) bad('one payment message per turn', 1, payMessages);
    if (p && Object.values(p).some(v => v === undefined)) bad('no undefined in state.payment (Firestore refuses it)', 'absent keys', Object.keys(p).filter(k => p[k as keyof Payment] === undefined));
    if (p && !methods && !this.before.payment && (p.choosing || p.method)) bad('no new state keys without methods', 'the old state', p);
    if (r.handoff && IDS.some(id => r.handoff!.noteAr.includes(ACCOUNTS[id]))) bad('no account in the staff note', 'none', r.handoff.noteAr);
    if (input.kind !== 'inbound') return;
    // Silence is right only for a chat the staff hold, after a stop, and once for an answer typed before the offer arrived.
    const quiet = this.before.owner === 'human' || ['stopped', 'erased'].includes(this.before.stage) || this.state.earlyAnswerFor !== this.before.earlyAnswerFor;
    if (!quiet && !r.handoff && !r.replies.length) bad('a reply or a hand-off', 'something', 'silence');
  }
  // ── expectations: the first wrong one ends the scenario
  is(expected: string, what = 'reply'): this { return this.eq(this.texts, [expected], what); }
  eq(got: unknown, expected: unknown, what: string): this {
    if (isDeepStrictEqual(got, expected)) return this;
    const flat = (v: unknown): unknown => Array.isArray(v) && v.length && v.every(x => typeof x === 'string') ? v.join('\n—\n') : v;
    fail(what, flat(expected), flat(got), this.talk); throw new Stop();
  }
  /** Rule 1: one message, the menu, and the state that goes with it. */
  menu(plan: Plan, methods = this.shop.methods as PaymentMethod[]): this {
    this.is(menu(plan, methods, this.offer), 'the menu'); const p = this.payment;
    return this.eq({ choosing: p?.choosing, awaitingReceipt: p?.awaitingReceipt, plan: p?.plan ?? null, handoff: this.last.handoff }, { choosing: true, awaitingReceipt: true, plan, handoff: null }, 'state after the menu');
  }
  /** Rule 2: one message, one account. */
  details(m: PaymentMethod, plan: Plan): this {
    this.is(details(m, plan, this.offer), `the details of ${m.id}`); const p = this.payment;
    return this.eq({ choosing: p?.choosing ?? false, method: p?.method, awaitingReceipt: p?.awaitingReceipt, plan: p?.plan ?? null, handoff: this.last.handoff }, { choosing: false, method: m.id, awaitingReceipt: true, plan, handoff: null }, 'state after the details');
  }
  handoff(reason: string, text?: string): this { this.eq(this.last.handoff?.reason, reason, 'hand-off reason'); return text === undefined ? this : this.is(text); }
  private get offer(): OfferTerms | null { return this.state.paid ? null : this.shop.offer === undefined ? OFFER : this.shop.offer; }
}
const shopOf = (methods: PaymentMethod[], patch: Shop = {}): Shop => ({ methods, ...patch });
const START_WORDS: [Exclude<Plan, null> | null, string[]][] = [
  ['trial', ['1', '١', '1️⃣', 'أسبوع', 'الاسبوع', 'عايز اشترك أسبوع', 'أبو 250', '٢٥٠']],
  ['month', ['2', '٢', '۲', '2️⃣', 'شهر', 'الشهر', 'هشترك شهر', '900', '٩٠٠ جنيه']],
  [null, ['اشترك', 'عايز اشترك', 'عايز ادفع', 'عاوزة أدفع', 'ازاي ادفع', 'ادفع إزاي؟', 'أحول إزاي', 'هدفع فين', 'ابعت الرقم', 'طرق الدفع']],
];
const opening = { trial: '1', month: '2', none: 'عايز ادفع' } as const;
const PLANS: [Plan, string][] = [['trial', opening.trial], ['month', opening.month], [null, opening.none]];
const NAMES: Record<PaymentMethodId, { spec: string[]; more: string[] }> = {
  vodafone_cash: { spec: ['فودافون كاش', 'فودافون', 'هحول فودافون كاش', 'هدفع فودافون كاش', 'الفودافون كاش'], more: ['ڤودافون كاش', 'فودفون كاش', 'فودافون كاش.', 'هدفع بفودافون كاش', 'عايز ادفع فودافون كاش', 'عن طريق فودافون كاش', 'vodafone cash', 'Vodafone', 'cash', 'كاش فودافون', 'محفظة فودافون كاش', 'خليها فودافون كاش', 'فودافون كاش لو سمحت'] },
  instapay: { spec: ['انستا باي', 'إنستا باي', 'انستاباي', 'هحول انستا', 'انستا', 'هحول انستا باي'], more: ['InstaPay', 'instapay', 'insta pay', 'إنستاباى', 'أنستا باي', 'على انستا باي', 'هحول على الانستا باي', 'هدفع بانستا باي', 'عايز احول انستا', 'انستا باي يا باشا'] },
  card: { spec: ['فيزا', 'الفيزا', 'بالفيزا', 'هدفع بالفيزا'], more: ['visa', 'Visa', 'card', 'mastercard', 'ماستر كارد', 'فيزا كارد', 'بالكارت', 'عايز ادفع بالفيزا', 'هدفع فيزا', 'فيزا أو ماستر كارد'] },
  bank: { spec: ['تحويل بنكي', 'هحول تحويل بنكي', 'بنكي', 'حساب بنكي'], more: ['التحويل البنكي', 'تحويل بنكى', 'تحويل على البنك', 'هحول من البنك', 'هحول على حساب البنك', 'عن طريق البنك', 'البنك', 'bank'] },
};
const western = '0123456789', arabic = '٠١٢٣٤٥٦٧٨٩';
const digitForms = (n: number): string[] => [western[n], arabic[n], `«${n}»`, `رقم ${n}`, `رقم ${arabic[n]}`, `${n}️⃣`, ` ${n} `, `${n}.`];
const RECEIPT_KINDS = ['image', 'pdf'] as const;

// ───────────────────────── legacy: today's replies, written down
/** Messages with the old single text. `paymentMethods` absent, null or failing must keep every one of them. */
const names = (): Record<string, string> => ({ OLD_TRIAL: old('trial'), OLD_MONTH: old('month'), OLD_BOTH: old(null), OLD_RETURNING: old(null, null), CHOOSE_PLAN: copy.choosePlanAr(OFFER), RECEIPT_PROMPT: copy.RECEIPT_PROMPT,
  METHOD_NOTED: copy.METHOD_NOTED, SCREENSHOT: copy.PAYMENT_SCREENSHOT, RECEIVED: copy.PAYMENT_RECEIVED, PRICES: copy.offerPriceAr(OFFER, true), ASK_REASON: copy.ASK_REASON, GOODBYE: copy.OFFER_GOODBYE, COURTESY: copy.PAYWALL_COURTESY,
  AGAIN: copy.WRITE_AGAIN + copy.RECEIPT_PROMPT, HELLO: `${copy.CHAT_ACK}\n${copy.RECEIPT_PROMPT}`, STOPPED: copy.STOPPED, BACK: `${copy.BACK_AFTER_STOP}\n\n${copy.RECEIPT_PROMPT}`, TO_PAYMENT: copy.handoffLineAr('payment', true),
  TO_PERSON: copy.handoffLineAr('human_request', true), TO_UNCLEAR: copy.handoffLineAr('unclassified', true), OBJECTION: copy.PRICE_OBJECTION, HOW: copy.howItWorksAr(OFFER), MENU: copy.paywallMenuAr(OFFER), SILENCE: '' });
/** One line per turn: what was said back, then the state the payment depends on. Written by today's engine (d9bb1c2f) with `--legacy`. */
const LEGACY: [name: string, words: string[], turns: string[]][] = [
  ['week, digit, thanks, claim twice', ['1', '2', 'تمام', 'حولت', 'حولت'], [
    'OLD_TRIAL | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | seen',
    'METHOD_NOTED | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | seen',
    'RECEIPT_PROMPT | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | seen',
    'SCREENSHOT | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":true,"plan":"trial"} | seen',
    'TO_PAYMENT | payment | paywall | human | - | 0 | {"awaitingReceipt":true,"screenshotAsked":true,"plan":"trial"} | seen',
  ]],
  ['month, name, promise, receipt', ['2', 'فودافون كاش', 'هدفع بكرة', '[image]'], [
    'OLD_MONTH | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"month"} | seen',
    'METHOD_NOTED | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"month"} | seen',
    'RECEIPT_PROMPT | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"month"} | seen',
    'RECEIVED | payment | paywall | human | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"month"} | seen',
  ]],
  ['subscribe, plan, changed plan', ['اشترك', 'شهر', '3', 'خليها أسبوع', 'ازاي ادفع'], [
    'OLD_BOTH | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false} | seen',
    'OLD_MONTH | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"month"} | seen',
    'METHOD_NOTED | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"month"} | seen',
    'OLD_TRIAL | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | seen',
    'OLD_TRIAL | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | seen',
  ]],
  ['method first', ['هدفع فودافون كاش', 'هدفع انستا باي وابعتلك', '900', 'شكرا'], [
    'OLD_BOTH | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false} | seen',
    'RECEIPT_PROMPT | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false} | seen',
    'OLD_MONTH | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"month"} | seen',
    'RECEIPT_PROMPT | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"month"} | seen',
  ]],
  ['yes, yes', ['تمام', 'تمام', '1', '4'], [
    'CHOOSE_PLAN | - | paywall | sanad | pitch | 0 | none | -',
    'OLD_BOTH | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false} | seen',
    'METHOD_NOTED | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false} | seen',
    'METHOD_NOTED | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false} | seen',
  ]],
  ['how to pay, price, digit', ['عايز ادفع', 'بكام', '2', '1'], [
    'OLD_BOTH | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false} | seen',
    'PRICES | - | paywall | sanad | pitch | 0 | {"awaitingReceipt":true,"screenshotAsked":false} | seen',
    'OLD_MONTH | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"month"} | seen',
    'METHOD_NOTED | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"month"} | seen',
  ]],
  ['no', ['1', 'مش عايز', 'لا شكرا', 'شكرا'], [
    'OLD_TRIAL | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | seen',
    'ASK_REASON | - | paywall | sanad | reason | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | seen',
    'GOODBYE | - | paywall | sanad | - | 0 | {"awaitingReceipt":false,"screenshotAsked":false,"plan":"trial"} | seen',
    'COURTESY | - | paywall | sanad | - | 0 | {"awaitingReceipt":false,"screenshotAsked":false,"plan":"trial"} | seen',
  ]],
  ['expensive', ['1', 'غالي', '1'], [
    'OLD_TRIAL | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | seen',
    'OBJECTION | price | paywall | human | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | seen',
    'SILENCE | - | paywall | human | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | seen',
  ]],
  ['stop and back', ['1', 'وقف', 'كمل', '2'], [
    'OLD_TRIAL | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | seen',
    'STOPPED | - | stopped | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | seen',
    'BACK | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | seen',
    'METHOD_NOTED | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | seen',
  ]],
  ['person', ['1', 'عايز اكلم موظف', '[returned_to_sanad]', '1', '1'], [
    'OLD_TRIAL | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | seen',
    'TO_PERSON | human_request | paywall | human | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | seen',
    'MENU | - | paywall | sanad | pitch | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | seen',
    'OLD_TRIAL | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | seen',
    'METHOD_NOTED | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | seen',
  ]],
  ['unclear twice', ['1', 'كلام غريب خالص', 'كلام غريب تاني'], [
    'OLD_TRIAL | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | seen',
    'AGAIN | - | paywall | sanad | - | 1 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | seen',
    'TO_PERSON | unclassified | paywall | human | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | seen',
  ]],
  ['hello, bank, pdf', ['2', 'السلام عليكم', 'تحويل بنكي', '[pdf]'], [
    'OLD_MONTH | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"month"} | seen',
    'HELLO | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"month"} | seen',
    'METHOD_NOTED | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"month"} | seen',
    'RECEIVED | payment | paywall | human | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"month"} | seen',
  ]],
  ['[late] double tap', ['1', '1', '2', '2', 'انستا باي'], [
    'OLD_TRIAL | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | sent',
    'OLD_TRIAL | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | seen',
    'METHOD_NOTED | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | seen',
    'METHOD_NOTED | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | seen',
    'METHOD_NOTED | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false,"plan":"trial"} | seen',
  ]],
  ['[returning] renew', ['اشترك', '1', 'فيزا', 'تمام', 'دفعت'], [
    'OLD_RETURNING | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false} | seen',
    'METHOD_NOTED | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false} | seen',
    'METHOD_NOTED | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false} | seen',
    'RECEIPT_PROMPT | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":false} | seen',
    'SCREENSHOT | - | paywall | sanad | - | 0 | {"awaitingReceipt":true,"screenshotAsked":true} | seen',
  ]],
];
const seen = (c: Chat): string => {
  const all = names(), text = c.text, name = Object.keys(all).find(k => all[k] === text), p = c.payment as (Payment & Record<string, unknown>) | null, { menu: m, ...rest } = p ?? {} as Payment;
  return [name ?? `?${text}`, c.last.handoff?.reason ?? '-', c.state.stage, c.state.owner, c.state.awaiting ?? '-', c.state.unknownCount, p ? JSON.stringify(rest) : 'none', m ? m.sentAtMs || m.firstSentAtMs ? 'seen' : 'sent' : '-'].join(' | ');
};
async function drive(c: Chat, said: string): Promise<void> {
  if (said === '[image]' || said === '[pdf]') await c.say('', { kind: said.slice(1, -1) as InboundKind });
  else if (said === '[returned_to_sanad]') await c.event({ kind: 'returned_to_sanad', by: 'staff', atMs: 0 });
  else await c.say(said);
}
async function legacy(): Promise<void> {
  const variants: [string, Shop][] = [['absent', { methods: 'absent' }], ['null', { methods: null }], ['throws', { methods: 'throws' }]];
  for (const [name, words, turns] of LEGACY) {
    const open = (shop: Shop) => name.startsWith('[returning]') ? Chat.returning(shop) : Chat.atOffer(shop, name.startsWith('[late]') ? 'late' : 'now');
    if (ARG('legacy') !== undefined) { const c = await open({ methods: 'absent' }), rows: string[] = []; for (const w of words) { await drive(c, w); rows.push(seen(c)); } console.log(`  // ${name}: ${words.join(' · ')}\n  [${rows.map(r => `\n    ${JSON.stringify(r)}`).join(',')},\n  ],`); continue; }
    for (const [variant, shop] of variants) await scenario('legacy', `${name} (${variant})`, async () => {
      const c = await open(shop), plain = await open({ methods: 'absent' });
      for (const [turn, w] of words.entries()) {
        await drive(c, w); await drive(plain, w);
        c.eq(seen(c), turns[turn], `turn ${turn + 1} «${w}» as before the change`);
        c.eq(c.last, plain.last, `turn ${turn + 1} «${w}»: replies, events and state byte for byte`); c.eq(c.state, plain.state, `turn ${turn + 1} «${w}»: delivered state`);
      }
    });
  }
}

// ───────────────────────── the same words with the old text and with the new steps
/** Rules 8–10: whatever is no digit, name or plan is answered as after the old text, except for the closing line while no account went out. */
const NOBODY = 'محدش رد عليا', NO_WALLET = 'معنديش فودافون كاش', NEEDS_LIST = ['انستا باي مش شغال', 'لو دفعت هشتغل امتى'];
class Twin {
  /** null = they said they paid while the list was out: the specification does not say which closing line follows. */
  choosing: boolean | null = true;
  /** The two talks went different ways on purpose; nothing after it can be compared. */
  over = false;
  constructor(public now: Chat, public before: Chat, public methods: PaymentMethod[]) {}
  static async open(methods: PaymentMethod[], ai: Answer, delivery: Delivery, first: string, account?: string): Promise<Twin> {
    const t = new Twin(await Chat.atOffer({ methods, ai }, delivery), await Chat.atOffer({ methods: 'absent', ai }, delivery), methods);
    await t.now.say(first); await t.before.say(first); if (!isMenu(t.now.text)) t.now.eq(t.now.texts, 'the menu', 'the menu before the question');
    if (account) { t.now.arriveNow(); t.before.arriveNow(); await t.now.say(account); await t.before.say(account); t.choosing = false; t.now.eq(t.now.payment?.method, IDS.find(id => NAMES[id].spec.includes(account)), 'the account before the question'); }
    return t;
  }
  async say(said: string, o: Say = {}): Promise<this> {
    if (this.over) return this;
    const { now, before } = this, waiting = now.payment?.awaitingReceipt && now.state.owner !== 'human', had = now.payment; await now.say(said, o);
    // The one deliberate difference: before any account a photo of the transfer is not asked for.
    if (this.choosing && waiting && said === NOBODY) { now.is(`${copy.NOBODY_ANSWERED}\n${PICK}`, `«${said}» before any account`).eq(now.last.handoff, null, 'no hand-off'); this.over = true; return this; }
    // The second one: with a single account on their screen, «معنديش فودافون كاش» needs the list, not «send the receipt».
    if (this.choosing === false && waiting && said === NO_WALLET) { now.is(menu(now.payment?.plan ?? null, this.methods), `«${said}» after an account`).eq(now.last.handoff, null, 'no hand-off'); this.over = true; return this; }
    await before.say(said, o);
    const plan: Plan = before.payment?.plan ?? null; let again = false;
    // The third one: with an account on their screen the same account, explained, and at the second time a person as well.
    if (this.choosing === false && had?.method && plan === (had.plan ?? null) && !NEEDS_LIST.includes(said) && before.texts.some(text => text.includes(OLD_TAIL))) {
      if (had.explained) now.eq(now.last.handoff?.reason, 'payment', `«${said}» after the explanation`); else now.is(explained(M[had.method], plan, this.methods), `«${said}» after an account`).eq(now.last.handoff, null, 'no hand-off');
      this.over = true; return this;
    }
    const expected = before.texts.map(text => { if (!text.includes(OLD_TAIL)) return text; again = true; return menu(plan, this.methods); });
    if (again) this.choosing = true;
    const picking = expected.map(text => text.split(copy.RECEIPT_PROMPT).join(PICK));
    now.eq(now.texts, this.choosing || this.choosing === null && now.payment?.choosing ? picking : expected, `«${said}» as after the old text`);
    if (this.choosing && now.text === copy.PAYMENT_SCREENSHOT && /حولت/u.test(said)) this.choosing = null;
    now.eq({ reason: now.last.handoff?.reason, stage: now.state.stage, owner: now.state.owner, waiting: now.payment?.awaitingReceipt }, { reason: before.last.handoff?.reason, stage: before.state.stage, owner: before.state.owner, waiting: before.payment?.awaitingReceipt }, `«${said}»: hand-off, stage and owner as after the old text`);
    return this;
  }
}
const TALK = ['تمام', 'شكرا', 'تمام شكرا', 'اوك', 'حاضر', 'ماشي', 'هدفع بكرة', 'هدفع بكره ان شاء الله', 'ماشي هحول', 'هحول دلوقتي وابعتلك', 'السلام عليكم', 'كلام غريب خالص', 'هو لازم ابعت صورة', 'اسم المستلم ايه', 'المكان فين',
  'غالي', 'غالي عليا اوي', 'السعر عالي ليه كده', 'خايف', 'خايف يكون نصب', 'نصب', 'ده نصب؟', 'مش عايز', 'لا شكرا', 'مش هدفع حاجة', 'هفكر', 'معيش فلوس دلوقتي', 'ظروفي صعبة', 'وقف', 'موظف', 'عايز اكلم موظف', 'محدش رد عليا',
  'بكام', 'ازاي', 'انت روبوت؟', 'مين معايا', 'لو دفعت هشتغل امتى', 'هتضمنولي شغل؟', 'الفلوس بترجع لو مشتغلتش؟', 'معنديش فودافون كاش', 'انستا باي مش شغال', 'شغل مبيعات في طنطا', 'مش فاهم', 'امسح بياناتي', 'هروح احول وارجعلك', 'هجيب الفلوس وارجعلك', '👍', '؟', 'حولت 900 جنيه'];
const AIS: [string, Answer][] = [['no answer', null], ['answer', { kind: 'answer', text: 'حقك تسأل، ده اشتراك مرة واحدة.' } as Answer], ['quiet answer', { kind: 'answer', text: 'ربنا يعينك.', invite: false } as Answer], ['noted', { kind: 'noted', text: '' } as Answer],
  ['subscribe', { kind: 'subscribe', text: '' } as Answer], ['staff', { kind: 'staff', text: '' } as Answer], ['goodbye', { kind: 'goodbye', text: '' } as Answer], ['down', { kind: 'down', text: '' } as unknown as Answer]];
/** Fixed seed: the same conversations on every machine. */
const random = (seed: number) => (): number => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

async function rules(): Promise<void> {
  const orders = Object.entries(ORDERS);
  await scenario('1', 'the texts themselves', async () => {
    const c = await Chat.atOffer(shopOf(FOUR)); await c.say('1'); c.menu('trial');
    c.is('تمام 👌 أسبوع تجربة بـ250 جنيه.\n\nتحب تدفع بإيه؟\n1️⃣ فودافون كاش\n2️⃣ انستا باي\n3️⃣ فيزا أو ماستر كارد\n4️⃣ تحويل بنكي\n\nابعت الرقم وهبعتلك البيانات.', 'the menu, letter for letter');
    await c.say('3'); c.is('ادفع 250 جنيه بالكارت من اللينك ده 👇\nhttps://pay.example/x\nالمبلغ المطلوب: 250 جنيه\n\nبعدها ابعت صورة تأكيد الدفع هنا، والفريق يراجعها ويفعّل اشتراكك.', 'the card, letter for letter');
  });
  for (const [plan, words] of START_WORDS) for (const said of words) {
    await scenario('legacy', `«${said}» at the offer sends the old text today`, async () => { const c = await Chat.atOffer({ methods: 'absent' }); await c.say(said); c.is(old(plan)); });
    for (const [order, methods] of orders) await scenario('1', `«${said}» at the offer [${order}]`, async () => { const c = await Chat.atOffer(shopOf(methods)); await c.say(said); c.menu(plan).eq(c.payment?.method, undefined, 'no method yet'); });
  }
  for (const [order, methods] of orders) {
    await scenario('1', `yes, then the week [${order}]`, async () => { const c = await Chat.atOffer(shopOf(methods)); await c.say('تمام'); c.is(copy.choosePlanAr(OFFER)); await c.say('1'); c.menu('trial'); });
    await scenario('1', `yes, yes [${order}]`, async () => { const c = await Chat.atOffer(shopOf(methods)); await c.say('تمام'); await c.say('تمام'); c.menu(null); });
    // ── 2 and 4: every way of naming a line, and every next one
    for (const [plan, first] of PLANS) for (const [i, m] of methods.entries()) {
      for (const said of digitForms(i + 1)) await scenario('2', `«${first}» then «${said}» [${order}]`, async () => { const c = await Chat.atOffer(shopOf(methods)); await c.say(first); c.menu(plan); await c.say(said); c.details(m, plan); });
      for (const [kind, list] of [['2', NAMES[m.id].spec], ['2 spelling', NAMES[m.id].more]] as const) for (const said of list) await scenario(kind, `«${first}» then «${said}» [${order}]`, async () => { const c = await Chat.atOffer(shopOf(methods)); await c.say(first); c.menu(plan); await c.say(said); c.details(m, plan); });
      for (const [j, next] of methods.entries()) for (const said of [String(j + 1), arabic[j + 1], NAMES[next.id].spec[0], NAMES[next.id].spec[1]]) await scenario('4', `${m.id}, then «${said}» [${order}, ${first}]`, async () => {
        const c = await Chat.atOffer(shopOf(methods)); await c.say(first); await c.say(String(i + 1)); c.details(m, plan); await c.say(said); c.details(next, plan); await c.say(String(i + 1)); c.details(m, plan);
      });
    }
    // ── 3
    for (const above of [methods.length + 1, 7, 9]) for (const said of [western[above], arabic[above], `رقم ${above}`]) for (const [plan, first] of PLANS) await scenario('3', `«${first}» then «${said}» [${order}]`, async () => {
      const c = await Chat.atOffer(shopOf(methods)); await c.say(first); c.menu(plan); await c.say(said); c.menu(plan); await c.say('2'); c.details(methods[1], plan);
    });
    // ── 4: the account again, explained; the digit still counts in the list above it
    for (const again of ['ازاي ادفع', 'عايز ادفع', 'أدفع إزاي؟']) for (const [plan, first] of PLANS) await scenario('4', `details, «${again}» [${order}, ${first}]`, async () => {
      const c = await Chat.atOffer(shopOf(methods)); await c.say(first); await c.say('1'); c.details(methods[0], plan); await c.say(again); c.is(explained(methods[0], plan, methods), 'the account, explained'); await c.say('تمام'); c.is(copy.RECEIPT_PROMPT); await c.say('2'); c.details(methods[1], plan);
    });
    // ── 5
    for (const said of ['شهر', '900', '٩٠٠', 'الشهر', 'خليها شهر']) {
      await scenario('5', `no plan, «${said}» at the menu [${order}]`, async () => { const c = await Chat.atOffer(shopOf(methods)); await c.say('عايز ادفع'); c.menu(null); await c.say(said); c.menu('month'); await c.say('1'); c.details(methods[0], 'month'); });
      await scenario('5', `no plan, details, «${said}» [${order}]`, async () => { const c = await Chat.atOffer(shopOf(methods)); await c.say('ازاي ادفع'); await c.say('2'); c.details(methods[1], null); await c.say(said); c.details(methods[1], 'month'); await c.say('1'); c.details(methods[0], 'month'); });
      await scenario('5', `week, then «${said}» at both steps [${order}]`, async () => { const c = await Chat.atOffer(shopOf(methods)); await c.say('1'); await c.say(said); c.menu('month'); await c.say('2'); c.details(methods[1], 'month'); await c.say('أسبوع'); c.details(methods[1], 'trial'); await c.say(said); c.details(methods[1], 'month'); });
    }
    await scenario('5', `both prices, no numbers beside them [${order}]`, async () => { const c = await Chat.atOffer(shopOf(methods)); await c.say('عايز ادفع'); c.menu(null); const head = c.text.split('تحب تدفع بإيه؟')[0]; c.eq([head.includes('250'), head.includes('900'), /\d️⃣/u.test(head)], [true, true, false], 'both prices and no list numbers'); });
    // ── 6
    for (const m of methods) for (const said of NAMES[m.id].spec) await scenario('6', `«${said}» at the offer [${order}]`, async () => { const c = await Chat.atOffer(shopOf(methods)); await c.say(said); c.details(m, null); await c.say('تمام'); c.is(copy.RECEIPT_PROMPT); await c.say('شهر'); c.details(m, 'month'); });
    // ── 7
    for (const kind of RECEIPT_KINDS) for (const [plan, first] of PLANS) for (const account of [false, true]) await scenario('7', `${kind} ${account ? 'after the details' : 'at the menu'} [${order}, ${first}]`, async () => {
      const c = await Chat.atOffer(shopOf(methods)); await c.say(first); c.menu(plan); if (account) await c.say('1'); await c.say('', { kind }); c.handoff('payment', copy.PAYMENT_RECEIVED);
    });
    for (const claim of ['حولت', 'دفعت', 'تم التحويل']) for (const account of [false, true]) await scenario('7', `«${claim}» twice ${account ? 'after the details' : 'at the menu'} [${order}]`, async () => {
      const c = await Chat.atOffer(shopOf(methods)); await c.say('1'); c.menu('trial'); if (account) { await c.say('1'); c.details(methods[0], 'trial'); }
      await c.say(claim); c.is(copy.PAYMENT_SCREENSHOT).eq([c.last.handoff, c.payment?.awaitingReceipt, c.payment?.plan], [null, true, 'trial'], 'still waiting, plan kept'); await c.say(claim); c.handoff('payment');
    });
    // ── 8 and 9: the closing line
    for (const said of ['تمام', 'شكرا', 'هدفع بكرة', 'ماشي هحول', 'هحول بليل ان شاء الله', 'السلام عليكم', 'كلام غريب خالص']) {
      const line = (tail: string) => said === 'السلام عليكم' ? `${copy.CHAT_ACK}\n${tail}` : said === 'كلام غريب خالص' ? copy.WRITE_AGAIN + tail : tail;
      await scenario('8', `«${said}» at the menu, then the digit [${order}]`, async () => { const c = await Chat.atOffer(shopOf(methods)); await c.say('2'); c.menu('month'); await c.say(said); c.is(line(PICK)).eq(c.payment?.choosing, true, 'still choosing'); await c.say('٢'); c.details(methods[1], 'month'); });
      await scenario('9', `«${said}» after the details [${order}]`, async () => { const c = await Chat.atOffer(shopOf(methods)); await c.say('2'); await c.say('2'); c.details(methods[1], 'month'); await c.say(said); c.is(line(copy.RECEIPT_PROMPT)).eq(c.payment?.method, methods[1].id, 'the method is kept'); });
    }
    for (const m of methods) for (const said of [`هدفع ${NAMES[m.id].spec[0]} وابعتلك`, `هحول ${NAMES[m.id].spec[0]} دلوقتي`]) await scenario('8', `promise «${said}» at the menu [${order}]`, async () => { const c = await Chat.atOffer(shopOf(methods)); await c.say('1'); c.menu('trial'); await c.say(said); c.details(m, 'trial'); });
    await scenario('8', `under an answer of the model [${order}]`, async () => { const c = await Chat.atOffer(shopOf(methods, { ai: { kind: 'answer', text: 'آه عشان الفريق يفعّل.' } as Answer })); await c.say('1'); await c.say('هو لازم ابعت صورة'); c.is(`آه عشان الفريق يفعّل.\n${PICK}`); });
    // ── 14 and 15
    for (const [first, second, plan] of [['1', '1', 'trial'], ['1', '2', 'month'], ['2', '2', 'month'], ['2', '1', 'trial'], ['عايز ادفع', '1', 'trial'], ['اشترك', '٢', 'month']] as const) for (const delivery of ['never', 'late'] as const) await scenario('14', `«${first}» «${second}» before the menu arrived (${delivery}) [${order}]`, async () => {
      const c = await Chat.atOffer(shopOf(methods), delivery); await c.say(first); await c.say(second); c.menu(plan).eq(c.payment?.method, undefined, 'no method picked'); c.arriveNow(); await c.say('2'); c.details(methods[1], plan);
    });
    await scenario('14', `a name needs no delivered menu [${order}]`, async () => { const c = await Chat.atOffer(shopOf(methods), 'never'); await c.say('1'); await c.say(NAMES[methods[0].id].spec[0]); c.details(methods[0], 'trial'); });
    await scenario('14', `«تمام» before the menu arrived [${order}]`, async () => { const c = await Chat.atOffer(shopOf(methods), 'never'); await c.say('1'); await c.say('تمام'); c.is(PICK); });
    await scenario('14', `the first copy arrived, the second is on its way [${order}]`, async () => { const c = await Chat.atOffer(shopOf(methods), 'late'); await c.say('1'); await c.say('2'); c.menu('month'); await c.say('2'); c.details(methods[1], 'month'); });
    for (const [i, m] of methods.entries()) await scenario('15', `swipe on the menu with ${i + 1} [${order}]`, async () => {
      const c = await Chat.atOffer(shopOf(methods)); await c.say('1'); await c.say('بكام'); c.is(copy.offerPriceAr(OFFER, true)); await c.say('السلام عليكم'); await c.say(String(i + 1), { quote: c.ref(isMenu) }); c.details(m, 'trial');
      await c.say('بكام'); await c.say(arabic[i + 1], { quote: c.ref(isMenu) }); c.details(m, 'trial');
    });
    await scenario('15', `swipe on the first of two copies [${order}]`, async () => { const c = await Chat.atOffer(shopOf(methods)); await c.say('1'); await c.say('ازاي ادفع'); c.menu('trial'); await c.say('بكام'); await c.say('2', { quote: c.ref(isMenu, true) }); c.details(methods[1], 'trial'); });
    await scenario('15', `swipe on the offer is the plan [${order}]`, async () => { const offer = (t: string) => t.startsWith('الترشيحات دي كانت مجانًا'), c = await Chat.atOffer(shopOf(methods)); await c.say('1'); c.menu('trial'); await c.say('2', { quote: c.ref(offer) }); c.menu('month'); await c.say('1'); c.details(methods[0], 'month'); await c.say('1', { quote: c.ref(offer) }); c.details(methods[0], 'trial'); });
    await scenario('15', `the price list below the menu owns a bare digit, as today [${order}]`, async () => { const c = await Chat.atOffer(shopOf(methods)); await c.say('1'); await c.say('بكام'); await c.say('2'); c.menu('month'); });
    // ── 16
    for (const methodsNow of [null, 'absent', 'throws'] as const) for (const [plan, first] of PLANS) for (const said of ['2', '١']) {
      await scenario('16', `methods ${methodsNow}, then «${said}» [${order}, ${first}]`, async () => { const c = await Chat.atOffer(shopOf(methods)); await c.say(first); c.menu(plan); c.use({ methods: methodsNow }); await c.say(said); c.is(old(plan)).eq([c.payment?.choosing ?? false, c.payment?.awaitingReceipt], [false, true], 'the accounts are out'); await c.say('تمام'); c.is(copy.RECEIPT_PROMPT); });
      await scenario('16', `methods ${methodsNow}, no old text, then «${said}» [${order}, ${first}]`, async () => { const c = await Chat.atOffer(shopOf(methods)); await c.say(first); c.menu(plan); c.use({ methods: methodsNow, instructions: false }); await c.say(said); c.eq([c.last.handoff !== null, c.text.length > 0], [true, true], 'a person, with a line for the customer'); });
    }
    // ── 17
    for (const m of methods) for (const said of [NAMES[m.id].spec[0], NAMES[m.id].spec[2]]) await scenario('17', `voice «${said}» at the offer, the menu and after an account [${order}]`, async () => {
      let c = await Chat.atOffer(shopOf(methods)); await c.say(said, { kind: 'voice' }); c.details(m, null);
      c = await Chat.atOffer(shopOf(methods)); await c.say('2'); await c.say(said, { kind: 'voice' }); c.details(m, 'month');
      c = await Chat.atOffer(shopOf(methods)); await c.say('1'); await c.say('1'); await c.say(said, { kind: 'voice' }); c.details(m, 'trial');
    });
  }
  // ── 5: what the month on sale changes
  for (const said of ['انا شغال في بنك وعايز اشترك', 'كنت محاسب في بنك مصر وعايز اشترك ازاي', 'معايا كاش وعايز اشترك', 'عايز اشترك عشان الاقي شغل في بنك']) {
    await scenario('legacy', `«${said}» at the offer sends the old text today`, async () => { const c = await Chat.atOffer({ methods: 'absent' }); await c.say(said); c.is(old(null)); });
    await scenario('1', `«${said}»: a word about their life picks no account`, async () => { const c = await Chat.atOffer(shopOf(FOUR)); await c.say(said); c.menu(null); });
  }
  // A doubt or a goodbye in between: the list is still the last numbered one on their screen.
  for (const swipe of [false, true]) for (const [label, words] of [['a doubt', ['هفكر']], ['a goodbye', ['مش عايز', 'لا شكرا']]] as const) await scenario(swipe ? '15' : '2', `the menu, ${label}, then «2»${swipe ? ' swiped on the menu' : ''}`, async () => {
    const c = await Chat.atOffer(shopOf(FOUR)); await c.say('1'); c.menu('trial'); for (const w of words) await c.say(w); await c.say('2', swipe ? { quote: c.ref(isMenu) } : {}); c.details(I, 'trial');
  });
  // The period and the way to pay in one message: both count, or the sum is wrong.
  for (const [said, m] of [['شهر فودافون كاش', V], ['فودافون كاش شهر', V], ['هحول 900 انستا باي', I]] as const) await scenario('5 and 2 in one', `«${said}» at the offer, the menu of the week and after its details`, async () => {
    let c = await Chat.atOffer(shopOf(FOUR)); await c.say('1'); await c.say(said); c.details(m, 'month');
    c = await Chat.atOffer(shopOf(FOUR)); await c.say('1'); await c.say('4'); await c.say(said); c.details(m, 'month');
    c = await Chat.atOffer(shopOf(FOUR)); await c.say(said); c.details(m, 'month');
  });
  await scenario('10 talk', 'stop, back, then the digit', async () => { const c = await Chat.atOffer(shopOf(FOUR)); await c.say('1'); await c.say('وقف'); c.is(copy.STOPPED); await c.say('كمل'); c.is(`${copy.BACK_AFTER_STOP}\n\n${PICK}`); await c.say('2'); c.details(I, 'trial'); });
  await scenario('10 talk', 'stop at the menu, then the receipt', async () => { const c = await Chat.atOffer(shopOf(FOUR)); await c.say('1'); await c.say('وقف'); await c.say('', { kind: 'image' }); c.handoff('payment', copy.PAYMENT_RECEIVED); });
  // The independent review of 2026-12-23: a sum, a period or an account that was not the one they asked for.
  const review = async (name: string, says: string[], check: (c: Chat) => void) => scenario('review', name, async () => { const c = await Chat.atOffer(shopOf(FOUR)); for (const said of says) await c.say(said); check(c); });
  for (const [says, method, plan] of [
    [['1', 'هدفع شهر فودافون كاش'], V, 'month'], [['1', 'هحول 900 فودافون كاش'], V, 'month'], [['2', 'هدفع اسبوع فودافون كاش'], V, 'trial'], [['1', '1', 'هحول 900 انستا'], I, 'month'],
    [['1', 'شهر فودافون كاش'], V, 'month'], [['شهر فودافون كاش'], V, 'month'], [['1', '1', 'هفكر', '2'], I, 'trial'], [['1', 'هفكر', '2'], I, 'trial'],
    [['2', '1', 'الشهر'], V, 'month'], [['1', '1', '250 جنيه'], V, 'trial'], [['1', 'اتنين'], I, 'trial'], [['1', 'رقم واحد'], V, 'trial'], [['1', 'التانية'], I, 'trial'],
  ] as const) await review(`«${says.join('» «')}» is ${method.id}, ${plan}`, [...says], c => c.details(method, plan));
  // «I'll pay at the start of the month» is a date, never the month plan.
  for (const when of ['هدفع اول الشهر', 'هحول اخر الشهر ان شاء الله', 'هدفع بعد اسبوع', 'هدفع الشهر الجاي']) {
    await review(`«${when}» at the menu keeps the week`, ['1', when, '1'], c => c.details(V, 'trial'));
    await review(`«${when}» after an account keeps the week`, ['1', '1', when, '2'], c => c.details(I, 'trial'));
  }
  for (const other of ['في طريقة تانية؟', 'عايز طريقة دفع تانية', 'طرق الدفع ايه', 'معنديش فودافون']) await review(`«${other}» after an account is the list`, ['1', '1', other], c => c.menu('trial'));
  await review('a number that leads nowhere reaches a person', ['1', '7', '7', '7'], c => c.handoff('payment'));
  await scenario('review', 'the methods change after an account was sent', async () => { const c = await Chat.atOffer(shopOf(FOUR)); await c.say('1'); await c.say('1'); c.use({ methods: [I, V] }); await c.say('2'); c.is(menu('trial', [I, V])); });
  await scenario('review', 'a photo after «هفكر» is the transfer', async () => { const c = await Chat.atOffer(shopOf(FOUR)); await c.say('1'); await c.say('1'); await c.say('هفكر'); await c.say('', { kind: 'image' }); c.handoff('payment', copy.PAYMENT_RECEIVED); });
  await scenario('10 talk', '«nobody answered» at the menu: still no account', async () => { const c = await Chat.atOffer(shopOf(FOUR)); await c.say('1'); await c.say(NOBODY); c.is(`${copy.NOBODY_ANSWERED}\n${PICK}`).eq(c.payment?.choosing, true, 'still choosing'); await c.say('تمام'); c.is(PICK); await c.say('2'); c.details(I, 'trial'); await c.say(NOBODY); c.is(copy.PAYMENT_SCREENSHOT); });
  await scenario('5', 'no month on sale', async () => { const c = await Chat.atOffer(shopOf(FOUR, { offer: { ...OFFER, month: null } as OfferTerms })); await c.say('اشترك'); c.menu(null); await c.say('1'); c.is(copy.paymentDetailsAr(V, '250 جنيه')); });
  await scenario('6', 'a promise with a method at the offer', async () => { const c = await Chat.atOffer(shopOf(FOUR)); await c.say('هحول انستا باي وابعتلك'); c.details(I, null); });
  await scenario('6', 'a digit after a method named first', async () => { const c = await Chat.atOffer(shopOf(FOUR)); await c.say('فودافون كاش'); c.details(V, null); await c.say('2'); c.details(V, 'month'); });
  // ── 7: the sum they wrote
  for (const account of [false, true]) await scenario('7', `the sum decides the plan (${account ? 'details' : 'menu'})`, async () => {
    let c = await Chat.atOffer(shopOf(FOUR)); await c.say('1'); if (account) await c.say('1'); await c.say('حولت 900 جنيه'); c.is(copy.PAYMENT_SCREENSHOT).eq(c.payment?.plan, 'month', 'the plan they paid');
    c = await Chat.atOffer(shopOf(FOUR)); await c.say('1'); if (account) await c.say('1'); await c.say('900 جنيه', { kind: 'image' }); c.handoff('payment', copy.PAYMENT_RECEIVED).eq(c.last.handoff!.noteAr.includes('اختار: الشهر'), true, 'the note has the month');
    c = await Chat.atOffer(shopOf(FOUR)); await c.say('1'); if (account) await c.say('1'); await c.say('', { kind: 'image', noFile: true }); c.handoff('payment', copy.PAYMENT_MEDIA_MISSING);
  });
  // ── 8: the model is told the truth
  for (const account of [false, true]) await scenario('8', `the model hears that the accounts were sent only ${account ? 'after' : 'before'} one was`, async () => {
    const c = await Chat.atOffer(shopOf(FOUR, { ai: { kind: 'answer', text: 'تمام يا فندم.' } as Answer })); await c.say('1'); c.menu('trial'); if (account) await c.say('1'); await c.say('هو لازم ابعت صورة');
    const facts = (c.calls.filter(x => x.name === 'answerQuestion').at(-1)?.args[0] as { customer: string[] } | undefined)?.customer ?? []; c.eq(facts.includes('طرق الدفع وصلته قبل كده في الشات'), account, 'the fact «the ways to pay reached them»');
  });
  for (const account of [false, true]) await scenario('8', `asked to repeat the last step (${account ? 'details' : 'menu'})`, async () => { const c = await Chat.atOffer(shopOf(FOUR)); await c.say('1'); if (account) await c.say('1'); await c.event({ kind: 'prompt_again', atMs: 0 }); c.is(`${copy.LATE_REPLY}\n${account ? copy.RECEIPT_PROMPT : PICK}`); });
  // ── 11
  for (const only of [V, I, C, B]) {
    for (const [plan, words] of START_WORDS) for (const said of words) await scenario('11', `«${said}» [${only.id} only]`, async () => { const c = await Chat.atOffer(shopOf([only])); await c.say(said); c.details(only, plan); });
    await scenario('11', `the rest of the talk [${only.id} only]`, async () => {
      const c = await Chat.atOffer(shopOf([only])); await c.say('1'); c.details(only, 'trial'); await c.say('تمام'); c.is(copy.RECEIPT_PROMPT); await c.say('شهر'); c.details(only, 'month'); await c.say('ازاي ادفع'); c.is(explained(only, 'month', [only]));
      await c.say(NAMES[only.id].spec[0]); c.details(only, 'month'); await c.say('حولت'); c.is(copy.PAYMENT_SCREENSHOT); await c.say('', { kind: 'image' }); c.handoff('payment', copy.PAYMENT_RECEIVED);
    });
    for (const delivery of ['now', 'never', 'late'] as const) await scenario('11', `«1» «1» (${delivery}) [${only.id} only]`, async () => { const c = await Chat.atOffer(shopOf([only]), delivery); await c.say('1'); await c.say('1'); c.details(only, 'trial'); });
    for (const delivery of ['never', 'late'] as const) await scenario('11', `«1» «2» (${delivery}): the month [${only.id} only]`, async () => { const c = await Chat.atOffer(shopOf([only]), delivery); await c.say('1'); await c.say('2'); c.details(only, 'month'); });
  }
  // ── 12
  for (const [order, methods] of orders) for (const said of ['اشترك', 'عايز اشترك', 'ازاي ادفع', 'عايز ادفع']) await scenario('12', `renewal «${said}» [${order}]`, async () => {
    const c = await Chat.returning(shopOf(methods)); await c.say(said); c.menu(null).eq(c.text.startsWith(PRICE), true, 'the price list on top').eq(c.calls.find(x => x.name === 'paymentMethods')?.args[1], true, 'asked as a former subscriber');
    await c.say('تمام'); c.is(PICK); await c.say('1'); c.details(methods[0], null).eq(c.text.includes('مبلغ الاشتراك'), true, 'the sum in words'); await c.say(NAMES[methods[1].id].spec[0]); c.details(methods[1], null); await c.say('تمام'); c.is(copy.RECEIPT_PROMPT); await c.say('', { kind: 'image' }); c.handoff('payment', copy.PAYMENT_RECEIVED);
  });
  await scenario('12', 'renewal after the notice', async () => { const c = await Chat.returning(shopOf(FOUR)); await c.say('كلام غريب خالص'); c.is(copy.expiredNoticeAr(c.state.expiredAtMs!)); await c.say('تمام'); c.menu(null); await c.say('4'); c.details(B, null); });
  // ── 13
  for (const [order, methods] of orders) for (const [plan, first] of PLANS) {
    const before = async () => { const c = await Chat.atOffer({ methods: 'absent' }); await c.say(first); c.is(old(plan)); c.use({ methods }); return c; };
    for (const said of ['1', '2', '٢', '4']) await scenario('13', `old text, then «${said}» [${order}, ${first}]`, async () => { const c = await before(); await c.say(said); c.is(copy.METHOD_NOTED); });
    for (const [i, m] of methods.entries()) await scenario('13', `old text, then «${NAMES[m.id].spec[0]}» [${order}, ${first}]`, async () => { const c = await before(); await c.say(NAMES[m.id].spec[0]); c.details(m, plan); await c.say('تمام'); c.is(copy.RECEIPT_PROMPT); await c.say('ازاي ادفع'); c.is(explained(m, plan, methods)); await c.say('طريقة تانية'); c.menu(plan); await c.say(String(i + 1)); c.details(m, plan); });
    for (const said of ['تمام', 'هدفع بكرة']) await scenario('13', `old text, then «${said}» [${order}, ${first}]`, async () => { const c = await before(); await c.say(said); c.is(copy.RECEIPT_PROMPT); });
    await scenario('13', `old text, then the list [${order}, ${first}]`, async () => { const c = await before(); await c.say('ازاي ادفع'); c.menu(plan); await c.say('2'); c.details(methods[1], plan); });
    await scenario('13', `old text, then the receipt [${order}, ${first}]`, async () => { const c = await before(); await c.say('', { kind: 'image' }); c.handoff('payment', copy.PAYMENT_RECEIVED); });
  }
  await scenario('13', 'a state saved before the list was tracked', async () => { const c = await Chat.atOffer(shopOf(FOUR)); await c.say('السلام عليكم'); c.state = { ...c.state, awaiting: null, payment: { awaitingReceipt: true, screenshotAsked: false } }; await c.say('2'); c.is(copy.METHOD_NOTED); });
  // ── 14: a short list, where the headline is close to its end
  { const short = [{ ...C, labelAr: 'فيزا' }, { ...I, labelAr: 'انستا' }]; await scenario('14', 'two short names: the first copy arrived, the month is on its way', async () => { const c = await Chat.atOffer(shopOf(short), 'late'); await c.say('1'); await c.say('2'); c.menu('month'); await c.say('2'); c.is(copy.paymentDetailsAr(short[1], '900 جنيه')); }); }
  // ── 18
  const NOTE: Record<PaymentMethodId, RegExp> = { vodafone_cash: /فودافون/u, instapay: /[اإ]نستا/u, card: /فيزا|كارت|كارد|بطاق/u, bank: /بنك/u };
  for (const [i, m] of FOUR.entries()) await scenario('18', `the note names ${m.id}`, async () => { const c = await Chat.atOffer(shopOf(FOUR)); await c.say('1'); await c.say(String(i + 1)); await c.say('', { kind: 'image' }); c.handoff('payment'); c.eq(IDS.filter(id => NOTE[id].test(c.last.handoff!.noteAr)), [m.id], 'methods named in the note').eq(c.last.handoff!.noteAr.includes('اختار: أسبوع التجربة'), true, 'and the plan'); });
  // ── 19 (campaign 2026-12-24): she chose the week and InstaPay, asked for the number twice, and got the list of ways both times
  for (const said of ['الرقم لو سمحت', 'الرقم اللى ابعت عليه', 'الرقم فين', 'فين الرقم اللي احول عليه؟', 'رقم ايه', 'ممكن الرقم', 'مش لاقي الرقم', 'ابعتلي الرقم تاني', 'ازاي ادفع']) for (const m of FOUR) await scenario('19', `${m.id}, then «${said}»`, async () => {
    const c = await Chat.atOffer(shopOf(FOUR)); await c.say('أسبوع تجربة'); await c.say(String(FOUR.indexOf(m) + 1)); c.details(m, 'trial'); await c.say(said); c.is(explained(m, 'trial', FOUR)).eq(c.last.handoff, null, 'no hand-off');
    if (m === I) { c.eq(/مش على رقم موبايل/u.test(c.text) && /«فودافون كاش»/u.test(c.text), true, 'an address, and what to do for a number'); await c.say('فودافون كاش'); c.details(V, 'trial'); }
  });
  for (const said of ['رقم حد اكلمه', 'ممكن رقم تليفون اكلمكم عليه', 'رقمي 01000000005', 'رقم العملية 123456']) await scenario('19', `«${said}» is no question about the account`, async () => {
    const c = await Chat.atOffer(shopOf(FOUR)); await c.say('1'); await c.say('2'); await c.say(said); c.eq(c.text.includes(ACCOUNTS.instapay), false, 'no account'); });
  await scenario('18', 'the note of a changed mind', async () => { const c = await Chat.atOffer(shopOf(FOUR)); await c.say('1'); await c.say('1'); await c.say('4'); await c.say('عايز اكلم موظف'); c.handoff('human_request'); c.eq(IDS.filter(id => NOTE[id].test(c.last.handoff!.noteAr)), ['bank'], 'the last one'); });
  await scenario('18', 'nothing chosen, nothing named', async () => { const c = await Chat.atOffer(shopOf(FOUR)); await c.say('1'); c.menu('trial'); await c.say('', { kind: 'image' }); c.handoff('payment'); c.eq(IDS.filter(id => NOTE[id].test(c.last.handoff!.noteAr)), [], 'no method in the note'); });

  // ── 8–10 against the old text, word for word
  for (const [label, ai] of AIS) for (const said of TALK) for (const [place, first, account, delivery] of [['menu', '1', undefined, 'now'], ['menu, no plan', 'عايز ادفع', undefined, 'now'], ['menu not arrived', '2', undefined, 'never'], ['details', '1', 'انستا باي', 'now']] as const) if (place === 'menu' || place === 'details' || label === 'no answer' || label === 'answer')
    await scenario(account ? '10 details' : '10 menu', `«${said}» (${place}, model: ${label})`, async () => { const t = await Twin.open(FOUR, ai, delivery, first, account); await t.say(said); });
  const dice = random(140), pick = <T,>(list: readonly T[]): T => list[Math.floor(dice() * list.length)];
  for (let i = 0; i < 250; i++) { const [label, ai] = pick(AIS), account = dice() < 0.4 ? 'انستا باي' : undefined, first = pick(['1', '2', 'عايز ادفع']), words = Array.from({ length: 3 }, () => pick(TALK));
    await scenario('10 talk', `#${i} ${first} ${account ?? ''} ${words.map(w => `«${w}»`).join(' ')} (model: ${label})`, async () => { const t = await Twin.open(FOUR, ai, 'now', first, account); for (const w of words) await t.say(w); }); }
}

// ───────────────────────── a random walk: only what must always hold
async function walk(rounds = 500): Promise<void> {
  const dice = random(20261223), pick = <T,>(list: readonly T[]): T => list[Math.floor(dice() * list.length)];
  const pool = [...TALK, ...START_WORDS.flatMap(([, w]) => w), ...START_WORDS.flatMap(([, w]) => w), ...IDS.flatMap(id => [...NAMES[id].spec, ...NAMES[id].more]), '1', '2', '3', '4', '5', '١', '٢', '٣', '٤', '1', '2', '3', '4', 'حولت', 'دفعت', 'حولت',
    'فودافون ولا انستا؟', 'ينفع فودافون كاش؟', 'فودافون كاش شهر', 'شهر انستا باي', 'مش عايز فودافون كاش', 'فيزا مش شغالة', 'عايز طريقة تانية', 'غيرها', 'الرقم غلط', 'مش عارف احول', 'كمل', 'اه', 'لا', 'موافق', 'رقم التحويل كام'];
  const orders: PaymentMethod[][] = [[V], [B], ...Object.values(ORDERS)];
  for (let i = 0; i < rounds; i++) await scenario('walk', `#${i}`, async () => {
    const methods = pick(orders), shop: Shop = { methods, ai: pick(AIS)[1] }, c = dice() < 0.12 ? await Chat.returning(shop) : await Chat.atOffer(shop, pick(['now', 'now', 'late', 'never'] as const));
    for (let turn = 3 + Math.floor(dice() * 6); turn > 0; turn--) {
      const x = dice(), o: Say = { delivery: pick(['now', 'now', 'now', 'late', 'never'] as const) };
      if (c.screen.length && dice() < 0.12) o.quote = pick(c.screen).ref;
      if (x < 0.05) await c.say(pick(['', '900 جنيه', 'تم', 'السلام عليكم']), { ...o, kind: pick(RECEIPT_KINDS) });
      else if (x < 0.1) await c.say(pick(pool), { ...o, kind: 'voice' });
      else if (x < 0.13) await c.event({ kind: 'prompt_again', atMs: 0 });
      else if (x < 0.16) { c.use({ methods: pick([null, 'throws', methods, methods, pick(orders)] as const) }); await c.say(pick(pool), o); }
      else if (c.state.owner === 'human') await c.event({ kind: 'returned_to_sanad', by: 'staff', atMs: 0 });
      else await c.say(pick(pool), o);
    }
  });
}

(async () => {
  const warn = console.warn; console.warn = () => undefined; // 'throws' is logged on every turn
  if (ARG('say') !== undefined) {
    current = { rule: 'say', name: '' }; ran.set('say', { all: 1, ms: 0, bad: new Set() });
    const c = await Chat.atOffer({ methods: ARG('methods') === undefined ? FOUR : ARG('methods') === 'old' ? 'absent' : ORDERS[ARG('methods')!] ?? [V], ai: AIS.find(([name]) => name === ARG('model'))?.[1] ?? null }, (ARG('delivery') as Delivery | undefined) ?? 'now');
    for (const said of ARG('say')!.split('|')) await (said.startsWith('voice:') ? c.say(said.slice(6), { kind: 'voice' }) : drive(c, said));
    console.log(c.talk, '\n   state:', JSON.stringify({ ...c.payment, menu: undefined, awaiting: c.state.awaiting }), fails.map(f => `\n✗ ${f.what}`).join('')); return;
  }
  const began = Date.now(); await legacy();
  if (ARG('legacy') !== undefined) return;
  await rules(); const walked = Date.now(); await walk(); console.warn = warn;
  const full = ARG('full') !== undefined, shown = new Map<string, number>();
  for (const f of fails) {
    const n = (shown.get(f.rule) ?? 0) + 1; shown.set(f.rule, n); if (!full && n > 3) continue;
    console.log(`\n✗ rule ${f.rule} — ${f.name}\n  ${f.what}\n  expected: ${f.expected.replace(/\n/gu, '\n            ')}\n  got:      ${f.got.replace(/\n/gu, '\n            ')}\n${f.talk}`);
  }
  let all = 0, bad = 0;
  console.log('');
  for (const [rule, r] of ran) { all += r.all; bad += r.bad.size; console.log(`${r.bad.size ? '✗' : '✓'} rule ${rule}: ${r.all - r.bad.size}/${r.all} (${Math.round(r.ms)} ms)`); }
  console.log(`${bad ? '✗' : '✓'} ${all - bad} of ${all} scenarios (${Date.now() - began} ms, walk ${Date.now() - walked} ms)${bad && !full ? ' — three failures per rule shown, --full for all' : ''}`);
  if (fails.length) process.exitCode = 1;
})().catch(err => { console.error(err); process.exitCode = 1; });
