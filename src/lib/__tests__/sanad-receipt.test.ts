import './sanad-test-guard';
/**
 * DECISIONS #156. Owner: «أي صورة بعد وسائل الدفع بيعتبرها دفع، المفروض يتشك بنفسه على الرسايل». The picture is read, the payment message proves,
 * and the amount alone proves nothing: 250 is also the price of a CV. All people and numbers here are made up.
 */
import assert from 'node:assert/strict';
import { initialFunnelState, step } from '../sanad/funnel/engine';
import * as copy from '../sanad/funnel/copy';
import { fakeProvider } from '../sanad/llm/fake';
import { cairoAt } from '../sanad/alloc/config';
import { paymentFindingAr } from '../gateway/sanad-payment-check';
import { matchPayment, readReceipt, UNREAD, type ArrivedPayment, type ReceiptFacts } from '../sanad/plans/receipt';
import type { FunnelInput, FunnelServices, FunnelState, InboundKind, StepResult } from '../sanad/funnel/types';

const MIN = 60_000, NOON = cairoAt('2026-12-24', '12:00');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

async function reader() {
  const read = (json: unknown) => readReceipt({ providers: [fakeProvider(json)], readFile: async () => PNG, env: { NODE_ENV: 'test' }, nowMs: NOON }, { fileId: 'f', mimeType: 'image/png' }, 'image');
  const full = { isTransfer: 'yes', status: 'done', amount: '250.00', currency: 'EGP', reference: '5012 3456 7890', senderPhone: '+20 100 000 0001', senderName: 'محمد أحمد علي', paidAt: '2026-12-24 11:58' };
  assert.deepEqual(await read(full), { verdict: 'receipt', amountEgp: 250, reference: '501234567890', payerPhone: '201000000001', payerName: 'محمد أحمد علي', paidAtMs: cairoAt('2026-12-24', '11:58'), failed: false });
  // Arabic digits, a thousands comma, nothing else on the screen.
  assert.deepEqual(await read({ ...full, amount: '١٬٢٥٠ جنيه'.replace('٬', ','), currency: 'جنيه', reference: null, senderPhone: null, senderName: null, paidAt: null }), { ...UNREAD, verdict: 'receipt', amountEgp: 1250 });
  // Another currency, a masked phone, one name, a date from last year and a failed transfer are not facts to match on.
  const poor = await read({ ...full, currency: 'SAR', senderPhone: '0100****001', senderName: 'محمد', paidAt: '2025-12-24 11:58', status: 'failed', reference: '1234' });
  assert.deepEqual(poor, { ...UNREAD, verdict: 'receipt', failed: true });
  assert.equal((await read({ ...full, isTransfer: 'no' })).verdict, 'not_receipt');
  // Whoever cannot be read is «unsure», never «no receipt».
  for (const bad of [{ isTransfer: 'maybe' }, null, 'text']) assert.deepEqual(await read(bad), UNREAD);
  assert.deepEqual(await readReceipt({ providers: [fakeProvider(full)], readFile: async () => null, env: { NODE_ENV: 'test' }, nowMs: NOON }, { fileId: 'f', mimeType: 'image/png' }, 'image'), UNREAD);
  assert.deepEqual(await readReceipt({ providers: [], readFile: async () => PNG, env: { NODE_ENV: 'test' }, nowMs: NOON }, { fileId: 'f', mimeType: 'image/png' }, 'image'), UNREAD);
}

