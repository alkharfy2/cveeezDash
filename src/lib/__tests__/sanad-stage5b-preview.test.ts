import './sanad-test-guard';
import { Stage5Memory } from './sanad-stage5a-memory';
import { previewAccountingCases } from './sanad-stage5b-preview-cases';
import { DailyMemory } from './sanad-daily-memory';
import assert from 'node:assert/strict';
import { dispatchSanadOutbox, type DispatchDeps } from '../sanad/gateway/dispatch';
import { recordSanadAck } from '../sanad/gateway/acks';

async function main() {
  await previewAccountingCases(new Stage5Memory().db);
  for (const mode of ['ack', 'early_ack', 'dry_run', 'owner_changed', 'rejected'] as const) {
    const mem = new DailyMemory(), convId = 'synthetic_conversation', numberHash = 'synthetic_number_hash', nowMs = 10000;
    const env = { NODE_ENV: 'test', SANAD_GATEWAY_SESSIONS: 'synthetic_session', SANAD_ID_PEPPER: 'synthetic-pepper-'.repeat(4) };
    mem.seed('gateway_sessions/synthetic_session', { status: 'WORKING' });
    mem.seed('sanad_gateway_sessions/synthetic_session', { mode: 'transfer_only' });
    mem.seed('gateway_conversations/synthetic_gateway', { clientLid: '999999999999999@lid', sanad: { owner: 'sanad', seq: mode === 'owner_changed' ? 2 : 1 } });
    mem.seed(`sanad_conversations/${convId}`, { numberHash, subjectId: 'synthetic_subject', state: { owner: 'sanad', stage: 'paywall' } });
    mem.seed(`sanad_previews/${numberHash}`, { convId, status: 'claimed', pendingEntryId: 'synthetic_entry' });
    mem.seed('sanad_outbox/synthetic_entry', { convId, session: 'synthetic_session', gatewayConversationId: 'synthetic_gateway',
      kind: 'reply', text: 'Synthetic preview', ownerSeq: 1, createdAtMs: 1, turnKey: 'synthetic_turn', index: 0,
      status: 'queued', notBeforeMs: 1, attempts: 0, lease: null, preview: { numberHash, vacancyIds: ['synthetic_vacancy'] } });
    const ack = () => recordSanadAck({ db: mem.db, env, now: () => nowMs }, {
      session: 'synthetic_session', providerMessageId: 'synthetic_provider', level: 2, atMs: nowMs });
    const deps: DispatchDeps = { db: mem.db, env, now: () => nowMs, sleep: async () => {},
      runtimeFresh: async () => ({ enabled: true, killed: false, dryRun: mode === 'dry_run' }),
      claimSlot: async () => ({ allowed: true, reason: 'ok' }), recordSuccess: async () => {}, recordFailure: async () => {},
      send: async (_s, _a, _t, guard) => {
        assert(await guard());
        if (mode === 'rejected') throw Object.assign(new Error('synthetic rejection'), { status: 400 });
        if (mode === 'early_ack') await ack();
        return 'synthetic_provider';
      }, mirror: async () => {} };
    await dispatchSanadOutbox(deps);
    if (mode === 'ack') {
      assert.equal(mem.docs.get(`sanad_previews/${numberHash}`)?.status, 'claimed', 'server acceptance alone does not consume');
      await ack();
    }
    assert.equal(mem.docs.get(`sanad_previews/${numberHash}`)?.status,
      ['ack', 'early_ack', 'dry_run'].includes(mode) ? 'shown' : 'claimed', mode);
  }
  console.log('PASS preview commit, replay, delivery, cancellation, rejection and lease fences');
}
void main()
  .catch(error => { console.error(error); process.exitCode = 1; });
