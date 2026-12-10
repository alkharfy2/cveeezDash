import assert from 'node:assert/strict';
import { buildCustomer360, createCustomer360Cache, extractDistinctModerators, mergePurchases, serviceTitle, messageQuery, noteQuery, phoneQuery, type Customer360Data } from '../inbox/customer-360';
import { loadVisibleConversation } from '../inbox/conversation-access';

async function main() {
  const purchases = mergePurchases([
    { id: 'a', createdAt: '2026-01-01', financialPaid: 20 },
    { id: 'cancel', status: 'cancelled', financialPaid: 999 },
  ], [{ id: 'b', createdAt: '2026-02-01', payments: [{ verified: true, amount: 30 }, { verified: false, amount: 90 }] }, { id: 'a', createdAt: '2025-01-01' }]);
  assert.equal(purchases.totalPaid, 50);
  // A task and an order may share an id string — they are different purchases (dedupe is per type+id).
  assert.equal(purchases.totalCount, 3);
  assert.deepEqual(purchases.items.map(i => i.type + ':' + i.id), ['order:b', 'task:a', 'order:a', 'task:cancel']);
  assert.equal(mergePurchases([{ id: 'x' }, { id: 'x' }], []).items.length, 1);
  assert.equal(serviceTitle([{ type: 'سيرة ذاتية (ATS)', language: 'عربي' }, 'قديم']), 'سيرة ذاتية (ATS) · عربي، قديم');
  assert.equal(serviceTitle(undefined), '');
  assert.equal(mergePurchases([], []).totalCount, 0);
  const moderators = extractDistinctModerators(['system', 'AI', 'ai-test', 'ai_test', 'customer', 'bot', 'auto', 'funnel', 'campaign', 'follow', '', 'phone', 'u1', 'u1', 'u2'].map(sentBy => ({ sentBy, direction: 'outbound', sentByName: sentBy === 'u2' ? 'B' : 'A' })), 'owner');
  assert.equal(moderators.count, 2);
  assert.deepEqual(moderators.list, ['A', 'B']);
  assert.equal(extractDistinctModerators([{ sentBy: 'u3', direction: 'inbound' }], '').count, 0);
  const viewer = { uid: 'u1', role: 'moderator', access: { allowedBrands: ['cveeez'] } };
  const accessDb = (data: any, exists = true) => ({ collection: () => ({ doc: () => ({ get: async () => ({ exists, id: 'c', data: () => data }) }) }) });
  assert.deepEqual(await loadVisibleConversation(accessDb({ assignedModerator: 'other' }), viewer, 'c', 'cveeez'), { status: 403 });
  // Brand taken away (owner decision Oct-2026): their own customer stays visible, a colleague's does not.
  assert.ok('conv' in await loadVisibleConversation(accessDb({ assignedModerator: 'u1', brandId: 'promptmaster' }), viewer, 'c', 'gateway'));
  assert.deepEqual(await loadVisibleConversation(accessDb({ assignedModerator: 'other', brandId: 'promptmaster', needsCoverage: true }), viewer, 'c', 'gateway'), { status: 403 });
  assert.deepEqual(await loadVisibleConversation(accessDb({ brandId: 'promptmaster' }), viewer, 'c', 'gateway'), { status: 403 });
  assert.deepEqual(await loadVisibleConversation(accessDb({}, false), viewer, 'c', 'cveeez'), { status: 404 });
  assert.ok('conv' in await loadVisibleConversation(accessDb({ assignedModerator: 'u1' }), viewer, 'c', 'cveeez'));
  let totalReads = 2;
  const calls: Array<{ collection: string; cap: number; fields: any[] }> = [];
  const db = {
    collection(collection: string) {
      const fields: any[] = [];
      let cap = 0;
      const query: any = {
        where: (...args: any[]) => { fields.push(args); return query; },
        orderBy: (...args: any[]) => { fields.push(args); return query; },
        limit: (n: number) => { cap = n; return query; },
        get: async () => {
          assert.ok(cap > 0);
          calls.push({ collection, cap, fields }); totalReads += cap;
          return { docs: Array.from({ length: cap }, (_, i) => ({ id: collection + i, data: () => ({ clientPhone: '01012345678', sentBy: 'human' + i, direction: 'outbound' }) })) };
        },
        doc: (id: string) => ({ id, get: async () => { totalReads++; return { exists: true, data: () => ({ name: 'Client' }) }; } }),
      };
      return query;
    },
    getAll: async (...refs: any[]) => { totalReads += refs.length; assert.ok(refs.length <= 10); return refs.map(r => ({ exists: true, data: () => ({ name: r.id }) })); },
  };
  await phoneQuery(db, 'tasks', 'clientPhone', Array(15).fill('p'), 20).get();
  assert.equal(calls[0].cap, 20);
  assert.equal(calls[0].fields[0][2].length, 10);
  await messageQuery(db, 'whatsapp_messages', 'c', 1000).get();
  assert.equal(calls[1].cap, 60);
  await noteQuery(db, 'gateway', 'c', 1000).get();
  assert.equal(calls[2].cap, 50);
  assert.equal(calls[2].collection, 'whatsapp_conversations/c/notes');
  totalReads = 2; calls.length = 0;
  const data = await buildCustomer360(db, { id: 'c', channel: 'cveeez', clientId: 'client' }, { uid: 'admin', role: 'admin' }, ['01012345678']);
  assert.ok(totalReads < 80, String(totalReads));
  assert.equal(calls.filter(c => c.cap === 20).length, 2);
  assert.equal(calls.filter(c => c.cap === 3 && c.collection.endsWith('conversations')).length, 4);
  assert.equal(calls.filter(c => c.collection === 'sales' && c.cap === 10).length, 1, 'Sanad sales by conversation id');
  assert.ok(data.notes.truncated);
  assert.ok(data.moderators.truncated);
  const noPhone = await buildCustomer360(db, { id: 'c', channel: 'messenger' }, viewer, []);
  assert.equal(noPhone.purchases.reason, undefined);
  assert.equal(noPhone.purchases.available, true);
  assert.deepEqual(noPhone.history.conversations, []);
  const failingDb = {
    collection: () => {
      const q: any = { where: () => q, orderBy: () => q, limit: () => q, get: async () => { throw new Error('Unavailable'); }, doc: () => ({ get: async () => { throw new Error('Unavailable'); } }) };
      return q;
    },
    getAll: async () => [],
  };
  const unavailable = await buildCustomer360(failingDb, { id: 'c', channel: 'cveeez', clientId: 'client' }, viewer, ['01012345678']);
  assert.equal(unavailable.identity.available, false);
  assert.equal(unavailable.purchases.available, false);
  assert.equal(unavailable.history.available, false);
  assert.equal(unavailable.notes.available, false);
  assert.equal(unavailable.moderators.available, false);
  let now = 0;
  const cache = createCustomer360Cache(() => now);
  cache.set('key', data);
  assert.equal(cache.get('key'), data);
  now = 60_000;
  assert.equal(cache.get('key'), undefined);
  for (let i = 0; i <= 300; i++) cache.set(String(i), {} as Customer360Data);
  assert.equal(cache.get('0'), undefined);
  assert.ok(cache.get('300'));
  console.log('Customer 360 tests passed');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
