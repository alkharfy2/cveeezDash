import './sanad-test-guard';
import assert from 'node:assert/strict';
import { deliverTestQuestions } from './sanad-question-transport';
import { initialFunnelState, step as engineStep } from '../sanad/funnel/engine';
import * as copy from '../sanad/funnel/copy';
import { isAcknowledgement, lacksCv, yesNo } from '../sanad/funnel/grammar';
import { asksBeforeErasing } from '../sanad/funnel/erasure';
import { SYNTHETIC_CVS } from '../sanad/funnel/fixtures';
import { FUNNEL_LIMITS, ONBOARDING_STEPS, type ExtractedProfile, type FunnelInput, type FunnelServices, type FunnelStage, type FunnelState, type MasterReplyOutcome, type StepResult } from '../sanad/funnel/types';
import { tinyPdf } from './sanad-funnel-fixtures';
import { AUDIT_CORPUS, type AuditText } from './sanad-funnel-audit-corpus';

const profile: ExtractedProfile = { track: 'accounting', roleIds: ['acc_general'], years: 4, cityText: 'القاهرة',
  governorate: 'cairo', metro: 'greater_cairo', gender: 'male', militaryStatus: 'completed', nationality: 'EG',
  certificates: [], skills: ['excel'], currentEmployer: null, summaryAr: 'محاسب', facts: [] };
const master = (version = 1): MasterReplyOutcome => ({ ok: true, version, hash: `hash${version}`,
  document: { fileId: `private${version}`, fileName: 'CV.pdf', mimeType: 'application/pdf', caption: copy.MASTER_CAPTION } });
function fake(connected: boolean) {
  const content: { service: string; text: string }[] = [];
  let approved = { hash: 'hash1', version: 1 };
  const services: FunnelServices = {
    async buildMaster() { return master(); },
    async correctMaster(opts) { content.push({ service: 'correctMaster', text: opts.text }); return master(2); },
    async approveMaster(opts) { approved = { hash: opts.hash, version: 1 }; return { ok: true }; },
    async masterApproved() { return approved; },
    async recordForward() { return { ok: true, status: 'private' }; },
    async previewAvailability() { return 'available'; },
    async claimExtraction() { return { ok: true }; }, async releaseExtraction() {},
    async transcribe() { return { ok: true, text: SYNTHETIC_CVS[0].text }; },
    async extractCv(parts) { parts.forEach(p => { if (p.text) content.push({ service: 'extractCv', text: p.text }); }); return { ok: true, profile: structuredClone(profile) }; },
    async applyCorrection(p, text) { content.push({ service: 'applyCorrection', text }); return { ok: true, profile: structuredClone(p) }; },
    async buildPreview() { return { ok: true, result: { status: 'none', items: [], searchedPairs: 0, cacheOnly: true } }; },
    async markPreviewUsed() {}, async priceTextAr() { return 'الاشتراك 100 جنيه'; },
    async paymentInstructionsAr() { return 'حوّل على وسيلة الدفع وابعت صورة التحويل هنا'; },
    async paymentMethods() { return { priceAr: 'الاشتراك 100 جنيه', methods: [{ id: 'vodafone_cash', labelAr: 'فودافون كاش', textAr: 'حوّل {amount} على 01000000001' },
      { id: 'instapay', labelAr: 'إنستاباي', textAr: 'حوّل {amount} على test@instapay' }] }; },
    async moderatorActive() { return true; }, profileId: () => 'audit-profile',
    gmailAvailable: () => true, async gmailConnected() { return connected; },
    async gmailCommand(kind) { return kind === 'connect' ? 'اربط Gmail من https://example.test/connect/audit' : 'تم فصل Gmail'; },
    async controlQuestionDelivered() { return true; },
    async replyToDaily() { return null; }, async replyToDigest() { return { kind: 'clarify' }; },
  };
  return { services, content };
}
let clock = 100;
const inbound = (text: string): FunnelInput => ({ kind: 'inbound', adLead: false,
  message: { id: `audit-${++clock}`, atMs: clock, kind: 'text', text, file: null } });
