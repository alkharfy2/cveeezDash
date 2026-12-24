import './sanad-test-guard';
import assert from 'node:assert/strict';
/**
 * #145 (owner, 2026-12-24): one number for Vodafone Cash and InstaPay. Whoever picks a period gets the number in the same message; the list of ways
 * is one word away, and different numbers still open the list. `--say="1|الرقم لو سمحت"` prints one conversation at the offer.
 */
import { questionDispatchPatch } from '../sanad/funnel/question-dispatch';
import { initialFunnelState, step } from '../sanad/funnel/engine';
import * as copy from '../sanad/funnel/copy';
import type { OfferTerms } from '../sanad/plans/config';
import type { PaymentMethod } from '../sanad/plans/types';
import type { ExtractedProfile, FunnelInput, FunnelServices, FunnelState, InboundKind, StepResult } from '../sanad/funnel/types';

const OFFER = { trial: { durationAr: 'أسبوع', priceEgp: 250, guarantee: { jobs: 7, extensionAr: 'أسبوع' } }, month: { durationAr: 'شهر', priceEgp: 900 } } as OfferTerms;
const NUMBER = '01000000001', ADDRESS = 'test@instapay', LINK = 'https://pay.example/x', BANK = '1234567890';
const CASH: PaymentMethod = { id: 'vodafone_cash', labelAr: 'فودافون كاش', textAr: `حوّل {amount} فودافون كاش على:\n${NUMBER}\nهيظهرلك اسم: فلان` };
const INSTA: PaymentMethod = { id: 'instapay', labelAr: 'إنستاباي', textAr: `حوّل {amount} إنستاباي على الرقم ده:\n${NUMBER}\nهيظهرلك اسم: فلان` };
const CARD: PaymentMethod = { id: 'card', labelAr: 'فيزا أو ماستركارد', textAr: `ادفع {amount} بالفيزا من هنا:\n${LINK}` };
const WIRE: PaymentMethod = { id: 'bank', labelAr: 'تحويل بنكي', textAr: `حوّل {amount} على الحساب البنكي:\n${BANK}` };
const ALL = [CASH, INSTA, CARD, WIRE];
const profile: ExtractedProfile = { track: 'accounting', roleIds: ['acc_general'], years: 4, cityText: 'مدينة نصر', governorate: 'cairo', metro: 'greater_cairo', gender: 'male', militaryStatus: 'completed',
  nationality: 'EG', certificates: [], skills: ['excel'], currentEmployer: null, summaryAr: 'محاسب خبرة 4 سنين', facts: [{ id: 'f1', type: 'years', valueAr: '4 سنين', source: 'cv_pdf', confirmed: false }] };
const items = [{ rank: 1, vacancyId: 'v1', titleAr: 'محاسب', employerAr: 'شركة', placeAr: 'القاهرة', fresh: true, channel: 'email' as const, reasonsAr: ['نفس تخصصك'], contact: null }];
const services = (methods: PaymentMethod[]): FunnelServices => ({
  gmailAvailable: () => false, async gmailConnected() { return false; }, async gmailCommand() { return ''; },
  async paymentInstructionsAr() { return null; }, async paymentMethods() { return { methods: structuredClone(methods), priceAr: 'السعر' }; }, async offerTerms() { return OFFER; },
  async controlQuestionDelivered() { return true; }, async buildMaster() { return { ok: false, error: 'unavailable' } as never; }, async correctMaster() { throw new Error('unused'); },
  async approveMaster() { return { ok: true }; }, async masterApproved() { return null; }, async recordForward() { return { ok: true, status: 'private' }; }, async previewAvailability() { return 'available'; },
  async suggestJobs() { return items; }, async claimExtraction() { return { ok: true }; }, async releaseExtraction() { /* nothing claimed */ }, async transcribe() { return { ok: true, text: 'تمام' }; },
  async extractCv() { return { ok: true, profile: structuredClone(profile) }; }, async applyCorrection(p) { return { ok: true, profile: p }; },
  async buildPreview() { return { ok: true, result: { status: 'shown', searchedPairs: 0, cacheOnly: true, items } }; }, async markPreviewUsed() { /* once */ },
  async priceTextAr() { return 'السعر'; }, async moderatorActive() { return false; }, profileId: () => 'profile-1', async answerQuestion() { return null; }, staffAnswers: () => false,
} as FunnelServices);

