import assert from 'node:assert/strict';
import { createConversationExportHandler } from '../conversation-export-handler';

const epoch = Date.UTC(2026, 0, 15);
const uid = 'abcdefghijklmnopqrstuvwx';
const total = 50_123;
let role = 'admin';
let maxPage = 0;
let pageCalls = 0;
const stamp = (ms: number) => ({ toMillis: () => ms, toDate: () => new Date(ms) });
const events = [
  { id: 'a', collection: 'gateway_messages', conversationId: 'c', replierUid: uid, startMs: epoch + 100_000, firstInboundMs: epoch + 100_000, clockStartMs: epoch + 103_000, replyAtMs: epoch + 105_000 },
  { id: 'b', collection: 'whatsapp_messages', conversationId: 'c', replierUid: uid, startMs: epoch, replyAtMs: epoch + 105_000 },
  { id: 'c', collection: 'gateway_messages', conversationId: 'c', replierUid: uid, startMs: epoch, replyAtMs: epoch + 105_000, superseded: true },
];
type Filter = [string, string, unknown];
function query(collection: string, filters: Filter[] = [], cursor = -1, limit = Infinity): unknown {
  return {
    where: (field: string, op: string, value: unknown) => {
      assert(!(collection === 'reply_events' && field === 'collection'), 'channel filtered in memory; no new composite index');
      return query(collection, [...filters, [field, op, value]], cursor, limit);
    },
    orderBy: () => query(collection, filters, cursor, limit),
    startAfter: (doc: { id: string }) => query(collection, filters, Number(doc.id), limit),
    limit: (n: number) => query(collection, filters, cursor, n),
    get: async () => {
      pageCalls++;
      if (collection === 'users') return { docs: [{ id: uid, data: () => ({ name: 'Actual' }) }] };
      const docs: Array<{ id: string; data: () => Record<string, unknown> }> = [];
      const size = collection === 'reply_events' ? events.length : total;
      for (let i = cursor + 1; i < size && docs.length < limit; i++) {
        const data: Record<string, unknown> = collection === 'reply_events' ? events[i] : {
          conversationId: 'c', timestamp: stamp(epoch + Math.floor(i / 2) * 2000),
          direction: i % 2 || i === total - 1 ? 'outbound' : 'inbound', sentBy: i === total - 1 ? uid : 'AI', type: 'text', content: { text: String(i) },
        };
        const matches = filters.every(([field, op, expected]) => {
          const raw = data[field] as { toMillis?: () => number } | undefined;
          const value = raw?.toMillis?.() ?? raw;
          const target = (expected as { toMillis?: () => number })?.toMillis?.() ?? expected;
          return op === '==' ? value === target : op === '>=' ? Number(value) >= Number(target) : Number(value) < Number(target);
        });
        if (matches) docs.push({ id: String(i), data: () => data });
      }
      maxPage = Math.max(maxPage, docs.length);
      return { docs, size: docs.length };
    },
  };
}
const POST = createConversationExportHandler({
  requireOperator: async () => ({ uid: 'verified', role, name: 'Operator' }),
  getAdminDb: () => ({ collection: (name: string) => ({ ...(query(name) as object), doc: (id: string) => ({ id }) }), getAll: async (...refs: { id: string }[]) => refs.map(ref => ({ id: ref.id, data: () => ({ clientName: 'Client name' }) })) }) as unknown as ReturnType<NonNullable<Parameters<typeof createConversationExportHandler>[0]['getAdminDb']>>,
});
const request = (body: Record<string, unknown>) => ({ json: async () => ({ from: '2026-01-15', to: '2026-01-15', ...body }) }) as Parameters<typeof POST>[0];
async function main() {
  role = 'moderator';
  assert.equal((await POST(request({ adminUid: 'admin' }))).status, 403);
  role = 'admin';
  assert.equal((await POST(request({ channelId: 'invalid' }))).status, 400);
  assert.equal((await POST(request({ from: '2026-02-30' }))).status, 400);
  assert.equal((await POST(request({ mode: 'episodes' }))).status, 400);
  let response = await POST(request({ channelId: 'gateway' }));
  assert.match(response.headers.get('Content-Type')!, /text\/csv/);
  let text = await response.text();
  assert.equal(text.split('\r\n').length - 2, total, 'all rows beyond 50k are streamed');
  assert.match(text, /clientName/);
  assert.match(text, /Client name/);
  assert(maxPage <= 300);
  assert(pageCalls > 160);
  response = await POST(request({ channelId: 'gateway', filterUid: uid, mode: 'messages' }));
  text = await response.text();
  assert.equal(text.split('\r\n').length - 2, 1, 'sender filtering precedes paging');
  assert.match(text, /Actual/);
  response = await POST(request({ channelId: 'gateway', filterUid: uid, mode: 'episodes' }));
  text = await response.text();
  assert.equal(text.split('\r\n').length - 2, 6, 'only the actual channel and episode bounds, including inbound context');
  assert.match(text, /inbound/);
  for (const channelId of ['cveeez', 'promptmaster', 'messenger']) {
    response = await POST(request({ channelId, filterUid: uid }));
    assert.match(response.headers.get('Content-Disposition')!, new RegExp(channelId));
    assert.equal((await response.text()).split('\r\n').length - 2, 1);
  }
  console.log('✓ admin token role, validation, all channels, >50k streaming, bounded pages, equal timestamp cursors and targeted sender/episode filters');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