const stages = ['new', 'routing', 'job_search', 'consent', 'awaiting_cv', 'collecting', 'card', 'editing', 'paywall', 'onboarding',
  'cv_review', 'active', 'refused', 'confirming_control', 'stopped', 'erased'] as const satisfies readonly FunnelStage[];
// Compile-time exhaustiveness when a stage is added.
const allStages: Record<FunnelStage, true> = Object.fromEntries(stages.map(s => [s, true])) as Record<typeof stages[number], true>;
void allStages;
function state(stage: FunnelStage, entitlement: 'unpaid' | 'paid' | 'expired'): FunnelState {
  const s = initialFunnelState({ nowMs: 0 }); s.stage = stage;
  s.consent = ['new', 'routing', 'job_search', 'consent', 'refused'].includes(stage) ? null : { version: 'consent-v1', atMs: 1, inboundId: 'consent', reply: '1' };
  if (stage === 'consent') s.processingNotice = { atMs: 1, inboundId: 'fixture-notice', sentAtMs: 1 };
  if (stage === 'card' || stage === 'editing') s.cardQuestion = { atMs: 1, inboundId: 'fixture-card', sentAtMs: 1 };
  if (entitlement !== 'unpaid') s.paid = { activationId: 'paid', atMs: 1, by: 'staff' };
  if (entitlement === 'expired') { s.expiredAtMs = 2; s.expiryNoticeAtMs = 3; }
  if (['card', 'editing', 'cv_review', 'onboarding', 'active', 'paywall'].includes(stage)) {
    s.profile = structuredClone(profile); s.profileDemographics = { ...profile, confirmed: true };
    s.profileConfirmedAtMs = stage === 'card' || stage === 'editing' ? null : 1;
  }
  if (['onboarding', 'cv_review', 'active'].includes(stage)) {
    s.onboarding = { step: 'residency', retries: 0, answers: {} };
    if (stage !== 'onboarding') s.applyConsent = { version: 'apply-v1', atMs: 1, inboundId: 'apply', reply: '1', decision: 'granted' };
  }
  if (['cv_review', 'active'].includes(stage)) s.master = { status: stage === 'active' ? 'approved' : 'awaiting',
    version: 1, hash: 'hash1', editRounds: 0, failures: 0, offered: { version: 1, hash: 'hash1', sentAtMs: 1 } };
  if (stage === 'collecting') s.cvParts = [{ kind: 'text', text: SYNTHETIC_CVS[0].text, fileId: null, mimeType: null, bytes: 0, pages: null, atMs: 1, inboundId: 'source' }];
  if (stage === 'confirming_control') s.pendingControl = { kind: 'stop', inboundId: 'old', atMs: 1, resumeStage: 'card' };
  return s;
}
interface Variant { name: string; state: FunnelState; connected: boolean }
function variants(): Variant[] {
  const out: Variant[] = [];
  for (const stage of stages) for (const entitlement of ['unpaid', 'paid', 'expired'] as const) {
    const modes = stage === 'onboarding' ? ONBOARDING_STEPS : stage === 'cv_review' ? ['awaiting', 'editing', 'failed'] as const : ['default'];
    for (const mode of modes) for (const connected of [false, true]) for (const owner of ['sanad', 'human'] as const) {
      const s = state(stage, entitlement); s.owner = owner;
      if (stage === 'onboarding') s.onboarding!.step = mode as typeof ONBOARDING_STEPS[number];
      if (stage === 'cv_review') s.master!.status = mode as 'awaiting' | 'editing' | 'failed';
      const name = `${stage}/${entitlement}/${mode}/gmail:${connected}/${owner}`;
      out.push({ name, state: s, connected });
      if (!['confirming_control', 'stopped', 'erased'].includes(stage)) {
        const pending = structuredClone(s); pending.stage = 'confirming_control';
        pending.pendingControl = { kind: 'erasure', inboundId: 'old', atMs: 1, resumeStage: stage };
        out.push({ name: `${name}/pending`, state: pending, connected });
      }
    }
  }
  return out;
}
type Failure = { invariant: string; variant: string; text: string; actual: string };
const failures: Failure[] = [];
const handoffs = new Map<string, { count: number; example: string }>();
const lines = (r: StepResult) => r.replies.map(x => x.kind === 'text' ? x.text : x.caption).filter(x => x.trim());
const sales = new Set(['cv_request', 'linkedin_request', 'price_cv', 'both', 'mixed', 'no_cv']);
const canned = new Set(['price', 'how', 'help', 'edit', 'add', 'gmailHelp', 'gmailConnect', 'gmailDisconnect']);
/** Frozen before-fix counts for the 540 × 252 × 2 matrix (invariant occurrences, not unique customers).
 * I1=13176; I2-paid=1716; I2-unpaid=5168; I3=9210; I4=0; I5=6600; I6=0; I7-edit=198.
 * Roots: silent refused/card/media/forward-limit paths; staff control replies; stale entitlement stages;
 * chat and intent-only commands consumed as edits; incomplete add grammar; edit requests routed to sales;
 * repeated canned questions escalated as unknowns; entry prices routed to sales despite a configured price.
 */
