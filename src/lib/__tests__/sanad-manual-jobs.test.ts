import './sanad-test-guard';
import assert from 'node:assert/strict';
import { initialFunnelState, step } from '../sanad/funnel/engine';
import * as copy from '../sanad/funnel/copy';
import { kitCaptionAr } from '../sanad/cv/kit';
import { digestItem } from '../sanad/daily/store';
import type { Allocation } from '../sanad/alloc/types';
import type { DigestReply, SummaryKit } from '../sanad/daily/types';
import type { FunnelInput, FunnelServices, FunnelState, StepResult } from '../sanad/funnel/types';

// ── (أ) The morning list carries the apply link for kit items ────────────────
const alloc = (channel: 'email' | 'kit') => ({
  allocId: `mj_${channel}`, applicationId: `mj_${channel}_v1`, channel,
  applyInbox: channel === 'email' ? 'hr@Example.COM' : null,
}) as Allocation;
const kitItem = digestItem(alloc('kit'), { title: 'محاسب', employerName: 'شركة النور', city: 'القاهرة',
  applyUrl: 'https://jobs.example.test/apply/123' }, 1);
assert.equal(kitItem.applyUrl, 'https://jobs.example.test/apply/123', 'kit digest items carry the stored apply URL');
const emailItem = digestItem(alloc('email'), { title: 'محاسب', employerName: 'شركة النور', city: 'القاهرة',
  applyUrl: 'https://jobs.example.test/apply/123' }, 2);
assert.equal(emailItem.applyUrl, null, 'email items never carry an apply URL');
const noUrlKit = digestItem(alloc('kit'), { title: 'محاسب', employerName: 'شركة النور', city: 'القاهرة' }, 3);
assert.equal(noUrlKit.applyUrl, null, 'a kit without a stored URL stays null instead of inventing one');

const withLink = copy.digestTextAr([kitItem]);
assert(withLink.includes('1. 📎 تقدّم بنفسك — محاسب — شركة النور'), 'the kit line itself is unchanged');
assert(withLink.includes('🔗 لينك التقديم: https://jobs.example.test/apply/123'), 'the link renders on its own line');
const withoutLink = copy.digestTextAr([noUrlKit]);
assert(!withoutLink.includes('🔗'), 'a kit without a link renders no link line and does not break');
assert.equal(withoutLink.split('\n')[1], '3. 📎 تقدّم بنفسك — محاسب — شركة النور');
console.log('✓ (أ) digest items carry applyUrl for kits only and the morning list renders the link line');

// ── (ج) Telegram post text rides with the kit delivery ───────────────────────
const postText = copy.kitPostText({ source: 'telegram', description: '  مطلوب محاسب خبرة 3 سنين.\nللتقديم ابعت واتساب على 01001234567  ' })!;
assert.equal(postText, 'مطلوب محاسب خبرة 3 سنين.\nللتقديم ابعت واتساب على 01001234567', 'telegram post text is the stored description, trimmed');
assert.equal(copy.kitPostText({ source: 'bayt', description: 'نص' }), undefined, 'non-telegram postings carry no post text');
assert.equal(copy.kitPostText({ source: 'telegram', description: '   ' }), undefined, 'an empty telegram description carries nothing');
assert.equal(copy.kitPostText(undefined), undefined);
assert.equal(copy.kitPostText({ source: 'telegram', description: 'x'.repeat(2500) })!.length, 2000, 'post text is capped at 2000 chars');
const kit: SummaryKit = { n: 1, allocId: 'mj_kit', applicationId: 'mj_kit_v1', title: 'محاسب', employerLabel: 'شركة النور',
  fileId: 'mj_file', contentHash: 'mj_hash', coverText: 'خطاب التقديم الجاهز', applyUrl: 'https://t.me/jobs/42' };
const caption = kitCaptionAr(kit, kit.n);
const plainDelivery = copy.kitDeliveryTextAr(kit, caption);
assert(plainDelivery.includes(kit.coverText) && plainDelivery.includes('لو الموقع طلب خطاب تقديم'));
assert(!plainDelivery.includes('نص إعلان الوظيفة'), 'no post section without a telegram post');
const telegramDelivery = copy.kitDeliveryTextAr({ ...kit, postText }, caption);
assert(telegramDelivery.includes(`نص إعلان الوظيفة:\n${postText}`), 'the post text is appended verbatim after the cover letter');
console.log('✓ (ج) kitPostText takes only stored telegram descriptions and kitDeliveryTextAr appends them verbatim');

// ── Engine fixtures ──────────────────────────────────────────────────────────
function activeState(): FunnelState {
  const s = initialFunnelState({ nowMs: 1 });
  s.stage = 'active';
  s.consent = { version: 'consent-v1', atMs: 2, inboundId: 'consent', reply: '1' };
  s.paid = { activationId: 'paid-fixture', atMs: 1, by: 'staff' };
  s.master = { status: 'approved', hash: 'approved-master', version: 1, editRounds: 0, failures: 0 };
  return s;
}
const inbound = (text: string, atMs: number): FunnelInput => ({ kind: 'inbound', adLead: false,
  message: { id: `mj-${atMs}`, atMs, kind: 'text', text, file: null } });
