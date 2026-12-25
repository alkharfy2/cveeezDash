import './sanad-test-guard';
import assert from 'node:assert/strict';
/**
 * Owner 2026-12-24: «مفيش حد، هو ليه أصلا سند بيحوّل للفريق؟». On a number nobody watches Sanad keeps the chat and the owner is told; money somebody says
 * they sent, a crisis and subscribers still wait for a person. And the one written offer to the customers who were left waiting: «1» and «2» under it open the payment.
 * `--say="عايز أكلم موظف|1"` prints one conversation from the offer.
 */
import { questionDispatchPatch } from '../sanad/funnel/question-dispatch';
import { initialFunnelState, step } from '../sanad/funnel/engine';
import { chat as guidedChat } from './sanad-guided-chat';
import * as copy from '../sanad/funnel/copy';
import type { OfferTerms } from '../sanad/plans/config';
import type { PaymentMethod } from '../sanad/plans/types';
import type { ExtractedProfile, FunnelInput, FunnelServices, FunnelState, InboundKind, JobSearch, StepResult } from '../sanad/funnel/types';

const OFFER = { trial: { durationAr: 'أسبوع', priceEgp: 250, guarantee: { jobs: 7, extensionAr: 'أسبوع' } }, month: { durationAr: 'شهر', priceEgp: 900 } } as OfferTerms;
const METHODS: PaymentMethod[] = [{ id: 'vodafone_cash', labelAr: 'فودافون كاش', textAr: 'حوّل {amount} على 01000000001' }, { id: 'instapay', labelAr: 'انستا باي', textAr: 'حوّل {amount} على test@instapay' }];
const profile: ExtractedProfile = { track: 'accounting', roleIds: ['acc_general'], years: 4, cityText: 'مدينة نصر', governorate: 'cairo', metro: 'greater_cairo', gender: 'male', militaryStatus: 'completed',
  nationality: 'EG', certificates: [], skills: ['excel'], currentEmployer: null, summaryAr: 'محاسب خبرة 4 سنين', facts: [{ id: 'f1', type: 'years', valueAr: '4 سنين', source: 'cv_pdf', confirmed: false }] };
type Answer = Awaited<ReturnType<NonNullable<FunnelServices['answerQuestion']>>>;
interface Shop { staff?: boolean | 'throws' | 'absent'; ai?: Answer; previewDown?: boolean; list?: (query: JobSearch) => typeof items }
const items = [{ rank: 1, vacancyId: 'v1', titleAr: 'محاسب', employerAr: 'شركة', placeAr: 'القاهرة', fresh: true, channel: 'email' as const, reasonsAr: ['نفس تخصصك'], contact: null }];
const services = (shop: Shop): FunnelServices => ({
  gmailAvailable: () => false, async gmailConnected() { return false; }, async gmailCommand() { return ''; },
  async paymentInstructionsAr() { return null; }, async paymentMethods() { return { methods: structuredClone(METHODS), priceAr: 'السعر' }; }, async offerTerms() { return OFFER; },
  async controlQuestionDelivered() { return true; }, async buildMaster() { return { ok: false, error: 'unavailable' } as never; }, async correctMaster() { throw new Error('unused'); },
  async approveMaster() { return { ok: true }; }, async masterApproved() { return null; }, async recordForward() { return { ok: true, status: 'private' }; }, async previewAvailability() { return 'available'; },
  async suggestJobs() { return items; }, async claimExtraction() { return { ok: true }; }, async releaseExtraction() { /* nothing claimed */ }, async transcribe() { return { ok: true, text: 'تمام' }; },
  async extractCv() { return { ok: true, profile: structuredClone(profile) }; }, async applyCorrection(p) { return { ok: true, profile: p }; },
  async buildPreview() { return shop.previewDown ? { ok: false, error: 'unavailable' } as never : { ok: true, result: { status: 'shown', searchedPairs: 0, cacheOnly: true, items } }; }, async markPreviewUsed() { /* once */ },
  async priceTextAr() { return 'السعر'; }, async moderatorActive() { return false; }, profileId: () => 'profile-1', async answerQuestion() { return shop.ai ?? null; },
  ...(shop.staff === 'absent' ? {} : { staffAnswers: () => { if (shop.staff === 'throws') throw new Error('down'); return shop.staff ?? false; } }),
} as FunnelServices);

