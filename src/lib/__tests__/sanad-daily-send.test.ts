import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { decideReview } from '../sanad/review/decide';
import { dailyFixture } from './sanad-daily-fixtures';
import { DailyMemory } from './sanad-daily-memory';
import { DEFAULT_DAILY_CONFIG, parseDailyConfig } from '../sanad/daily/config';
import { buildMailMessage, sendGapMs } from '../sanad/daily/send';
import { dryMailSender, mailHash, selectMailSender, type SanadMailSender } from '../sanad/daily/sender';
import type { TailoredRecord } from '../sanad/cv/application';

async function main() {
  assert.equal(DEFAULT_DAILY_CONFIG.sendEnabled, false);
  assert.deepEqual([DEFAULT_DAILY_CONFIG.minGapMinutes, DEFAULT_DAILY_CONFIG.maxGapMinutes, DEFAULT_DAILY_CONFIG.maxPerRun], [8, 25, 20]);
  for (const invalid of [{ sendEnabled: 'true' }, { minGapMinutes: 7 }, { maxGapMinutes: 26 }, { minGapMinutes: 20, maxGapMinutes: 10 },
    { maxPerRun: 21 }, { maxPerRun: 0 }]) assert.equal(parseDailyConfig(invalid).ok, false);
  for (const change of ['subject', 'withdrawal', 'unchanged']) {
    const { db } = new DailyMemory(), f = await dailyFixture(db), x = await f.offer();
    let allowed: boolean | undefined;
    const sender: SanadMailSender = { kind: 'gmail', async send(convId, message, authorise) {
      if (change === 'subject') await db.doc('sanad_oauth_tokens/' + convId).update({ subjectId: 'previous' });
      if (change === 'withdrawal') await x.ref.update({ gmailDisconnectPending: true });
      allowed = await authorise();
      return allowed ? { result: 'sent', providerRef: message.applicationId } : { result: 'aborted', code: 'authorisation_refused' };
    } };
    const result = await f.run(f.start, { sender });
    assert.equal(allowed, change === 'unchanged', change);
    assert.equal(result.sent, change === 'unchanged' ? 1 : 0);
    assert.equal((await f.allocation(x.a.allocId)).state, change === 'unchanged' ? 'consumed' : 'reserved');
  }
  for (const missing of ['email', 'subject', 'body', 'recipient']) {
    const { db } = new DailyMemory(), f = await dailyFixture(db), x = await f.offer();
    const ref = db.doc('sanad_tailored/' + x.a.applicationId);
    if (missing === 'recipient') await db.doc('sanad_allocations/' + x.a.allocId).update({ applyInbox: null });
    else if (missing === 'email') x.record.email = null;
    else x.record.email![missing === 'subject' ? 'subject' : 'body'].text = '  ';
    await ref.update({ status: 'needs_review', email: x.record.email });
    assert.deepEqual(await decideReview(db, { applicationId: x.a.applicationId, contentHash: x.record.contentHash,
      verdict: 'approved', by: 'reviewer', nowMs: f.start }), { ok: false, error: 'not_reviewable' });
    await ref.update({ status: 'ready' });
    await f.run(f.start);
    assert.equal((await f.allocation(x.a.allocId)).releaseReason, 'incomplete_email', missing);
    assert.equal(f.sent.length, 0);
  }
  const values = new Set<number>();
  for (let attempts = 0; attempts < 1000; attempts++) {
    const gap = sendGapMs('synthetic-conversation', attempts, DEFAULT_DAILY_CONFIG);
    assert.equal(gap, sendGapMs('synthetic-conversation', attempts, { ...DEFAULT_DAILY_CONFIG }));
    assert(gap >= 8 * 60_000 && gap <= 25 * 60_000); values.add(gap);
  }
  assert(values.size > 900);
  assert.notEqual(sendGapMs('synthetic-other', 1, DEFAULT_DAILY_CONFIG), sendGapMs('synthetic-conversation', 1, DEFAULT_DAILY_CONFIG));
  assert.equal(sendGapMs('any', 5, { minGapMinutes: 8, maxGapMinutes: 8 }), 480_000);
  assert.equal(sendGapMs('any', 5, { minGapMinutes: 25, maxGapMinutes: 25 }), 1_500_000);
  const record = { applicationId: 'synthetic-application', channel: 'email',
    email: { subject: { text: 'Synthetic subject — exact' }, body: { text: 'Synthetic body\nwith a second line' } },
    cv: { fileId: 'synthetic-file', sha256: mailHash('synthetic-pdf') } } as TailoredRecord;
  const message = buildMailMessage(record, 'private-recipient@example.test');
  assert.deepEqual(message, { applicationId: record.applicationId, to: 'private-recipient@example.test',
    subject: record.email!.subject.text, body: record.email!.body.text, scope: 'live',
    attachment: { fileId: record.cv!.fileId, fileName: 'CV.pdf', sha256: record.cv!.sha256 } });
  const withBytes = buildMailMessage(record, message.to, { scope: 'test', bytes: Buffer.from('synthetic-pdf') });
  assert.equal(withBytes.scope, 'test'); assert.equal(mailHash(withBytes.attachment.bytes!), record.cv!.sha256);
  assert.throws(() => buildMailMessage({ ...record, cv: null }, message.to));
  assert.throws(() => buildMailMessage(record, 'invalid'));

  // Tiny in-memory database: the unit suite never opens a socket or needs an emulator.
  const rows = new Map<string, Record<string, unknown>>();
  const db = {
    collection: (name: string) => ({ doc: (id: string) => ({ path: `${name}/${id}` }) }),
    runTransaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
      get: async (ref: { path: string }) => ({ exists: rows.has(ref.path) }),
      create: (ref: { path: string }, data: Record<string, unknown>) => rows.set(ref.path, data),
    }),
  } as unknown as Firestore;
  const dry = dryMailSender(db, () => 1234);
  assert.deepEqual(await dry.send('synthetic-conv', message, async () => true), { result: 'sent', providerRef: 'dry:synthetic-application' });
  const stored = rows.get('sanad_dry_sends/synthetic-application')!;
  assert.deepEqual(stored, { applicationId: message.applicationId, convId: 'synthetic-conv', toDomain: 'example.test',
    subjectHash: mailHash(message.subject), bodyHash: mailHash(message.body), attachmentSha256: message.attachment.sha256, atMs: 1234 });
  const json = JSON.stringify(stored);
  for (const forbidden of [message.to, message.subject, message.body, 'private-recipient', 'synthetic-file']) assert(!json.includes(forbidden));
  await dryMailSender(db, () => 9999).send('synthetic-conv', message, async () => true);
  assert.equal(rows.size, 1); assert.equal(stored.atMs, 1234);
  let wetCalls = 0;
  const fake: SanadMailSender = { kind: 'gmail', send: async () => { wetCalls++; return { result: 'sent', providerRef: 'fake' }; } };
  // dryRun comes from resolveSanadRuntime: false only in production with every real-send switch set.
  const dryRuntime = selectMailSender(db, fake, true, () => 1234);
  assert.equal(dryRuntime.kind, 'dry'); await dryRuntime.send('synthetic-conv', message, async () => true); assert.equal(wetCalls, 0);
  assert.equal(selectMailSender(db, null, false).kind, 'dry', 'no Gmail configured → dry even when real sends are allowed');
  assert.equal(selectMailSender(db, fake, false), fake);
  console.log('✓ mail queue defaults, deterministic bounded gaps, exact prepared mail, private idempotent dry records and dry unless allowed');
}
main().catch(() => { console.error('Daily send unit suite failed'); process.exitCode = 1; });
