import './sanad-test-guard';
import assert from 'node:assert/strict';
import http from 'node:http';
import { NextRequest } from 'next/server';
import { getApps } from 'firebase-admin/app';
import { readFileSync } from 'node:fs';

async function main() {
  const paths: string[] = [];
  const server = http.createServer((req, res) => {
    assert.equal(req.headers['x-api-key'], 'test-key'); paths.push(req.url!);
    if (req.url?.includes('/missing.')) { res.writeHead(404); res.end(); }
    else if (req.url?.includes('/declared.')) { res.writeHead(200, { 'content-length': '100' }); res.end('small'); }
    else { res.writeHead(200); res.write('abc'); res.end('def'); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  process.env.WAHA_BASE_URL = `http://127.0.0.1:${address.port}`;
  process.env.WAHA_API_KEY = 'test-key';
  try {
    const { fetchWahaMediaBytes, sendWahaText, sendWahaTextGuarded, sendWahaFileGuarded } = await import('../gateway/waha-client');
    assert.equal(Buffer.from((await fetchWahaMediaBytes('session space', 'message/id', null, 'application/pdf', 6))!).toString(), 'abcdef');
    assert.equal(paths.at(-1), '/api/files/session%20space/message%2Fid.pdf');
    assert.equal(await fetchWahaMediaBytes('s', 'chunked', null, 'application/pdf', 4), null);
    assert.equal(await fetchWahaMediaBytes('s', 'declared', null, 'application/pdf', 4), null);
    assert.equal(await fetchWahaMediaBytes('s', 'missing', null, 'application/pdf', 100), null);
    await fetchWahaMediaBytes('s', 'file', 'https://example.invalid/cv.png', 'application/pdf', 6);
    assert.equal(paths.at(-1), '/api/files/s/file.png', 'payload URL is used for its extension only');
    // X2: a guarded abort still clears typing, and never reaches the sendText HTTP POST.
    const realFetch = globalThis.fetch, calls: string[] = [];
    globalThis.fetch = async input => {
      calls.push(new URL(String(input)).pathname);
      return new Response(JSON.stringify({ id: 'guarded-test-id' }), { status: 200 });
    };
    try {
      assert.deepEqual(await sendWahaTextGuarded('s', '201001234567', 'test', async () => {
        assert.deepEqual(calls, ['/api/sendSeen', '/api/startTyping']); return false;
      }), { aborted: true });
      assert.deepEqual(calls, ['/api/sendSeen', '/api/startTyping', '/api/stopTyping']);
      calls.length = 0;
      assert.equal(await sendWahaTextGuarded('s', '201001234567', 'test', async () => {
        assert.deepEqual(calls, ['/api/sendSeen', '/api/startTyping']); return true;
      }), 'guarded-test-id');
      assert.deepEqual(calls, ['/api/sendSeen', '/api/startTyping', '/api/sendText', '/api/stopTyping']);
      calls.length = 0;
      const file = { data: Buffer.from('%PDF-private').toString('base64'), filename: 'CV.pdf', mimetype: 'application/pdf', caption: 'سند' };
      let guarded = false, payload: Record<string, unknown> = {};
      globalThis.fetch = async (input, init) => {
        assert(guarded); calls.push(new URL(String(input)).pathname); payload = JSON.parse(String(init?.body));
        return new Response('non-JSON accepted body', { status: 200 });
      };
      assert.deepEqual(await sendWahaFileGuarded('s', '201001234567', file, async () => false), { aborted: true });
      assert.equal(calls.length, 0);
      assert.equal(await sendWahaFileGuarded('s', '201001234567', file, async () => { guarded = true; return true; }), null);
      assert.deepEqual(calls, ['/api/sendFile']);
      assert.deepEqual(payload.file, { data: file.data, filename: file.filename, mimetype: file.mimetype });
      assert(!('url' in (payload.file as object))); assert.equal(payload.caption, file.caption);
      globalThis.fetch = async () => new Response('rejected detail', { status: 422 });
      await assert.rejects(sendWahaFileGuarded('s', '201001234567', file, async () => true), /HTTP 422.*rejected detail/);
      // Source-level boundary: the only Sanad sendFile payload contains bytes and no URL key.
      const source = readFileSync('src/lib/gateway/waha-client.ts', 'utf8').split('export async function sendWahaFileGuarded')[1].split('function sleep')[0];
      assert(!/\burl\s*:/.test(source)); assert(/data: file\.data/.test(source));
      const bridge = readFileSync('src/lib/gateway/sanad-bridge.ts', 'utf8');
      assert(bridge.includes('sendFile: sendWahaFileGuarded')); assert(!bridge.includes('sendWahaMedia'));
      calls.length = 0;
      globalThis.fetch = async input => {
        calls.push(new URL(String(input)).pathname);
        return new Response(JSON.stringify({ id: 'guarded-test-id' }), { status: 200 });
      };
      assert.equal(await sendWahaText('s', '201001234567', 'test'), 'guarded-test-id');
      assert.deepEqual(calls, ['/api/sendSeen', '/api/startTyping', '/api/sendText', '/api/stopTyping']);
    } finally { globalThis.fetch = realFetch; }
    // No initialized Firebase app: reaching any Firestore path would fail instead of returning counts.
    assert.equal(getApps().length, 0);
    const { GET, POST } = await import('../../app/api/cron/sanad-gateway-tick/route');
    process.env.CRON_SECRET = 'test-secret';
    const request = (token?: string) => new NextRequest('http://localhost/api/cron/sanad-gateway-tick', {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    for (const call of [GET, POST]) {
      for (const token of [undefined, 'wrong']) assert.equal((await call(request(token))).status, 401);
      for (const [enabled, killed, sessions] of [['true', 'false', ''], ['false', 'false', 's'], ['true', 'true', 's']]) {
        process.env.SANAD_ENABLED = enabled; process.env.SANAD_KILL = killed; process.env.SANAD_GATEWAY_SESSIONS = sessions;
        const response = await call(request('test-secret')); assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { pending: 0, recent: 0, conversations: 0, processed: 0 });
        assert.equal(getApps().length, 0);
      }
    }
    delete process.env.CRON_SECRET;
    assert.equal((await GET(request('test-secret'))).status, 401);
    console.log('Passed bounded authenticated private media fetch and inert/authenticated tick');
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
