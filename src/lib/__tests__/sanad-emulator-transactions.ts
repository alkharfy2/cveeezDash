import type { Firestore, ReadOnlyTransactionOptions, ReadWriteTransactionOptions, Transaction } from '@google-cloud/firestore';

const installed = new WeakSet<typeof Firestore>();

/** Test-only compatibility for the emulator's non-retryable spelling of an expired transaction. */
export function installEmulatorTransactionRetry(client: typeof Firestore): void {
  if (installed.has(client)) return;
  installed.add(client);
  const runTransaction = client.prototype.runTransaction;
  client.prototype.runTransaction = function<T>(this: Firestore,
    update: (transaction: Transaction) => Promise<T>,
    options?: ReadWriteTransactionOptions | ReadOnlyTransactionOptions): Promise<T> {
    if (options?.readOnly) return runTransaction.call(this, update, options) as Promise<T>;
    return runTransaction.call(this, (transaction: Transaction) => {
      const promise = update(transaction);
      // Preserve the SDK's validation of callbacks that fail to return a Promise.
      if (!(promise instanceof Promise)) return promise;
      return promise.catch((error: unknown) => {
        // Firestore 7.x retries INVALID_ARGUMENT only for "transaction has expired".
        // The emulator uses this different message when a read finds a closed ID.
        // Let the SDK roll back, back off and start a new attempt within its EXISTING
        // maxAttempts budget. Never rerun a suite or retry arbitrary invalid arguments.
        if (error instanceof Error && 'code' in error && error.code === 3
          && 'details' in error && error.details === 'Transaction is invalid or closed.') {
          console.warn('[sanad emulator] closed transaction read; using SDK transaction retry budget');
          throw Object.assign(new Error(error.message, { cause: error }), { code: 10 });
        }
        throw error;
      });
    }, options) as Promise<T>;
  };
}