const START = Date.UTC(2026, 11, 24, 9, 0);
class Chat {
  state: FunnelState; last!: StepResult; now = START; readonly searched: JobSearch[] = []; private n = 0;
  constructor(public shop: Shop = {}) {
    const s = this.state = initialFunnelState({ nowMs: START - 60_000 }); s.stage = 'card'; s.consent = { version: 'consent-v1', atMs: START - 50_000, inboundId: 'consent', reply: '1' };
    s.cardQuestion = { atMs: START - 40_000, inboundId: 'card', sentAtMs: START - 39_000 };
    s.profile = structuredClone(profile); s.profileDemographics = { gender: 'male', militaryStatus: 'completed', nationality: 'EG', confirmed: false };
  }
  static async atOffer(shop: Shop = {}): Promise<Chat> { const c = await new Chat(shop).say('1'); assert.equal(c.state.stage, 'paywall'); return c; }
  get text(): string { return this.last.replies.map(r => r.kind === 'text' ? r.text : r.caption).join('\n—\n'); }
  async say(text: string, kind: InboundKind = 'text'): Promise<this> {
    this.now += 20_000; const id = `m${++this.n}`;
    return this.turn({ kind: 'inbound', adLead: false, message: { id, atMs: this.now, text, kind, file: kind === 'text' ? null : { fileId: `f-${id}`, mimeType: 'image/jpeg', bytes: 1000 } as never } }, id);
  }
  async remind(): Promise<this> { this.now += 3_600_000; return this.turn({ kind: 'offer_reminder', reminderId: 'list', atMs: this.now }, 'offer_list'); }
  async turn(input: FunnelInput, key: string): Promise<this> {
    const frozen = structuredClone(this.state), before = this.state;
    this.last = await step(this.state, input, { ...services(this.shop), suggestJobs: async query => { this.searched.push(structuredClone(query)); return this.shop.list?.(query) ?? items; } }); assert.deepEqual(before, frozen, 'step never changes its input');
    this.state = structuredClone(this.last.state);
    this.last.replies.forEach((r, index) => { if (r.kind !== 'text') return;
      assert.ok(r.text.trim() && !/undefined|null|NaN/u.test(r.text), r.text);
      const patch = questionDispatchPatch(this.state, key, index, this.now + 2_000 + index, `ref-${key}-${index}`, r.text), s = this.state;
      if (patch['state.offerQuestion']) s.offerQuestion = patch['state.offerQuestion']; if (patch['state.cardQuestion']) s.cardQuestion = patch['state.cardQuestion'];
      if (patch['state.payment.menu'] && s.payment) s.payment.menu = patch['state.payment.menu'];
    });
    return this;
  }
  /** Sanad still answers here. `told`: the owner got one alert for it now. */
  stays(reason: string, told = true): this {
    assert.equal(this.state.owner, 'sanad', this.text); assert.equal(this.state.handoff, null); assert.ok(this.last.replies.length);
    assert.deepEqual(this.last.handoff && { reason: this.last.handoff.reason, stays: this.last.handoff.stays }, told ? { reason, stays: true } : null);
    assert.doesNotMatch(this.text, /هحوّلك|زميل|هيرد|هيكلمك/u, 'no promise nobody keeps'); return this;
  }
  person(reason: string): this { assert.equal(this.state.owner, 'human', this.text); assert.equal(this.last.handoff?.reason, reason); assert.equal(this.last.handoff?.stays, undefined); return this; }
  menuFor(plan: 'trial' | 'month'): this { assert.equal(this.text, copy.paymentMenuAr(OFFER, plan, 'السعر', METHODS)); assert.equal(this.state.payment?.plan, plan); return this; }
}

