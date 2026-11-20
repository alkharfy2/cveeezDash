import assert from 'node:assert/strict';
import { checkMx, detectMoneyRequest, findEmailsInText, isEmailVerbatim, normalizeEmail } from '../sanad/jobs/verify';
import { jobFingerprint, normalizeCompany } from '../sanad/jobs/fingerprint';

async function main() {
  // ── Verbatim email (G2) ──
  const post = 'مطلوب محاسب بخبرة 3 سنوات. ابعت الـ CV على:‏ HR.Jobs@Acme-Eg.com‏ مع كتابة الراتب المتوقع.';
  assert.deepEqual(findEmailsInText(post), ['hr.jobs@acme-eg.com']);
  assert.equal(isEmailVerbatim('hr.jobs@acme-eg.com', post), true, 'case-insensitive + bidi marks');
  assert.equal(isEmailVerbatim(' <HR.JOBS@ACME-EG.COM> ', post), true, 'wrapping brackets stripped');
  assert.equal(isEmailVerbatim('hr@acme-eg.com', post), false, 'a guessed address is refused');
  assert.equal(isEmailVerbatim('hr.jobs@acme-eg.co', post), false, 'a prefix of the domain is refused');
  assert.equal(isEmailVerbatim(null, post), false);
  assert.equal(isEmailVerbatim('careers@acme.com', 'no email in this post'), false);
  assert.deepEqual(findEmailsInText('send to a@b.com. or c@d.org, thanks'), ['a@b.com', 'c@d.org'], 'trailing dot dropped');
  assert.deepEqual(findEmailsInText('a..b@x.com'), [], 'double dot is not an address');
  assert.equal(normalizeEmail('  "Jobs@X.COM".'), 'jobs@x.com');
  // Whole-token only: never a shorter mailbox carved out of a longer one (review R1).
  assert.deepEqual(findEmailsInText('apply: jobs!hr@example.com'), [], 'suffix of a longer token is refused');
  assert.equal(isEmailVerbatim('hr@example.com', 'apply: jobs!hr@example.com'), false);
  assert.deepEqual(findEmailsInText('a@b.com@c.org'), [], 'address that continues with @ is refused');
  assert.deepEqual(findEmailsInText('hr@x.com.eg123'), [], 'domain that continues past the TLD is refused');
  assert.deepEqual(findEmailsInText('(hr@x.com) و careers-eg.jobs@sub.x.com.eg، الايميل:ops@y.org'), ['hr@x.com', 'careers-eg.jobs@sub.x.com.eg', 'ops@y.org']);
  assert.deepEqual(findEmailsInText('الإيميلhr@x.com'), ['hr@x.com'], 'Arabic letter before the address is a boundary');
  console.log('✓ apply email must be verbatim in the post, whole token only');

  // ── MX (never throws) ──
  const at = () => new Date('2026-11-20T08:00:00Z');
  assert.deepEqual(
    await checkMx('acme.com', { resolveMx: async () => [{ exchange: 'MX1.Acme.com.', priority: 10 }], now: at }),
    { ok: true, reason: 'ok', hosts: ['mx1.acme.com'], checkedAt: '2026-11-20T08:00:00.000Z' },
  );
  assert.equal((await checkMx('x.com', { resolveMx: async () => [], now: at })).reason, 'no_mx');
  assert.equal((await checkMx('x.com', { resolveMx: async () => [{ exchange: '', priority: 0 }] })).reason, 'null_mx');
  const nx = Object.assign(new Error('nx'), { code: 'ENOTFOUND' });
  assert.equal((await checkMx('nope.invalid', { resolveMx: async () => { throw nx; } })).reason, 'nxdomain');
  const nodata = Object.assign(new Error('nodata'), { code: 'ENODATA' });
  assert.equal((await checkMx('x.com', { resolveMx: async () => { throw nodata; } })).reason, 'no_mx');
  assert.equal((await checkMx('x.com', { resolveMx: async () => { throw new Error('boom'); } })).reason, 'error');
  const slow = await checkMx('slow.com', { resolveMx: () => new Promise(() => {}), timeoutMs: 30 });
  assert.equal(slow.ok, false);
  assert.equal(slow.reason, 'timeout');
  console.log('✓ MX: ok / no_mx / null_mx / nxdomain / timeout / error, never throws');

  // ── Money requests (G8) ──
  const yes = [
    'مطلوب مندوبين، رسوم التسجيل 500 جنيه تدفع عند المقابلة',
    'برجاء تحويل مبلغ التأمين على فودافون كاش قبل الانترفيو',
    'لازم تدفع مصاريف الملف 200ج',
    'Registration fee of 300 EGP is required before the interview.',
    'Candidates must pay a refundable deposit.',
    'ادفع الاشتراك عن طريق انستاباي',
  ];
  for (const t of yes) assert.equal(detectMoneyRequest(t).found, true, `should flag: ${t}`);
  const no = [
    'مطلوب محاسب، التقديم مجاني تمامًا ولا توجد أي رسوم تقديم',
    'متابعة الرسوم الجمركية وتسوية الحسابات البنكية',
    'Reconcile bank deposits and supplier payments.',
    'No application fees. Send your CV to hr@acme.com',
    'مهندس مدني، بدون رسوم تسجيل',
  ];
  for (const t of no) assert.equal(detectMoneyRequest(t).found, false, `should NOT flag: ${t}`);
  console.log('✓ money requests flagged; duties and "no fees" are not');

  // ── Fingerprint ──
  const base = { employer: 'شركة المراعي', confidential: false, role: 'محاسب عام', city: 'القاهرة', applyEmail: 'hr@almarai.com', rawText: 'x' };
  assert.equal(jobFingerprint(base), jobFingerprint({ ...base, employer: 'المراعي ش م م', applyEmail: 'other@x.com', rawText: 'y' }), 'employer noise + article ignored');
  assert.notEqual(jobFingerprint(base), jobFingerprint({ ...base, city: 'الجيزة' }), 'different city = different job');
  assert.notEqual(jobFingerprint(base), jobFingerprint({ ...base, role: 'محاسب تكاليف' }));
  // Audit fix: the same confidential post pasted twice must merge.
  const conf = { employer: null, confidential: true, role: 'Senior Accountant', city: 'Cairo', applyEmail: 'Jobs@Hidden.com', rawText: 'paste 1' };
  assert.equal(jobFingerprint(conf), jobFingerprint({ ...conf, applyEmail: 'jobs@hidden.com', rawText: 'paste 2 with typos' }), 'confidential re-paste merges');
  assert.notEqual(jobFingerprint(conf), jobFingerprint({ ...conf, applyEmail: 'jobs@other.com' }), 'different inbox = different job');
  assert.equal(jobFingerprint({ ...conf, employer: 'شركة كبرى', confidential: false }), jobFingerprint(conf), 'confidential-looking employer counts as confidential');
  const bare = { employer: null, confidential: true, role: 'x', city: null, applyEmail: null, rawText: 'نفس النص' };
  assert.equal(jobFingerprint(bare), jobFingerprint({ ...bare, rawText: '  نفس   النص ' }), 'exact re-paste merges even with no email');
  assert.deepEqual(normalizeCompany('Confidential'), { key: null, confidential: true });
  assert.deepEqual(normalizeCompany('Acme Group LLC'), { key: 'acme', confidential: false });
  console.log('✓ fingerprint merges re-pastes, incl. confidential ones (audit E8)');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
