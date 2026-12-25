import './sanad-test-guard';
import assert from 'node:assert/strict';
import { initialFunnelState } from '../sanad/funnel/engine';
import { CONSENT_NOTICE_VERSION, sharesWithEmployers, type FunnelState } from '../sanad/funnel/types';
import { cardId, talentRow } from '../sanad/talent/pool';
import { matchesTalent, NO_FILTERS, talentCard, yearsAr, type TalentFilters, type TalentRow } from '../sanad/talent/row';

const NOW = Date.UTC(2026, 11, 25, 12), DAY = 86_400_000;
const state = (patch: Partial<FunnelState> = {}, version = 'consent-v5'): FunnelState => ({
  ...initialFunnelState({ nowMs: NOW - DAY }), consent: { version, atMs: NOW - DAY, inboundId: 'm1', reply: '1' }, lastGenuineInboundMs: NOW - DAY, profileConfirmedAtMs: NOW - DAY,
  profile: { track: 'customer_service', roleIds: ['cs_agent'], years: 3, cityText: 'المعادي بجوار صيدلية النور', governorate: 'cairo', metro: 'greater_cairo', gender: 'female',
    militaryStatus: null, nationality: 'EG', certificates: [], skills: ['lang_english', 'excel'], currentEmployer: 'شركة الأمل', summaryAr: 'سارة، خدمة عملاء في شركة الأمل',
    facts: [{ id: 'f1', type: 'education', valueAr: 'بكالوريوس تجارة جامعة حلوان', source: 'cv_text', confirmed: true }] },
  ...patch });
const doc = (s: FunnelState, more: Record<string, unknown> = {}) => ({ subjectId: 'subject-1', purge: null, updatedAtMs: NOW, gateway: { conversationId: 'gw1', session: 's' }, state: s, ...more });
const row = (patch: Partial<TalentRow> = {}): TalentRow => ({ ...talentRow('c1', doc(state()))!, ...patch });

// ── Who is in the pool ──
for (const old of ['consent-v2', 'consent-v3', 'consent-v4', 'consent-v4-file', 'consent-v4-details', 'consent-g1']) {
  assert.equal(sharesWithEmployers(old), false); assert.equal(talentRow('c1', doc(state({}, old))), null, `${old} said «only to find you work»`);
}
for (const version of ['consent-v5', 'consent-v5-file', 'consent-v5-details', 'consent-g2']) assert(talentRow('c1', doc(state({}, version))), version);
assert.equal(sharesWithEmployers(undefined), false);
assert.equal(talentRow('c1', doc(state({ consent: null }))), null);
assert.equal(talentRow('c1', doc(state({ stoppedAtMs: NOW }))), null, '«وقف» takes them out');
assert.equal(talentRow('c1', doc(state({ noSharingAtMs: NOW }))), null, '«ماتبعتوش ملفي لشركات»');
assert.equal(talentRow('c1', doc(state({ erasureRequestedAtMs: NOW }))), null, '«امسح بياناتي» takes them out');
assert.equal(talentRow('c1', doc(state(), { purge: { dueAtMs: NOW + DAY, reason: 'erasure' } })), null);
assert.equal(talentRow('c1', doc(state({ synthetic: true }))), null);
assert.equal(talentRow('c1', doc(state(), { gateway: undefined })), null, 'the staff simulator is not a candidate');
assert.equal(talentRow('c1', undefined), null);
assert(sharesWithEmployers(CONSENT_NOTICE_VERSION), 'a new notice that still names the companies must be added to SHARING_NOTICE_VERSIONS');

// ── The public card names nobody ──
const card = talentCard(row(), cardId('subject-1', 'secret'))!, text = JSON.stringify(card);
for (const secret of ['سارة', 'الأمل', 'المعادي', 'حلوان', 'gw1', 'c1"', 'subject-1', 'female']) assert(!text.includes(secret), `the card shows ${secret}`);
assert.deepEqual(Object.keys(card).sort(), ['certificates', 'experience', 'field', 'governorate', 'governorateId', 'id', 'roles', 'skills', 'track']);
assert.equal(talentCard(row({ confirmed: false }), 'x'), null, 'an unread card is not shown to the public');
assert.equal(talentCard(row({ track: null }), 'x'), null);
assert.match(card.id, /^[a-f0-9]{24}$/);
assert.notEqual(cardId('subject-1', 'secret'), cardId('subject-2', 'secret'));

// ── Filters ──
const is = (patch: Partial<TalentFilters>, r = row()) => matchesTalent(r, { ...NO_FILTERS, ...patch }, NOW);
assert(is({}));
assert(is({ track: 'customer_service', roleId: 'cs_agent', governorates: ['giza', 'cairo'], minYears: 3, maxYears: 3 }));
assert(!is({ track: 'sales' })); assert(!is({ track: 'other' })); assert(is({ track: 'other' }, row({ track: null })));
assert(!is({ governorates: ['giza'] })); assert(!is({ minYears: 4 })); assert(!is({ maxYears: 2 }));
assert(is({ minYears: 0 }, row({ years: 0 })), 'no experience is an answer, not a gap');
assert(!is({ minYears: 1 }, row({ years: null }))); assert(is({ minYears: 1, includeUnknown: true }, row({ years: null })));
assert(is({ skills: ['excel', 'lang_english'] })); assert(!is({ skills: ['excel', 'sap'] }));
assert(is({ salaryEgp: 8_000 }, row({ salaryFloorEgp: 8_000 }))); assert(!is({ salaryEgp: 8_000 }, row({ salaryFloorEgp: 8_001 }))); assert(!is({ salaryEgp: 8_000 }));
assert(is({ notice: 'two_weeks' }, row({ noticePeriod: 'immediate' }))); assert(!is({ notice: 'two_weeks' }, row({ noticePeriod: 'one_month' })));
assert(is({ military: 'exempted' }, row({ militaryStatus: 'exempted' }))); assert(!is({ military: 'exempted' }, row({ militaryStatus: 'postponed' })));
assert(is({ seenWithinDays: 7 })); assert(!is({ seenWithinDays: 7 }, row({ lastSeenAtMs: NOW - 8 * DAY })));
assert(!is({ confirmedOnly: true }, row({ confirmed: false }))); assert(!is({ notSharedOnly: true }, row({ sharedWith: [{ company: 'x', atMs: NOW }] })));
assert(is({ text: 'خدمه عملاء  القاهره' }), 'ة and ه are the same letter to a searcher'); assert(is({ text: 'EXCEL' })); assert(!is({ text: 'خدمة محاسب' }));
assert.deepEqual([null, 0, 1, 2, 5, 12].map(yearsAr), ['الخبرة مش معروفة', 'أقل من سنة', 'سنة', 'سنتين', '5 سنين', '12 سنة']);
console.log('✓ talent pool: only a yes to the sharing notice counts, the public card names nobody, filters');
