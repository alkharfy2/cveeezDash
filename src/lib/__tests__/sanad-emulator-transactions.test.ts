import './sanad-test-guard';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { Firestore, type ReadOnlyTransactionOptions, type ReadWriteTransactionOptions, type Transaction } from '@google-cloud/firestore';
import { installEmulatorTransactionRetry } from './sanad-emulator-transactions';

async function main() {
  // No RPCs: these exercise the real SDK transaction runner with read failures
  // injected at the callback boundary. Empty successful attempts have no commit RPC.
  installEmulatorTransactionRetry(Firestore);
  installEmulatorTransactionRetry(Firestore); // Installation must be idempotent.
  const db = new Firestore({ projectId: 'demo-transaction-retry', host: '127.0.0.1:1', ssl: false });
  const closed = () => Object.assign(new Error('3 INVALID_ARGUMENT: Transaction is invalid or closed.'), {
    code: 3, details: 'Transaction is invalid or closed.',
  });
  try {
    let attempts = 0;
    const value = await db.runTransaction(async () => {
      if (++attempts === 1) throw closed();
      return 'fresh attempt';
    });
    assert.equal(value, 'fresh attempt'); assert.equal(attempts, 2);

    for (const maxAttempts of [1, 2, 5]) {
      attempts = 0;
      const failure = closed();
      await assert.rejects(db.runTransaction(async () => { attempts++; throw failure; },
        maxAttempts === 5 ? undefined : { maxAttempts }), (error: unknown) => {
        assert(error instanceof Error && 'code' in error);
        assert.equal(error.code, 10); assert.equal(error.cause, failure);
        return true;
      });
      assert.equal(attempts, maxAttempts, 'must retain the SDK default/explicit attempt budget');
    }
    console.log('✓ closed-ID reads use the real SDK retries, preserve the cause and respect maxAttempts');

    const assertion = new assert.AssertionError({ message: 'real assertion failure' });
    for (const failure of [assertion,
      Object.assign(new Error('invalid query'), { code: 3, details: 'Invalid query.' }),
      Object.assign(new Error('Transaction is invalid or closed.'), { code: 9, details: 'Transaction is invalid or closed.' }),
      Object.assign(new Error('Transaction is invalid or closed.'), { code: 3 }),
    ]) {
      attempts = 0;
      await assert.rejects(db.runTransaction(async () => { attempts++; throw failure; }), error => error === failure);
      assert.equal(attempts, 1);
    }
    attempts = 0;
    await assert.rejects(db.runTransaction(async tx => {
      attempts++;
      tx.set(db.doc('invalid/read-after-write'), { value: 1 });
      await tx.get(db.doc('invalid/read-after-write'));
    }), /require all reads to be executed before all writes/);
    assert.equal(attempts, 1, 'a real SDK read-after-write error must still fail immediately');
    const invalidCallback = (() => 'missing Promise') as unknown as (tx: Transaction) => Promise<string>;
    await assert.rejects(db.runTransaction(invalidCallback), /You must return a Promise/);
    const readOnly: ReadOnlyTransactionOptions | ReadWriteTransactionOptions = { readOnly: true };
    attempts = 0;
    const failure = closed();
    await assert.rejects(db.runTransaction(async () => { attempts++; throw failure; }, readOnly), error => error === failure);
    assert.equal(attempts, 1);
    assert.equal(process.env.METADATA_SERVER_DETECTION, 'none');
    await assert.rejects(fetch('https://example.test'), /\[sanad L0 guard\] blocked non-loopback/);
    assert.throws(() => request('http://169.254.169.254'), /\[sanad L0 guard\] blocked non-loopback/);
    console.log('✓ assertions, other status/details and read-only transactions fail unchanged without retries');
  } finally {
    await db.terminate();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
