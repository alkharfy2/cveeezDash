import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { parseDogfoodIds, dogfoodMode, isDogfoodConversation } from '../sanad/dogfood';
import { actionEligibility, activationEligibility } from '../sanad/gateway/action-rules';
import { gmailMailSender } from '../sanad/gmail/sender';
import type { GmailConfig } from '../sanad/gmail/config';
import type { SanadMailMessage } from '../sanad/daily/sender';
import { dogfoodReasonText } from '../../components/whatsapp/chat-panel/sanad-reasons';

async function main() {
  assert.deepEqual([...parseDogfoodIds('  +20 100-000-0001 , , abc, 1234567, 12345678 ,201000000001 ')], ['201000000001', '12345678']);
  for (const value of [undefined, '', ' , +, words, 1234567 ']) {
    assert.equal(parseDogfoodIds(value).size, 0);
    assert.equal(dogfoodMode({ SANAD_DOGFOOD_IDS: value }), false);
  }
  const env = { SANAD_DOGFOOD_IDS: '+20 100 000 0001, 987654321012345' };
  assert(dogfoodMode(env));
  assert(isDogfoodConversation({ clientPhone: '+20 100-000-0001' }, env));
  assert(isDogfoodConversation({ clientPhone: '201999999999', clientLid: '987654321012345@lid' }, env));
  for (const c of [{}, { clientPhone: '201999999999' }, { clientLid: null }, { clientPhone: 201000000001 }]) {
    assert.equal(isDogfoodConversation(c, env), false);
  }
  assert.equal(isDogfoodConversation({ clientPhone: '201000000001' }, {}), false);
  console.log('✓ dogfood parsing normalises digits, drops short ids, deduplicates and matches phone or LID');

  const nowMs = 1_800_000_000_000;
  for (const mode of ['transfer_only', 'live']) for (const on of [false, true]) for (const role of ['admin', 'moderator']) {
    for (const staff of [false, true]) for (const dryRun of [false, true]) for (const action of ['transfer', 'return', 'activate'] as const) {
      const conversation = { channelNumberId: '99', channel: 'gateway', lastInboundAt: nowMs - 1000,
        clientPhone: staff ? '+201000000001' : '+201999999999',
        ...(action === 'return' ? { sanad: { owner: 'human', protected: true } } : {}) };
      const input = { conversation, allowlisted: true, mode, role, nowMs, runtime: { enabled: true, killed: false, dryRun } };
      const expected = on && role !== 'admin' ? { eligible: false, reasonIfNot: 'dogfood_admin_only' }
        : on && !staff ? { eligible: false, reasonIfNot: 'dogfood_not_staff' }
        : dryRun && role !== 'admin' ? { eligible: false, reasonIfNot: 'dry_admin_only' } : { eligible: true };
      for (const value of on ? [env.SANAD_DOGFOOD_IDS] : [undefined, '', ' , bad, 1234567 ']) {
        const args = { ...input, env: { SANAD_DOGFOOD_IDS: value } };
        const actual = action === 'activate' ? activationEligibility(args) : actionEligibility({ ...args, action });
        assert.deepEqual(actual, expected, JSON.stringify({ mode, on, role, staff, dryRun, action, value }));
      }
    }
  }
  console.log('✓ dogfood eligibility matrix covers both routing modes, roles, staff, dry runtime and empty-env no-op');
  assert.match(dogfoodReasonText('dogfood_admin_only')!, /الأدمن/);
  assert.match(dogfoodReasonText('dogfood_not_staff')!, /قائمة الفريق/);
  assert.equal(dogfoodReasonText('dry_admin_only'), null);
  console.log('✓ dogfood refusal reasons have shared Arabic inbox copy');

  const db = new Proxy({} as Firestore, { get() { throw new Error('unexpected database access'); } });
  const sender = gmailMailSender({ db, config: {} as GmailConfig, env });
  assert.deepEqual(await sender.preflight!('synthetic', 'live'), { ok: false, code: 'dogfood_live_scope' });
  assert.deepEqual(await sender.send('synthetic', { scope: 'live' } as SanadMailMessage,
    async () => { throw new Error('unexpected authorisation'); }), { result: 'aborted', code: 'dogfood_live_scope' });
  for (const e of [env, {}]) {
    const testSender = gmailMailSender({ db, config: {} as GmailConfig, env: e });
    assert.deepEqual(await testSender.preflight!('synthetic', 'test'), { ok: false, code: 'no_test_inbox' });
    assert.deepEqual(await testSender.send('synthetic', { applicationId: 'test', scope: 'test' } as SanadMailMessage,
      async () => true), { result: 'failed_definite', code: 'no_test_inbox' });
  }
  console.log('✓ dogfood Gmail refuses live scope before I/O and test scope still fails closed without an inbox');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
