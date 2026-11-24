import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { cairoAt } from '../sanad/alloc/config';
import type { Allocation } from '../sanad/alloc/types';
import { recordOutcome } from '../sanad/alloc/ledger';
import { initialFunnelState } from '../sanad/funnel/engine';
import { conversationIdFor, numberHashFor, newSubjectId } from '../sanad/funnel/ids';
import { ensureConversation } from '../sanad/funnel/store';
import { runFunnelTurn } from '../sanad/funnel/runner';
import { purgeConversation } from '../sanad/funnel/purge';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { revokeSubjectFiles } from '../sanad/storage/files';
import { DEFAULT_DAILY_CONFIG } from '../sanad/daily/config';
import { issueStatusLink, verifyStatusToken, STATUS_LINKS, STATUS_LINK_HEADS, STATUS_LINK_TTL_SECONDS } from '../sanad/daily/status-link';
import { loadStatusPage, STATUS_LABELS } from '../sanad/daily/status-page';
import { digestIdFor, digestItem } from '../sanad/daily/store';
import type { Digest } from '../sanad/daily/types';

const ymd = '2026-11-24', nowMs = cairoAt(ymd, '10:00'), DAY = 86_400_000;
const env = { NODE_ENV: 'test', SANAD_ENABLED: 'true', SANAD_ID_PEPPER: 'synthetic-status-pepper-'.repeat(3),
  SANAD_FILE_LINK_KEY: Buffer.alloc(32, 47).toString('base64'), SANAD_FILE_LINK_KEY_ID: 'synthetic',
  NEXT_PUBLIC_APP_URL: 'https://example.test/' };
const runtime = { enabled: true, killed: false, dryRun: true };
const tokenFrom = (url: string) => url.split('/s/')[1];