function services(patch: Partial<FunnelServices>): FunnelServices {
  return {
    buildMaster: async () => { throw new Error('unused'); },
    correctMaster: async () => { throw new Error('unused'); },
    approveMaster: async () => ({ ok: true }),
    masterApproved: async () => ({ hash: 'approved-master', version: 1 }),
    recordForward: async () => ({ ok: true, status: 'private' }),
    previewAvailability: async () => 'available',
    claimExtraction: async () => ({ ok: true }),
    releaseExtraction: async () => {},
    transcribe: async () => ({ ok: false, error: 'unavailable' }),
    extractCv: async () => ({ ok: false, error: 'unavailable' }),
    applyCorrection: async () => ({ ok: false, error: 'unavailable' }),
    buildPreview: async () => ({ ok: false, error: 'unavailable' }),
    markPreviewUsed: async () => {},
    priceTextAr: async () => null,
    moderatorActive: async () => true,
    profileId: () => 'profile-1',
    ...patch,
  };
}
const approval: DigestReply = { kind: 'result', approved: [1], awaitingReview: [], refused: [], declined: false, summaryAtLocal: '19:00' };

async function main() {
  // ── (ب) Approval of a kit item delivers its document + link in the same turn ──
  {
    let kitCalls = 0;
    const f = services({
      replyToDaily: async () => null,
      replyToDigest: async () => approval,
      approvedKits: async () => { kitCalls++; return [{ ...kit, postText }]; },
    });
    const r: StepResult = await step(activeState(), inbound('1', 10_000), f);
    assert.equal(kitCalls, 1);
    assert.equal(r.replies.length, 3, 'approval text, then the kit document, then its cover text');
    // DECISIONS #83: the kit rides in this turn, so the acknowledgement says it arrived instead of promising the evening summary.
    assert.deepEqual(r.replies[0], { kind: 'text', text: copy.digestReplyAr(approval, [kit.n]) });
    assert(r.replies[0].kind === 'text' && r.replies[0].text.includes('وصلوك') && !r.replies[0].text.includes('ملخص'));
    const doc = r.replies[1];
    assert(doc.kind === 'document'); assert.equal(doc.fileId, 'mj_file'); assert.equal(doc.kitApplicationId, 'mj_kit_v1');
    assert.equal(doc.caption, caption, 'the immediate caption is the summary caption, link included');
    const cover = r.replies[2];
    assert(cover.kind === 'text'); assert.equal(cover.kitApplicationId, 'mj_kit_v1');
    assert(cover.text.includes(kit.coverText) && cover.text.includes(postText), 'cover text carries the letter and the telegram post');
    console.log('✓ (ب) approving a kit item queues its PDF and link in the same turn');
  }
  // No approved numbers → the kit service is never consulted; an outage falls back to the text reply only.
  {
    let kitCalls = 0;
    const none = services({
      replyToDaily: async () => null,
      replyToDigest: async () => ({ kind: 'result', approved: [], awaitingReview: [1], refused: [], declined: false }),
      approvedKits: async () => { kitCalls++; return [kit]; },
    });
    const r = await step(activeState(), inbound('1', 20_000), none);
    assert.equal(kitCalls, 0, 'review-only approvals wait for the summary path');
    assert(!r.replies.some(reply => reply.kind === 'document'));
    const down = services({
      replyToDaily: async () => null,
      replyToDigest: async () => approval,
      approvedKits: async () => { throw new Error('unavailable'); },
    });
    const r2 = await step(activeState(), inbound('1', 30_000), down);
    assert.deepEqual(r2.replies, [{ kind: 'text', text: copy.digestReplyAr(approval) }], 'a kit-service outage never eats the approval reply');
    console.log('✓ (ب) kits are only fetched for approved numbers and an outage degrades to the plain reply');
  }
  // ── (د) A translation-stalled digest answers with the delay message only when confirmed ──
  {
    let seen = '';
    const f = services({ digestDelayed: async digestId => { seen = digestId; return true; } });
    const r = await step(activeState(), { kind: 'digest_delayed', digestId: 'conv_2026-11-23', atMs: 40_000 }, f);
    assert.equal(seen, 'conv_2026-11-23');
    assert.deepEqual(r.replies, [{ kind: 'text', text: copy.DIGEST_DELAYED_AR }]);
    assert(!/راتب|مقابلة مضمونة|وظيفة مضمونة/u.test(copy.DIGEST_DELAYED_AR), 'the delay message promises nothing');
    const notStalled = services({ digestDelayed: async () => false });
    assert.deepEqual((await step(activeState(), { kind: 'digest_delayed', digestId: 'conv_2026-11-23', atMs: 41_000 }, notStalled)).replies, []);
    const stopped = activeState(); stopped.stage = 'stopped'; stopped.stoppedAtMs = 5;
    let calls = 0;
    const gated = services({ digestDelayed: async () => { calls++; return true; } });
    assert.deepEqual((await step(stopped, { kind: 'digest_delayed', digestId: 'conv_2026-11-23', atMs: 42_000 }, gated)).replies, []);
    assert.equal(calls, 0, 'a stopped customer is never consulted or messaged');
    console.log('✓ (د) digest_delayed replies with the delay message only for a confirmed stall on a live conversation');
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