const START = Date.UTC(2026, 11, 24, 9, 0);
class Chat {
  state: FunnelState; last!: StepResult; now = START; private n = 0;
  constructor(public methods: PaymentMethod[]) {
    const s = this.state = initialFunnelState({ nowMs: START - 60_000 }); s.stage = 'card'; s.consent = { version: 'consent-v1', atMs: START - 50_000, inboundId: 'consent', reply: '1' };
    s.cardQuestion = { atMs: START - 40_000, inboundId: 'card', sentAtMs: START - 39_000 };
    s.profile = structuredClone(profile); s.profileDemographics = { gender: 'male', militaryStatus: 'completed', nationality: 'EG', confirmed: false };
  }
  static async atOffer(methods = ALL): Promise<Chat> { const c = await new Chat(methods).say('1'); assert.equal(c.state.stage, 'paywall'); return c; }
  /** From the offer: every message in turn. */
  static async after(said: string[], methods = ALL): Promise<Chat> { const c = await Chat.atOffer(methods); for (const text of said) await c.say(text); return c; }
  get text(): string { return this.last.replies.map(r => r.kind === 'text' ? r.text : r.caption).join('\n—\n'); }
  async say(text: string, kind: InboundKind = 'text'): Promise<this> {
    this.now += 20_000; const id = `m${++this.n}`, frozen = structuredClone(this.state), before = this.state;
    const input: FunnelInput = { kind: 'inbound', adLead: false, message: { id, atMs: this.now, text, kind, file: kind === 'text' ? null : { fileId: `f-${id}`, mimeType: 'image/jpeg', bytes: 1000 } as never } };
    this.last = await step(this.state, input, services(this.methods)); assert.deepEqual(before, frozen, 'step never changes its input');
    this.state = structuredClone(this.last.state);
    assert.ok(!this.state.payment || !Object.values(this.state.payment).includes(undefined as never), 'no undefined for Firestore');
    this.last.replies.forEach((r, index) => { if (r.kind !== 'text') return;
      assert.ok(r.text.trim() && !/undefined|null|NaN|\{amount\}/u.test(r.text), r.text);
      const patch = questionDispatchPatch(this.state, id, index, this.now + 2_000 + index, `ref-${id}-${index}`, r.text), s = this.state;
      if (patch['state.offerQuestion']) s.offerQuestion = patch['state.offerQuestion']; if (patch['state.cardQuestion']) s.cardQuestion = patch['state.cardQuestion'];
      if (patch['state.payment.menu'] && s.payment) s.payment.menu = patch['state.payment.menu'];
    });
    return this;
  }
  /** One message, with the shared number, the sum of what they chose, and Sanad still answering. */
  number(sum: string, plan: 'trial' | 'month' | undefined): this {
    assert.equal(this.last.replies.length, 1, this.text);
    assert.ok(this.text.includes(`حوّل ${sum} فودافون كاش أو إنستاباي على:\n${NUMBER}\n`), this.text);
    assert.ok(![ADDRESS, LINK, BANK].some(other => this.text.includes(other)), 'one account per message');
    const p = this.state.payment; assert.deepEqual([p?.method, p?.either, p?.awaitingReceipt, p?.choosing, p?.plan], ['vodafone_cash', true, true, undefined, plan]);
    assert.equal(this.state.owner, 'sanad'); return this;
  }
  list(): this { assert.match(this.text, /تحب تدفع بإيه؟\n1️⃣ فودافون كاش\n2️⃣ إنستاباي\n3️⃣ فيزا أو ماستركارد\n4️⃣ تحويل بنكي/u); assert.equal(this.state.payment?.choosing, true); return this; }
}

