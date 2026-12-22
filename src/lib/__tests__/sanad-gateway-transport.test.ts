import './sanad-test-guard';
import assert from 'node:assert/strict';
import http from 'node:http';
import { NextRequest } from 'next/server';
import { getApps } from 'firebase-admin/app';
import type { Firestore } from 'firebase-admin/firestore';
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
    const { wahaGetQr, wahaGetScreenshot, wahaListChats, wahaListChatOverviews, wahaFetchChatMessages,
      wahaSessionApi, fetchWahaMediaBytes, sendWahaText, sendWahaTextGuarded,
      sendWahaMedia, sendWahaFileGuarded } = await import('../gateway/waha-client');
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
      // Sanad transport must return the provider evidence without opening a shared-health write.
      for (const code of [463, 475]) {
        globalThis.fetch = async () => new Response(JSON.stringify({ error: { code },
          data: { cycleEnd: 1_900_000_000 } }), { status: 422 });
        const matches = (e: unknown) => (e as { providerCode?: number }).providerCode === code;
        await assert.rejects(sendWahaTextGuarded('s', '201001234567', 'test', async () => true, 'sanad'), matches);
        await assert.rejects(sendWahaFileGuarded('s', '201001234567', file, async () => true), matches);
        assert.equal(getApps().length, 0, 'Sanad rejection does not initialise a shared-health database');
      }
      // Source-level boundary: the only Sanad sendFile payload contains bytes and no URL key.
      const source = readFileSync('src/lib/gateway/waha-client.ts', 'utf8').split('export async function sendWahaFileGuarded')[1].split('function sleep')[0];
      assert(!/\burl\s*:/.test(source)); assert(/data: file\.data/.test(source));
      const bridge = readFileSync('src/lib/gateway/sanad-bridge.ts', 'utf8');
      assert(bridge.includes('sendFile: sendWahaFileGuarded')); assert(!bridge.includes('sendWahaMedia'));
      assert(bridge.includes("sendWahaTextGuarded(session, address, text, beforeSend, 'sanad')"));
      calls.length = 0;
      globalThis.fetch = async input => {
        calls.push(new URL(String(input)).pathname);
        return new Response(JSON.stringify({ id: 'guarded-test-id' }), { status: 200 });
      };
      assert.equal(await sendWahaText('s', '201001234567', 'test'), 'guarded-test-id');
      assert.deepEqual(calls, ['/api/sendSeen', '/api/startTyping', '/api/sendText', '/api/stopTyping']);
      // Headers arrive, but GET/media/POST bodies never finish. Acceptance must not be retried.
      const realTimer = globalThis.setTimeout;
      globalThis.setTimeout = ((handler: () => void, ms?: number) => realTimer(handler, Math.min(ms ?? 0, 20))) as typeof setTimeout;
      try {
        calls.length = 0;
        let cancelled = 0;
        globalThis.fetch = async input => {
          calls.push(new URL(String(input)).pathname);
          return new Response(new ReadableStream<Uint8Array>({ cancel() { cancelled++; } }), { status: 200 });
        };
        const withinDeadline = async <T>(operation: Promise<T>): Promise<T> => {
          let watchdog: ReturnType<typeof setTimeout> | undefined;
          try {
            return await Promise.race([operation, new Promise<never>((_, reject) => {
              watchdog = realTimer(() => reject(new Error('body outlived deadline')), 500);
            })]);
          } finally { clearTimeout(watchdog); }
        };
        const started = Date.now();
        assert.equal(await withinDeadline(wahaGetQr('s')), null);
        assert.equal(await withinDeadline(wahaGetScreenshot('s')), null);
        assert.deepEqual(await withinDeadline(wahaListChats('s')), []);
        assert.equal((await withinDeadline(wahaListChatOverviews('s'))).truncated, true);
        assert.deepEqual(await withinDeadline(wahaFetchChatMessages('s', 'synthetic@c.us')), []);
        assert.equal((await withinDeadline(wahaSessionApi('GET', '/api/version'))).data, null);
        assert.equal((await withinDeadline(wahaSessionApi('POST', '/api/synthetic'))).data, null);
        assert.equal(await withinDeadline(fetchWahaMediaBytes('s', 'stall', null, 'application/pdf', 100)), null);
        assert.equal(await withinDeadline(sendWahaFileGuarded('s', '201001234567', file, async () => true)), null);
        assert.equal(await withinDeadline(sendWahaText('s', '201001234567', 'test')), null);
        assert.equal(await withinDeadline(sendWahaMedia('s', '201001234567', 'image', 'https://example.invalid/image', 'image.png', 'image/png')), null);
        assert(Date.now() - started < 2000, 'all stalled bodies settle within their deadlines');
        assert.equal(calls.filter(path => path === '/api/sendFile').length, 1);
        assert.equal(calls.filter(path => path === '/api/sendText').length, 1);
        assert.equal(calls.filter(path => path === '/api/sendImage').length, 1);
        assert.equal(cancelled, calls.length, 'deadline and presence cleanup cancel every stream');
      } finally { globalThis.setTimeout = realTimer; }
      const { wahaSendError, normalizeReachoutTimelock, reachoutHoldUntil, persistReachoutTimelock } = await import('../gateway/waha-timelock');
      const deadline = '2026-12-01T00:00:00Z';
      const rejected = wahaSendError('sendText', 422, JSON.stringify({ error: { code: 463 },
        reachoutTimelock: { isActive: true, timeEnforcementEnds: deadline } }));
      assert.equal((rejected as Error & { providerCode: number }).providerCode, 463);
      for (const detail of ['error 463: temporarily restricted', JSON.stringify({ error: { status: 463 } })]) {
        assert.equal((wahaSendError('sendText', 422, detail) as Error & { providerCode: number }).providerCode, 463);
      }
      assert.deepEqual(normalizeReachoutTimelock({ reachoutTimelock: { isActive: true, timeEnforcementEnds: deadline } }),
        { isActive: true, endsAtMs: Date.parse(deadline) });
      for (const end of [Date.parse(deadline), Date.parse(deadline) / 1000, String(Date.parse(deadline) / 1000)]) {
        assert.deepEqual(normalizeReachoutTimelock({ me: { reachoutTimelock: { isActive: true, timeEnforcementEnds: end } } }),
          { isActive: true, endsAtMs: Date.parse(deadline) });
      }
      assert.equal(reachoutHoldUntil({ isActive: true, endsAtMs: null }, 1000), 301_000);
      assert.equal(reachoutHoldUntil({ isActive: true, endsAtMs: 1000 }, 1000), null);
      assert.equal(reachoutHoldUntil({ isActive: false, endsAtMs: 2000 }, 1000), null);
      const unknownDeadline = normalizeReachoutTimelock({ reachoutTimelock: { isActive: true, timeEnforcementEnds: 'invalid' } });
      assert.deepEqual(unknownDeadline, { isActive: true, endsAtMs: null });
      assert.equal(reachoutHoldUntil(unknownDeadline, 1000), 301_000, 'invalid deadlines keep a hold');
      // Identical provider responses write once; deadline changes and lifted holds still persist.
      let writes = 0, failWrite = false;
      const persisted: unknown[] = [];
      const db = {
        collection: (name: string) => ({ doc: (id: string) => ({ name, id }) }),
        runTransaction: async (callback: (tx: unknown) => Promise<void>) => {
          if (failWrite) throw new Error('synthetic write failure');
          await callback({
            get: async () => ({ data: () => ({}) }),
            set: (ref: { name: string }, value: { reachoutTimelock?: unknown }) => {
              if (ref.name === 'gateway_sessions') { writes++; persisted.push(value.reachoutTimelock); }
            },
          });
        },
      } as unknown as Firestore;
      const response = { me: { reachoutTimelock: { isActive: true, timeEnforcementEnds: 2000 } } };
      for (let i = 0; i < 2; i++) {
        await persistReachoutTimelock(db, 'memo-session', normalizeReachoutTimelock(response)!, 1000);
      }
      assert.equal(writes, 1, 'identical responses cause one write');
      response.me.reachoutTimelock.timeEnforcementEnds = 3000;
      await persistReachoutTimelock(db, 'memo-session', normalizeReachoutTimelock(response)!, 1000);
      assert.equal(writes, 2, 'a changed deadline causes a second write');
      response.me.reachoutTimelock.isActive = false;
      await persistReachoutTimelock(db, 'memo-session', normalizeReachoutTimelock(response)!, 1000);
      assert.equal(writes, 3, 'lifting a hold is persisted');
      assert.deepEqual(persisted.at(-1), { isActive: false, endsAtMs: 3_000_000 });
      failWrite = true;
      await assert.rejects(persistReachoutTimelock(db, 'memo-failed-session', unknownDeadline!, 1000), /synthetic write failure/);
      failWrite = false;
      await persistReachoutTimelock(db, 'memo-failed-session', unknownDeadline!, 1000);
      assert.equal(writes, 4, 'failed writes are retried rather than memoised');
      // Bridge catch boundary emits only the HMAC conversation ID and stable codes.
      const { logSanadBridgeFailure } = await import('../gateway/sanad-bridge');
      const previousPepper = process.env.SANAD_ID_PEPPER;
      process.env.SANAD_ID_PEPPER = 'transport-correlation-test-'.repeat(3);
      const { conversationIdFor } = await import('../sanad/funnel/ids');
      const rawConversation = 'gw__201001234567';
      const safeConversation = conversationIdFor('gateway', rawConversation);
      const lines: string[] = [], originalError = console.error;
      console.error = (...args: unknown[]) => { lines.push(args.join(' ')); };
      try { logSanadBridgeFailure(rawConversation); } finally {
        console.error = originalError;
        if (previousPepper === undefined) delete process.env.SANAD_ID_PEPPER; else process.env.SANAD_ID_PEPPER = previousPepper;
      }
      assert(lines.join().includes(safeConversation));
      assert(lines.join().includes('worker_failed') && lines.join().includes('worker_dispatch'));
      assert(!lines.join().includes('201001234567') && !lines.join().includes(rawConversation));
      // HOOK-5 boundary: these catches accept synthetic private errors but emit fixed codes only.
      const webhook = readFileSync('src/app/api/waha/webhook/route.ts', 'utf8');
      const { sanadLog } = await import('../sanad/redact');
      const codes = ['sanad_ack_failed', 'outbound_save_failed', 'inbound_save_failed', 'sanad_stop_cancel_failed',
        'sanad_duplicate_work_failed', 'session_status_update_failed'];
      const privateError = new Error('201001234567@c.us person@example.test https://example.test/file?token=private-bearer');
      lines.length = 0; console.error = (...args: unknown[]) => { lines.push(args.join(' ')); };
      try {
        for (const code of codes) {
          assert(webhook.includes(`sanadLog.error('waha-webhook', '${code}');`));
          try { throw privateError; } catch { sanadLog.error('waha-webhook', code); }
        }
      } finally { console.error = originalError; }
      const output = lines.join('\n');
      for (const code of codes) assert(output.includes(code));
      for (const value of ['201001234567', 'person@example.test', 'private-bearer', 'example.test']) assert(!output.includes(value));
      assert(!/console\.error\([^\n]*(?:Sanad|save error|session\.status update failed)/.test(webhook));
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
        assert.deepEqual(await response.json(), { pending: 0, recent: 0, conversations: 0, processed: 0, waiting: 0 });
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
