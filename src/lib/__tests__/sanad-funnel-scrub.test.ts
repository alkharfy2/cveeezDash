import './sanad-test-guard';
import assert from 'node:assert/strict';
import { containsContact, scrubContacts } from '../sanad/funnel/scrub';
import { previewMessageAr } from '../sanad/funnel/copy';
import type { PreviewResult } from '../sanad/funnel/types';
import { sanadLog } from '../sanad/redact';

const contacts = [
  'hr@acme.com', 'HR@ACME.COM', 'hr [at] acme [dot] com', 'hr(at)acme.com',
  'hr {at} acme (.) com', 'broken!hr@acme.com',
  'https://careers.acme.com/jobs', 'http://acme.com/jobs', 'www.acme.com/jobs',
  'careers.acme.com/jobs', 'acme.com.eg', 't.me/acme', 'wa.me/201012345678', 'bit.ly/apply',
  '01012345678', '+20 10 1234 5678', '٠١٠١٢٣٤٥٦٧٨', '۰۱۰۱۲۳۴۵۶۷۸',
  '02-2345-6789', '(02) 2345 6789', '0100.123.4567', '1234567', '@acme_hr',
  'واتساب 01012345678', 'واتس٠١٠١٢٣٤٥٦٧٨', 'تليجرام 1234', 'telegram1234', 'whatsapp 1234',
];
for (const contact of contacts) {
  assert.equal(containsContact(contact), true, contact);
  assert.equal(scrubContacts(contact), '', contact);
  const cleaned = scrubContacts(`محاسب - ${contact}`);
  assert.equal(cleaned, 'محاسب', contact);
  assert.equal(containsContact(cleaned), false, contact);
}

for (const title of [
  'Senior Accountant - SAP', 'مهندس مدني خبرة 3-5 سنين', 'Civil Engineer (3-5 years)',
  'ISO 9001', '2026', 'Grade 4', 'محاسب تكاليف – مدينة نصر', 'خبرة 10 سنين',
  'Level 3', '5+ years', '2026-11-22',
  'Accountant (B.Sc)', 'Sr.Accountant', 'مطلوب م.مدني', 'م.معماري - التجمع', 'ش.م.م', 'Eng.Planning',
]) {
  assert.equal(scrubContacts(title), title, title);
  assert.equal(containsContact(title), false, title);
}
assert.equal(scrubContacts('محاسب hr@acme.com  تكاليف |'), 'محاسب تكاليف');
assert.equal(scrubContacts(': hr@acme.com ، محاسب'), 'محاسب');
assert.equal(containsContact('  محاسب | '), false, 'cleanup is not contact detection');
assert.equal(scrubContacts('موعد 2026-11-22 واتساب 01012345678'), 'موعد 2026-11-22');
assert.equal(scrubContacts('محاسب ٣-٥ سنين'), 'محاسب ٣-٥ سنين', 'digit folding never changes surviving text');
// F10: exact output is the oracle, independently of containsContact's shared detector.
for (const [input, expected] of [
  ['Senior Accountant — careers.acme.finance', 'Senior Accountant'],
  ['Senior Accountant — jobs.company.co.uk', 'Senior Accountant'],
  ['Senior Accountant — careers.acme.unknownsuffix', 'Senior Accountant'],
  ['Senior Accountant — careers.company.unknownsuffix', 'Senior Accountant'],
  ['Accountant acme.finance Cairo', 'Accountant Cairo'],
  ['مهندس - jobs.company.engineering/apply', 'مهندس'],
  ['Analyst careers.acme.finance | jobs.company.co.uk', 'Analyst'],
  ['Accountant (B.Sc) — careers.acme.finance', 'Accountant (B.Sc)'],
] as const) assert.equal(scrubContacts(input), expected, input);
for (const suffix of 'finance financial capital fund money bank insurance agency solutions consulting services digital studio design media cloud systems network academy center works team energy engineering construction build homes house legal law health care clinic education school college university travel store shop market express international world today news life live plus top vip art africa arab'.split(' ')) {
  assert.equal(scrubContacts(`محاسب - acme.${suffix}`), 'محاسب', suffix);
}
// Round 2 — N5: dotted titles with capitals are not hosts; lower-case multi-label hosts still are.
for (const title of ['Sr.Civil.Engineer', 'B.Sc.Hons', 'Senior Sr.Civil.Engineer - B.Sc.Hons']) {
  assert.equal(scrubContacts(title), title, title);
  assert.equal(containsContact(title), false, title);
}
for (const host of ['careers.acme.finance', 'jobs.company.co.uk', 'careers.acme.unknownsuffix']) {
  assert.equal(scrubContacts(`مهندس مدني - ${host}`), 'مهندس مدني', host);
}
// Review round 2, S2#20: dash/space variants never split a phone number; single-dot hosts need no known suffix.
for (const contact of ['01012–345678', '01012—345678', '0101\u2011234\u20115678', '010\u00A01234\u00A05678', '010\u202F1234\u202F5678',
  '٠١٠١٢–٣٤٥٦٧٨', 'atlas.ca/apply', 'atlas.ca', 'acme.zz/jobs?id=1', 'jobs-portal.de']) {
  assert.equal(containsContact(contact), true, contact);
  assert.equal(scrubContacts(`Accountant ${contact}`), 'Accountant', contact);
}
for (const title of ['node.js developer', 'Accountant 3–5 years', 'محاسب ٣–٥ سنين', 'B.Sc/M.Sc', 'Sr.Accountant/Cairo', 'e.g. Excel']) {
  assert.equal(scrubContacts(title), title, title);
  assert.equal(containsContact(title), false, title);
}
sanadLog.info('test', 'Contact leakage and ordinary-title tables passed');

// Deliberately impossible synthetic contact digits, in Latin and Arabic forms.
for (const sep of ['/', '_', ',', '،']) for (const digits of [['0999', '000', '0000'], ['٠٩٩٩', '٠٠٠', '٠٠٠٠']]) {
  const contact = digits.join(sep);
  assert.equal(scrubContacts(`محاسب ${contact}`), 'محاسب');
  assert.equal(containsContact(contact), true);
}
assert.equal(scrubContacts('موعد 2026/11/22'), 'موعد 2026/11/22');
assert.equal(scrubContacts('0999/00/00'), '', 'invalid dates do not create a separator bypass');
const oversized: PreviewResult = { status: 'shown', cacheOnly: true, searchedPairs: 0, items: Array.from({ length: 3 }, (_, i) => ({
  rank: i + 1, vacancyId: `v${i}`, titleAr: 'عنوان '.repeat(2000), employerAr: 'شركة '.repeat(2000), placeAr: 'مكان '.repeat(2000),
  fresh: true, channel: 'kit', reasonsAr: ['سبب '.repeat(2000)], contact: { kind: 'url', value: 'https://synthetic.test/' + 'x'.repeat(4000) },
})) };
assert(previewMessageAr(oversized).length <= 3500);
assert(!previewMessageAr(oversized).includes('https://'), 'oversized routes are omitted intact');
