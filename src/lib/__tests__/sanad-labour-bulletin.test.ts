import './sanad-test-guard';
import assert from 'node:assert/strict';
import { BULLETIN_LIST_URL, bulletinPostings, forDisabled, listedIssues, printedNumber, readBulletin, titleDeadline, type BulletinIssue, type BulletinSheet, type BulletinWord } from '../sanad/sources/labour-bulletin';
import { judgePosting, normalizePosting } from '../sanad/jobs/normalize';
import { BULLETIN_STATE, collectBulletin } from '../sanad/jobs/collect-free';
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
  const { pages, skipped } = readBulletin([page(line('النشرة القومية للتشغيل', 700, 300, 60)), company()]);
  assert.deepEqual(skipped, [{ page: 1, why: 'not_a_company' }]);
  assert.deepEqual(pages, [{ page: 2, employer: 'مصنع التجربة', address: 'المنطقة الصناعية – أسيوط', contacts: ['01000000000', '01100000000'],
    conditions: ['مؤهل متوسط', 'السن من 18 إلى 35 سنة'], jobs: [{ title: 'عامل إنتاج', note: '', count: 150 }, { title: 'فني كهرباء', note: 'خبرة سنة', count: 5 }] }]);

  // Read in full or not at all: a number with no job, a page without the issue's foot, letters that do not match their places.
  assert.deepEqual(readBulletin([company([line('20', 830, 700, 74)])]).skipped, [{ page: 1, why: 'unreadable' }]);
  assert.deepEqual(readBulletin([{ ...company(), words: company().words!.filter(word => word.text !== '99') }]).skipped, [{ page: 1, why: 'unreadable' }]);
  assert.deepEqual(readBulletin([{ ...company(), words: null }]).skipped, [{ page: 1, why: 'unreadable' }]);
  // Interviews on named days are over by the time anyone reads of them.
  assert.deepEqual(readBulletin([company([line('• مواعيد المقابلات يوم 5 ديسمبر', 840, 880)])]).skipped, [{ page: 1, why: 'interviews_dated' }]);
  // Numbers printed on the wrong side of their mark.
  assert.equal(readBulletin([company([line('• مواقع العمل 6 : أكتوبر', 840, 880)])]).pages[0].conditions[2], 'مواقع العمل: 6 أكتوبر');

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

// The ministry's page: seven tabs of publications, and only the files under the bulletin's own.
const listPage = (files: [string, string][], tabs = ['مجلة العمل', 'النشرة القومية للتشغيل', 'نشرة سوق العمل']) => `<ul class="tabs navbar">${tabs.map((tab, i) => `<li id="70${i}" class="">${tab}</li>`).join('')}</ul>`
  + tabs.map(tab => `<div class="law-pane">${(tab === 'النشرة القومية للتشغيل' ? files : [['العدد 90 شهر ديسمبر 2026', '/media/x/العدد-90.pdf']]).map(([title, href]) =>
    `<p title="${title}">${title} <a class="mr-auto" rel="noopener" href="${href}" target="_blank" title="${title}"><span></span></a></p>`).join('')}</div>`).join('');
const FILES: [string, string][] = [['فرص عمل أكتوبر ونوفمبر', '/media/a/523-1.pdf'], ['العدد الخامس عشر شهر يونيه 2026', '/media/b/العدد-الخامس-عشر-يونيو-2026.pdf'],
  ['اصدار نوفمبر 2026 العدد37', '/media/c/العدد-37.pdf'], ['العدد 38 تقديم شهر ديسمبر', '/media/d/العدد-38-1.pdf']];
