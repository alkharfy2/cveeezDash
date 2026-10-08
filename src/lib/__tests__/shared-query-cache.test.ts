import assert from 'node:assert/strict';
import { SharedQueryCache, type QueryChange } from '../server/shared-query-cache';

async function main() {
  let subscriptions = 0;
  let closures = 0;
  let receive!: (changes: QueryChange<number>[]) => void;
  let fail!: (error: Error) => void;
  const cache = new SharedQueryCache<number>({
    subscribe(next, error) {
      subscriptions++;
      receive = next;
      fail = error;
      return () => { closures++; };
    },
  });

  const first = cache.read();
  const simultaneous = cache.read();
  assert.equal(subscriptions, 1, 'concurrent viewers share the initial query');
  let resolved = false;
  first.then(() => { resolved = true; });
  await Promise.resolve();
  assert.equal(resolved, false, 'no partial initial results are exposed');
  receive(Array.from({ length: 1_000 }, (_, id) => ({ type: 'added' as const, id: `${id}`, value: id })));
  const initial = await first;
  assert.equal((await simultaneous).size, 1_000);
  receive([{ type: 'modified', id: '1', value: 99 }, { type: 'removed', id: '2' }]);
  const changed = await cache.read();
  assert.equal(changed.get('1'), 99);
  assert.equal(changed.has('2'), false);
  assert.equal(initial.get('1'), 1, 'a response snapshot remains stable after future changes');
  assert.equal(subscriptions, 1, 'polling never starts another full query');

  // An offline/delayed writer can add an old timestamp: a live query still sees it.
  receive([{ type: 'added', id: 'late-event', value: -10 }]);
  assert.equal((await cache.read()).get('late-event'), -10);
  const obsoleteCallback = receive;
  fail(new Error('connection failed'));
  assert.equal(closures, 1);
  const retry = cache.read();
  assert.equal(subscriptions, 2);
  obsoleteCallback([{ type: 'added', id: 'obsolete', value: 0 }]);
  receive([]);
  assert.equal((await retry).size, 0, 'empty initial snapshots resolve; failed streams leave no stale data');
  cache.dispose();
  assert.equal(closures, 2);

  const throwing = new SharedQueryCache({ subscribe() { throw new Error('startup failed'); } });
  await assert.rejects(throwing.read(), /startup failed/);
  throwing.dispose();

  const synchronousFailure = new SharedQueryCache({
    subscribe(_next, error) { error(new Error('initial denied')); return () => { closures++; }; },
  });
  await assert.rejects(synchronousFailure.read(), /initial denied/);
  synchronousFailure.dispose();

  let idleClosures = 0;
  const idle = new SharedQueryCache<number>({
    idleMs: 10,
    subscribe(next) { next([]); return () => { idleClosures++; }; },
  });
  await idle.read();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(idleClosures, 1, 'queries unsubscribe after the last viewer leaves');
  await idle.read();
  idle.dispose();
  assert.equal(idleClosures, 2, 'reading after idle starts a fresh complete query');

  const timeout = new SharedQueryCache({ startupTimeoutMs: 10, subscribe() { return () => {}; } });
  // Keep the test process alive; production timeout timers intentionally use unref().
  const keepAlive = setTimeout(() => {}, 100);
  try { await assert.rejects(timeout.read(), /timed out/); }
  finally { clearTimeout(keepAlive); timeout.dispose(); }
  console.log('PASS shared query cache: initial readiness, shared queries, updates/deletes, late events, errors, idle cleanup, timeout');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