async function fixture(db: Firestore) {
  const blobStore = memoryBlobStore();
  let serial = 0;
  const id = () => `synthetic-status-${++serial}`;
  await db.doc('sanad_config/daily').set({ ...DEFAULT_DAILY_CONFIG, enabled: true, statusPageEnabled: true, autopilotEnabled: true });
  async function customer() {
    const chatKey = id(), numberKey = id(), convId = conversationIdFor('sim', chatKey, env);
    const c = await ensureConversation(db, { convId, transport: 'sim', numberHash: numberHashFor(numberKey, env),
      nowMs: nowMs - 1000, synthetic: true, sim: { staffUid: 'synthetic-staff', label: 'Synthetic customer' } });
    const ref = db.doc(`sanad_conversations/${convId}`);
    const state = { ...initialFunnelState({ nowMs: nowMs - 1000, synthetic: true }), stage: 'active' as const,
      consent: { version: 'test', atMs: nowMs - 1000, inboundId: id(), reply: '1' },
      paid: { activationId: id(), by: 'staff', atMs: nowMs - 1000 },
      applyConsent: { version: 'test', decision: 'granted' as const, atMs: nowMs - 1000, inboundId: id(), reply: '1' } };
    await ref.update({ state });
    const send = (text: string, atMs = nowMs, testEnv: Record<string, string | undefined> = env) => runFunnelTurn({
      db, blobStore, env: testEnv, runtime, nowMs: atMs, llm: { providersFor: () => [], transcribersFor: () => [] }, search: null,
    }, { transport: 'sim', chatKey, numberKey, synthetic: true, sim: { staffUid: 'synthetic-staff', label: 'Synthetic customer' },
      input: { kind: 'inbound', adLead: false, message: { id: id(), atMs, kind: 'text', text, file: null } } });
    return { convId, subjectId: c.subjectId, ref, state, send };
  }
  async function item(c: Awaited<ReturnType<typeof customer>>, patch: Partial<Allocation> = {}, title = 'وظيفة تجريبية') {
    const allocId = id(), a: Allocation = {
      allocId, convId: c.convId, scope: 'test', vacancyId: id(), sourcePostingId: id(), sourcePostingUpdatedAtMs: nowMs,
      employerId: id(), vacancyEmployerId: id(), roleId: 'acc_general', track: 'accounting', channel: 'email',
      applyInbox: 'private-hr@example.test', inboxKey: null, needsApproval: false, score: 90, tieBreak: 'test', policyVersion: 'test', runId: null,
      state: 'reserved', version: 1, applicationId: `${allocId}_v1`, digestYmd: ymd, ackDeadlineMs: cairoAt(ymd, '13:00'),
      approvalDeadlineMs: cairoAt(ymd, '17:00'), deliverDeadlineMs: cairoAt(ymd, '23:00'), digestDeliveredAtMs: nowMs - 1000,
      approvedAtMs: null, approvalMode: null, authorisedAtMs: null, authFence: 0, authLeaseUntilMs: null, authOwner: null,
      consumedAtMs: null, sendRef: null, deliveredAtMs: null, deliveryRef: null, submission: null, outcomes: {}, needsReview: false,
      releasedAtMs: null, releaseReason: null, history: [], createdAtMs: nowMs - 1000, updatedAtMs: nowMs, ...patch,
    };
    const batch = db.batch();
    batch.set(db.doc(`sanad_allocations/${a.allocId}`), a);
    batch.set(db.doc(`sanad_tailored/${a.applicationId}`), { convId: c.convId, subjectId: c.subjectId, status: 'ready',
      name: 'اسم العميل الخاص', phone: '01012345678', email: 'private@example.test', cv: { text: 'private CV text' } });
    batch.set(db.doc(`sanad_postings/${a.sourcePostingId}`), { title, employerName: 'جهة تجريبية', applyInbox: a.applyInbox,
      applyUrl: 'https://example.test/private', post: 'private post text', phone: '01012345678' });
    batch.set(db.doc(`sanad_vacancies/${a.vacancyId}`), { confidential: false });
    await batch.commit();
    const digestRef = db.doc(`sanad_digests/${digestIdFor(c.convId, ymd)}`), old = (await digestRef.get()).data() as Digest | undefined;
    const entry = { ...digestItem(a, { title, employerName: 'جهة تجريبية' }, (old?.items.length ?? 0) + 1), auto: false };
    await digestRef.set({ convId: c.convId, subjectId: c.subjectId, ymd, status: 'built', createdAtMs: nowMs - 1000,
      turnCommittedAtMs: nowMs - 500, items: [...old?.items ?? [], entry] });
    return a;
  }
  const issue = async (c: Awaited<ReturnType<typeof customer>>, atMs = nowMs) => {
    const url = await issueStatusLink(db, c.convId, { env, nowMs: atMs }); assert(url); return tokenFrom(url);
  };
  return { db, blobStore, customer, item, issue, load: (token: string, atMs = nowMs) => loadStatusPage(db, token, { env, nowMs: atMs }) };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function scenario(label: string, test: (f: Fixture) => Promise<void>) {
  const projectId = `demo-status-${randomUUID().slice(0, 8)}`, app = initializeApp({ projectId }, projectId);
  try { await test(await fixture(getFirestore(app))); console.log(`✓ ${label}`); }
  finally { await deleteApp(app); }
}

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped status emulator suite: FIRESTORE_EMULATOR_HOST not set'); return; }
  await scenario('explicit status request is an ordinary funnel reply, seven-day URL and atomic rotation', async f => {
    const c = await f.customer(), r = await c.send('حالتي'); assert.equal(r.status, 'ok');
    if (r.status !== 'ok') return;
    assert.equal(r.replies.length, 1); assert.equal(r.replies[0].kind, 'text');
    const text = r.replies[0].text;
    assert(text.includes('7 أيام') && text.includes('وظايفك بس') && text.includes('رابط جديد'));
    const first = tokenFrom(text.split('\n')[1]); assert(verifyStatusToken(first, env, nowMs)); assert(await f.load(first));
    const secondReply = await c.send('رابط جديد', nowMs + 1000); assert(secondReply.status === 'ok');
    assert(secondReply.replies[0].kind === 'text');
    const second = tokenFrom(secondReply.replies[0].text.split('\n')[1]);
    assert.equal(await f.load(first), null); assert(await f.load(second, nowMs + 1000));
    const firstId = verifyStatusToken(first, env, nowMs)!.linkId;
    assert.equal((await f.db.doc(`${STATUS_LINKS}/${firstId}`).get()).data()?.revokedAtMs, nowMs + 1000);
    const rows = await f.db.collection(STATUS_LINKS).where('convId', '==', c.convId).get(); assert.equal(rows.size, 2);
    assert.equal(rows.docs.filter(d => d.data().revokedAtMs === null).length, 1);
    assert.deepEqual(Object.keys(rows.docs[0].data()).sort(), ['convId', 'createdAtMs', 'expiresAtMs', 'revokedAtMs', 'subjectId']);
    assert.equal(rows.docs[0].id.length, 43);
    assert.equal(await f.load(second, nowMs + 1000 + STATUS_LINK_TTL_SECONDS * 1000), null);
  });
  await scenario('concurrent issuance leaves exactly one live link', async f => {
    const c = await f.customer(), tokens = await Promise.all([f.issue(c), f.issue(c)]);
    const loaded = await Promise.all(tokens.map(t => f.load(t))); assert.equal(loaded.filter(Boolean).length, 1);
    const rows = await f.db.collection(STATUS_LINKS).where('convId', '==', c.convId).get();
    assert.equal(rows.docs.filter(d => d.data().revokedAtMs === null).length, 1);
  });
  await scenario('stored expiry and subject file revocation each fail closed without a cached view', async f => {
    const c = await f.customer(), token = await f.issue(c), linkId = verifyStatusToken(token, env, nowMs)!.linkId;
    await f.db.doc(`${STATUS_LINKS}/${linkId}`).update({ expiresAtMs: nowMs }); assert.equal(await f.load(token), null);
    const next = await f.issue(c); assert(await f.load(next));
    await revokeSubjectFiles(f.db, c.subjectId, 'test'); assert.equal(await f.load(next), null);
    assert.equal(await issueStatusLink(f.db, c.convId, { env, nowMs }), null);
  });
  await scenario('STOP immediately kills an issued page', async f => {
    const c = await f.customer(), token = await f.issue(c); assert(await f.load(token));
    const r = await c.send('STOP', nowMs + 1000); assert(r.status === 'ok' && r.state.stage === 'stopped');
    assert.equal(await f.load(token, nowMs + 1000), null);
    assert.equal(await issueStatusLink(f.db, c.convId, { env, nowMs }), null);
  });
  await scenario('erasure kills the page immediately; purge removes all retired links and the head', async f => {
    const c = await f.customer(); await f.issue(c); const token = await f.issue(c);
    await c.send('امسح بياناتي', nowMs + 1000); assert.equal(await f.load(token, nowMs + 1000), null);
    await purgeConversation({ db: f.db, blobStore: f.blobStore }, c.convId, 'erasure', nowMs + 2000);
    assert.equal((await f.db.collection(STATUS_LINKS).where('convId', '==', c.convId).get()).size, 0);
    assert.equal((await f.db.doc(`${STATUS_LINK_HEADS}/${c.convId}`).get()).exists, false);
    assert.equal(await f.load(token, nowMs + 2000), null);
  });
  await scenario('purging an older subject preserves a new subject link and head', async f => {
    const c = await f.customer(), oldToken = await f.issue(c);
    await c.send('امسح بياناتي', nowMs + 1000);
    const newSubject = (await c.ref.get()).data()!.subjectId;
    await c.ref.update({ state: c.state, purge: { dueAtMs: nowMs + 1000, reason: 'erasure' } });
    // Fresh activation clears the pending-conversation gate; the retired subject still awaits purge.
    await c.ref.update({ purge: null });
    const newToken = await f.issue({ ...c, subjectId: newSubject }, nowMs + 2000);
    await c.ref.update({ purge: { dueAtMs: nowMs + 1000, reason: 'erasure' } });
    await purgeConversation({ db: f.db, blobStore: f.blobStore }, c.convId, 'erasure', nowMs + 3000);
    assert.equal(await f.load(oldToken, nowMs + 3000), null);
    assert(await f.load(newToken, nowMs + 3000));
    assert.equal((await f.db.collection(STATUS_LINKS).where('convId', '==', c.convId).get()).size, 1);
    assert.equal((await f.db.doc(`${STATUS_LINK_HEADS}/${c.convId}`).get()).data()?.linkId,
      verifyStatusToken(newToken, env, nowMs + 3000)!.linkId);
  });
  await scenario('changing subject, pending purge and a missing conversation each invalidate the bearer', async f => {
    const c = await f.customer(), token = await f.issue(c);
    await c.ref.update({ subjectId: newSubjectId() }); assert.equal(await f.load(token), null);
    await c.ref.update({ subjectId: c.subjectId, purge: { dueAtMs: nowMs, reason: 'erasure' } }); assert.equal(await f.load(token), null);
    await c.ref.update({ purge: null });
    const id = verifyStatusToken(token, env, nowMs)!.linkId;
    await f.db.doc(`${STATUS_LINKS}/${id}`).update({ convId: 'synthetic-missing-conversation' }); assert.equal(await f.load(token), null);
  });
  await scenario('disabled status flag issues no link; runtime document and env kill are fresh', async f => {
    const c = await f.customer(), token = await f.issue(c);
    await f.db.doc('sanad_config/daily').update({ statusPageEnabled: false });
    const r = await c.send('حالتي'); assert(r.status === 'ok'); assert(r.replies.every(x => x.kind === 'document' || !x.text.includes('/s/')));
    assert.equal(await f.load(token), null);
    assert.equal((await f.db.collection(STATUS_LINKS).where('convId', '==', c.convId).get()).size, 1);
    await f.db.doc('sanad_config/daily').update({ statusPageEnabled: true }); assert(await f.load(token));
    await f.db.doc('sanad_config/runtime').set({ killed: true });
    assert.equal(await f.load(token), null); assert.equal(await issueStatusLink(f.db, c.convId, { env, nowMs }), null);
    await f.db.doc('sanad_config/runtime').set({ killed: false }); assert(await f.load(token));
    assert.equal(await loadStatusPage(f.db, token, { env: { ...env, SANAD_KILL: 'true' }, nowMs }), null);
    await f.db.doc('sanad_config/daily').update({ enabled: false }); assert.equal(await f.load(token), null);
  });
  await scenario('missing signing key gives a short unavailable reply and writes no links', async f => {
    const c = await f.customer(), r = await c.send('حالتي', nowMs, { ...env, SANAD_FILE_LINK_KEY: undefined });
    assert(r.status === 'ok'); assert.equal(r.replies.length, 1); assert(r.replies[0].kind === 'text');
    assert(r.replies[0].text.includes('مش متاحة دلوقتي'));
    assert.equal((await f.db.collection(STATUS_LINKS).get()).size, 0);
    assert.equal((await f.db.doc(`${STATUS_LINK_HEADS}/${c.convId}`).get()).exists, false);
  });
  await scenario('live view reflects sent, auto, cancelled, kits and a recorded interview with no private leaves', async f => {
    const c = await f.customer(), token = await f.issue(c);
    await c.ref.update({ 'state.autopilot': { status: 'on', offeredAtMs: nowMs - DAY, offerSummaryId: 'test', onAtMs: nowMs - DAY,
      offAtMs: null, consent: { kind: 'autopilot', version: 'test', atMs: nowMs - DAY, inboundId: 'test', reply: '1' } } });
    const sent = await f.item(c, { state: 'consumed', consumedAtMs: nowMs - 500 }, 'وظيفة اتبعتت');
    const auto = await f.item(c, {}, 'وظيفة تلقائية');
    await f.item(c, { state: 'released', releaseReason: 'declined' }, 'وظيفة ملغية');
    await f.item(c, { channel: 'kit', state: 'delivered', deliveredAtMs: nowMs - 500 }, 'ملف تقديم');
    const review = await f.item(c, {}, 'وظيفة مراجعة');
    await f.db.doc(`sanad_tailored/${review.applicationId}`).update({ status: 'needs_review' });
    await f.db.doc(`sanad_vacancies/${sent.vacancyId}`).update({ confidential: true });
    await f.db.doc(`sanad_postings/${auto.sourcePostingId}`).update({ title: 'مهندس hr@example.test 01012345678', employerName: 'جهة 01234567890' });
    const ref = f.db.doc(`sanad_digests/${digestIdFor(c.convId, ymd)}`), digest = (await ref.get()).data() as Digest;
    await ref.update({ items: digest.items.map(i => ({ ...i, auto: i.applicationId === auto.applicationId })) });
    assert.equal((await recordOutcome(f.db, sent.allocId, { kind: 'interview', atMs: nowMs })).status, 'updated');
    const view = await f.load(token); assert(view);
    assert.deepEqual(view.today.map(i => i.statusLabel), [STATUS_LABELS.sent, STATUS_LABELS.auto, STATUS_LABELS.cancelled, STATUS_LABELS.kit, STATUS_LABELS.review]);
    assert.equal(view.today[0].employerLabel, 'جهة سرية'); assert.equal(view.autopilot, true);
    assert.deepEqual(view.week, { emailsSent: 1, kitsDelivered: 1, called: 0, interview: 1 });
    // Redaction placeholders ([phone], [email], …) are the expected output, not a leak.
    assert.doesNotMatch(JSON.stringify(view).replace(/\[(?:email|phone|رابط|بريد|رقم)\]/g, ''), /@|applyInbox|phone|private|\d{8,}|https?:|fileId|subjectId|convId|applicationId|allocId|اسم العميل/i);
    await f.db.doc(`sanad_allocations/${auto.allocId}`).update({ state: 'consumed', consumedAtMs: nowMs });
    const fresh = await f.load(token); assert(fresh); assert.equal(fresh.today[1].statusLabel, STATUS_LABELS.sent); assert.equal(fresh.week.emailsSent, 2);
  });
  await scenario('a bearer can only load its own customer and current-subject application data', async f => {
    const a = await f.customer(), b = await f.customer();
    const aItem = await f.item(a, {}, 'وظيفة العميل الأول'), bItem = await f.item(b, {}, 'وظيفة العميل الثاني');
    const tokenA = await f.issue(a), tokenB = await f.issue(b);
    const ref = f.db.doc(`sanad_digests/${digestIdFor(a.convId, ymd)}`), digest = (await ref.get()).data() as Digest;
    await ref.update({ items: [...digest.items, digestItem(bItem, { title: 'بيانات عميل آخر' }, 2)] });
    const pageA = await f.load(tokenA), pageB = await f.load(tokenB); assert(pageA && pageB);
    assert.deepEqual(pageA.today.map(i => i.title), ['وظيفة العميل الأول']);
    assert.deepEqual(pageB.today.map(i => i.title), ['وظيفة العميل الثاني']);
    await f.db.doc(`sanad_tailored/${aItem.applicationId}`).update({ subjectId: 'synthetic-retired-subject' });
    assert.deepEqual((await f.load(tokenA))?.today, []);
  });
  await scenario('Cairo week starts Sunday and counts outcomes on older jobs, not their old send dates', async f => {
    const c = await f.customer();
    const before = cairoAt('2026-11-21', '23:59'), sunday = cairoAt('2026-11-22', '00:01');
    await f.item(c, { state: 'consumed', consumedAtMs: before, outcomes: { called: sunday }, digestYmd: '2026-11-21' });
    await f.item(c, { state: 'consumed', consumedAtMs: sunday, digestYmd: '2026-11-22' });
    await f.item(c, { channel: 'kit', state: 'delivered', deliveredAtMs: before, digestYmd: '2026-11-21' });
    const token = await f.issue(c), view = await f.load(token); assert(view);
    assert.deepEqual(view.week, { emailsSent: 1, kitsDelivered: 0, called: 1, interview: 0 });
    assert.deepEqual(view.today, []);
    await f.db.doc('sanad_config/daily').update({ testScope: false });
    assert.deepEqual((await f.load(token))?.week, { emailsSent: 0, kitsDelivered: 0, called: 0, interview: 0 });
  });
  await scenario('retention purge removes link records and their head', async f => {
    const c = await f.customer(), token = await f.issue(c);
    await c.ref.update({ 'state.lastGenuineInboundMs': nowMs - 90 * DAY });
    await purgeConversation({ db: f.db, blobStore: f.blobStore }, c.convId, 'retention', nowMs + 1000);
    assert.equal(await f.load(token, nowMs + 1000), null);
    assert.equal((await f.db.collection(STATUS_LINKS).where('convId', '==', c.convId).get()).size, 0);
    assert.equal((await f.db.doc(`${STATUS_LINK_HEADS}/${c.convId}`).get()).exists, false);
  });
}
main().catch(() => { console.error('Status emulator suite failed'); process.exitCode = 1; });
