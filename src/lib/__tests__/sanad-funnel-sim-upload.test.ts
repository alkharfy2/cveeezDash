import './sanad-test-guard';
import assert from 'node:assert/strict';
import { withSimUploadCleanup } from '../sanad/funnel/sim-api';
import { sanadLog } from '../sanad/redact';

async function main(): Promise<void> {
  // G8: every unsuccessful status is cleaned up before the simulator can respond.
  for (const status of ['busy', 'duplicate', 'disabled', 'future-status']) {
    const order: string[] = [];
    const result = { status };
    assert.equal(await withSimUploadCleanup('request-file', async () => { order.push('turn'); return result; }, async fileId => {
      assert.equal(fileId, 'request-file'); order.push('purge'); await Promise.resolve(); order.push('cleaned');
    }), result);
    assert.deepEqual(order, ['turn', 'purge', 'cleaned']);
  }
  let purges = 0;
  const purge = async () => { purges++; };
  const ok = { status: 'ok', replies: [] };
  assert.equal(await withSimUploadCleanup('request-file', async () => ok, purge), ok);
  assert.equal(purges, 0, 'successful turns retain their own upload lifecycle');
  const failure = new Error('turn failed');
  await assert.rejects(withSimUploadCleanup('request-file', async () => { throw failure; }, purge), error => error === failure);
  assert.equal(purges, 1, 'thrown turns purge the upload');
  for (const fileId of [undefined, '']) {
    await withSimUploadCleanup(fileId, async () => ({ status: 'disabled' }), purge);
    await assert.rejects(withSimUploadCleanup(fileId, async () => { throw failure; }, purge), error => error === failure);
  }
  assert.equal(purges, 1, 'requests without a stored file need no cleanup');
  const cleanupFailure = async () => { throw new Error('cleanup failed'); };
  assert.deepEqual(await withSimUploadCleanup('request-file', async () => ({ status: 'busy' }), cleanupFailure), { status: 'busy' });
  await assert.rejects(withSimUploadCleanup('request-file', async () => { throw failure; }, cleanupFailure), error => error === failure);
  sanadLog.info('test', 'G8 simulator uploads clean up all non-ok and throwing turns before responding');
}
main().catch(error => { sanadLog.error('test', 'Simulator upload cleanup failed', error); process.exitCode = 1; });
