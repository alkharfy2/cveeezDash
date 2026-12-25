import './sanad-test-guard';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { initialFunnelState } from '../sanad/funnel/engine';
import { exportTalent, loadTalentCards, loadTalentPool, recentRequests, REQUESTS_PER_DAY, saveTalentRequest, setRequestStatus, setTalentOut,
  TALENT_REQUESTS, TALENT_SHARES } from '../sanad/talent/pool';

const NOW = Date.UTC(2026, 11, 25, 12);
async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.log('Skipped talent emulator suite: FIRESTORE_EMULATOR_HOST not set'); return; }
  const projectId = `demo-talent-${randomUUID().slice(0, 8)}`, app = initializeApp({ projectId }, projectId);
  try {
    const db = getFirestore(app);
    const person = async (id: string, version: string, chat: Record<string, unknown>, state: Record<string, unknown> = {}) => {
      await db.doc(`gateway_conversations/gw-${id}`).set(chat);
      await db.doc(`sanad_conversations/${id}`).set({ subjectId: `s-${id}`, purge: null, updatedAtMs: NOW, transport: 'gateway', gateway: { conversationId: `gw-${id}`, session: 's' },
        state: { ...initialFunnelState({ nowMs: NOW }), consent: { version, atMs: NOW, inboundId: 'm', reply: '1' }, profileConfirmedAtMs: NOW, lastGenuineInboundMs: NOW,
          profile: { track: 'sales', roleIds: ['sales_rep'], years: 2, cityText: null, governorate: 'giza', metro: 'greater_cairo', gender: null, militaryStatus: null, nationality: null,
            certificates: [], skills: ['excel'], currentEmployer: null, summaryAr: 'مندوب مبيعات', facts: [] }, ...state } });
    };
    await person('new1', 'consent-v5', { clientPhone: '201000000001', clientName: 'منى' });
    await person('new2', 'consent-v5-details', { clientPhone: null, clientName: '+20 100 000 0002' });
    await person('new3', 'consent-v5', { clientPhone: null, clientName: 'كريم' });
    await person('old', 'consent-v4', { clientPhone: '201000000009', clientName: 'قديم' });
    await person('stopped', 'consent-v5', { clientPhone: '201000000008', clientName: 'وقف' }, { stoppedAtMs: NOW });

    const pool = await loadTalentPool(db);
    assert.deepEqual(pool.rows.map(r => r.id).sort(), ['new1', 'new2', 'new3']);
    assert(!JSON.stringify(pool).includes('2010000000'), 'the list carries no phone');

    // The page was opened before «stopped» and «old» could be excluded: the export checks again, and says how many it left out.
    const file = await exportTalent(db, { ids: ['new1', 'new2', 'new3', 'old', 'stopped', 'missing'], company: 'شركة النور', jobTitle: 'مندوب', byUid: 'u1', nowMs: NOW });
    assert(file.ok); assert.equal(file.skipped, 3); assert.equal(file.noPhone, 1);
    assert.deepEqual(file.rows.map(r => [r['الاسم على واتساب'], r['الموبايل']]), [['منى', '+201000000001'], ['', '+201000000002'], ['كريم', '']]);
    const share = (await db.collection(TALENT_SHARES).get()).docs;
    assert.equal(share.length, 1); assert.deepEqual(share[0].data().convIds, ['new1', 'new2', 'new3']); assert.equal(share[0].data().byUid, 'u1');
    assert(!JSON.stringify(share[0].data()).includes('منى'), 'the log names nobody');
    const after = await loadTalentPool(db);
    assert.deepEqual(after.rows.map(r => r.sharedWith.map(s => s.company)), [['شركة النور'], ['شركة النور'], ['شركة النور']]);
    assert.deepEqual(after.shares.map(s => s.count), [3]);
    assert.deepEqual(await exportTalent(db, { ids: ['old', 'stopped'], company: 'x', jobTitle: '', byUid: 'u1', nowMs: NOW }), { ok: false, error: 'nobody' });
    assert.equal((await db.collection(TALENT_SHARES).get()).size, 1, 'nobody was sent, nothing is logged');

    // The site: a request finds the people behind the cards it chose and never answers with them.
    const { cards, people } = await loadTalentCards(db, 'secret');
    assert.equal(cards.length, 3);
    const chosen = cards.find(c => people.get(c.id) === 'new1')!;
    const company = { company: 'شركة', contactName: 'هاني', phone: '01000000000', jobTitle: 'مندوب', place: '', salary: '', note: '' };
    const saved = await saveTalentRequest(db, 'secret', { ...company, cards: [chosen.id, 'f'.repeat(24)] }, NOW);
    assert(saved.ok); assert.deepEqual((await recentRequests(db)).map(r => [r.convIds, r.status]), [[['new1'], 'new']]);
    assert(await setRequestStatus(db, { id: saved.id, status: 'done', byUid: 'u1', nowMs: NOW })); assert.equal((await recentRequests(db))[0].status, 'done');
    assert.equal(await setRequestStatus(db, { id: 'nope', status: 'done', byUid: 'u1', nowMs: NOW }), false);

    // Taken out by staff: gone from the list, the site and the next file. A fresh start with a new yes is a new subject.
    assert(await setTalentOut(db, { id: 'new1', out: true, byUid: 'u1', nowMs: NOW }));
    assert.deepEqual((await loadTalentPool(db)).rows.map(r => r.id).sort(), ['new2', 'new3']);
    assert.equal((await loadTalentCards(db, 'secret')).cards.length, 2);
    assert.deepEqual(await exportTalent(db, { ids: ['new1'], company: 'x', jobTitle: '', byUid: 'u1', nowMs: NOW }), { ok: false, error: 'nobody' });
    await db.doc('sanad_conversations/new1').update({ subjectId: 's-new1-again' });
    assert.equal((await loadTalentPool(db)).rows.length, 3);
    assert.deepEqual((await loadTalentPool(db)).rows.find(r => r.id === 'new1')!.sharedWith, [], 'an erased subject’s history is not shown on the new one');
    assert.equal(await setTalentOut(db, { id: 'nope', out: true, byUid: 'u1', nowMs: NOW }), false);

    const batch = db.batch();
    for (let i = 0; i < REQUESTS_PER_DAY; i++) batch.set(db.collection(TALENT_REQUESTS).doc(), { atMs: NOW });
    await batch.commit();
    assert.deepEqual(await saveTalentRequest(db, 'secret', { ...company, cards: [] }, NOW), { ok: false, error: 'too_many' });
    console.log('✓ talent pool on the emulator: list, file, log, withdrawal, site cards and requests');
  } finally { await deleteApp(app); }
}
main().catch(error => { console.error(error); process.exit(1); });
