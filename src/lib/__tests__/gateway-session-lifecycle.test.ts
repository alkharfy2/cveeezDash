import './sanad-test-guard';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import * as crypto from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { reconcileGatewayWebhook, mergeGatewayWebhooks } from '../gateway/session-webhooks';
import { loadStage5bRoute } from './stage5b-route-fixture';

async function main() {
  const env = { WAHA_HOOK_URL: 'https://example.invalid/hook', WAHA_WEBHOOK_HMAC_KEY: 'synthetic-hook-key',
    SANAD_GATEWAY_SESSIONS: 'synthetic-session' };
  let config: Record<string, unknown> = { proxy: { server: 'proxy.invalid:8080', username: 'synthetic-user' },
    metadata: { marker: 'synthetic' }, noweb: { store: { enabled: true } }, webjs: { tags: ['synthetic'] },
    webhooks: [{ url: 'https://example.invalid/another', events: ['message'], custom: 'preserve' }] };
  let puts = 0;
  const api = (async (method: string, path: string, body?: unknown) => {
    assert.equal(path, '/api/sessions/synthetic-session');
    if (method === 'PUT') { puts++; config = (body as { config: Record<string, unknown> }).config; }
    return { ok: true, status: 200, data: { config } };
  }) as Parameters<typeof reconcileGatewayWebhook>[2];
  const before = structuredClone(config);
  assert.equal(await reconcileGatewayWebhook('synthetic-session', env, api), 'updated');
  assert.equal(puts, 1); assert.deepEqual(config.proxy, before.proxy); assert.deepEqual(config.noweb, before.noweb);
  assert.deepEqual(config.webjs, before.webjs); assert.deepEqual(config.metadata, before.metadata);
  assert.deepEqual((config.webhooks as unknown[])[0], (before.webhooks as unknown[])[0]);
  assert((config.webhooks as { events: string[] }[])[1].events.includes('message.ack'));
  assert.equal(await reconcileGatewayWebhook('synthetic-session', env, api), 'unchanged'); assert.equal(puts, 1);
  const hooks = config.webhooks as { events: string[]; url: string }[];
  hooks[1].events.reverse();
  assert.equal(await reconcileGatewayWebhook('synthetic-session', env, api), 'unchanged'); assert.equal(puts, 1);
  assert.throws(() => mergeGatewayWebhooks({ webhooks: 'invalid' }, env.WAHA_HOOK_URL!, 'synthetic', true), /invalid_webhooks/);

  let local = true, archived = false, failArchive = false, failDelete = false, throwDelete = false, failVerify = false, deleteCalls = 0;
  const db = { collection: () => ({ doc: () => ({ get: async () => ({ exists: local, data: () => ({ marker: 'synthetic' }) }) }) }),
    batch: () => ({ set() {}, delete() {}, commit: async () => {
      if (failArchive) throw new Error('synthetic archive failure'); archived = true; local = false;
    } }) };
  const auth = { requireCapability: async () => ({ uid: 'synthetic-admin' }), requireOperator: async () => ({ uid: 'synthetic-admin' }) };
  const handlers = loadStage5bRoute('src/app/api/waha/sessions/route.ts', {
    crypto: { ...crypto, default: crypto }, '@/lib/api-auth': auth, '@/lib/firebase-admin': { getAdminDb: () => db },
    'firebase-admin/firestore': { Timestamp }, '@/lib/sanad/gateway/config': { parseGatewaySessions: () => new Set() },
    '@/lib/gateway/waha-client': { wahaSessionApi: async (method: string) => {
      if (method === 'DELETE') { deleteCalls++; if (throwDelete) throw new Error('synthetic delete failure');
        return { ok: !failDelete, status: failDelete ? 503 : 204 }; }
      return { ok: failVerify, status: failVerify ? 200 : 404 };
    } },
  });
  const remove = () => handlers.DELETE(new NextRequest('http://localhost/api/waha/sessions?name=synthetic-session&force=1', { method: 'DELETE' }));
  for (const mode of ['failed-delete', 'thrown-delete', 'verification-failed', 'archive-failed', 'success']) {
    failDelete = mode === 'failed-delete'; throwDelete = mode === 'thrown-delete'; failVerify = mode === 'verification-failed';
    failArchive = mode === 'archive-failed'; local = true; archived = false;
    const res = await remove(), result = await res.json();
    assert.equal(result.ok, mode === 'success');
    assert.equal(result.wahaDeleted, ['archive-failed', 'success'].includes(mode));
    assert.equal(result.archived, mode === 'success'); assert.equal(local, mode !== 'success'); assert.equal(archived, mode === 'success');
  }
  assert.equal(deleteCalls, 5);

  let refreshed: string | null = null;
  const refresh = loadStage5bRoute('src/app/api/waha/sessions/refresh-webhook/route.ts', {
    '@/lib/api-auth': auth, '@/lib/firebase-admin': { getAdminDb: () => ({ collection: () => ({
      doc: () => ({ get: async () => ({ exists: true }) }), get: () => assert.fail('refresh must not enumerate sessions'),
    }) }) }, '@/lib/gateway/session-webhooks': { reconcileGatewayWebhook: async (name: string) => { refreshed = name; return 'unchanged'; } },
  }, env);
  assert.equal((await refresh.POST(new NextRequest('http://localhost/refresh', { method: 'POST' }))).status, 400);
  assert.equal(refreshed, null);
  assert.equal((await refresh.POST(new NextRequest('http://localhost/refresh', { method: 'POST',
    body: JSON.stringify({ name: 'synthetic-session' }) }))).status, 200);
  assert.equal(refreshed, 'synthetic-session');

  const order: string[] = [];
  let ackFails = false;
  const sessionRoute = loadStage5bRoute('src/app/api/sanad/gateway/session/route.ts', {
    '@/lib/api-auth': { requireOperator: async () => ({ role: 'admin', uid: 'synthetic-admin' }) },
    '@/lib/firebase-admin': { getAdminDb: () => ({}) }, '@/lib/sanad/config': {},
    '@/lib/sanad/gateway/config': { parseGatewaySessions: () => new Set(['synthetic-session']) },
    '@/lib/sanad/gateway/action-rules': {}, '@/lib/sanad/gateway/actions': { GatewayActionError: class extends Error { constructor(message: string, public status: number) { super(message); } } },
    '@/lib/sanad/gateway/inventory': { setGatewayMode: async () => { order.push('enroll'); } }, '@/lib/gateway/waha-client': {},
    '@/lib/gateway/session-webhooks': { reconcileGatewayWebhook: async () => { order.push('ack'); if (ackFails) throw new Error('synthetic ack failure'); } },
    '@/lib/sanad/redact': { sanadLog: { error() {} } },
  });
  const result = await sessionRoute.POST(new NextRequest('http://localhost/session', { method: 'POST',
    body: JSON.stringify({ action: 'set_mode', session: 'synthetic-session', mode: 'transfer_only' }) }));
  assert.equal(result.status, 200); assert.deepEqual(order, ['ack', 'enroll']);
  order.length = 0; ackFails = true;
  const failedEnrollment = await sessionRoute.POST(new NextRequest('http://localhost/session', { method: 'POST',
    body: JSON.stringify({ action: 'set_mode', session: 'synthetic-session', mode: 'transfer_only' }) }));
  assert.equal(failedEnrollment.status, 502); assert.deepEqual(order, ['ack'], 'failed ACK reconciliation cannot enable routing');
  console.log('PASS target/config-preserving refresh, no-op PUT suppression, enrollment ACK and independent deletion failures');
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
