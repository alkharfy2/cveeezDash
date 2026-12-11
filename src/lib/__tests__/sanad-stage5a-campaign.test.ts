import './sanad-test-guard';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { Stage5Memory } from './sanad-stage5a-memory';

async function main() {
  const mem = new Stage5Memory(), require = createRequire(resolve('package.json'));
  const path = require.resolve(resolve('src/lib/firebase-admin.ts'));
  const original = require.cache[path];
  require.cache[path] = { id: path, filename: path, loaded: true,
    exports: { __esModule: true, getAdminDb: () => mem.db } } as NodeModule;
  try {
    const { loadGlobalExclusionSets } = require(resolve('src/lib/gateway/campaign-audience.ts')) as typeof import('../gateway/campaign-audience');
    // Each actual loader failure must propagate. None of the partial results may be cached.
    for (const source of ['broadcast_optouts', 'users', 'tasks']) {
      mem.failures.add(source);
      await assert.rejects(loadGlobalExclusionSets());
      mem.failures.delete(source);
    }
    mem.seed('broadcast_optouts/201000000001', { phone: '201000000001', optedOutAt: 100 });
    const complete = await loadGlobalExclusionSets();
    assert(complete.optOuts.has('ph:201000000001'), 'read after failures obtains complete exclusions');
    const { revalidateRecipient } = require(resolve('src/lib/gateway/campaign-engine.ts')) as typeof import('../gateway/campaign-engine');
    const recipient = { phone: '201000000002', address: '201000000002@c.us', conversationId: 'thread' } as Parameters<typeof revalidateRecipient>[0];
    const campaign = { id: 'synthetic' } as Parameters<typeof revalidateRecipient>[1];
    mem.failures.add('broadcast_optouts/201000000002');
    await assert.rejects(revalidateRecipient(recipient, campaign), /campaign_exclusions_unavailable/);
    mem.failures.clear(); mem.failures.add('gateway_conversations/thread');
    await assert.rejects(revalidateRecipient(recipient, campaign), /campaign_exclusions_unavailable/);
  } finally { if (original) require.cache[path] = original; else delete require.cache[path]; }

  const { sendCampaignReplacement } = require(resolve('src/lib/gateway/campaign-replacement.ts')) as typeof import('../gateway/campaign-replacement');
  const claims: string[] = [], sends: string[] = [];
  let allowed = true, firstAllowed = true;
  const input = { session: 'replacement', dailyCap: 20, minGapMs: 60_000, firstContact: true, firstContactCap: 3,
    beforeSend: async () => true, send: async (session: string) => { sends.push(session); return 'synthetic_message'; } };
  const deps = {
    claimNumberSendSlot: async (p: { session: string }) => { claims.push(`number:${p.session}`); return { allowed, reason: allowed ? 'ok' : 'halted' }; },
    claimFirstContactSlot: async (p: { session: string }) => { claims.push(`first:${p.session}`); return { allowed: firstAllowed, reason: firstAllowed ? 'ok' : 'cap' }; },
  } as unknown as NonNullable<Parameters<typeof sendCampaignReplacement>[1]>;
  assert.equal((await sendCampaignReplacement(input, deps)).sent, true);
  assert.deepEqual(claims, ['number:replacement', 'first:replacement']); assert.deepEqual(sends, ['replacement']);
  allowed = false;
  assert.equal((await sendCampaignReplacement(input, deps)).sent, false); assert.equal(sends.length, 1);
  allowed = true; firstAllowed = false;
  assert.equal((await sendCampaignReplacement(input, deps)).sent, false); assert.equal(sends.length, 1);
  firstAllowed = true;
  assert.equal((await sendCampaignReplacement({ ...input, beforeSend: async () => false }, deps)).sent, false);
  assert.equal(sends.length, 1);
  console.log('PASS stage5a campaign: exclusions propagate failures, cache completeness, direct rechecks and replacement slots');
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
