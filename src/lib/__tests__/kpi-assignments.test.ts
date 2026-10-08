import assert from 'node:assert/strict';
import { buildTimeline, assignedAtFor, holderAt } from '../kpi/assignments';
import { computeEpisodes } from '../kpi/episodes';
const timeline = buildTimeline({
  assignmentLog: [{ to: 'a', at: 10 }, { to: 'AI', at: 40 }, { to: null, at: 50 }, { to: 'a', at: { toMillis: () => 30 } }, { to: 'bad', at: 'invalid' }],
  escalationHistory: [{ to: 'b', at: 20 }, { to: 'a', at: 30 }]
});
assert.deepEqual(timeline, [{ to: 'a', at: 10 }, { to: 'b', at: 20 }, { to: 'a', at: 30 }, { to: 'AI', at: 40 }, { to: null, at: 50 }]);
const assigned = assignedAtFor(timeline);
assert.equal(assigned('a', 10, 30), 30);
assert.equal(assigned('a', 10, 29), 10);
assert.equal(assigned('a', 11, 29), undefined);
assert.equal(assigned('b', 20, 20), 20);
assert.equal(holderAt(timeline, 9), undefined);
assert.equal(holderAt(timeline, 10), 'a');
assert.equal(holderAt(timeline, 29), 'b');
assert.equal(holderAt(timeline, 40), 'AI');
assert.equal(holderAt(timeline, 50), null);
assert.equal(holderAt([], 100), undefined);
const [episode] = computeEpisodes([
  { id: 'in', direction: 'inbound', atMs: 1, seenMs: 5, actor: 'unknown', textLength: 20, contentType: 'text' },
  { id: 'out', direction: 'outbound', atMs: 35, uid: 'a', actor: 'human', textLength: 20, contentType: 'text' }
], () => null, { assignedAtFor: assigned });
assert.equal(episode.clockStartMs, 30);
console.log('  ✓ assignment timeline merge, transfers, holder edges and reply clock');