async function main() {
  const talk = process.argv.find(a => a.startsWith('--say='))?.slice(6);
  if (talk) { const c = await Chat.atOffer(); for (const said of talk.split('|')) { await (said === '[image]' ? c.say('', 'image') : c.say(said)); console.log(`👤 ${said}\n🤖 ${c.text}\n   ${c.state.owner} ${c.last.handoff?.reason ?? ''}`); } return; }

  // The message itself, letter for letter.
  const week = await Chat.after(['1']); week.number('250 جنيه', 'trial');
  assert.equal(week.text, `تمام 👌 أسبوع تجربة بـ250 جنيه.\n\nحوّل 250 جنيه فودافون كاش أو إنستاباي على:\n${NUMBER}\nهيظهرلك اسم: فلان\n\nبعدها ابعت صورة التحويل هنا، والفريق يراجعها ويفعّل اشتراكك.\n\nولو تحب تدفع بطريقة تانية (فيزا أو ماستركارد، تحويل بنكي)، ابعت «طريقة تانية».`);
  assert.ok(week.last.events.some(e => e.name === 'payment_method_sent') && week.last.events.some(e => e.name === 'subscribe_requested'));
  assert.doesNotMatch(week.text, /ابعت الرقم/u, 'nothing here can be read as «send us your number»');
  for (const said of ['أسبوع', 'اسبوع تجربة', 'عايز اشترك أسبوع', '٢٥٠']) (await Chat.after([said])).number('250 جنيه', 'trial');
  for (const said of ['2', 'شهر', 'عايز الشهر', '900']) (await Chat.after([said])).number('900 جنيه', 'month');
  // No period yet: both sums, the same number.
  for (const said of ['عايز ادفع', 'ازاي ادفع', 'أحول إزاي']) (await Chat.after([said])).number('250 جنيه (أسبوع) أو 900 جنيه (شهر)', undefined);
  // A changed mind keeps the number and moves the sum.
  (await Chat.after(['1', '2'])).number('900 جنيه', 'month'); (await Chat.after(['2', 'خليها أسبوع'])).number('250 جنيه', 'trial');

  // Asked again: the number, explained, and nobody else is needed. A third time the owner hears about it too, and Sanad stays.
  for (const said of ['الرقم لو سمحت', 'الرقم اللى ابعت عليه', 'فين الرقم', 'ازاي ادفع']) {
    const c = (await Chat.after(['1', said])).number('250 جنيه', 'trial'); assert.match(c.text, /^ده الرقم اللي هتحوّل عليه/u); assert.doesNotMatch(c.text, /عنوان إنستاباي|لو أسهل ليك/u); assert.equal(Boolean(c.last.handoff), false);
    await c.say(said); assert.ok(c.text.includes(NUMBER)); assert.deepEqual([c.last.handoff?.reason, c.last.handoff?.stays, c.state.owner], ['payment', true, 'sanad']);
  }
  // InstaPay by name: its own words, the same number, before or after.
  for (const said of [['انستاباى'], ['1', 'انستاباي'], ['1', 'هحول انستا']]) { const c = await Chat.after(said); assert.ok(c.text.includes(`إنستاباي على الرقم ده:\n${NUMBER}`), c.text); assert.equal(c.state.payment?.method, 'instapay'); assert.equal(c.state.payment?.either, undefined); }
  { const c = await Chat.after(['1', 'انستاباي', 'الرقم لو سمحت']); c.number('250 جنيه', 'trial'); assert.doesNotMatch(c.text, /مش على رقم موبايل/u); }

  // The other ways: by name at once, or from the list.
  for (const [said, account] of [['فيزا', LINK], ['تحويل بنكي', BANK]] as const) { const c = await Chat.after(['1', said]); assert.ok(c.text.includes(account) && !c.text.includes(NUMBER), c.text); }
  for (const said of ['طريقة تانية', 'في طريقة تانية؟', 'معنديش فودافون كاش', 'انستاباي مش شغال']) (await Chat.after(['1', said])).list();
  for (const [digit, account] of [['1', NUMBER], ['2', NUMBER], ['3', LINK], ['4', BANK]] as const) { const c = await Chat.after(['1', 'طريقة تانية', digit]); assert.ok(c.text.includes(account), c.text); assert.equal(c.state.payment?.plan, 'trial'); }

  // After the number: a yes waits for the picture, a picture reaches a person with an honest note.
  assert.equal((await Chat.after(['1', 'تمام'])).text, copy.RECEIPT_PROMPT);
  { const c = await (await Chat.after(['1'])).say('', 'image'); assert.deepEqual([c.state.owner, c.last.handoff?.reason], ['human', 'payment']); assert.equal(c.text, copy.PAYMENT_RECEIVED);
    assert.match(c.last.handoff!.noteAr, /اتبعتله رقم التحويل: فودافون كاش أو إنستاباي/u); assert.ok(!c.last.handoff!.noteAr.includes(NUMBER)); }
  { const c = await Chat.after(['1', 'حولت', 'حولت ومفيش وصل']); assert.equal(c.state.owner, 'human'); assert.match(c.last.handoff!.noteAr, /اتبعتله رقم التحويل: فودافون كاش أو إنستاباي/u); }
  { const c = await (await Chat.after(['1', 'فيزا'])).say('', 'image'); assert.match(c.last.handoff!.noteAr, /اللي اختارها: فيزا/u); }

  // No shared number: the list, as before (#140). One way only: that account.
  const other = { ...INSTA, textAr: INSTA.textAr.replace(NUMBER, '01000000002') }, address = { ...INSTA, textAr: `حوّل {amount} على ${ADDRESS}` };
  for (const insta of [other, address]) { assert.equal(copy.sharedNumber([CASH, insta, CARD, WIRE]), null); (await Chat.after(['1'], [CASH, insta, CARD, WIRE])).list(); }
  assert.equal(copy.sharedNumber([CASH, CARD]), null); assert.equal(copy.sharedNumber([INSTA]), null); assert.equal(copy.sharedNumber([{ ...CASH, labelAr: 'محفظة' }, INSTA]), null);
  assert.equal(copy.sharedNumber([{ ...CASH, textAr: `${CASH.textAr}\nأو 01000000003` }, INSTA]), null, 'two numbers in one text is no one number');
  { const c = await Chat.after(['1'], [CASH, INSTA]); c.number('250 جنيه', 'trial'); assert.doesNotMatch(c.text, /طريقة تانية/u, 'nothing else to offer'); }
  // Somebody who got the old list before this went live: their digit still opens the account it names.
  { const c = await Chat.after(['2'], [CASH, address, CARD, WIRE]); c.list(); c.methods = ALL; await c.say('1'); assert.ok(c.text.includes(`حوّل 900 جنيه فودافون كاش على:\n${NUMBER}`), c.text); }
  { const c = await Chat.after(['2'], [CASH, address, CARD, WIRE]); c.methods = ALL; await c.say('2'); assert.ok(c.text.includes(`حوّل 900 جنيه إنستاباي على الرقم ده:\n${NUMBER}`), c.text); }
  console.log('✓ sanad one number');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
