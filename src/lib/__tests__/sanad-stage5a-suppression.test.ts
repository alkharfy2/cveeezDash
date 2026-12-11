import './sanad-test-guard';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { NextRequest } from 'next/server';
import { Stage5Memory } from './sanad-stage5a-memory';
import { evaluateSuppression } from '../gateway/suppression-policy';

async function main() {
  const mem = new Stage5Memory(), require = createRequire(resolve('package.json'));
  const saved = new Map<string, NodeModule | undefined>();
  const mock = (name: string, exports: Record<string, unknown>) => {
    const path = require.resolve(name.startsWith('src/') ? resolve(name) : name);
    if (!saved.has(path)) saved.set(path, require.cache[path]);
    require.cache[path] = { id: path, filename: path, loaded: true, exports: { __esModule: true, ...exports } } as NodeModule;
  };
  const phone = '201000000001', gateway = `session__${phone}`;
  const staff = { uid: 'mod', role: 'admin', name: 'Staff' };
  let sends = 0, uploads = 0;
  const sent = async () => { sends++; return 'synthetic_message'; };
  mock('src/lib/firebase-admin.ts', { getAdminDb: () => mem.db });
  mock('src/lib/whatsapp/conversations.ts', { getConversation: async (id: string, collection: string) => mem.snap(`${collection}/${id}`).data() ?? null });
  mock('src/lib/api-auth.ts', { requireOperator: async () => staff, requireTaskActorOrSecret: async () => staff });
  mock('src/lib/rate-limiter.ts', { rateLimit: () => null });
  mock('src/lib/gateway/save.ts', { saveGatewayOutboundMessage: async () => {} });
  mock('src/lib/whatsapp-firestore.ts', { saveOutboundMessage: async () => {} });
  mock('src/lib/brands/feature-guard.ts', { brandFeatureGuard: async () => null });
  mock('src/lib/sanad/safety/kill.ts', { readCustomerKill: async () => false });
  mock('src/lib/sanad/config.ts', { SANAD_RUNTIME_DOC: 'sanad_config/runtime', resolveSanadRuntime: () => ({ killed: false }) });
  mock('src/lib/gateway/waha-client.ts', {
    sendWahaText: sent,
    sendWahaTextGuarded: async (_s: string, _a: string, _t: string, guard: () => Promise<boolean>) => { await guard(); return sent(); },
    sendWahaMedia: async (...args: unknown[]) => { await (args[7] as { beforeSend?: () => Promise<void> } | undefined)?.beforeSend?.(); return sent(); },
  });
  const api = { sendTextMessage: sent, sendTemplateMessage: sent, sendImageMessage: sent, sendDocumentMessage: sent,
    sendInteractiveButtons: sent, sendReaction: sent, sendTypingIndicator: async () => {}, sendInteractiveList: sent,
    sendCtaUrlButton: sent, uploadMedia: async () => { uploads++; return 'synthetic_media'; }, sendMediaByIdMessage: sent };
  mock('src/lib/whatsapp-api.ts', api);
  mock('src/lib/whatsapp-sales-api.ts', Object.fromEntries(Object.entries(api).map(([name, value]) => ['sales' + name[0].toUpperCase() + name.slice(1), value])));
  mock('src/lib/r2.ts', { R2_PUBLIC_URL: 'https://media.invalid', R2_BUCKET: 'public', r2Client: { send: async () => { uploads++; } } });
  mock('src/lib/media-library.ts', { getMediaLibraryItem: async () => ({ r2Url: 'https://media.invalid/file.png', mimeType: 'image/png', name: 'image' }) });
  mock('firebase-admin/app', { getApps: () => [{}], initializeApp: () => ({}), cert: () => ({}) });
  mock('firebase-admin/auth', { getAuth: () => ({ verifyIdToken: async () => ({ uid: 'mod' }) }) });
  const firestore = require('firebase-admin/firestore');
  mock('firebase-admin/firestore', { ...firestore, getFirestore: () => mem.db });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/messages')) sends++;
    return new Response(JSON.stringify({ id: 'media', messages: [{ id: 'message' }] }), { status: 200 });
  };
  mock('src/lib/meta-retry.ts', { fetchMetaWithRetry: async (factory: () => Promise<Response>) => ({ ok: true, data: await (await factory()).json() }) });
  mem.seed('users/mod', { role: 'admin', name: 'Staff' });
  mem.seed('tasks/task', { clientPhone: phone });
  const base = { clientPhone: phone, channelNumberId: 'session', brandId: 'cveeez', channelNumberDisplay: 'test',
    assignedModerator: 'mod', isInServiceWindow: true, serviceWindowExpiresAt: Date.now() + 86_400_000 };
  const paths = ['waha/send', 'waha/send-media', 'whatsapp/task-send', 'whatsapp/send', 'whatsapp/send-sales',
    'whatsapp/upload-send', 'whatsapp/upload-send-sales', 'whatsapp/send-from-library', 'whatsapp/task-send-official'];
  const request = (label: string) => {
    const officialTask = label === 'whatsapp/task-send-official';
    const path = label.replace('task-send-official', 'task-send');
    const upload = path.includes('upload-send');
    if (upload) {
      const form = new FormData(); form.set('to', phone); form.set('mediaType', 'document');
      form.set('file', new File(['synthetic'], 'file.pdf', { type: 'application/pdf' }));
      return new NextRequest(`https://example.invalid/api/${path}`, { method: 'POST', body: form });
    }
    const body = path === 'waha/send-media' ? { conversationId: gateway, mediaUrl: 'https://media.invalid/item.png', mimeType: 'image/png', fileName: 'file.png' }
      : path === 'whatsapp/task-send' ? { taskId: 'task', conversationId: officialTask ? phone : gateway, text: 'synthetic' }
        : path === 'whatsapp/send-from-library' ? { mediaLibraryId: 'media', to: phone }
          : { to: phone, conversationId: gateway, type: 'text', content: { text: 'synthetic' } };
    return new NextRequest(`https://example.invalid/api/${path}`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer synthetic' }, body: JSON.stringify(body) });
  };
  try {
    const { recipientSuppression } = require(resolve('src/lib/gateway/suppression.ts')) as typeof import('../gateway/suppression');
    const { loadConversation } = require(resolve('src/lib/mcp/send-shared.ts')) as typeof import('../mcp/send-shared');
    const callbacks = new Map<string, (args: Record<string, unknown>) => Promise<{ isError?: boolean }>>();
    const server = { registerTool: (name: string, _schema: unknown, callback: (args: Record<string, unknown>) => Promise<{ isError?: boolean }>) => callbacks.set(name, callback) };
    const replies = require(resolve('src/lib/mcp/reply-tools.ts')) as typeof import('../mcp/reply-tools');
    const media = require(resolve('src/lib/mcp/media-tools.ts')) as typeof import('../mcp/media-tools');
    replies.registerReplyTools(server as unknown as Parameters<typeof replies.registerReplyTools>[0], 'admin');
    media.registerMediaSendTools(server as unknown as Parameters<typeof media.registerMediaSendTools>[0], 'admin');
    const shared = require(resolve('src/lib/mcp/send-shared.ts')) as typeof import('../mcp/send-shared');
    const { canAiAutoReply } = require(resolve('src/lib/whatsapp/ai-policy-gate.ts')) as typeof import('../whatsapp/ai-policy-gate');
    const previousGate = process.env.AI_GATE_MODE; process.env.AI_GATE_MODE = 'off';
    const barriers = [
      { sanad: { stopInboundAtMs: 100, owner: 'human', convId: 'synthetic' } },
      { campaignOptedOut: true, campaignOptedOutAt: 100 },
      { optedOut: true, optedOutAt: 100 },
      {},
    ];
    for (const [index, barrier] of barriers.entries()) {
      for (const reopened of [false, true]) {
        for (const collection of ['gateway_conversations', 'whatsapp_conversations', 'sales_whatsapp_conversations']) {
          mem.seed(`${collection}/${collection === 'gateway_conversations' ? gateway : phone}`, { ...base, ...barrier,
            lastInboundAt: reopened ? 101 : 100, serviceWindowExpiresAt: { toMillis: () => Date.now() + 86_400_000 } });
        }
        if (index === 3) mem.seed(`broadcast_optouts/${phone}`, { optedOutAt: 100 }); else mem.rows.delete(`broadcast_optouts/${phone}`);
        for (const path of paths) {
          sends = uploads = 0;
          mem.rows.delete(`gateway_media_throttle/${gateway}`);
          const { POST } = require(resolve(`src/app/api/${path.replace('task-send-official', 'task-send')}/route.ts`)) as { POST(req: NextRequest): Promise<Response> };
          const response = await POST(request(path));
          if (!reopened) {
            assert.equal(response.status, 409, `${path} barrier ${index}`);
            assert.equal((await response.json()).code, 'recipient_suppressed');
            assert.equal(sends, 0); assert.equal(uploads, 0);
          } else {
            assert.equal(response.status, 200, `${path} reopens after inbound ${index}`);
            assert.equal(sends, 1, `${path} reaches one transport`);
          }
        }
        const ai = await canAiAutoReply({ brand: 'cveeez', collection: 'gateway_conversations', conversationId: gateway,
          conversation: mem.rows.get(`gateway_conversations/${gateway}`)!, nowMs: Date.now() });
        assert.equal(ai.allowed, reopened, 'automated sales obeys suppression even when its normal policy gate is off');
        for (const channel of ['official', 'sales', 'gateway']) for (const tool of ['send_reply', 'send_media']) {
          shared.recentSends.length = 0; sends = 0;
          const result = await callbacks.get(tool)!({ channel, conversationId: channel === 'gateway' ? gateway : phone,
            message: 'synthetic', mediaLibraryId: 'media' });
          assert.equal(result.isError === true, !reopened, `${channel} MCP ${tool}`);
          assert.equal(sends, reopened ? 1 : 0);
        }
        if (index !== 0) {
          if (reopened) await loadConversation('gateway_conversations', gateway);
          else await assert.rejects(loadConversation('gateway_conversations', gateway), /العميل طلب إيقاف/);
        }
        assert.equal((await recipientSuppression({ collection: 'gateway_conversations', conversationId: gateway, campaign: true })).suppressed, true);
      }
    }
    if (previousGate === undefined) delete process.env.AI_GATE_MODE; else process.env.AI_GATE_MODE = previousGate;
    assert.equal(evaluateSuppression({ optedOut: true, lastInboundAt: Number.MAX_SAFE_INTEGER - 1 }).suppressed, true);
    assert.equal(evaluateSuppression({ optedOut: true, optedOutAt: { toMillis: () => NaN }, lastInboundAt: 1000 }).suppressed, true);
    assert.equal(evaluateSuppression({ lastInboundAt: 1000 }, [{}]).suppressed, true);
    assert.equal(evaluateSuppression({ optedOut: true, optedOutAt: 100, campaignOptedOut: true, campaignOptedOutAt: 200, lastInboundAt: 150 }).sinceMs, 200);
    mem.failures.add('broadcast_optouts');
    await assert.rejects(recipientSuppression({ to: phone }));
    console.log('PASS stage5a suppression: all route families, MCP shared sends, all four barriers, reopening, permanent campaign suppression and read failures');
  } finally {
    globalThis.fetch = realFetch;
    for (const [path, previous] of saved) { if (previous) require.cache[path] = previous; else delete require.cache[path]; }
  }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