async function main() {
  const talk = process.argv.find(a => a.startsWith('--say='))?.slice(6);
  if (talk) { const c = await Chat.atOffer(); for (const said of talk.split('|')) { await (said === 'remind' ? c.remind() : c.say(said)); console.log(`👤 ${said}\n🤖 ${c.text}\n   ${c.state.owner} ${c.last.handoff?.reason ?? ''}`); } return; }

  // A person asked for: the owner is told once, the offer stays under it, and «1» still buys the week.
  let c = await Chat.atOffer();
  (await c.say('عايز اكلم موظف')).stays('human_request'); assert.match(c.text, /وصّلت للفريق[^]*ابعت 1/u);
  assert.ok(c.last.events.some(e => e.name === 'staff_told') && !c.last.events.some(e => e.name === 'handoff'));
  (await c.say('1')).menuFor('trial');
  c = await Chat.atOffer(); await c.say('عايز اكلم موظف'); (await c.say('عايز اكلم حد')).stays('human_request', false); (await c.say('2')).menuFor('month');
  // Again and again: the fourth time today it is a person's chat, whoever is writing (two bots end here too). Tomorrow it starts over.
  c = await Chat.atOffer(); for (let i = 0; i < 3; i++) (await c.say('عايز اكلم موظف')).stays('human_request', i === 0);
  (await c.say('عايز اكلم موظف')).person('human_request');
  c = await Chat.atOffer(); for (let i = 0; i < 3; i++) await c.say('عايز اكلم موظف'); c.now += 25 * 3_600_000; (await c.say('عايز اكلم موظف')).stays('human_request');

  // The price: one honest line, no promised discount, and the owner knows.
  c = await Chat.atOffer({ ai: { kind: 'discount' } as Answer }); (await c.say('طب ممكن خصم؟')).stays('price'); assert.match(c.text, /250 جنيه/u); assert.doesNotMatch(c.text, /يراجع معاك/u);
  (await c.say('اشترك')); assert.ok(c.last.replies.length && c.state.owner === 'sanad');

  // Money: they say it is sent, or a picture came. From here on only a person answers, whatever they ask for.
  c = await Chat.atOffer(); await c.say('1'); await c.say('1'); (await c.say('', 'image')).person('payment'); assert.equal(c.text, copy.PAYMENT_RECEIVED);
  c = await Chat.atOffer(); await c.say('1'); await c.say('1'); await c.say('حوّلت الفلوس'); assert.equal(c.state.owner, 'sanad'); assert.equal(c.state.payment?.screenshotAsked, true); (await c.say('عايز اكلم موظف')).person('payment');
  c = await Chat.atOffer(); await c.say('1'); await c.say('1'); await c.say('حوّلت الفلوس'); (await c.say('حوّلت ومفيش وصل')).person('payment');
  // The transfer does not go through: another way to pay, not silence.
  c = await Chat.atOffer({ ai: { kind: 'staff' } as Answer }); await c.say('1'); await c.say('1'); (await c.say('المحفظة بتقول الرقم ده مش بيستقبل')).stays('payment');
  await c.say('طريقة تانية'); assert.ok(c.state.payment?.choosing, c.text);

  // The search failed, or the card would not change: the card is there again and «1» tries once more.
  c = new Chat({ previewDown: true }); (await c.say('1')).stays('preview_failed'); assert.equal(c.state.stage, 'card'); c.shop.previewDown = false;
  await c.say('1'); assert.equal(c.state.stage, 'paywall', c.text);
  // Three messages nobody could read.
  c = await Chat.atOffer(); for (let i = 0; i < 6 && !c.last.handoff; i++) await c.say(`ضصثق فغعه ${i}`); c.stays('unclassified');

  // A crisis is a person's, always. So is everything once staff answer the number, and when nobody can say.
  c = await Chat.atOffer(); (await c.say('انا هنتحر')).person('distress');
  for (const staff of [true, 'throws', 'absent'] as const) { c = await Chat.atOffer({ staff }); (await c.say('عايز اكلم موظف')).person('human_request'); }
  // After «وقف» nothing here talks them into the offer again.
  c = await Chat.atOffer(); await c.say('وقف'); assert.equal(c.state.stage, 'stopped', c.text); (await c.say('عايز اكلم موظف')).person('human_request'); assert.doesNotMatch(c.text, /ابعت 1/u);
  // A subscriber, and somebody whose subscription ended.
  for (const expiredAtMs of [null, START - 1000]) { c = await Chat.atOffer(); c.state.paid = { activationId: 'a', atMs: START, by: 'staff' }; c.state.expiredAtMs = expiredAtMs; c.state.expiryNoticeAtMs = expiredAtMs; if (!expiredAtMs) c.state.stage = 'active'; (await c.say('عايز اكلم موظف')).person('human_request'); }

  // ── the written offer
  const reminded = async (prepare: (s: FunnelState) => void = () => {}, shop: Shop = {}) => { const chat = await Chat.atOffer(shop); prepare(chat.state); await chat.remind(); assert.equal(chat.text, copy.OFFER_REMINDER); assert.equal(chat.last.replies.length, 1); assert.equal(chat.last.handoff, null); return chat; };
  const legacyPayment = (s: FunnelState) => { s.payment = { awaitingReceipt: true, screenshotAsked: false }; s.offerQuestion = null; s.awaiting = null; };
  const states: [string, (s: FunnelState) => void][] = [['the offer', () => {}], ['the old payment text, before menus were tracked', legacyPayment],
    ['asked what holds them back', s => { s.awaiting = 'reason'; s.reasonAsked = true; }], ['no offer question ever tracked', s => { delete s.offerQuestion; s.awaiting = null; }],
    ['consent never given', s => { s.stage = 'consent'; s.consent = null; s.profile = null; s.offerQuestion = null; }], ['collecting, reading failed', s => { s.stage = 'collecting'; s.profile = null; s.offerQuestion = null; }]];
  for (const [name, prepare] of states) {
    for (const [said, plan] of [['1', 'trial'], ['٢', 'month'], ['اسبوع', 'trial'], ['شهر كامل', 'month']] as const) { c = await reminded(prepare); await c.say(said); assert.equal(c.state.payment?.plan, plan, `${name}: ${said} → ${c.text}`); c.menuFor(plan); }
    c = await reminded(prepare); await c.say('بكام'); assert.match(c.text, /250/u, name); await c.say('1'); c.menuFor('trial');
    c = await reminded(prepare); await c.say('صباح النور'); assert.ok(c.last.replies.length, name); await c.say('2'); assert.equal(c.state.payment?.plan, 'month', `${name}: ${c.text}`);
  }
  // They had chosen the week and got an account: a picture is still the receipt, and «2» is the month on the same account, not the second method.
  const chosen = async () => { const chat = await Chat.atOffer(); await chat.say('1'); await chat.say('1'); assert.equal(chat.state.payment?.method, 'vodafone_cash'); await chat.remind(); assert.equal(chat.text, copy.OFFER_REMINDER); return chat; };
  c = await chosen(); (await c.say('', 'image')).person('payment');
  c = await chosen(); await c.say('2'); assert.equal(c.state.payment?.plan, 'month'); assert.match(c.text, /900 جنيه/u);
  // The menu was on their screen, unanswered: the newer question owns the digits.
  c = await Chat.atOffer(); await c.say('1'); await c.remind(); (await c.say('2')).menuFor('month');
  // Never to somebody who left, pays, erased, or is being asked something else.
  for (const [name, prepare] of [['stopped', s => { s.stage = 'stopped'; s.stoppedAtMs = START; }], ['erased', s => { s.stage = 'erased'; }], ['staff hold it', s => { s.owner = 'human'; }],
    ['subscriber', s => { s.paid = { activationId: 'a', atMs: START, by: 'staff' }; }], ['«امسح بياناتي» is open', s => { s.pendingControl = { kind: 'erasure', resumeStage: 'paywall', atMs: START } as never; }]] as [string, (s: FunnelState) => void][]) {
    c = await Chat.atOffer(); prepare(c.state); const stage = c.state.stage; await c.remind(); assert.equal(c.last.replies.length, 0, name); assert.equal(c.state.stage, stage, name);
  }
  // #165: «the field you asked for is open, write it and your city». Whatever they had seen before was another field, so the answer is a list, with the city alone too.
  const opened = 'المجال بقى متاح. اكتبلي «خياطة» ومعاها مدينتك', sewing = { track: 'trades', roleId: 'trd_sewing' } as const, giza = { governorate: 'giza', metro: 'greater_cairo' } as const;
  const tell = async (prepare: (s: FunnelState) => void) => { const chat = await Chat.atOffer(); prepare(chat.state); chat.now += 3_600_000;
    await chat.turn({ kind: 'offer_reminder', reminderId: 'opened', atMs: chat.now, text: opened, field: sewing }, 'offer_opened'); assert.equal(chat.text, opened); return chat; };
  const searching = (s: FunnelState) => { s.stage = 'job_search'; s.profile = null; s.consent = null; s.offerQuestion = null; s.jobSearch = { field: { track: 'services', roleId: 'srv_cleaner' }, place: giza, offeredFor: 'services', outside: true } as never; };
  const describing = (s: FunnelState) => { s.stage = 'awaiting_cv'; s.profile = null; s.offerQuestion = null; s.jobSearch = null; s.fieldPick = true; s.cvDraft = 'بدوّر على شغل. المجال: خدمة عملاء وكول سنتر، المدينة: الجيزة\nخبرة ٣ سنين على ماكينة سنجر'; };
  for (const [name, prepare, answers] of [['a list of another field on the screen', searching, ['خياطة الجيزة', 'خياطة', 'الجيزة', 'تمام']], ['asked for their experience', describing, ['خياطة الجيزة', 'الجيزة']],
    ['at the offer, their own city', (s: FunnelState) => { s.profile = { ...s.profile!, governorate: 'giza' }; }, ['خياطة الجيزة', 'خياطة', 'الجيزة']]] as const) for (const said of answers) {
    c = await tell(prepare); await c.say(said); assert.match(c.text, /▪️ محاسب — شركة — القاهرة/u, `${name}: ${said} → ${c.text}`);
    assert.deepEqual(c.searched.at(-1)?.field, sewing, `${name}: ${said}`);
  }
  c = await tell(describing); await c.say('خياطة الجيزة'); assert.equal(c.state.stage, 'awaiting_cv'); assert.deepEqual(c.state.wantedField, sewing);
  assert.equal(c.state.cvDraft, 'بدوّر على شغل. المجال: خياطة وملابس جاهزة، المدينة: الجيزة\nخبرة ٣ سنين على ماكينة سنجر\nخياطة الجيزة', 'the old field is gone from what the analysis reads, their experience is not');
  // Shown once, their own city is again what it always was at the offer: no new search.
  c = await tell(s => { s.profile = { ...s.profile!, governorate: 'giza' }; }); await c.say('الجيزة'); const times = c.searched.length; await c.say('الجيزة'); assert.equal(c.searched.length, times);
  // #170: «كافيهات أو تنضيف» got the three jobs of the free check again, and again. The same list is said to be the same; the other field they named is looked for.
  const cleaner = [{ ...items[0], vacancyId: 'v2', titleAr: 'عامل نظافة' }], waiter = { track: 'hospitality', roleId: 'hsp_waiter' }, cleaning = { track: 'services', roleId: 'srv_cleaner' };
  c = await Chat.atOffer(); await c.say('شغل كافيهات في القاهرة'); assert.ok(c.text.startsWith(copy.SAME_AT_OFFER), c.text); assert.doesNotMatch(c.text, /▪️/u); assert.equal(c.state.awaiting, 'pitch');
  await c.say('1'); c.menuFor('trial');
  const both: Shop = { list: query => query.field.roleId === 'srv_cleaner' ? cleaner : items };
  c = await Chat.atOffer(both); await c.say('شغل كافيهات أو تنضيف'); assert.deepEqual(c.searched.slice(-2).map(q => q.field), [waiter, cleaning]); assert.match(c.text, /▪️ عامل نظافة/u); assert.deepEqual(c.state.offerSearch?.field, cleaning);
  await c.say('شغل تنضيف'); assert.ok(c.text.startsWith(copy.SAME_AT_OFFER), c.text);
  c = await Chat.atOffer({ list: query => query.field.roleId === 'srv_cleaner' ? [] : items }); await c.say('شغل كافيهات أو تنضيف'); assert.ok(c.text.startsWith(copy.SAME_AT_OFFER), c.text); assert.deepEqual(c.state.offerSearch?.field, waiter);
  c = await Chat.atOffer({ list: () => [...cleaner, ...items] }); await c.say('شغل كافيهات في القاهرة'); assert.match(c.text, /▪️ عامل نظافة[\s\S]*▪️ محاسب/u, 'one new job makes it a new list');
  c = await Chat.atOffer({ list: () => items.map(item => ({ ...item, elsewhere: true })) }); await c.say('شغل كافيهات في أسوان'); assert.match(c.text, /مفيش فرص قريبة منك/u, 'another city with nothing near it is news');
  // #172, a real evening: «مش ينفع», «لا», «هخش على جوجل», «لا», «مش هحتاج واحد نصاب». He got the receipt line, the same three jobs and «ابعت 1 أو 2» after it.
  const PUSH = /ابعت 1|1️⃣|الإيصال|▪️/u, rejected = { kind: 'rejected', text: '', reason: 'free' } as Answer, down = { kind: 'down', text: '' } as Answer;
  const says = (textAr: string, invite = true): Answer => ({ kind: 'answer', text: textAr, invite } as Answer);
  for (const [name, ai] of [['the guard dropped it', rejected], ['the model is down', down], ['answered', says('تمام، براحتك.')], ['noted', { kind: 'noted', text: '' } as Answer]] as const) {
    c = await Chat.atOffer({ ai }); await c.say('2'); assert.equal(c.state.payment?.awaitingReceipt, true); await c.say('لا'); assert.equal(c.text, copy.ASK_REASON);
    const searches = c.searched.length;
    for (const said of ['وانا كده كده هخش على جوجل وهبحث عن وظائف محاسب', 'لا', 'هدور على شغل محاسب بنفسي', 'مش هحتاج واحد نصاب', 'قلت نصابين حرمية', 'نصابين', '🛌', 'تمام', 'انا شغال اصلا']) {
      await c.say(said); assert.doesNotMatch(c.text, PUSH, `${name}: ${said} → ${c.text}`); assert.equal(c.state.owner, 'sanad', name);
      if (said !== 'انا شغال اصلا') assert.doesNotMatch(c.text, /بطريقة تانية/u, `${name}: ${said}`);
      if (said === 'قلت نصابين حرمية') assert.equal(c.text, copy.OFFER_GOODBYE); if (said === 'نصابين') assert.equal(c.last.replies.length, 0, 'said once, not three times');
    }
    assert.equal(c.searched.length, searches, 'nobody asked for a search');
    // He comes back by himself: the price, then the week.
    await c.say('بكام الأسبوع'); assert.match(c.text, /1️⃣|ابعت 1/u, `${name}: ${c.text}`); await c.say('1'); assert.equal(c.state.payment?.plan, 'trial', name); assert.equal(c.state.payment?.awaitingReceipt, true);
    assert.ok(!c.state.declined && !c.state.accused);
  }
  // Called a fraud right after the payment details: the honest answer, and it is the one thing they get.
  c = await Chat.atOffer({ ai: says('حقك تحذر. الفلوس مقابل البحث والـCV، ومحدش هنا بيوعدك بوظيفة.') }); await c.say('1'); await c.say('1'); await c.say('شكرا نصابين مصر'); assert.equal(c.text, 'حقك تحذر. الفلوس مقابل البحث والـCV، ومحدش هنا بيوعدك بوظيفة.');
  c = await Chat.atOffer({ ai: rejected }); await c.say('1'); await c.say('1'); await c.say('شكرا نصابين مصر'); assert.equal(c.text, copy.TRUST_ANSWER);
  // A picture after it may still be the transfer, and somebody who says the money is sent gets a person, whatever he calls us.
  (await c.say('', 'image')).person('payment');
  c = await Chat.atOffer(); await c.say('1'); await c.say('1'); await c.say('حوّلت الفلوس'); (await c.say('انتو نصابين')).person('payment');
  // «ده نصب؟» asks, and is answered as before.
  c = await Chat.atOffer({ ai: rejected }); await c.say('ده نصب؟'); assert.ok(c.text.startsWith(copy.TRUST_ANSWER) && /ابعت 1/u.test(c.text), c.text);
  // After a no: their reason is answered with the next step once, a job they ask for is searched, a promise to pay gets the receipt line, «2» is the month.
  const no = async (ai: Answer = says('أول رد.')) => { const chat = await Chat.atOffer({ ai }); await chat.say('لا شكرا'); assert.equal(chat.text, copy.ASK_REASON); return chat; };
  c = await no(); await c.say('مش مقتنع بصراحة'); assert.match(c.text, /^أول رد\.\n[^]*ابعت 1/u); await c.say('طيب والوظايف دي حقيقية'); assert.equal(c.text, 'أول رد.');
  c = await no(); await c.say('مش هدفع حاجة'); assert.equal(c.text, 'أول رد.'); await c.say('تمام'); assert.equal(c.text, copy.LATER); await c.say('تمام'); assert.equal(c.last.replies.length, 0);
  c = await no(); c.shop.list = () => cleaner; await c.say('عايز شغل تنضيف في القاهرة'); assert.match(c.text, /▪️ عامل نظافة[^]*ابعت 1/u);
  c = await no(); await c.say('2'); assert.equal(c.text, copy.choosePlanAr(OFFER)); (await c.say('2')).menuFor('month');
  c = await Chat.atOffer({ ai: rejected }); await c.say('1'); await c.say('1'); await c.say('لا'); await c.say('لا'); assert.equal(c.text, copy.OFFER_GOODBYE); await c.say('خلاص هشترك'); assert.equal(c.state.payment?.awaitingReceipt, true, c.text); assert.ok(!c.state.declined);
  // «هحول بكره» after a goodbye: they have the account, so the receipt line is the answer.
  c = await Chat.atOffer({ ai: rejected }); await c.say('1'); await c.say('1'); await c.say('لا'); await c.say('لا'); assert.equal(c.state.payment?.awaitingReceipt, false); await c.say('هحول بكره'); assert.equal(c.text, copy.RECEIPT_PROMPT); assert.equal(c.state.payment?.awaitingReceipt, true);
  // Money of theirs with us is never answered with a goodbye.
  c = await Chat.atOffer(); await c.say('لا'); await c.say('خدتوا فلوسي يا حرامية'); assert.equal(c.last.handoff?.reason, 'payment'); assert.notEqual(c.text, copy.OFFER_GOODBYE);
  // The guided conversation keeps to the same: quiet after the no, and their own word opens it again.
  { const g = guidedChat(), push = /اكتب «نبدأ»|1️⃣|▪️/u; for (const said of ['محتاج شغل نظافة في القاهرة', 'من غير خبرة', '1', '1']) await g.say(said); assert.equal(g.state.guided?.step, 'offer');
    assert.equal(await g.say('لا'), copy.ASK_REASON); const searches = g.calls.filter(call => call.name === 'suggestJobs').length;
    for (const [said, answer] of [['هدوّر على شغل نظافة بنفسي على جوجل', copy.LATER], ['مش هحتاج واحد نصاب', copy.TRUST_ANSWER], ['نصابين', copy.OFFER_GOODBYE], ['نصابين', ''], ['تمام', '']]) {
      const got = await g.say(said); assert.equal(got, answer, said); assert.doesNotMatch(got, push); }
    assert.equal(g.calls.filter(call => call.name === 'suggestJobs').length, searches); assert.equal(g.state.guided?.step, 'offer');
    assert.match(await g.say('بكام'), /250/u); assert.ok(!g.state.declined); await g.say('نبدأ'); assert.equal(g.state.guided?.step, 'method'); }
  // The model hears that they said no, and only then.
  { const heardBy: string[][] = [], chat = await Chat.atOffer(); const ask = async (said: string) => { const id = `q${heardBy.length}`; chat.now += 20_000;
      const r = await step(chat.state, { kind: 'inbound', adLead: false, message: { id, atMs: chat.now, text: said, kind: 'text', file: null } }, { ...services({}), async answerQuestion(input) { heardBy.push(input.customer); return says('رد.'); } }); chat.state = structuredClone(r.state); };
    await ask('المكان فين بالظبط'); await ask('لا شكرا'); await ask('المكان فين بالظبط'); assert.deepEqual(heardBy.map(lines => lines.includes(copy.SAID_NO_FACT)), [false, true]); }
  assert.ok(copy.isOfferQuestion(copy.OFFER_REMINDER)); assert.equal(copy.offerVersion(copy.OFFER_REMINDER), 'choice');
  console.log('✓ Sanad stays with the customer; money, a crisis and subscribers wait for a person; the written offer opens the payment');
}
main().catch(error => { console.error(error); process.exit(1); });