function matching() {
  const sms = (id: string, minutes: number, patch: Partial<ArrivedPayment> = {}): ArrivedPayment =>
    ({ id, amountEgp: 250, atMs: NOON + minutes * MIN, reference: `70000000000${id}`, payerPhone: null, senderName: null, provider: 'instapay', ...patch });
  const receipt = (patch: Partial<ReceiptFacts> = {}): ReceiptFacts => ({ ...UNREAD, verdict: 'receipt', amountEgp: 250, ...patch });
  const who = { phone: '201000000001', prices: new Set([250, 900]), sentAtMs: NOON };
  const got = (r: ReceiptFacts | null, payments: ArrivedPayment[], w: Partial<typeof who> | { sentAtMs: null } = {}) => { const m = matchPayment(r, payments, { ...who, ...w }); return m.kind === 'confirmed' ? `${m.payment.id}:${m.by}` : `no:${m.near?.id ?? '-'}`; };
  const rows: [string, string, string][] = [];
  const is = (name: string, actual: string, expected: string) => { if (actual !== expected) rows.push([name, expected, actual]); };
  is('the transaction number', got(receipt({ reference: '700000000002' }), [sms('1', -2), sms('2', -300)]), '2:reference');
  is('their own mobile, no picture', got(null, [sms('1', -5, { payerPhone: '01000000001' }), sms('2', -1)]), '1:phone');
  is('the mobile on the receipt', got(receipt({ payerPhone: '1000000002' }), [sms('1', -200, { payerPhone: '201000000002' }), sms('2', -1)]), '1:phone');
  is('the name', got(receipt({ payerName: 'محمد أحمد على حسن' }), [sms('1', -500, { senderName: 'محمد احمد علي حسن' }), sms('2', -1, { senderName: 'سعيد كامل فؤاد' })]), '1:name');
  is('two names in common are not enough', got(receipt({ payerName: 'محمد احمد حسن' }), [sms('1', -500, { senderName: 'محمد احمد فؤاد' })]), 'no:1');
  is('the minute on the receipt', got(receipt({ paidAtMs: NOON - 400 * MIN }), [sms('1', -401), sms('2', -600)]), '1:time');
  is('sent just after the message', got(receipt(), [sms('1', -1), sms('2', -90)]), '1:sent');
  is('the message a little after the picture', got(receipt(), [sms('1', 3)]), '1:sent');
  is('two people paid 250 in the same minutes', got(receipt(), [sms('1', -1), sms('2', -4)]), 'no:1');
  is('an hour old: the amount proves nothing', got(receipt(), [sms('1', -60)]), 'no:1');
  is('another amount', got(receipt({ amountEgp: 900 }), [sms('1', -1)]), 'no:-');
  is('an amount nobody could read', got(receipt({ amountEgp: null }), [sms('1', -1)]), 'no:1');
  is('a price that is no plan', got(receipt({ amountEgp: 100, reference: '700000000001' }), [sms('1', -1, { amountEgp: 100 })]), 'no:-');
  is('another transaction', got(receipt({ reference: '700000000009' }), [sms('1', -1)]), 'no:1');
  is('another kind of number is no contradiction', got(receipt({ reference: '70000000' }), [sms('1', -1)]), '1:sent');
  is('another payer', got(receipt({ payerName: 'منى سيد عادل' }), [sms('1', -1, { senderName: 'محمد احمد علي' })]), 'no:1');
  is('a Latin name against an Arabic one', got(receipt({ payerName: 'Mona Sayed Adel' }), [sms('1', -1, { senderName: 'منى سيد عادل' })]), '1:sent');
  is('a failed transfer', got(receipt({ failed: true, reference: '700000000001' }), [sms('1', -1)]), 'no:1');
  is('no transfer in the picture, own mobile', got({ ...receipt({ amountEgp: 7000 }), verdict: 'not_receipt' }, [sms('1', -1, { payerPhone: '201000000001' })]), '1:phone');
  is('no transfer in the picture, right minute', got({ ...receipt(), verdict: 'not_receipt' }, [sms('1', -1)]), 'no:1');
  is('unsure, right minute', got({ ...receipt(), verdict: 'unsure' }, [sms('1', -1)]), 'no:1');
  is('said only, right minute', got(null, [sms('1', -1)]), 'no:1');
  is('paid twice from one mobile: the later receipt', got(receipt({ paidAtMs: NOON - 1 * MIN }), [sms('1', -1, { payerPhone: '201000000001' }), sms('2', -300, { payerPhone: '201000000001' })]), '1:phone');
  is('paid twice from one mobile, nothing says which', got(null, [sms('1', -1, { payerPhone: '201000000001' }), sms('2', -300, { payerPhone: '201000000001' })], { sentAtMs: null }), 'no:1');
  is('nothing came', got(receipt(), []), 'no:-');
  assert.deepEqual(rows, [], 'name, expected, actual');

  // What the owner reads: «وصل» only about a message.
  const none = { kind: 'unproven' as const, near: null }, near = { kind: 'unproven' as const, near: sms('1', -5) }, prices = who.prices;
  const words: [string, RegExp, RegExp?][] = [
    [paymentFindingAr(undefined, none, prices, null), /من غير صورة إيصال.*مفيش رسالة تحويل من رقمه/u],
    [paymentFindingAr(null, none, prices, null), /معرفش يقرا الصورة/u], [paymentFindingAr(receipt(), none, prices, null), /إيصال تحويل بـ250 جنيه.*مفيش رسالة/u, /فعّل/u],
    [paymentFindingAr(receipt(), near, prices, null), /وصلت رسالة تحويل بـ250 جنيه الساعة 11:55، بس مفيش حاجة تأكد/u],
    [paymentFindingAr({ ...UNREAD, verdict: 'not_receipt' }, none, prices, null), /مش إيصال تحويل/u], [paymentFindingAr(receipt({ failed: true }), near, prices, null), /ما تمّش/u],
    [paymentFindingAr(receipt({ amountEgp: 100 }), none, prices, null), /مش سعر أي باقة/u], [paymentFindingAr(receipt({ amountEgp: 100 }), none, prices, sms('1', -5, { amountEgp: 100 })), /تحويله وصل \(100 جنيه/u],
  ];
  for (const [text, wanted, never] of words) { assert.match(text, wanted); assert.doesNotMatch(text, never ?? /undefined|null|NaN/u); assert.doesNotMatch(text, /\.$/u); }
}

const facts = (verdict: ReceiptFacts['verdict']): ReceiptFacts => ({ ...UNREAD, verdict, ...(verdict === 'receipt' ? { amountEgp: 250 } : {}) });
interface Shop { reads?: ReceiptFacts['verdict'] | 'throws' | 'absent'; seen?: boolean; staff?: boolean }
class Chat {
  state: FunnelState; last!: StepResult; now = NOON; reads = 0; private n = 0;
  constructor(public shop: Shop = {}) {
    const s = this.state = initialFunnelState({ nowMs: NOON - 60 * MIN }); s.stage = 'paywall'; s.consent = { version: 'consent-v1', atMs: NOON - 50 * MIN, inboundId: 'c', reply: '1' };
    s.preview = { status: 'shown', atMs: NOON - 40 * MIN, vacancyIds: ['v1'] }; s.payment = { awaitingReceipt: true, screenshotAsked: false, plan: 'trial', method: 'vodafone_cash' };
    s.profile = { track: 'accounting', roleIds: ['acc_general'], years: 4, cityText: 'مدينة نصر', governorate: 'cairo', metro: 'greater_cairo', gender: 'male', militaryStatus: 'completed', nationality: 'EG',
      certificates: [], skills: [], currentEmployer: null, summaryAr: 'محاسب خبرة 4 سنين', facts: [] };
  }
  get text(): string { return this.last.replies.map(r => r.kind === 'text' ? r.text : r.caption).join('\n—\n'); }
  async say(text: string, kind: InboundKind = 'text', after = 20_000, file = true): Promise<this> {
    this.now += after; const id = `m${++this.n}`, { shop } = this;
    const services = { async paymentMethods() { return { methods: [{ id: 'vodafone_cash', labelAr: 'فودافون كاش', textAr: 'حوّل {amount} على 01000000001' }], priceAr: 'السعر' }; },
      async offerTerms() { return { trial: { durationAr: 'أسبوع', priceEgp: 250, guarantee: null }, month: { durationAr: 'شهر', priceEgp: 900 } }; }, async moderatorActive() { return false; }, profileId: () => 'p',
      staffAnswers: () => shop.staff ?? false, async answerQuestion() { return null; }, transferSeen: async () => shop.seen ?? false,
      ...(shop.reads === 'absent' ? {} : { readReceipt: async () => { this.reads++; if (shop.reads === 'throws') throw new Error('down'); return facts((shop.reads ?? 'receipt') as ReceiptFacts['verdict']); } }) } as unknown as FunnelServices;
    const input: FunnelInput = { kind: 'inbound', adLead: false, message: { id, atMs: this.now, text, kind, file: kind === 'text' || !file ? null : { fileId: `f-${id}`, mimeType: kind === 'pdf' ? 'application/pdf' : 'image/jpeg', bytes: 1000, pages: 1 } } };
    this.last = await step(this.state, input, services); this.state = structuredClone(this.last.state); return this;
  }
  /** Sanad answers, the picture is not kept, nobody is told. */
  answered(text: string): this { assert.deepEqual([this.text, this.state.owner, this.last.handoff], [text, 'sanad', null]); return this; }
  checked(receipt: ReceiptFacts | null | undefined, text = copy.PAYMENT_RECEIVED): this {
    const h = this.last.handoff; assert.deepEqual([this.text, this.state.owner, h?.reason, h?.claim, h?.receipt, 'receipt' in (h ?? {}), this.state.handoff?.claim], [text, 'human', 'payment', true, receipt, receipt !== undefined, true]); return this;
  }
}
async function conversation() {
  // A CV after the account went out is answered, and the payment stays open.
  let c = await new Chat({ reads: 'not_receipt' }).say('', 'image'); c.answered(copy.notReceiptAr('image'));
  assert.deepEqual([c.last.purgeFileIds, c.state.payment?.awaitingReceipt, c.last.events.map(e => e.meta?.verdict)], [['f-m1'], true, ['not_receipt']]);
  // The rest of the album gets no second copy; one later tells the owner, once, and Sanad stays.
  await c.say('', 'image'); assert.deepEqual([c.last.replies, c.last.handoff], [[], null]);
  await c.say('', 'image', 10 * MIN); assert.deepEqual([c.state.owner, c.last.handoff?.reason, c.last.handoff?.stays, c.last.handoff?.claim, c.last.handoff?.receipt?.verdict], ['sanad', 'paywall_media', true, undefined, 'not_receipt']);
  // Then the real one.
  c.shop = { reads: 'receipt' }; await c.say('', 'image'); c.checked(facts('receipt')); assert.deepEqual(c.last.purgeFileIds, []);
  c = await new Chat({ reads: 'not_receipt' }).say('', 'pdf'); c.answered(copy.notReceiptAr('pdf'));
  // Nobody could read it: a person looks, and the customer never hears «مش إيصال».
  for (const reads of ['unsure'] as const) (await new Chat({ reads }).say('', 'image')).checked(facts(reads));
  for (const reads of ['throws', 'absent'] as const) (await new Chat({ reads }).say('', 'image')).checked(null);
  (await new Chat().say('', 'image', 20_000, false)).checked(null, copy.PAYMENT_MEDIA_MISSING);
  // The message from their own mobile is stronger than what the picture looks like.
  (await new Chat({ reads: 'not_receipt', seen: true }).say('', 'image')).checked(facts('not_receipt'));
  // Without the consent nothing is read.
  c = new Chat({ reads: 'not_receipt' }); c.state.consent = null; await c.say('', 'image'); assert.equal(c.reads, 0); c.checked(null);

  // «حوّلت»: the picture is asked for once; with the message here already it is not asked at all.
  c = await new Chat().say('حولت'); c.answered(copy.PAYMENT_SCREENSHOT);
  await c.say('حولت والله'); c.checked(undefined, copy.handoffLineAr('payment', false));
  (await new Chat({ seen: true }).say('حولت')).checked(undefined, copy.handoffLineAr('payment', false));
  // The receipt that comes while they wait is checked too, in silence. Another picture changes nothing.
  c.shop = { reads: 'not_receipt' }; await c.say('', 'image'); assert.deepEqual([c.last.handoff, c.last.replies], [null, []]);
  c.shop = { reads: 'receipt' }; await c.say('', 'image'); c.checked(facts('receipt'), ''); assert.equal(c.state.handoff?.atMs, c.now);
  // They want it back: nothing is read or activated from here on.
  await c.say('عايز فلوسي'); assert.equal(c.state.handoff?.claim, undefined); const before = c.reads; await c.say('', 'image'); assert.deepEqual([c.reads, c.last.handoff], [before, null]);
  c = await new Chat({ seen: true }).say('حولت 250 ومحدش رد رجعولي فلوسي'); assert.deepEqual([c.state.owner, c.last.handoff?.claim], ['human', undefined], c.text);
  // Staff hold the chat for something else: a receipt there is theirs.
  c = new Chat(); c.state.owner = 'human'; c.state.handoff = { reason: 'moderator', atMs: c.now, inboundId: null, resumeStage: 'paywall' }; await c.say('', 'image'); assert.deepEqual([c.reads, c.last.handoff], [0, null]);
}
async function main() { await reader(); matching(); await conversation(); console.log('✓ a picture is read, the payment message proves, and the amount alone proves nothing'); }
main().catch(error => { console.error(error); process.exitCode = 1; });
