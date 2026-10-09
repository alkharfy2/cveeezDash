import assert from 'node:assert/strict';
import { isChunkLoadError } from '../errors/chunk-load';
import { createClientErrorLimiter, sanitizeClientErrorReport } from '../errors/client-error-report';

function main() {
  const check = (name: string, fn: () => void) => {
    fn();
    console.log(`  ✓ ${name}`);
  };
  const body = {
    message: ' boom ', name: ' Error ', stack: ' trace ', componentStack: ' component ',
    path: ' /dashboard/whatsapp?secret=1#chat ', chunk: false,
  };

  check('recognises every chunk error signature and error name', () => {
    assert.equal(isChunkLoadError({ name: 'ChunkLoadError' }), true);
    for (const message of [
      'Loading chunk 123 failed', 'Loading chunk chat-panel_1 failed', 'Loading CSS chunk 5 failed',
      'Failed to fetch dynamically imported module', 'Importing a module script failed',
      'ERROR LOADING DYNAMICALLY IMPORTED MODULE',
    ]) assert.equal(isChunkLoadError(new Error(message)), true, message);
  });
  check('rejects ordinary errors and unrelated values', () => {
    for (const error of [null, undefined, 42, 'Loading chunk 1 failed', {}, { message: 123 },
      new Error('Network error'), new Error('Loading chunk failed')]) {
      assert.equal(isChunkLoadError(error), false);
    }
  });
  check('trims fields and removes queries and fragments', () => {
    assert.deepEqual(sanitizeClientErrorReport(body), {
      message: 'boom', name: 'Error', stack: 'trace', componentStack: 'component',
      path: '/dashboard/whatsapp', chunk: false,
    });
  });
  check('bounds every string field', () => {
    const report = sanitizeClientErrorReport({
      message: 'x'.repeat(501), name: 'x'.repeat(81), stack: 'x'.repeat(2001),
      componentStack: 'x'.repeat(2001), path: '/' + 'x'.repeat(2001), chunk: true,
    });
    assert.ok(report);
    for (const [key, length] of Object.entries({ message: 500, name: 80, stack: 2000, componentStack: 2000, path: 2000 })) {
      assert.equal(report[key as 'message' | 'name' | 'stack' | 'componentStack' | 'path'].length, length);
    }
  });
  check('rejects non-string fields, invalid bodies and non-boolean chunk flags', () => {
    for (const field of ['message', 'name', 'stack', 'componentStack', 'path']) {
      for (const value of [null, undefined, 42, {}, []]) {
        assert.equal(sanitizeClientErrorReport({ ...body, [field]: value }), null);
      }
    }
    for (const value of [null, undefined, [], 'error', 42]) assert.equal(sanitizeClientErrorReport(value), null);
    assert.equal(sanitizeClientErrorReport({ ...body, chunk: 'true' }), null);
    assert.equal(sanitizeClientErrorReport({ ...body, path: 'https://example.com/' }), null);
  });
  check('allows 20 reports per uid per rolling hour, then drops', () => {
    let at = 0;
    const allow = createClientErrorLimiter(() => at);
    for (let i = 0; i < 20; i++) assert.equal(allow('u1', '/inbox', `error ${i}`), true);
    assert.equal(allow('u1', '/inbox', 'overflow'), false);
    assert.equal(allow('u2', '/inbox', 'overflow'), true);
    at = 60 * 60 * 1000 - 1;
    assert.equal(allow('u1', '/inbox', 'overflow'), false);
    at++;
    assert.equal(allow('u1', '/inbox', 'error 0'), true);
  });
  check('dedupes path and message for 10 minutes without consuming quota', () => {
    let at = 0;
    const allow = createClientErrorLimiter(() => at);
    assert.equal(allow('u1', '/inbox', 'boom'), true);
    for (let i = 0; i < 25; i++) assert.equal(allow('u1', '/inbox', 'boom'), false);
    assert.equal(allow('u1', '/other', 'boom'), true);
    assert.equal(allow('u1', '/inbox', 'different'), true);
    at = 10 * 60 * 1000 - 1;
    assert.equal(allow('u1', '/inbox', 'boom'), false);
    at++;
    assert.equal(allow('u1', '/inbox', 'boom'), true);
  });
  check('caps tracked operators at 500 and reclaims expired entries', () => {
    let at = 0;
    const allow = createClientErrorLimiter(() => at);
    for (let i = 0; i < 500; i++) assert.equal(allow(`u${i}`, '/inbox', 'boom'), true);
    assert.equal(allow('extra', '/inbox', 'boom'), false);
    assert.equal(allow('u0', '/inbox', 'another'), true);
    at = 60 * 60 * 1000;
    assert.equal(allow('extra', '/inbox', 'boom'), true);
  });
}

main();
