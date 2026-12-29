import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { isSanadHandling } from '../inbox/current-owner';
import { FEED_LIMIT, inboxFeed } from '../server/inbox-feed';
import { hasBought } from '../whatsapp/pipeline-stage';

assert.equal(hasBought({ ownerLocked: true }), true);
assert.equal(hasBought({ tags: ['purchased'] }), true);
assert.equal(hasBought({ tags: ['completed'] }), true);
assert.equal(hasBought({ ownerLocked: true, stageOverride: 'lost' }), false);
assert.equal(hasBought({ tags: ['purchased', 'completed'], stageOverride: 'lost' }), false);
assert.equal(hasBought({}), false);
console.log('✓ Buyer detection covers locks, tags, refunds and plain conversations');

assert.equal(isSanadHandling({ sanad: { owner: 'sanad' } }), true);
assert.equal(isSanadHandling({ sanad: { owner: 'human' } }), false);
assert.equal(isSanadHandling({}), false);
console.log('✓ Only conversations still handled by Sanad are hidden');

async function checkFeeds(sessions: string, expected: string[]) {
  const calls: unknown[][] = [];
  const db = () => ({
    collection(name: string) {
      assert.equal(name, 'gateway_conversations');
      return {
        where(...args: unknown[]) { calls.push(args); return this; },
        orderBy(...args: unknown[]) { calls.push(args); return this; },
        limit(count: number) { calls.push([count]); return this; },
        onSnapshot(next: (snapshot: { docChanges(): never[] }) => void) {
          next({ docChanges: () => [] });
          return () => {};
        },
      };
    },
  }) as unknown as Firestore;

  process.env.SANAD_GATEWAY_SESSIONS = sessions;
  const main = inboxFeed(db, 'gateway');
  const team = inboxFeed(db, 'gateway_team');
  try {
    assert.notEqual(main, team);
    await main.full();
    assert.deepEqual(calls, [['lastMessageAt', 'desc'], [FEED_LIMIT]]);
    calls.length = 0;
    await team.full();
    assert.deepEqual(calls, [
      ['lastMessageAt', 'desc'],
      ...(expected.length ? [['channelNumberId', 'not-in', expected]] : []),
      [FEED_LIMIT],
    ]);
    console.log(expected.length
      ? '✓ Separate team feed excludes configured sessions and leaves gateway unfiltered'
      : '✓ Empty session list leaves both gateway queries unfiltered');
  } finally {
    main.close();
    team.close();
  }
}

async function run() {
  const previous = process.env.SANAD_GATEWAY_SESSIONS;
  try {
    await checkFeeds('one, two,one', ['one', 'two']);
    await checkFeeds('', []);
  } finally {
    if (previous === undefined) delete process.env.SANAD_GATEWAY_SESSIONS;
    else process.env.SANAD_GATEWAY_SESSIONS = previous;
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
