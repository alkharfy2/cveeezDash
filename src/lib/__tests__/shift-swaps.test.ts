import assert from 'node:assert/strict';
import { validateSwap, decideSwap, createSwapWorkflow, type Swap } from '../attendance/swaps';
const swap: Swap = { requesterUid: 'a', colleagueUid: 'b', ymd: '2026-10-10', requesterShift: 'morning', colleagueShift: 'evening', status: 'pending' };
validateSwap(swap, '2026-10-09', ['morning'], ['evening']);
for (const ymd of ['2026-10-09', '2026-10-08', '2026-10-24', '2026-02-30', 'bad']) assert.throws(() => validateSwap({ ...swap, ymd }, '2026-10-09', ['morning'], ['evening']));
validateSwap({ ...swap, ymd: '2026-10-23' }, '2026-10-09', ['morning'], ['evening']);
assert.throws(() => validateSwap({ ...swap, colleagueUid: 'a' }, '2026-10-09', ['morning'], ['evening']));
assert.throws(() => validateSwap(swap, '2026-10-09', [], ['evening']));
assert.throws(() => validateSwap(swap, '2026-10-09', ['evening'], ['morning']));
assert.throws(() => decideSwap(swap, 'a', 'accepted'));
assert.equal(decideSwap(swap, 'b', 'accepted').status, 'accepted');
assert.equal(decideSwap(swap, 'a', 'cancelled').status, 'cancelled');
assert.throws(() => decideSwap({ ...swap, status: 'accepted' }, 'b', 'declined'));
console.log('swap validation passed');

async function workflowTest() {
  const reads: string[] = [];
  const workflow = createSwapWorkflow({ today: () => '2026-10-09', scheduled: async (uid, ymd) => { reads.push(uid + ':' + ymd); return uid === 'a' ? ['morning'] : ['evening']; } });
  const result = await workflow(swap, 'b', 'accepted');
  assert.deepEqual(reads, ['a:2026-10-10', 'b:2026-10-10']);
  assert.equal(result.swap.status, 'accepted');
  assert.deepEqual(result.overrides, [{ uid: 'a', shift: 'evening' }, { uid: 'b', shift: 'morning' }]);
  await assert.rejects(workflow(swap, 'a', 'accepted'));
  await assert.rejects(workflow({ ...swap, ymd: '2026-10-24' }, 'b', 'accepted'));
  const off = createSwapWorkflow({ today: () => '2026-10-09', scheduled: async () => [] });
  await assert.rejects(off(swap, 'a', 'request'));
  assert.deepEqual((await workflow(swap, 'b', 'declined')).overrides, []);
  await assert.rejects(workflow(swap, 'b', 'request'));
  await assert.rejects(workflow(swap, 'b', 'cancelled'));
  await assert.rejects(workflow({ ...swap, status: 'accepted' }, 'b', 'accepted'));
  const changed = createSwapWorkflow({ today: () => '2026-10-09', scheduled: async () => ['night'] });
  await assert.rejects(changed(swap, 'b', 'accepted'), 'Recheck scheduling when accepting');
  const otherDay = createSwapWorkflow({ today: () => '2026-10-10', scheduled: async () => ['morning'] });
  await assert.rejects(otherDay(swap, 'b', 'accepted'), 'Expired pending requests cannot apply');
  console.log('DI workflow passed');
}
workflowTest().catch(e => { console.error(e); process.exitCode = 1; });
