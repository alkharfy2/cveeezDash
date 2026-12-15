import './sanad-test-guard';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Firestore } from 'firebase-admin/firestore';
import { mintStatusToken, verifyStatusToken, STATUS_LINK_TTL_SECONDS } from '../sanad/daily/status-link';
import { mintFileToken, verifyFileToken } from '../sanad/storage/links';
import { statusLinkRequest } from '../sanad/funnel/grammar';
import { DEFAULT_DAILY_CONFIG, parseDailyConfig } from '../sanad/daily/config';
import { allocationStatusLabel, loadStatusPage, statusPageItem, STATUS_LABELS } from '../sanad/daily/status-page';
import type { Allocation, ReleaseReason } from '../sanad/alloc/types';

const key = Buffer.alloc(32, 61), linkId = Buffer.alloc(32, 9).toString('base64url');
const env = { SANAD_FILE_LINK_KEY: key.toString('base64'), SANAD_FILE_LINK_KEY_ID: 'current' };
const nowMs = Date.parse('2026-11-24T08:00:00.500Z');
const token = mintStatusToken(linkId, {}, env, nowMs);
assert.deepEqual(verifyStatusToken(token, env, nowMs), { linkId });
assert.deepEqual(JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')),
  { l: linkId, exp: Math.floor(nowMs / 1000) + STATUS_LINK_TTL_SECONDS });