const urlOf = (path: string) => new URL(path, BULLETIN_LIST_URL).href;
{
  assert.deepEqual(listedIssues(listPage(FILES))!.map(issue => [issue.number, issue.url]), [[null, urlOf('/media/a/523-1.pdf')], [null, urlOf(FILES[1][1])], [37, urlOf(FILES[2][1])], [38, urlOf(FILES[3][1])]]);
  assert.equal(listedIssues(listPage([['نشرة يناير &#x628;', '/media/e/العدد-39.pdf']]))![0].number, 39, 'the file name knows it');
  assert.equal(listedIssues(listPage(FILES, ['مجلة العمل'])), null); assert.equal(listedIssues('<html></html>'), null);
  const day = (title: string, around = NOW) => { const ms = titleDeadline(title, around); return ms && new Date(ms).toISOString().slice(0, 10); };
  for (const [title, last] of [['العدد 38 تقديم شهر ديسمبر', '2026-12-31'], ['فرص عمل أكتوبر ونوفمبر', '2026-11-30'], ['فرص عمل سبتمبر واكتوبر 2025', '2025-10-31'], ['العدد الخامس عشر شهر يونيه 2026', '2026-06-30'],
    ['العدد 39 شهر يناير', '2027-01-31'], ['العدد 39 ديسمبر ويناير', '2027-01-31'], ['العدد 41 فبراير ٢٠٢٨', '2028-02-29'], ['العدد 39', null], ['فرص لمن يمارس المهنة', null]] as const) assert.equal(day(title), last, title);
  assert.equal(printedNumber([company(), company(), page()]), 99); assert.equal(printedNumber([{ width: 1, height: 1, words: null }]), null);
}

