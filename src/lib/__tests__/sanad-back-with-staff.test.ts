import './sanad-test-guard';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { Stage5Memory } from './sanad-stage5a-memory';
import { initialFunnelState } from '../sanad/funnel/engine';
import * as copy from '../sanad/funnel/copy';

/** «وقف» then «كمّل» while the staff hold the chat, from the saved message to the outbox (no emulator, nothing is sent). */
class Merging extends Stage5Memory {
  // A merge keeps the other fields inside `sanad`, as Firestore does.
  put(path: string, patch: Record<string, unknown>, merge = false) {
    const old = this.rows.get(path), deep = merge && patch.sanad ? { ...patch } : patch;
    if (deep !== patch) {
      const sanad: Record<string, unknown> = { ...old?.sanad };
      for (const [key, value] of Object.entries(patch.sanad as Record<string, unknown>)) {
        if ((value as { isEqual?: unknown } | null)?.isEqual) delete sanad[key]; else sanad[key] = value;
      }
      deep.sanad = sanad;
    }
    super.put(path, deep, merge);
  }
  getAll(...refs: { path: string }[]) { return Promise.all(refs.map(ref => this.snap(ref.path))); }
}

async function main() {
  const mem = new Merging(), require = createRequire(resolve('package.json'));
  const admin = require.resolve(resolve('src/lib/firebase-admin.ts')), original = require.cache[admin];
  require.cache[admin] = { id: admin, filename: admin, loaded: true, exports: { __esModule: true, getAdminDb: () => mem.db } } as NodeModule;
  const pepper = process.env.SANAD_ID_PEPPER; process.env.SANAD_ID_PEPPER = 'back-with-staff-test-only-'.repeat(3);
  try {
    const load = <T>(file: string) => require(resolve(`src/lib/${file}.ts`)) as T;
    const { saveGatewayInboundMessage } = load<typeof import('../gateway/save')>('gateway/save');
    const { processGatewayConversation } = load<typeof import('../sanad/gateway/worker')>('sanad/gateway/worker');
    const { buildGatewayConversationId } = load<typeof import('../gateway/normalize')>('gateway/normalize');
    const { conversationIdFor } = load<typeof import('../sanad/funnel/ids')>('sanad/funnel/ids');
    const session = 'synthetic', env = { NODE_ENV: 'test', SANAD_ID_PEPPER: process.env.SANAD_ID_PEPPER, SANAD_GATEWAY_SESSIONS: session };
    mem.seed(`sanad_gateway_sessions/${session}`, { mode: 'live' });
    // Noon: before 08:30 in Cairo the store also looks for a card held for the morning, a query this in-memory transaction does not have.
    let clock = new Date().setUTCHours(10, 0, 0, 0), serial = 0;
    const chat = (n: number) => {
      const phone = '2010000000' + n, id = buildGatewayConversationId(session, phone), convId = conversationIdFor('gateway', id, env);
      const field = () => mem.rows.get(`gateway_conversations/${id}`)!, state = () => mem.rows.get(`sanad_conversations/${convId}`)!.state;
      mem.seed(`gateway_conversations/${id}`, { clientPhone: phone, sanad: { owner: 'human', protected: true, seq: 2, sinceMs: clock, decidedBy: 'sanad', reason: 'handoff', convId, stage: 'paywall' } });
      mem.seed(`sanad_conversations/${convId}`, { transport: 'gateway', numberHash: 'synthetic', subjectId: 'synthetic' + n, revokedSubjects: [], lease: null, seq: 0,
        createdAtMs: clock, updatedAtMs: clock, purge: null, state: { ...initialFunnelState({ nowMs: clock }), stage: 'paywall', owner: 'human',
          payment: { awaitingReceipt: true }, handoff: { reason: 'payment', priority: 'high', atMs: clock, inboundId: null, resumeStage: 'paywall' } } });
      const say = async (body: string, over: { at?: number; routing?: 'live' | 'off'; run?: boolean } = {}) => {
        clock += 10_000;
        const saved = await saveGatewayInboundMessage({ id: `event${++serial}`, event: 'message', timestamp: clock, session, metadata: { brandId: 'test' },
          payload: { id: `message_${serial}`, from: phone + '@c.us', to: '201999999999@c.us', type: 'chat', body, timestamp: (over.at ?? clock) / 1000 } } as Parameters<typeof saveGatewayInboundMessage>[0],
        { sanadGate: async () => ({ routing: over.routing ?? 'live', goLiveAtMs: 0 }) });
        assert(saved.saved && !saved.duplicate);
        if (over.run !== false) await processGatewayConversation({ db: mem.db, env, nowMs: () => clock + 1000, runtime: { enabled: true, killed: false, dryRun: true },
          search: null, llm: { providersFor: () => [], transcribersFor: () => [] }, moderatorActive: async () => true } as unknown as Parameters<typeof processGatewayConversation>[0], id);
        return saved.sanad?.workId ?? null;
      };
      const sent = () => [...mem.rows].filter(([path, d]) => path.startsWith('sanad_outbox/') && d.gatewayConversationId === id).map(([, d]) => [d.text, d.status]);
      return { field, state, say, sent };
    };

    const a = chat(1);
    assert.equal(await a.say('كمّل'), null, 'nothing was stopped: the message belongs to the staff');
    await a.say('وقف');
    assert.deepEqual(a.sent(), [[copy.STOPPED, 'queued']]); assert.equal(a.state().stage, 'stopped'); assert.equal(a.field().optedOut, true);
    for (const text of ['شكرا', 'تمام', 'متكملش', 'مش عايز اكمل', 'فين الاشتراك', 'بكام']) assert.equal(await a.say(text), null, text);
    assert.equal(a.state().stage, 'stopped');
    assert(await a.say('كمّل'));
    assert.deepEqual(a.sent().slice(1), [[copy.BACK_WITH_STAFF, 'queued']]);
    assert.equal(a.state().stage, 'paywall'); assert.equal(a.state().owner, 'human'); assert.equal(a.state().handoff.reason, 'payment');
    assert.equal(a.field().sanad.owner, 'human'); assert.equal(a.field().sanad.seq, 2, 'the chat never changes hands');
    assert.equal(a.field().sanad.stopped, false); assert.equal(a.field().optedOut, false); assert.equal(a.field().campaignOptedOut, true, 'they asked for Sanad, not for offers');
    assert.equal(await a.say('كمّل'), null, 'said once');

    // A newer STOP wins, however the two are delivered.
    const b = chat(2); await b.say('وقف'); await b.say('كمّل', { run: false }); await b.say('وقف');
    assert.equal(b.state().stage, 'stopped'); assert.equal(b.field().optedOut, true);
    assert(!b.sent().some(([text, status]) => text === copy.BACK_WITH_STAFF && status === 'queued'));
    await b.say('كمّل', { at: b.field().sanad.stopInboundAtMs - 5000 });
    assert.equal(b.state().stage, 'stopped'); assert.equal(b.field().optedOut, true); assert.deepEqual(b.sent(), [[copy.STOPPED, 'queued']]);

    // Erased, or Sanad switched off: silent as before.
    const c = chat(3); await c.say('وقف'); await c.say('امسح بياناتي');
    assert.equal(c.state().stage, 'erased'); const count = c.sent().length;
    assert.equal(await c.say('كمّل'), null); assert.equal(c.sent().length, count); assert.equal(c.state().stage, 'erased');
    const d = chat(4); await d.say('وقف'); assert.equal(await d.say('كمّل', { routing: 'off' }), null);
    console.log('✓ «كمّل» lifts the stop beside the staff, and never a newer STOP or an erasure');
  } finally {
    if (original) require.cache[admin] = original; else delete require.cache[admin];
    if (pepper === undefined) delete process.env.SANAD_ID_PEPPER; else process.env.SANAD_ID_PEPPER = pepper;
  }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
