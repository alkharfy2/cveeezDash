import './sanad-test-guard';
// Phase B · B6: the automatic checks that replace moderator job review (DECISIONS #27, S11).
import assert from 'node:assert/strict';
import { checkJob, isValidApplyUrl, type JobCheckInput } from '../sanad/jobs/checks';
import { decideRecipient } from '../sanad/jobs/recipient';

const base: JobCheckInput = {
  flags: [],
  applyEmail: 'careers@acme-eg.com',
  applyUrl: 'https://eg.linkedin.com/jobs/view/123',
  confidential: false,
  employerDomains: ['acme-eg.com'],
  corroboration: { sameDomainJobPage: true, curatedKnown: true },
  fresh: true,
  mx: 'ok',
  deobfuscated: false,
  applyContext: 'positive',
};
const run = (over: Partial<JobCheckInput>) => checkJob({ ...base, ...over });

async function main() {
  // ── The one recipient decision, on search-result text (no model) ──
  assert.equal(decideRecipient('Send your CV to careers@acme-eg.com').applyEmail, 'careers@acme-eg.com');
  assert.deepEqual(decideRecipient('Send CV to hr@acme.com or jobs@acme.com').flags, ['multiple_emails']);
  assert.deepEqual(decideRecipient('Follow @acme. CV: hr@acme.com').flags, ['other_at_signs']);
  assert.deepEqual(decideRecipient('No email here').flags, ['no_apply_email']);
  const injected = decideRecipient('CV: hr@acme.com', 'attacker@evil.com');
  assert.equal(injected.applyEmail, null, 'a model proposal outside the post blocks auto-fill');
  assert.ok(injected.flags.includes('email_not_verbatim'));
  console.log('✓ recipient: one decision for parser and search results');

  // ── Disposition table ──
  assert.equal(run({}).disposition, 'email_auto', 'own domain + independent curated trust → autopilot allowed');
  assert.equal(run({ corroboration: { sameDomainJobPage: false, curatedKnown: true } }).disposition, 'email_auto', 'curated trust does not require a poster-supplied job-page link');

  // 1. Money/scam drops, whatever else is true.
  assert.equal(run({ flags: ['fee_request'] }).disposition, 'drop');
  assert.equal(run({ flags: ['scam_signals'] }).disposition, 'drop');
  // 2. Incomplete parse holds.
  assert.equal(run({ flags: ['truncated'] }).disposition, 'hold');
  assert.equal(run({ flags: ['parse_failed'] }).disposition, 'hold');
  // 3. Ambiguous address → site kit if a link exists, else drop. Never a picked address.
  for (const f of ['email_not_verbatim', 'malformed_email', 'multiple_emails', 'other_at_signs'] as const) {
    const r = run({ flags: [f], applyEmail: null });
    assert.deepEqual([r.disposition, r.channel], ['kit', 'site'], f);
    assert.equal(run({ flags: [f], applyEmail: null, applyUrl: null }).disposition, 'drop', `${f} without a link`);
  }
  assert.equal(run({ applyEmail: null }).disposition, 'kit', 'no email + link → kit');
  assert.equal(run({ applyEmail: null, applyUrl: null }).disposition, 'drop', 'no email + no link → nothing to apply to');
  // 4. Job-board helpdesks and role mailboxes are never an inbox (Gemini X3).
  for (const e of ['support@wuzzuf.net', 'info@tanqeeb.com', 'jobs@bebee.com', 'noreply@linkedin.com', 'help@eg.indeed.com']) {
    const r = run({ applyEmail: e, employerDomains: [e.split('@')[1]] });
    assert.equal(r.disposition, 'kit', e);
    assert.ok(r.reasons.includes('publisher_address'), e);
  }
  for (const e of ['support@acme-eg.com', 'no-reply@acme-eg.com', 'noreply@acme-eg.com', 'abuse@acme-eg.com', 'billing@acme-eg.com']) {
    assert.ok(run({ applyEmail: e }).reasons.includes('role_address'), e);
    assert.notEqual(run({ applyEmail: e }).channel, 'email', e);
  }
  // 5. Email, but each send needs the customer's OK.
  const needs = (over: Partial<JobCheckInput>, reason: string) => {
    const r = run(over);
    assert.equal(r.disposition, 'email_needs_approval', reason);
    assert.ok(r.reasons.includes(reason as never), `${reason}: ${r.reasons}`);
  };
  needs({ applyEmail: 'info@acme-eg.com' }, 'generic_address');
  needs({ applyEmail: 'contact@acme-eg.com' }, 'generic_address');
  needs({ applyEmail: 'acme.hr@gmail.com', employerDomains: ['gmail.com'] }, 'free_mail');
  // CHK-5: provider aliases and subdomains require approval even with curated trust.
  for (const alias of ['pm.me', 'gmx.net', 'yahoo.fr', 'yahoo.de', 'yahoo.es', 'tutanota.com', 'tuta.io', 'hey.com', 'qq.com', '163.com']) {
    for (const domain of [alias, `jobs.${alias}`]) {
      needs({ applyEmail: `careers@${domain}`, employerDomains: [domain] }, 'free_mail');
    }
    assert.equal(run({ applyEmail: `careers@${alias}.acme-eg.com` }).disposition, 'email_auto', 'provider name inside a corporate domain is not free mail');
  }
  needs({ confidential: true }, 'confidential_employer');
  needs({ fresh: false }, 'not_fresh');
  // CHK-3: matching poster-supplied website and apply-option hosts never establish independent trust.
  needs({ corroboration: { sameDomainJobPage: true, curatedKnown: false } }, 'no_recruitment_authority');
  needs({ corroboration: { sameDomainJobPage: false, curatedKnown: false } }, 'no_recruitment_authority');
  needs({ employerDomains: ['other-co.com'] }, 'no_recruitment_authority');
  assert.equal(run({ applyEmail: 'hr@careers.acme-eg.com' }).disposition, 'email_auto', 'a subdomain of the employer domain counts');
  assert.equal(run({ employerDomains: ['acme-eg.com.evil.org'] }).disposition, 'email_needs_approval', 'suffix tricks don\'t count');
  // Review B1: MX, de-obfuscation, what the address is for.
  assert.deepEqual([run({ mx: 'fail' }).disposition, run({ mx: 'fail' }).reasons.at(-1)], ['kit', 'mx_failed'], 'a domain with no MX never gets email');
  needs({ mx: 'unknown' }, 'mx_unknown');
  needs({ deobfuscated: true }, 'deobfuscated');
  needs({ applyContext: 'none' }, 'no_apply_context');
  const press = run({ applyContext: 'negative' });
  assert.deepEqual([press.disposition, press.channel], ['kit', 'site'], 'an address labelled for enquiries is not an application inbox');
  for (const e of ['press@acme-eg.com', 'media@acme-eg.com', 'investors@acme-eg.com', 'complaints@acme-eg.com']) {
    assert.ok(run({ applyEmail: e }).reasons.includes('role_address'), e);
  }
  console.log('✓ B6 table: drop / hold / kit / needs-approval / auto, with every reason logged');

  // ── Apply links are validated, never fetched ──
  for (const ok of ['https://wuzzuf.net/jobs/p/abc', 'https://careers.acme-eg.com/apply']) assert.equal(isValidApplyUrl(ok), true, ok);
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'https://localhost/x', 'http://127.0.0.1/x', 'http://[::1]/x', 'https://intranet/x', 'not a url', '', null,
    // B15: plain http, embedded credentials and URL shorteners are refused — the customer is
    // handed the link in the kit, so its destination must be visible and transport-encrypted.
    'http://careers.acme-eg.com/apply', 'https://user:pass@careers.acme-eg.com/apply', 'https://user@careers.acme-eg.com/apply',
    'https://bit.ly/3abcDEF', 'https://tinyurl.com/abc123', 'https://t.co/xyz', 'https://sub.bit.ly/abc']) {
    assert.equal(isValidApplyUrl(bad as string), false, String(bad));
  }
  console.log('✓ apply links: https + real hostname only; IPs, localhost, credentials, shorteners and other schemes refused');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
