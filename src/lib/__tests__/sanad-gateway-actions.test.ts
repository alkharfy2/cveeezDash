import './sanad-test-guard';
import assert from 'node:assert/strict';
import { actionEligibility, activationEligibility, aliasesFromChatId, aliasesFromConversation, aliasesFromLidPair, liveModeReason,
  type ActionConversation } from '../sanad/gateway/action-rules';
import { gatewayIdentity } from '../sanad/gateway/identity';

const nowMs = 1_800_000_000_000, runtime = { enabled: true, killed: false, dryRun: true };
const fresh = { channelNumberId: '99', lastInboundAt: { seconds: nowMs / 1000 - 5 } };
function eligible(conversation: ActionConversation = fresh, action: 'transfer' | 'return' = 'transfer',
  extra: Partial<Parameters<typeof actionEligibility>[0]> = {}) {
  return actionEligibility({ conversation, action, allowlisted: true, mode: 'transfer_only', runtime, nowMs, role: 'admin', ...extra });
}
assert.equal(eligible().eligible, true);
// While dry, Sanad's replies are only recorded: only an admin (staff testing) may hand a chat to Sanad.
for (const action of ['transfer', 'return'] as const) {
  const c = action === 'return' ? { ...fresh, sanad: { owner: 'human', protected: true } } : fresh;
  assert.equal(eligible(c, action, { role: 'moderator' }).reasonIfNot, 'dry_admin_only');
  assert.equal(eligible(c, action, { role: 'moderator', runtime: { ...runtime, dryRun: false } }).eligible, true);
}
assert.equal(eligible({ ...fresh, sanad: { owner: 'human' } }).eligible, true);
assert.equal(eligible({ ...fresh, lastInboundAt: nowMs - 86_400_000 }).eligible, true);
for (const lastInboundAt of [null, nowMs - 86_400_001, nowMs + 1]) {
  assert.equal(eligible({ ...fresh, lastInboundAt }).reasonIfNot, 'inbound_too_old');
}
assert.equal(eligible({ ...fresh, sanad: { owner: 'sanad' } }).reasonIfNot, 'already_sanad');
for (const action of ['transfer', 'return'] as const) {
  const c = { ...fresh, sanad: { owner: 'human', protected: true } };
  assert.equal(eligible(c, action).eligible, true);
  assert.equal(eligible({ ...c, optedOut: true }, action).reasonIfNot, 'opted_out');
  assert.equal(eligible({ ...c, sanad: { ...c.sanad, stopped: true } }, action).reasonIfNot, 'sanad_stopped');
  assert.equal(eligible(c, action, { mode: 'off' }).reasonIfNot, 'session_off');
  assert.equal(eligible(c, action, { allowlisted: false }).reasonIfNot, 'session_not_allowed');
  assert.equal(eligible(c, action, { runtime: { ...runtime, enabled: false } }).reasonIfNot, 'runtime_disabled');
  assert.equal(eligible({ ...c, channel: 'cveeez' }, action).reasonIfNot, 'not_gateway');
}
assert.equal(eligible(fresh, 'return').reasonIfNot, 'not_handed_off');
assert.equal(eligible({ ...fresh, sanad: { owner: 'human', protected: false } }, 'return').eligible, false);
assert.equal(eligible({ ...fresh, lastInboundAt: null, sanad: { owner: 'human', protected: true } }, 'return').eligible, true);
assert.equal(eligible(fresh, 'transfer', { mode: 'live' }).eligible, true);
assert.deepEqual(aliasesFromChatId('201000000001@c.us'), [{ kind: 'phone', digits: '201000000001' }]);
assert.deepEqual(aliasesFromChatId({ _serialized: '123456@lid' }), [{ kind: 'lid', digits: '123456' }]);
for (const id of ['123@g.us', '123@newsletter', 'bad@c.us', '', null]) assert.deepEqual(aliasesFromChatId(id), []);
assert.deepEqual(aliasesFromLidPair({ lid: '123@lid', pn: '201000000001@c.us' }),
  [{ kind: 'lid', digits: '123' }, { kind: 'phone', digits: '201000000001' }]);
assert.deepEqual(aliasesFromConversation({ clientPhone: '+20 100 000 0001', clientLid: '123@lid' }),
  [{ kind: 'phone', digits: '201000000001' }, { kind: 'lid', digits: '123' }]);
assert.deepEqual(aliasesFromConversation({ clientPhone: null }), []);
assert.equal(liveModeReason(null, { ...runtime, dryRun: false }), 'inventory_incomplete');
assert.equal(liveModeReason({ status: 'running' }, runtime), 'inventory_incomplete');
assert.equal(liveModeReason({ status: 'complete' }, runtime), 'runtime_dry');
assert.equal(liveModeReason({ status: 'complete' }, { ...runtime, dryRun: false }), null);
assert.equal(liveModeReason({ status: 'complete', notes: ['lids_unavailable'] }, { ...runtime, dryRun: false }), 'inventory_lids_unavailable');
assert.equal(liveModeReason({ status: 'complete', notes: ['other_note'] }, { ...runtime, dryRun: false }), null);
assert.equal(gatewayIdentity('chat', { clientLid: '123@lid' }).numberKey, 'gw-lid:123');
assert.equal(gatewayIdentity('chat', { clientPhone: '+20100', clientLid: '123@lid' }).numberKey, 'gw:20100');
assert.equal(gatewayIdentity('chat', {}).chatKey, 'chat');
const activation = (extra: Partial<Parameters<typeof activationEligibility>[0]> = {}) =>
  activationEligibility({ conversation: fresh, allowlisted: true, mode: 'transfer_only', runtime, nowMs, role: 'admin', ...extra });
assert.equal(activation().eligible, true);
assert.equal(activation({ conversation: { ...fresh, sanad: { owner: 'sanad' } } }).eligible, true);
assert.equal(activation({ conversation: { ...fresh, lastInboundAt: nowMs - 7 * 86_400_000 } }).eligible, true);
for (const lastInboundAt of [null, nowMs + 1, nowMs - 7 * 86_400_000 - 1]) {
  assert.equal(activation({ conversation: { ...fresh, lastInboundAt } }).reasonIfNot, 'inbound_too_old');
}
assert.equal(activation({ role: 'moderator' }).reasonIfNot, 'dry_admin_only');
assert.equal(activation({ role: 'moderator', runtime: { ...runtime, dryRun: false } }).eligible, true);
assert.equal(activation({ mode: 'live' }).eligible, true);
assert.equal(activation({ mode: 'off' }).reasonIfNot, 'session_off');
assert.equal(activation({ allowlisted: false }).reasonIfNot, 'session_not_allowed');
assert.equal(activation({ runtime: { ...runtime, enabled: false } }).reasonIfNot, 'runtime_disabled');
assert.equal(activation({ conversation: { ...fresh, channel: 'cveeez' } }).reasonIfNot, 'not_gateway');
assert.equal(activation({ conversation: { ...fresh, optedOut: true } }).reasonIfNot, 'opted_out');
assert.equal(activation({ conversation: { ...fresh, sanad: { stopped: true } } }).reasonIfNot, 'sanad_stopped');
assert.equal(activation({ conversation: { ...fresh, sanad: { stage: 'erased' } } }).reasonIfNot, 'erased');
console.log('✓ Gateway moderator eligibility, alias extraction, shared identity and live-mode prerequisites');