assert(verifyStatusToken(token, env, nowMs + STATUS_LINK_TTL_SECONDS * 1000 - 501));
assert.equal(verifyStatusToken(token, env, nowMs + STATUS_LINK_TTL_SECONDS * 1000 - 500), null);
assert.equal(verifyStatusToken(token, env, nowMs - 1000), null, 'future expiry exceeds the seven-day maximum');
const sign = (payload: unknown, domain = 'sanad-status-v1|', kid = 'current') => {
  const signed = `${kid}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
  return `${signed}.${createHmac('sha256', key).update(domain + signed).digest('base64url')}`;
};
for (const ttlSeconds of [STATUS_LINK_TTL_SECONDS + 1, Infinity, NaN, 0, -1, 1.5]) {
  assert.throws(() => mintStatusToken(linkId, { ttlSeconds }, env, nowMs));
}
assert.throws(() => mintStatusToken('not-32-random-bytes', {}, env, nowMs));
assert.equal(verifyStatusToken(token, env, NaN), null);
const exp = Math.floor(nowMs / 1000) + 300;
for (const payload of [null, [], { l: linkId, exp: exp + STATUS_LINK_TTL_SECONDS }, { l: linkId, exp: exp + 0.5 },
  { l: linkId, exp: String(exp) }, { l: '../private', exp }, { l: linkId, exp, convId: 'forbidden' },
  { l: linkId, exp, phone: 'forbidden' }, { l: linkId }, { l: linkId + '=', exp }, { l: linkId.slice(1), exp }]) {
  assert.equal(verifyStatusToken(sign(payload), env, nowMs), null, 'strict authenticated payload');
}
const [kid, payload, sig] = token.split('.');
const changed = (s: string) => (s[0] === 'A' ? 'B' : 'A') + s.slice(1);
for (const bad of ['', `${kid}.${changed(payload)}.${sig}`, `${kid}.${payload}.${changed(sig)}`, `unknown.${payload}.${sig}`,
  `../${kid}.${payload}.${sig}`, `${kid}.${payload}.${sig}=`, `${kid}.${payload}=.${sig}`, token + '.extra', 'x'.repeat(2049)]) {
  assert.equal(verifyStatusToken(bad, env, nowMs), null);
}
const previous = { SANAD_FILE_LINK_KEY: Buffer.alloc(32, 62).toString('base64'), SANAD_FILE_LINK_KEY_ID: 'next',
  SANAD_FILE_LINK_KEY_PREV: env.SANAD_FILE_LINK_KEY, SANAD_FILE_LINK_KEY_PREV_ID: 'current' };
assert.deepEqual(verifyStatusToken(token, previous, nowMs), { linkId });
assert.equal(verifyStatusToken(token, { ...previous, SANAD_FILE_LINK_KEY_PREV_ID: 'other' }, nowMs), null);
assert.equal(verifyStatusToken(token, { ...previous, SANAD_FILE_LINK_KEY_PREV: 'broken' }, nowMs), null);
for (const broken of [{}, { ...env, SANAD_FILE_LINK_KEY: 'broken' }, { ...env, SANAD_FILE_LINK_KEY_ID: 'bad.id' }]) {
  assert.throws(() => mintStatusToken(linkId, {}, broken, nowMs));
  assert.equal(verifyStatusToken(token, broken, nowMs), null);
}
const fileToken = mintFileToken(linkId, { audience: 'customer' }, env, nowMs);
assert.equal(verifyStatusToken(fileToken, env, nowMs), null);
assert.equal(verifyFileToken(token, env, nowMs), null);
// Valid shapes signed under the other domain must fail too; payload shape alone is not separation.
assert.equal(verifyStatusToken(sign({ l: linkId, exp }, ''), env, nowMs), null);
assert.equal(verifyFileToken(sign({ f: linkId, exp, a: 'customer' }), env, nowMs), null);
assert(verifyFileToken(sign({ f: linkId, exp, a: 'customer' }, ''), env, nowMs));

assert.equal(DEFAULT_DAILY_CONFIG.statusPageEnabled, false);
assert.equal(parseDailyConfig({ statusPageEnabled: 'true' }).ok, false);
for (const text of ['حالتي', 'الحالة', 'رابط الحالة', 'رابط المتابعة', 'ابعتلي الرابط', 'رابط جديد',
  ' حَالـتي ', 'رابط الحاله', 'رَابِط   المُتَابَعة', '\u200fحالتي\u200f']) assert(statusLinkRequest(text));
for (const text of ['', 'حالتي وحشة', 'الحالة ايه في الشركة', 'عايز حالتي', 'رابط جديد للشركة', 'مش حالتي', 'حالتي1']) {
  assert.equal(statusLinkRequest(text), false);
}

const a = { state: 'reserved', channel: 'email', ackDeadlineMs: nowMs + 10000, approvalDeadlineMs: nowMs + 20000,
  deliverDeadlineMs: null, digestDeliveredAtMs: null, approvedAtMs: null, needsReview: false, applyInbox: 'private@example.test' } as Allocation;
const label = (change: Partial<Allocation> = {}, opts = {}) => allocationStatusLabel({ ...a, ...change }, { nowMs, auto: false, ...opts });
assert.equal(label(), STATUS_LABELS.waiting);
assert.equal(label({}, { auto: true }), STATUS_LABELS.auto);
assert.equal(label({ approvedAtMs: nowMs }), STATUS_LABELS.queued);
assert.equal(label({ state: 'authorised' }), STATUS_LABELS.queued);
assert.equal(label({ state: 'consumed', needsReview: true }), STATUS_LABELS.sent);
assert.equal(label({ state: 'delivered', channel: 'kit' }), STATUS_LABELS.kit);
assert.equal(label({ needsReview: true }), STATUS_LABELS.review);
assert.equal(label({}, { needsReview: true }), STATUS_LABELS.review);
assert.equal(label({ ackDeadlineMs: nowMs }), STATUS_LABELS.expired);
assert.equal(label({ digestDeliveredAtMs: nowMs, approvalDeadlineMs: nowMs }), STATUS_LABELS.expired);
assert.equal(label({ channel: 'kit', digestDeliveredAtMs: nowMs, approvedAtMs: nowMs, deliverDeadlineMs: nowMs }), STATUS_LABELS.expired);
for (const reason of ['ack_timeout', 'unapproved', 'kit_undelivered', 'declined', 'subscription_inactive', 'vacancy_changed',
  'send_failed', 'merged_over_cap', 'over_cap', 'admin'] as ReleaseReason[]) {
  // Review round 2, S3#16: a failed send is its own outcome, never «اتلغت».
  assert.equal(label({ state: 'released', releaseReason: reason }), reason === 'send_failed' ? STATUS_LABELS.failed
    : ['ack_timeout', 'unapproved', 'kit_undelivered'].includes(reason) ? STATUS_LABELS.expired : STATUS_LABELS.cancelled);
}
const privatePost = { title: 'مهندس hr@example.test 01012345678 https://example.test/cv',
  employerName: 'اسم خاص 01234567890 bad@address', applyInbox: 'hidden@example.test', phone: '01012345678', name: 'اسم عميل', cv: 'private CV' };
const item = statusPageItem(a, privatePost, false, { nowMs, auto: false });
assert.deepEqual(Object.keys(item).sort(), ['employerLabel', 'statusLabel', 'title']);
assert.equal(statusPageItem(a, privatePost, true, { nowMs, auto: false }).employerLabel, 'جهة سرية');
assert.equal(statusPageItem(a, { ...privatePost, confidential: true }, false, { nowMs, auto: false }).employerLabel, 'جهة سرية');
const json = JSON.stringify(item);
// The display helper's own redaction placeholders ([phone], [email], …) are the expected output, not a leak.
assert.doesNotMatch(json.replace(/\[(?:email|phone|رابط|بريد)\]/g, ''), /@|applyInbox|phone|name|cv|\d{8,}|https?:/i);
assert(!json.includes('اسم عميل') && !json.includes('private CV'));
// Arabic-Indic and Persian digit runs are scrubbed like ASCII ones.
assert.equal(statusPageItem(a, { ...privatePost, title: 'مهندس ٠١٠١٢٣٤٥٦٧٨', employerName: 'جهة ۰۱۲۳۴۵۶۷۸۹' }, false, { nowMs, auto: false }).title.includes('٠١٠١'), false);

// Guard the server page's privacy headers and the independent service-worker caching path.
const nextConfig = readFileSync('next.config.ts', 'utf8');
assert.match(nextConfig, /source: '\/s\/:path\*'/);
assert.match(nextConfig, /private, no-store/);
assert.match(nextConfig, /X-Robots-Tag/);
assert.match(nextConfig, /cacheOnFrontEndNav: false/);
assert.match(nextConfig, /url\.pathname\.startsWith\('\/s\/'\),\s*handler: 'NetworkOnly'/);
async function main() {
  const noDb = new Proxy({}, { get() { throw new Error('disabled page must not read Firestore'); } }) as Firestore;
  assert.equal(await loadStatusPage(noDb, token, { env: {}, nowMs }), null);
  assert.equal(await loadStatusPage(noDb, token, { env: { ...env, SANAD_ENABLED: 'true', SANAD_KILL: 'true' }, nowMs }), null);
  console.log('✓ status token limits, rotation, strict decoding, domain separation, grammar, labels and private display');
}
main().catch(() => { console.error('Status unit suite failed'); process.exitCode = 1; });
