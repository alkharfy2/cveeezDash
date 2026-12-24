import './sanad-test-guard';
import assert from 'node:assert/strict';
import { egyworkToPosting, EGYWORK_URL, fetchEgywork } from '../sanad/sources/egywork';
import { judgePosting, normalizePosting } from '../sanad/jobs/normalize';

const NOW = Date.parse('2026-12-24T18:00:00Z');
const JOB = { id: '11111111-2222-4333-8444-555555555555', titleAr: 'عامل إنتاج', descriptionAr: 'مطلوب عمال إنتاج لخطوط التجميع', requirementsAr: 'مطلوب عمال إنتاج لخطوط التجميع',
  isAbroad: false, salaryMin: 10000, salaryMax: 12000, vacancies: 500, applicationDeadline: '2027-02-12T00:00:00', createdAt: '2026-12-24T23:08:48.78',
  establishmentName: 'مصنع التجربة للأجهزة', governorateNameAr: 'الشرقية', educationLevelNameAr: 'الإعدادي', workTypeNameAr: 'دوام كامل' };

async function main() {
  const raw = egyworkToPosting(JOB, NOW)!;
  assert.equal(raw.description, 'مطلوب عمال إنتاج لخطوط التجميع\nالمؤهل: الإعدادي\nالمرتب: من 10000 إلى 12000 جنيه\nالعدد المطلوب: 500\nنظام العمل: دوام كامل');
  assert.ok(raw.postedAtMs! <= NOW, 'an ad filed tonight is never dated tomorrow');
  const p = normalizePosting(raw);
  assert.equal(p.place.governorate, 'sharqia'); assert.equal(p.roleId, 'trd_production');
  assert.equal(p.employerName, 'مصنع التجربة للأجهزة'); assert.equal(p.employerDomain, null, 'the ministry is not the employer');
  const judged = judgePosting(p, { nowMs: NOW });
  assert.deepEqual([judged.check.disposition, judged.check.channel, judged.freshness.fresh], ['kit', 'site', true]);

  // Abroad, half-filled and odd rows are left out; an unknown date is no date.
  assert.equal(egyworkToPosting({ ...JOB, isAbroad: true }, NOW), null);
  assert.equal(egyworkToPosting({ ...JOB, id: '../x' }, NOW), null);
  assert.equal(egyworkToPosting({ ...JOB, titleAr: null }, NOW), null);
  const bare = egyworkToPosting({ id: JOB.id, titleAr: 'حارس أمن', isAbroad: false, createdAt: 'soon', salaryMin: 0, establishmentName: null }, NOW)!;
  assert.deepEqual([bare.postedAtMs, bare.validThroughMs, bare.locationText, bare.employerName, bare.description], [null, null, null, null, '']);

  // One request reads it all; a slow or broken answer gets one more try and then says so.
  const urls: string[] = [];
  const answer = (...bodies: (Response | Error)[]) => (async (url: string | URL | Request) => { urls.push(String(url)); const next = bodies.shift()!; if (next instanceof Error) throw next; return next; }) as typeof fetch;
  const list = () => Response.json({ success: true, data: { items: [JOB, null, { ...JOB, isAbroad: true }] } });
  const ok = await fetchEgywork({ nowMs: NOW, fetchImpl: answer(list()) });
  assert.ok(ok.ok && ok.postings.length === 1); assert.deepEqual(urls, [EGYWORK_URL]);
  assert.ok((await fetchEgywork({ nowMs: NOW, fetchImpl: answer(new Error('slow'), list()) })).ok);
  assert.deepEqual(await fetchEgywork({ nowMs: NOW, fetchImpl: answer(new Response('', { status: 503 }), Response.json({ data: {} })) }), { ok: false, error: 'shape' });
  console.log('✓ the labour ministry\'s list: worker ads with place, pay and deadline; nothing abroad');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