// Deliberate exceptions: human ownership suppresses every message except the STOP / erasure confirmation.
// STOP keeps silence; erased courtesy does not restart; ad leads belong to sales and have no Sanad greeting.
// Payment/subscribe, explicit CV creation, exhausted edit rounds, and service failures legitimately need staff.
function check(v: Variant, entry: AuditText, before: FunnelState, r: StepResult, f: ReturnType<typeof fake>, turn: number) {
  const fail = (invariant: string, detail = '') => failures.push({ invariant, variant: `${v.name}${turn === 2 ? '/repeat' : ''}`,
    text: entry.text, actual: `${r.state.stage}/${r.state.owner}; replies=${r.replies.length}; handoff=${r.handoff?.reason ?? '-'}${detail}` });
  const owned = before.owner === 'sanad', barrier = ['stopped', 'erased'].includes(before.stage);
  // «تمام» right under «مش هسجّل أي بيانات»: the last word was theirs, and it is no consent either. «تمام كده» gets the hint once.
  const closed = before.stage === 'refused' && !before.askedAgain && !r.consents.length && (before.unknownCount === 0 && isAcknowledgement(entry.text) || turn === 2 && yesNo(entry.text) === 'yes');
  const controlAck = r.replies.length === 1 && r.replies[0].kind === 'text' && [copy.STOPPED, copy.ERASED].includes(r.replies[0].text);
  if (before.owner === 'human' ? r.replies.length !== 0 && !(controlAck && ['stopped', 'erased'].includes(r.state.stage))
    : !barrier && lines(r).length === 0 && !closed) fail('I1');
  if (owned && !barrier) {
    if (before.paid && !before.expiredAtMs && r.state.stage === 'paywall') fail('I2-paid');
    if ((!before.paid || before.expiredAtMs) && r.state.stage === 'active') fail('I2-unpaid');
  }
  if (entry.noContent && f.content.some(x => x.text.trim() === entry.text.trim())) fail('I3', `; content=${f.content.map(x => x.service).join(',')}`);
  if (r.replies.length > 3 || r.replies.some(x => !(x.kind === 'text' ? x.text : x.caption).trim())) fail('I4');
  if (owned && !barrier && canned.has(entry.intent) && r.handoff) fail('I5');
  if (entry.intent === 'stop' && before.stage !== 'erased' && r.state.stage !== 'stopped') fail('I6-stop');
  // Before the subscription Sanad asks once; the same words again always erase. Everybody else is erased at once.
  const asksOnce = turn === 1 && owned && !before.paid && asksBeforeErasing(before.stage) && r.state.pendingControl?.kind === 'erasure'
    && r.replies.length === 1 && lines(r)[0] === copy.CONFIRM_ERASURE;
  if (entry.intent === 'erasure' && !asksOnce && (!r.erase || r.state.stage !== 'erased')) fail('I6-erasure');
  if (entry.intent === 'controlMention' && owned && !barrier && !r.state.pendingControl && !(turn === 2 && r.erase)) fail('I6-confirm');
  if (['edit', 'add'].includes(entry.intent) && r.handoff && sales.has(r.handoff.reason)) fail('I7-edit');
  // Asked for their CV and has none: they tell the work in words (decision 135). Asking for one to be made still reaches sales.
  const inWords = before.stage === 'awaiting_cv' && lacksCv(entry.text);
  if (inWords && owned && !before.paid && (r.handoff || !r.replies.length)) fail('I7-no-cv');
  if (entry.intent === 'create' && owned && !inWords && !before.paid && ['new', 'routing', 'awaiting_cv'].includes(before.stage)
    && (!r.handoff || !sales.has(r.handoff.reason))) fail('I7-create');
  if (r.handoff) {
    const key = `${r.handoff.reason}/${entry.intent}`; const h = handoffs.get(key);
    handoffs.set(key, { count: (h?.count ?? 0) + 1, example: h?.example ?? `${v.name}: ${entry.text}` });
  }
}