const DAY = 86_400_000;
async function main() {
  const memory = new SupplyMemory(), alerts: string[] = [], asked: string[] = [];
  let files = FILES, status: Record<string, number> = {}, sheets: BulletinSheet[] = [company()], body = '%PDF-1.7';
  const fetchImpl = (async (url: string) => {
    asked.push(url);
    if (status[url]) return new Response('', { status: status[url] });
    return url === BULLETIN_LIST_URL ? new Response(listPage(files)) : new Response(body, { headers: { 'last-modified': new Date(NOW - 20 * DAY).toUTCString() } });
  }) as unknown as typeof fetch;
  const told = () => alerts.length;
  const run = (nowMs = NOW) => { asked.length = 0; return collectBulletin({ db: memory.db, nowMs, deadlineMs: Date.now() + 60_000, holidays: new Set<string>(), fetchImpl,
    sheets: async () => sheets, render: async () => new Map([[1, new Uint8Array([0xff, 0xd8])]]), publish: async name => `https://pictures.example.org/${name}`,
    alertDeps: { adminIds: async () => ['admin'], bell: async () => {}, push: async () => {}, alertOwner: (async (text: string) => { alerts.push(text); return { ok: true }; }) as never } }); };
  const state = () => memory.docs.get(BULLETIN_STATE) as { seen: string[]; open: { number: number; readAtMs: number; validThroughMs: number }[]; last: number; failures: number; tries: number };
  const issues = () => [...memory.docs].filter(([path]) => path.startsWith('sanad_postings/')).map(([, data]) => String(data.sourceJobId)).sort();

  // The site is down on the first day: nothing is known yet, and nothing is said.
  status = { [BULLETIN_LIST_URL]: 503 };
  assert.deepEqual(await run(), { error: 'http_503' });
  // The first look: only the issue still open is read. Old ones are not opened and raise no alert.
  status = {};
  const first = await run();
  assert.ok('issue' in first && 'companies' in first && first.issue === 38 && first.companies === 1 && first.images === 1, JSON.stringify(first));
  assert.deepEqual(asked, [BULLETIN_LIST_URL, urlOf(FILES[3][1])]); assert.deepEqual(issues(), ['38-1-1', '38-1-2']);
  assert.deepEqual([state().seen.length, state().last, state().failures, state().open.map(one => one.number)], [4, 38, 0, [38]]);
  assert.equal(new Date(state().open[0].validThroughMs).toISOString().slice(0, 10), '2026-12-31');
  // The next day: one light request. (Its weekly reading falls before its last day only when there is time for one.)
  assert.deepEqual(await run(NOW + DAY), { nothingNew: true, open: [38] }); assert.deepEqual(asked, [BULLETIN_LIST_URL]);

  // A new issue is read the day it appears; the older one leaves when its last day has passed.
  files = [...files, ['العدد 39 شهر يناير 2027', '/media/e/العدد-39.pdf']];
  const second = await run(NOW + 5 * DAY);
  assert.ok('issue' in second && second.issue === 39); assert.deepEqual(state().open.map(one => one.number), [38, 39]);
  assert.deepEqual(await run(NOW + 7 * DAY), { nothingNew: true, open: [39] });
  // Read again after a week, so that its jobs stay in the lists.
  const again = await run(NOW + 12 * DAY);
  assert.ok('issue' in again && again.issue === 39 && state().open[0].readAtMs === NOW + 12 * DAY);
  assert.equal(told(), 0);

  // Pictures without text: the owner is told once, and it is not tried every day.
  files = [...files, ['العدد 40 شهر يناير 2027', '/media/f/العدد-40.pdf']]; sheets = [{ width: 960, height: 1200, words: [] }];
  assert.deepEqual(await run(NOW + 13 * DAY), { error: 'unreadable', issue: 40 });
  assert.ok(told() === 1 && alerts[0].includes('العدد 40') && alerts[0].includes('صور من غير كلام'), alerts[0]);
  assert.deepEqual(await run(NOW + 14 * DAY), { nothingNew: true, open: [39] }); assert.equal(told(), 1);
  // Not a PDF at all, and a number above the last one whose month is over.
  files = [...files, ['العدد 41 شهر يناير 2027', '/media/g/العدد-41.zip']]; body = 'PK'; sheets = [company()];
  assert.deepEqual(await run(NOW + 15 * DAY), { error: 'not_a_pdf', issue: 41 }); assert.ok(alerts[1].includes('مش PDF'));
  files = [...files, ['العدد 42 شهر يناير 2026', '/media/h/العدد-42.pdf'], ['العدد 12 شهر مارس 2026', '/media/i/العدد-12.pdf']]; body = '%PDF-1.7';
  await run(NOW + 16 * DAY); assert.ok(told() === 3 && alerts[2].includes('العدد 42') && alerts[2].includes('خلص'), 'an old issue put up again is no news');
  // Half of it read: stored, and the owner is told how much is missing.
  files = [...files, ['العدد 43 شهر يناير 2027', '/media/j/العدد-43.pdf']]; sheets = [company(), { ...company(), words: null }];
  const half = await run(NOW + 17 * DAY);
  assert.ok('companies' in half && half.companies === 1 && told() === 4 && alerts[3].includes('ناقص'));

  // A file that does not open is tried on three days, then left, so that the next issue is not kept waiting.
  files = [...files, ['العدد 44 شهر يناير 2027', '/media/k/العدد-44.pdf']]; status = { [urlOf('/media/k/العدد-44.pdf')]: 404 };
  await run(NOW + 18 * DAY); status[BULLETIN_LIST_URL] = 503; await run(NOW + 18 * DAY); await run(NOW + 18 * DAY); delete status[BULLETIN_LIST_URL]; // a bad day of the site is not a try of the file
  for (const [day, count] of [[19, 4], [20, 5]]) { assert.deepEqual(await run(NOW + day * DAY), { error: 'http_404', issue: 44 }); assert.equal(told(), count, `day ${day}`); }
  assert.ok(alerts[4].includes('مش بيفتح')); assert.deepEqual([state().failures, state().tries, state().seen.length], [0, 0, 11]);
  // The page itself: one alert on the third day, none after it, and the count starts over when it opens.
  status = { [BULLETIN_LIST_URL]: 500 };
  for (const [day, count] of [[21, 5], [22, 5], [23, 6], [24, 6]]) { assert.deepEqual(await run(NOW + day * DAY), { error: 'http_500' }); assert.equal(told(), count, `day ${day}`); }
  status = {}; await run(NOW + 25 * DAY); assert.equal(state().failures, 0);
  // The tabs moved: another publication is never read as the bulletin.
  files = [['العدد 91 شهر يناير 2027', '/media/x/العدد-91.pdf']];
  assert.deepEqual(await run(NOW + 26 * DAY), { error: 'list_changed' }); assert.deepEqual(asked, [BULLETIN_LIST_URL]);
  console.log('✓ the labour ministry\'s bulletin: whole pages only, the place of the work, every new issue by itself, an alert for one that cannot be read');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
