import './sanad-test-guard';
import assert from 'node:assert/strict';
import { bulletinPostings, forDisabled, readBulletin, type BulletinIssue, type BulletinSheet, type BulletinWord } from '../sanad/sources/labour-bulletin';
import { judgePosting, normalizePosting } from '../sanad/jobs/normalize';
import { collectBulletin } from '../sanad/jobs/collect-free';
import { kitPostText } from '../sanad/funnel/copy';
import { SupplyMemory } from './sanad-supply-memory';

const NOW = Date.parse('2026-12-25T10:00:00Z');
const ISSUE: BulletinIssue = { number: 99, url: 'https://example.org/bulletin.pdf', postedAtMs: Date.parse('2026-12-01T12:00:00Z'), validThroughMs: Date.parse('2026-12-31T21:59:59Z') };

/** A line of the page: its words from the right edge, each as wide as its letters. */
const line = (text: string, right: number, y: number, height = 20): BulletinWord[] => {
  let x = right;
  return text.split(' ').map(word => { const x1 = x, x0 = x - word.length * height * 0.4; x = x0 - height * 0.25; return { text: word, x0, x1, y, height }; });
};
const FOOTER = line('العدد 99', 140, 1150, 28);
const page = (...lines: BulletinWord[][]): BulletinSheet => ({ width: 960, height: 1200, words: [...lines.flat(), ...FOOTER] });
const company = (extra: BulletinWord[][] = [], address = line('المنطقة الصناعية – أسيوط', 870, 1060)) => page(
  line('مصنع التجربة', 700, 100, 50),
  line('150', 830, 400, 74), line('عامل إنتاج', 690, 405, 44),
  line('5', 830, 560, 74), line('فني كهرباء', 690, 560, 44), line('خبرة سنة', 690, 600, 20),
  line('• مؤهل متوسط', 840, 820), line('• السن من 18 إلى 35 سنة', 840, 850), ...extra,
  address, line('01000000000 – 01100000000', 400, 1060));

{
  const { pages, skipped } = readBulletin([page(line('النشرة القومية للتشغيل', 700, 300, 60)), company()], 99);
  assert.deepEqual(skipped, [{ page: 1, why: 'not_a_company' }]);
  assert.deepEqual(pages, [{ page: 2, employer: 'مصنع التجربة', address: 'المنطقة الصناعية – أسيوط', contacts: ['01000000000', '01100000000'],
    conditions: ['مؤهل متوسط', 'السن من 18 إلى 35 سنة'], jobs: [{ title: 'عامل إنتاج', note: '', count: 150 }, { title: 'فني كهرباء', note: 'خبرة سنة', count: 5 }] }]);

  // Read in full or not at all: a number with no job, a page of another issue, letters that do not match their places.
  assert.deepEqual(readBulletin([company([line('20', 830, 700, 74)])], 99).skipped, [{ page: 1, why: 'unreadable' }]);
  assert.deepEqual(readBulletin([company()], 98).skipped, [{ page: 1, why: 'unreadable' }]);
  assert.deepEqual(readBulletin([{ ...company(), words: null }], 99).skipped, [{ page: 1, why: 'unreadable' }]);
  // Interviews on named days are over by the time anyone reads of them.
  assert.deepEqual(readBulletin([company([line('• مواعيد المقابلات يوم 5 ديسمبر', 840, 880)])], 99).skipped, [{ page: 1, why: 'interviews_dated' }]);
  // Numbers printed on the wrong side of their mark.
  assert.equal(readBulletin([company([line('• مواقع العمل 6 : أكتوبر', 840, 880)])], 99).pages[0].conditions[2], 'مواقع العمل: 6 أكتوبر');

  const [worker, electrician] = bulletinPostings(pages[0], ISSUE, NOW, 'https://pictures.example.org/2.jpg').map(normalizePosting);
  assert.deepEqual([worker.roleId, worker.place.governorate, worker.employerName, worker.applyUrl, worker.sourceJobId], ['trd_production', 'assiut', 'مصنع التجربة', 'https://pictures.example.org/2.jpg', '99-2-1']);
  assert.deepEqual([electrician.roleId, electrician.seniority], ['trd_electrician', 'junior_1_3'], 'a year of experience, whatever the age line says');
  assert.ok(worker.description.includes('العدد المطلوب: 150') && worker.description.includes('للتقديم: 01000000000 - 01100000000'));
  // Printed 24 days ago and open until the 31st: shown, and not as new.
  const judged = judgePosting(worker, { nowMs: NOW });
  assert.deepEqual([judged.check.disposition, judged.freshness.fresh], ['kit', false]);
  // A subscriber gets the ad itself, with the number to call.
  assert.ok(kitPostText({ source: 'bulletin', description: worker.description })!.includes('01000000000'));
}

// Where the work is beats where the office is: the job's own line, then the conditions, then the end of the address.
{
  const place = (address: string, note = '', conditions: string[] = []) => {
    const [raw] = bulletinPostings({ page: 1, employer: 'شركة', jobs: [{ title: 'فرد أمن', note, count: 1 }], conditions, address, contacts: ['01000000000'] }, ISSUE, NOW, 'https://x.example.org/1.jpg');
    const p = normalizePosting(raw).place;
    return p.governorates ?? p.governorate;
  };
  assert.equal(place('ش شيراتون القديم – البحر الأحمر'), 'red_sea');
  assert.equal(place('الزمالك – القاهرة', '', ['موقع العمل: فندق بمرسى مطروح']), 'matrouh');
  assert.equal(place('القاهرة', 'العمل بمحافظة دمياط'), 'damietta');
  assert.deepEqual(place('المنطقة الصناعية الأولى – العبور', '', ['أماكن العمل: القاهرة – الجيزة – العاشر من رمضان']), ['cairo', 'giza', 'sharqia']);
  assert.equal(place('25 عمارات العبور – صلاح سالم'), 'cairo');
}
for (const note of ['ذوي إعاقة', '5%']) assert.ok(forDisabled({ title: 'عامل', note, count: 1 }), note);
assert.ok(!forDisabled({ title: 'فني', note: 'خبرة 5 سنوات', count: 5 }));

async function main() {
  const memory = new SupplyMemory(), deps = { db: memory.db, nowMs: NOW, deadlineMs: Date.now() + 60_000, holidays: new Set<string>(), issue: ISSUE };
  const answer = (body: BodyInit, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch;
  assert.deepEqual(await collectBulletin({ ...deps, fetchImpl: answer('', 503) }), { error: 'http_503' });
  assert.deepEqual(await collectBulletin({ ...deps, fetchImpl: answer('<html>moved</html>') }), { error: 'not_a_pdf' });
  assert.deepEqual(await collectBulletin({ ...deps, nowMs: ISSUE.validThroughMs, fetchImpl: () => { throw new Error('not asked'); } }), { error: 'issue_closed' });
  assert.equal(memory.docs.size, 0);
  console.log('✓ the labour ministry\'s bulletin: whole pages only, the place of the work, open until its last day');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