// This fixture delivers each reply before the next customer turn.
const step: typeof engineStep = async (state, input, services) => {
  const result = await engineStep(state, input, services);
  deliverTestQuestions(result, input);
  return result;
};

async function main() {
  if (process.argv.includes('--focused')) { await focusedRegressions(); return; }
  assert(AUDIT_CORPUS.length >= 200); assert.equal(new Set(AUDIT_CORPUS.map(x => x.text)).size, AUDIT_CORPUS.length);
  const matrix = variants();
  for (const v of matrix) for (const entry of AUDIT_CORPUS) {
    const f = fake(v.connected), before = structuredClone(v.state);
    const first = await step(before, inbound(entry.text), f.services);
    assert.deepEqual(before, v.state, 'input state must remain immutable');
    check(v, entry, before, first, f, 1); f.content.length = 0;
    const second = await step(first.state, inbound(entry.text), f.services);
    check(v, entry, first.state, second, f, 2);
    const a = lines(first).join('\n'), b = lines(second).join('\n');
    if (a === b && /(?:مقدرتش|مش فاهم|مفهمتش)/u.test(a) && !/(?:ابعت|قولي|اكتب|1|2|مثلا)/u.test(a)) {
      failures.push({ invariant: 'I4-repeat', variant: v.name, text: entry.text, actual: a });
    }
  }
  console.log(`Audit: ${matrix.length} variants × ${AUDIT_CORPUS.length} texts × 2 turns; failures=${failures.length}`);
  const counts = new Map<string, number>();
  for (const f of failures) counts.set(f.invariant, (counts.get(f.invariant) ?? 0) + 1);
  console.table([...counts].map(([invariant, count]) => ({ invariant, count })));
  // Compact table: every distinct invariant + result + stage + intent has one example and a count.
  const grouped = new Map<string, Failure & { count: number }>();
  for (const f of failures) {
    const intent = AUDIT_CORPUS.find(x => x.text === f.text)!.intent;
    const key = `${f.invariant}/${f.variant.split('/')[0]}/${intent}/${f.actual}`;
    const old = grouped.get(key); grouped.set(key, { ...old ?? f, count: (old?.count ?? 0) + 1 });
  }
  if (failures.length) console.table([...grouped.values()]);
  console.table([...handoffs].map(([reasonAndIntent, h]) => ({ reasonAndIntent, ...h })));
  assert.equal(failures.length, 0, 'deterministic funnel audit failures (see table above)');
  await focusedRegressions();
  // Text-media edge paths use the shared handwritten PDF fixture; no provider or network is invoked.
  const media = state('active', 'paid'), f = fake(false);
  f.services.recordForward = async () => ({ ok: false, error: 'daily_limit', notify: false });
  const limited = await step(media, inbound(AUDIT_CORPUS.find(x => x.intent === 'forward')!.text), f.services);
  assert(lines(limited).length, 'daily-limit repeats must acknowledge the customer');
  for (const kind of ['pdf', 'file', 'other'] as const) {
    const input = inbound(''); assert(input.kind === 'inbound'); input.message.kind = kind;
    if (kind !== 'other') input.message.file = { fileId: 'private-test', bytes: tinyPdf().length, mimeType: 'application/pdf', pages: 1 };
    assert(lines(await step(media, input, f.services)).length, `active ${kind} must reply`);
  }
  console.log('✓ audit invariants I1–I7 and media/forward limits');
}
async function focusedRegressions() {
  // R1: canned conversation never becomes an employer name, excluded company, or edit content.
  for (const question of ONBOARDING_STEPS) {
    const s = state('onboarding', 'paid'); s.onboarding!.step = question;
    for (const text of ['مساعدة', 'hi', 'ربنا يخليك', 'ازاي اربط الايميل', 'بكام', 'زود مهارة']) {
      const f = fake(false), r = await step(s, inbound(text), f.services);
      assert.deepEqual({ ...r.state.onboarding, question: undefined }, { ...s.onboarding, question: undefined }, `${question}: ${text}`);
      assert.equal(r.state.onboarding?.question?.sentAtMs, clock, 'the repeated prompt is delivered without consuming an answer');
      assert.equal(f.content.length, 0); assert(lines(r).length); assert.equal(r.handoff, null);
    }
  }
  // R2: commands/field names/placeholder sections (including aliases) need values before any correction.
  for (const stage of ['card', 'editing', 'cv_review'] as const) {
    const s = state(stage, 'paid'); if (s.master) s.master.status = 'editing';
    for (const text of ['خبره جديده', 'كورس جديد', 'تاريخ', 'عايز اغير المسمى الوظيفي', 'تعديل بالسي في',
      'أعدّل الCV', 'ممكن تغيرلي حاجة في الملف', 'عاوز اضيف خبره جديده في ال cv لو سمحت', '3ayez a3adel el cv', '2️⃣', 'asdf', 'Python']) {
      const f = fake(false), r = await step(s, inbound(text), f.services);
      assert.equal(f.content.length, 0, `${stage}: ${text}`); assert.equal(r.state.editRounds, 0);
      assert.equal(r.handoff, null); assert(lines(r).some(t => /قولي|ابعت/u.test(t)));
    }
  }
  // R3: the safety classifier must let concrete additions, deletions and replacement values through.
  for (const stage of ['editing', 'cv_review'] as const) {
    for (const text of ['ضيف مهارة Python', 'شيل كورس ICDL', 'غير تاريخ شركة النور من 2020 إلى 2022', 'خبرتي 6 سنين']) {
      const s = state(stage, 'paid'); if (s.master) s.master.status = 'editing';
      const f = fake(false), r = await step(s, inbound(text), f.services);
      // Years alone on the free card are set by code, with no model call.
      if (stage === 'editing' && text === 'خبرتي 6 سنين') { assert.equal(r.state.profile?.years, 6); assert.equal(f.content.length, 0); assert.equal(r.handoff, null); continue; }
      assert.deepEqual(f.content.map(c => c.text), [text]); assert.equal(r.handoff, null);
      assert.equal(f.content[0].service, stage === 'editing' ? 'applyCorrection' : 'correctMaster');
    }
  }
  // Correction bodies, including long Arabic text and CV wording, reach the service's existing length bound.
  const arabicCorrection = 'المسمى الوظيفي مهندس موقع في شركة الإنشاءات '.repeat(30);
  for (const stage of ['card', 'editing', 'cv_review'] as const) {
    for (const text of [arabicCorrection.slice(0, 1050), ('تعديل الـ CV: ' + arabicCorrection).slice(0, 1050),
      ('تعديل الـ CV: ' + arabicCorrection).slice(0, 200), 'update my cv: job title Site Engineer', 'x'.repeat(1050)]) {
      const s = state(stage, 'paid'); if (s.master) s.master.status = 'editing';
      const f = fake(false), r = await step(s, inbound(text), f.services);
      const service = stage === 'cv_review' ? 'correctMaster' : 'applyCorrection';
      assert.deepEqual(f.content, [{ service, text: text.trim().slice(0, FUNNEL_LIMITS.maxCorrectionChars) }], `${stage}: correction ${text.slice(0, 40)}`);
      assert.equal(r.handoff, null);
      assert(r.events.some(e => e.name === (stage === 'cv_review' ? 'master_edited' : 'card_edited')));
      assert.equal(stage === 'cv_review' ? r.state.master?.editRounds : r.state.editRounds, 1);
      if (stage !== 'cv_review') assert.deepEqual(r.state.profileCorrections, [text.trim().slice(0, FUNNEL_LIMITS.maxCorrectionChars)]);
    }
  }

  // R4: prices and next steps have actual canned answers, not merely a non-empty fallback.
  for (const stage of stages.filter(x => !['stopped', 'erased', 'confirming_control'].includes(x))) {
    const s = state(stage, 'paid'), f = fake(false);
    const price = await step(s, inbound('بكام'), f.services); assert(lines(price).join('\n').includes('100 جنيه'));
    const help = await step(s, inbound('ايه اللي هيحصل'), f.services);
    assert(lines(help).join('\n').includes(stage === 'active' ? copy.NEXT_STEPS : copy.PAID_NEXT_STEPS));
  }
  // R5: an entry greeting displays a menu whose numbered reply is usable; ad leads belong to sales.
  const fresh = state('new', 'unpaid'), f = fake(false);
  const hello = await step(fresh, inbound('السلام عليكم'), f.services);
  assert.equal(hello.state.stage, 'routing');
  assert.equal((await step(hello.state, inbound('1'), f.services)).state.stage, 'job_search');
  const ad = inbound('شكرا'); assert(ad.kind === 'inbound'); ad.adLead = true;
  assert.equal((await step(fresh, ad, f.services)).replies.length, 0);
  // R6: no consent, unavailable Gmail, or a blank service reply never produces silence or CV processing.
  const noConsent = state('cv_review', 'paid'); noConsent.master!.status = 'editing'; noConsent.consent = null;
  const nc = fake(false), gated = await step(noConsent, inbound('خبرتي 6 سنين'), nc.services);
  assert.equal(gated.state.stage, 'consent'); assert.equal(nc.content.length, 0);
  for (const throws of [false, true]) {
    const s = state('active', 'paid'), mail = fake(false);
    mail.services.gmailCommand = async () => { if (throws) throw new Error('unavailable'); return ''; };
    for (const text of ['اربط الايميل', 'افصل الايميل']) {
      const r = await step(s, inbound(text), mail.services); assert.deepEqual(lines(r), [copy.GMAIL_UNAVAILABLE]);
    }
  }
  // R7: payment-first still wins over a job forward/edit/help, and unpaid stale active never processes it.
  const active = state('active', 'paid'), payment = fake(false);
  payment.services.replyToDaily = async () => { throw new Error('payment must precede the daily service'); };
  const forwarded = AUDIT_CORPUS.find(x => x.intent === 'forward')!.text;
  const paid = await step(active, inbound(`${forwarded.repeat(3)}\nحولت الاشتراك فيزا، عدل CV الخطوة الجاية`), payment.services);
  assert.equal(paid.handoff?.reason, 'payment'); assert.equal(paid.state.stage, 'active');
  // Final test, Dec 16: a payment word inside the post itself («فيزا» = work visa, «تتدفع فودافون كاش» = a scam
  // fee) is the vacancy's text, not the customer paying; it is screened as a forward and never parks the chat.
  const visaPost = await step(state('active', 'paid'), inbound(`${forwarded.repeat(3)} فيزا عدل CV الخطوة الجاية`), payment.services);
  assert.notEqual(visaPost.handoff?.reason, 'payment'); assert.equal(visaPost.state.stage, 'active');
  const stale = state('active', 'unpaid'), unpaid = fake(false);
  const rejected = await step(stale, inbound('مساعدة'), unpaid.services);
  assert.equal(rejected.state.stage, 'paywall'); assert.equal(unpaid.content.length, 0);
  // R8: exhausting real edits still hands off; a missing price configuration retains the staff fallback.
  const capped = state('cv_review', 'paid'); capped.master!.editRounds = 3;
  assert.equal((await step(capped, inbound('عايز اعدل ال CV'), fake(false).services)).handoff?.reason, 'edit_rounds');
  const missing = fake(false); missing.services.priceTextAr = async () => null;
  assert.equal((await step(state('paywall', 'unpaid'), inbound('بكام'), missing.services)).handoff?.reason, 'price');
  const pendingReceipt = state('paywall', 'paid'); pendingReceipt.stage = 'confirming_control';
  pendingReceipt.pendingControl = { kind: 'stop', inboundId: 'old', atMs: 1, resumeStage: 'paywall' };
  const receipt = inbound(''); assert(receipt.kind === 'inbound'); receipt.message.kind = 'image';
  receipt.message.file = { fileId: 'receipt', bytes: 100, mimeType: 'image/jpeg' };
  const receiptFake = fake(false), receiptReply = await step(pendingReceipt, receipt, receiptFake.services);
  assert.equal(receiptReply.handoff?.reason, 'paywall_media'); assert.equal(receiptFake.content.length, 0);
  console.log('✓ focused regressions: stage menus, intent/content separation, entitlement, staff ownership, Gmail and payment precedence');
  // R9: colloquial spellings/gender variants are still explicit opt-outs; pasted mentions still confirm.
  for (const stage of stages) for (const text of ['مش عاوز رسايل', 'مش عايزه رسائل تاني', 'وقفوا الرسايل']) {
    const s = state(stage, 'paid'), controls = fake(false);
    const r = await step(s, inbound(text), controls.services);
    assert.equal(r.state.stage, 'stopped', `${stage}: ${text}`); assert.equal(controls.content.length, 0);
    if (!['stopped', 'erased'].includes(stage)) {
      const pasted = await step(s, inbound('دي ملاحظات من محادثة قديمة ومش بطلب منك تعمل حاجة دلوقتي، كان مكتوب فيها: ' + text + ' وعايز اعرف المقصود'), controls.services);
      assert.equal(pasted.state.pendingControl?.kind, 'stop'); assert.equal(pasted.state.stage, 'confirming_control');
    }
  }
  // R10: complete corrections cross into editing once; guides retain context for short factual replies.
  for (const stage of ['active', 'cv_review'] as const) {
    const s = state(stage, 'paid'), f = fake(false);
    const text = 'غير التليفون إلى 01000000909';
    const r = await step(s, inbound(text), f.services);
    assert.deepEqual(f.content, [{ service: 'correctMaster', text }]);
    assert.equal(r.state.master?.status, 'awaiting'); assert.equal(r.state.master?.editRounds, 1);
    assert(r.replies.some(reply => reply.kind === 'document'));
  }
  for (const [guide, value] of [['ضيف مهارة', 'Docker'], ['ضيف لغة', 'French']]) {
    const f = fake(false), question = await step(state('cv_review', 'paid'), inbound(guide), f.services);
    assert.equal(f.content.length, 0);
    const r = await step(question.state, inbound(value), f.services);
    // The guide's section travels with the bare value; the value itself is unchanged.
    assert.deepEqual(f.content, [{ service: 'correctMaster', text: `${guide}: ${value}` }]);
    assert.equal(r.state.master?.status, 'awaiting');
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
