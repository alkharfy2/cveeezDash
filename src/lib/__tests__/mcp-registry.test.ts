import './sanad-test-guard';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { SENSITIVE_PROFILE_FIELDS, profileDiff, profileRequiresReason } from '../access/profile';
import { MCP_COLLECTIONS, assertFieldsWritable, assertPathAllowed, assertReadable, assertWritable, getCollectionMeta } from '../mcp/registry';
import type { DocumentSnapshot } from 'firebase-admin/firestore';

const added = [
  'orders', 'items', 'brand_forms', 'inventory', 'inventory_movements',
  'money_events', 'money_allocations', 'refunds', 'payment_evidence',
  'ledger_reconciliation', 'ledger_health', 'receivable_closes',
  'payroll_statements', 'kpi_cycle', 'kpi_daily', 'kpi_policy', 'kpi_manual',
  'kpi_manual_versions', 'kpi_sale_reviews', 'staff_assessments', 'staff_assessment_heads',
  'reply_events', 'presence_minutes', 'leave_requests', 'shift_swaps', 'shift_overrides',
  'audit_log', 'distribution_state', 'pr_contacts',
] as const;
const excluded = [
  'brand_secrets', 'service_credentials', 'cron_locks', 'rateLimits', 'funnel_locks',
  'pr_entity_locks', 'kpi_cursor', 'client_errors', 'academy_attempts_archive',
  'gateway_sessions_archive', 'ai_night_activity', 'broadcast_optouts_history',
  'conversation_score_settings', 'course_results', 'courses', 'employees', 'admins',
  'settings', 'history', 'events', 'versions',
  'mcp_oauth_clients', 'mcp_oauth_codes', 'mcp_oauth_tokens',
] as const;
const sanad = [
  'sanad_budget', 'sanad_alerts', 'sanad_config', 'sanad_postings', 'sanad_employers',
  'sanad_employer_alias', 'sanad_vacancy_rounds', 'sanad_vacancies', 'sanad_searches',
  'sanad_seats', 'sanad_config_audit',
  'sanad_alloc_vacancy', 'sanad_alloc_employer', 'sanad_alloc_inbox', 'sanad_alloc_customer_day',
  'sanad_alloc_runs', 'sanad_job_briefs',
] as const;
const sanadPrivate = [
  'sanad_subscriptions', 'sanad_activations', 'sanad_allocations',
  'sanad_waitlist', 'sanad_files', 'sanad_file_subjects', 'sanad_review_accesses',
] as const;

async function main() {
  const users = getCollectionMeta('users');
  assert(users);
  const locks = users.lockedFields ?? [];
  for (const field of SENSITIVE_PROFILE_FIELDS) {
    assert(locks.includes(field), `users must lock ${field}`);
    assert(profileRequiresReason({ [field]: null }));
    assert.throws(() => profileDiff({}, { [field]: 'changed' }), RangeError);
  }
  for (const field of ['role', 'isActive', 'allowedBrands', 'customPercentage', 'fixedSalary', 'salaryType', 'email', 'uid', 'payrollPolicyEffectiveFrom', 'archivedAt']) {
    assert(locks.includes(field), `users must retain/lock ${field}`);
  }
  assert.equal(locks.length, new Set(locks).size, 'user locks must be deduplicated');
  for (const field of locks) assert(users.keyFields[field], `describe locked user field ${field}`);
  for (const field of ['grants', 'presetId', 'revokes', 'payrollPolicyEffectiveFrom', 'archivedAt']) {
    assert.throws(() => assertFieldsWritable(users, { [field]: [] }), /can never be written via MCP/);
  }
  assert.doesNotThrow(() => assertFieldsWritable(users, { name: 'Employee' }));
  assert(!profileRequiresReason({ email: 'new@example.com', name: 'Employee' }));
  assert.deepEqual(profileDiff({ name: 'Employee' }, { name: 'Employee' }), {});

  for (const name of added) {
    const meta = assertReadable(name);
    assert.equal(meta.readable, true, name);
    assert.equal(meta.write, 'locked', name);
    assert(meta.lockReason?.trim(), `${name} needs a concrete write lock reason`);
    assert(meta.defaultOrderBy, `${name} needs a default order`);
    assert.throws(() => assertWritable(name), /write-locked via MCP/);
  }
  const items = getCollectionMeta('items');
  assert.equal(items?.scope, 'sub');
  assert.equal(items?.pattern, 'brand_catalog/{brandId}/items');
  assert(!MCP_COLLECTIONS.some(meta => meta.name === 'items' && meta.scope === 'top'));
  assert.equal(getCollectionMeta('brand_catalog'), undefined, 'no parent-document writer exists');
  for (const name of excluded) assert.equal(getCollectionMeta(name), undefined, name);
  assert(!MCP_COLLECTIONS.some(meta => meta.name.startsWith('mcp_oauth_')));
  assert.equal(new Set(MCP_COLLECTIONS.map(meta => meta.name)).size, MCP_COLLECTIONS.length);

  const sanadEntries = MCP_COLLECTIONS.filter(meta => meta.name.startsWith('sanad_'));
  assert.deepEqual(sanadEntries.map(meta => meta.name).sort(), [...sanad, ...sanadPrivate].sort(), 'register Sanad policy explicitly');
  assert.deepEqual(sanadEntries.filter(meta => meta.readable).map(meta => meta.name).sort(), [...sanad].sort(), 'expose only operational Sanad collections');
  for (const meta of sanadEntries) {
    const privateCustomerData = meta.sensitivity.includes('PII');
    if (privateCustomerData) assert.throws(() => assertReadable(meta.name), /never readable via MCP/);
    else assert.equal(assertReadable(meta.name), meta);
    assert.equal(meta.scope, 'top', meta.name);
    assert.equal(meta.readable, !privateCustomerData, meta.name);
    assert.equal(meta.write, 'locked', meta.name);
    assert(meta.lockReason?.trim(), `${meta.name} needs a concrete write lock reason`);
    const sensitivity = ['sanad_subscriptions', 'sanad_activations'].includes(meta.name) ? ['FIN', 'PII']
      : ['sanad_files', 'sanad_file_subjects', 'sanad_waitlist', 'sanad_allocations', 'sanad_review_accesses'].includes(meta.name) ? ['PII'] : ['INT'];
    assert.deepEqual(meta.sensitivity, sensitivity, meta.name);
    assert(meta.defaultOrderBy, `${meta.name} needs a default order`);
    if (meta.defaultOrderBy !== '__name__') assert(meta.keyFields[meta.defaultOrderBy], `${meta.name}: describe the ordering field`);
    assert.throws(() => assertWritable(meta.name), privateCustomerData ? /never readable via MCP/ : /write-locked via MCP/);
  }
  assert.equal(getCollectionMeta('reservations'), undefined, 'budget reservation subcollections stay unexposed');
  assert(!MCP_COLLECTIONS.some(meta => meta.name.startsWith('sanad_oauth')));
  for (const name of ['sanad_oauth', 'sanad_oauth_tokens', 'sanad_oauth_', 'sanad_oauth_gmail_tokens']) {
    assert.equal(getCollectionMeta(name), undefined, name);
    for (const guard of [assertReadable, assertWritable]) {
      assert.throws(() => guard(name), /Sanad's OAuth\/token credential store.*never readable or writable through MCP/, name);
    }
  }

  const registrySource = readFileSync('src/lib/mcp/registry.ts', 'utf8');
  const top = MCP_COLLECTIONS.filter(meta => meta.scope === 'top').length;
  const subPaths = MCP_COLLECTIONS.filter(meta => meta.scope === 'sub').length + 2; // Shared notes span three parents.
  assert(registrySource.includes(`${top + subPaths} live Firestore paths`));
  assert(registrySource.includes(`${top} top-level + ${subPaths} subcollection`));
  assert(registrySource.includes(`by ${MCP_COLLECTIONS.length} entries`));
  console.log('✓ sensitive user locks, read-only dashboard/Sanad coverage, OAuth exclusions, nested redaction and registry counts');

  for (const collection of ['sanad_oauth_tokens', 'sanad_oauth_custom', 'mcp_oauth_tokens', 'mcp_oauth_codes', 'mcp_oauth_clients']) {
    for (const path of [`${collection}/u`, `tasks/t/${collection}/u`]) assert.throws(() => assertPathAllowed(path), /OAuth/);
    assert.doesNotThrow(() => assertPathAllowed(`tasks/${collection}/notes/n`), 'document ids are not collection segments');
  }

  // Replace the initializer before loading tools so regressions cannot reach a real database.
  const require = createRequire(resolve('package.json'));
  const adminPath = require.resolve(resolve('src/lib/firebase-admin.ts'));
  require(adminPath);
  const adminModule = require.cache[adminPath]!;
  const originalExports: unknown = adminModule.exports;
  const calls: string[] = [];
  const blockedPath = 'sanad_oauth_tokens/u/notes/private';
  const allowedPath = 'tasks/t/notes/public';
  const snapshot = (path: string) => ({ id: path.split('/').at(-1), ref: { path }, get: () => undefined, data: () => ({ text: path === blockedPath ? 'never expose' : 'public' }) });
  const query = {
    limit() { calls.push('limit'); return this; },
    async get() { calls.push('get'); return { docs: [snapshot(blockedPath), snapshot(allowedPath)], size: 2 }; },
  };
  const db = {
    collection(path: string) { calls.push(`collection:${path}`); throw new Error('unexpected collection access'); },
    doc(path: string) { calls.push(`doc:${path}`); throw new Error('unexpected document access'); },
    collectionGroup(path: string) { calls.push(`group:${path}`); return query; },
  };
  // Keep one exports object: loaded modules retain it when later fixtures switch databases.
  let activeDb: unknown = db;
  adminModule.exports = { getAdminDb: () => { calls.push('db'); return activeDb; } };
  try {
    // Load serialization (and its Sanad policy dependency) only after installing the fake.
    const { docToJson } = require(resolve('src/lib/mcp/serialize.ts')) as typeof import('../mcp/serialize');
    // Top-level redaction must hide whole containers, including nested credentials and private URLs.
    for (const [name, fields] of [
      ['audit_log', ['before', 'after', 'changes']],
      ['payment_evidence', ['payload']],
      ['staff_assessments', ['details']],
      ['pr_contacts', ['agreement', 'agreementHistory']],
    ] as const) {
      const data = Object.fromEntries(fields.map(field => [field, { nested: [{ accessToken: 'credential', url: 'https://example.com/?token=credential' }] }]));
      const snapshot = { id: 'row', ref: { path: `${name}/row` }, data: () => ({ ...data, action: 'kept' }) } as unknown as DocumentSnapshot;
      const redacted = docToJson(snapshot, getCollectionMeta(name));
      for (const field of fields) assert.equal(redacted[field], '[redacted]', `${name}.${field}`);
      assert.equal(redacted.action, 'kept');
      assert(!JSON.stringify(redacted).includes('credential'));
    }
    type Result = { isError?: boolean; content: { text: string }[] };
    const tools = new Map<string, (args: Record<string, unknown>) => Promise<Result>>();
    const server = { registerTool(name: string, _definition: unknown, callback: (args: Record<string, unknown>) => Promise<Result>) { tools.set(name, callback); } };
    const generic = require(resolve('src/lib/mcp/generic-tools.ts')) as typeof import('../mcp/generic-tools');
    const reads = require(resolve('src/lib/mcp/read-tools.ts')) as typeof import('../mcp/read-tools');
    generic.registerGenericTools(server as unknown as Parameters<typeof generic.registerGenericTools>[0], 'admin');
    reads.registerReadTools(server as unknown as Parameters<typeof reads.registerReadTools>[0]);
    const rejected = [
      ['read_document', { collection: 'notes', id: 'n', parentPath: 'sanad_oauth_tokens/u' }],
      ['read_document', { collection: 'notes', id: 'n', parentPath: 'tasks/t/mcp_oauth_tokens/u' }],
      ['read_collection', { collection: 'notes', parentPath: 'sanad_oauth_tokens/u' }],
      ['describe_collection', { collection: 'notes', parentPath: 'sanad_oauth_tokens/u' }],
      ['read_collection', { collection: 'tasks', cursor: 'sanad_oauth_tokens/u' }],
      ['query_collection', { collection: 'notes', cursor: 'mcp_oauth_tokens/u' }],
      ['query_collection', { collection: 'notes', cursor: 'sanad_oauth_tokens/u', countOnly: true }],
      ['create_document', { collection: 'notes', parentPath: 'sanad_oauth_tokens/u', data: { text: 'x' } }],
      ['create_document', { collection: 'tasks', id: 't/sanad_oauth_tokens/u', data: { clientName: 'x' } }],
      ['update_document', { collection: 'notes', id: 'n', parentPath: 'sanad_oauth_tokens/u', data: { text: 'x' } }],
      ['soft_delete_document', { collection: 'notes', id: 'n', parentPath: 'sanad_oauth_tokens/u' }],
      ['restore_document', { collection: 'notes', id: 'n', parentPath: 'sanad_oauth_tokens/u' }],
      ['get_task', { taskId: 't/sanad_oauth_tokens/u' }],
      ['get_conversation', { channel: 'official', conversationId: 't/sanad_oauth_tokens/u' }],
    ] as const;
    for (const [name, args] of rejected) {
      calls.length = 0;
      const result = await tools.get(name)!({ ...args });
      assert.equal(result.isError, true, name);
      assert.deepEqual(calls, [], `${name}: reject before Firestore access`);
    }
    for (const name of ['read_collection', 'query_collection', 'describe_collection']) {
      calls.length = 0;
      const result = await tools.get(name)!({ collection: 'notes' });
      assert.equal(result.isError, undefined, name);
      assert(!JSON.stringify(result).includes('never expose'), name);
      assert(!JSON.stringify(result).includes(blockedPath), name);
      const data = JSON.parse(result.content[0].text) as { items?: unknown[]; sampledDocs?: number };
      if (name === 'describe_collection') assert.equal(data.sampledDocs, 1);
      else assert.equal(data.items?.length, 1);
    }
    await testSanadBoundary(require, nextDb => { activeDb = nextDb; });
  } finally { adminModule.exports = originalExports; }
}
async function testSanadBoundary(require: ReturnType<typeof createRequire>, useDb: (db: unknown) => void) {
  type Row = Record<string, unknown>;
  type Result = { isError?: boolean; content: { text: string }[] };
  interface FakeSnapshot {
    id: string; ref: FakeRef; exists: boolean;
    data(): Row | undefined;
    get(field: string): unknown;
  }
  interface FakeRef {
    id: string; path: string;
    get(): Promise<FakeSnapshot>;
    collection(name: string): FakeQuery;
    set(data: Row, options?: { merge?: boolean }): Promise<void>;
    create(data: Row): Promise<void>;
  }
  interface FakeQuery {
    doc(id?: string): FakeRef;
    where(): FakeQuery;
    orderBy(): FakeQuery;
    select(...fields: string[]): FakeQuery;
    limit(limit: number): FakeQuery;
    startAfter(doc: { ref: { path: string } }): FakeQuery;
    add(data: Row): Promise<FakeRef>;
    get(): Promise<{ docs: FakeSnapshot[]; size: number; empty: boolean }>;
  }
  const rows = new Map<string, Row>();
  const accesses: string[] = [];
  const queryReads: Array<{ path: string; count: number }> = [];
  const writes: string[] = [];
  const sends: string[] = [];
  const privateIds = ['protected', 'owned'];
  const markers = [{ protected: true, owner: 'human' }, { protected: false, owner: 'sanad' }];
  const base = { clientPhone: '201000000000', channelNumberId: 'sales', clientName: 'Customer', status: 'active' };
  const conversationMeta = assertWritable('gateway_conversations');
  assert(conversationMeta.lockedFields?.includes('sanad'));
  for (const patch of [{ sanad: null }, { sanad: { owner: 'human' } }, { 'sanad.protected': false }]) {
    assert.throws(() => assertFieldsWritable(conversationMeta, patch), /can never be written via MCP/);
  }
  const reset = () => {
    rows.clear();
    privateIds.forEach((id, i) => {
      rows.set(`gateway_conversations/${id}`, { ...base, sanad: markers[i], privateOnly: 'PRIVATE', lastMessage: 'PRIVATE' });
      rows.set(`gateway_conversations/${id}/notes/n`, { text: 'PRIVATE-NOTE' });
    });
    rows.set('gateway_conversations/public', { ...base, lastMessage: 'public' });
    rows.set('gateway_messages/untagged', { conversationId: 'protected', type: 'image', content: { text: 'PRIVATE-UNTAGGED', mediaUrl: 'https://private.invalid/file' } });
    rows.set('gateway_messages/public', { conversationId: 'public', type: 'image', content: { text: 'public', mediaUrl: 'https://public.invalid/file' } });
    rows.set('gateway_messages/private', { privacy: 'sanad', content: { text: 'PRIVATE-MESSAGE' } });
    rows.set('users/mod', { name: 'Moderator' });
    accesses.length = writes.length = sends.length = 0;
    queryReads.length = 0;
  };
  const ref = (path: string): FakeRef => ({
    id: path.split('/').at(-1)!, path,
    async get() {
      accesses.push(path);
      return snapshot(path);
    },
    collection(name: string) { return query(`${path}/${name}`); },
    async set(data: Row, options?: { merge?: boolean }) {
      writes.push(path);
      rows.set(path, options?.merge ? { ...rows.get(path), ...data } : data);
    },
    async create(data: Row) {
      if (rows.has(path)) throw new Error('already exists');
      writes.push(path);
      rows.set(path, data);
    },
  });
  const snapshot = (path: string, fields?: string[]): FakeSnapshot => {
    const row = rows.get(path);
    const data = row && (fields ? Object.fromEntries(fields.filter(key => key in row).map(key => [key, row[key]])) : { ...row });
    return {
      id: path.split('/').at(-1)!, ref: ref(path), exists: !!row,
      data: () => data,
      get: (field: string) => data?.[field],
    };
  };
  const query = (path: string, group = false, after?: string, cap = Infinity, fields?: string[]): FakeQuery => ({
    doc(id = 'new') { return ref(`${path}/${id}`); },
    where() { return this; },
    orderBy() { return this; },
    select(...selected: string[]) { return query(path, group, after, cap, selected); },
    limit(limit: number) { return query(path, group, after, limit, fields); },
    startAfter(doc: { ref: { path: string } }) { return query(path, group, doc.ref.path, cap, fields); },
    async add(data: Row) {
      const target = ref(`${path}/new`);
      await target.create(data);
      return target;
    },
    async get() {
      accesses.push(path);
      const paths = [...rows.keys()].filter(key => group ? key.split('/').at(-2) === path
        : key.startsWith(`${path}/`) && key.split('/').length === path.split('/').length + 1);
      const start = after ? paths.indexOf(after) + 1 : 0;
      const docs = paths.slice(start, start + cap).map(key => snapshot(key, fields));
      queryReads.push({ path, count: docs.length });
      return { docs, size: docs.length, empty: docs.length === 0 };
    },
  });
  const db = {
    collection: (path: string) => query(path), doc: ref,
    collectionGroup: (path: string) => query(path, true),
    async runTransaction(callback: (tx: { get: (target: FakeRef) => Promise<FakeSnapshot> }) => Promise<unknown>) {
      return callback({ get: target => target.get() });
    },
  };
  useDb(db);

  const { createMcpVisibilityChecker } = require(resolve('src/lib/mcp/sanad-policy.ts')) as typeof import('../mcp/sanad-policy');
  reset();
  // Concurrent checks share the in-flight promise, including hidden/missing parents.
  for (const [id, visible] of [['public', true], ['protected', false], ['owned', false], ['missing', false]] as const) {
    accesses.length = 0;
    const isVisible = createMcpVisibilityChecker();
    const messages = Array.from({ length: 50 }, (_, i) => snapshot(`gateway_conversations/${id}/messages/${i}`));
    assert.deepEqual(await Promise.all(messages.map(snap => isVisible(snap as unknown as DocumentSnapshot))), Array(50).fill(visible));
    assert.deepEqual(accesses, [`gateway_conversations/${id}`], '50 messages under one parent read it exactly once');
  }
  accesses.length = 0;
  const isVisible = createMcpVisibilityChecker();
  for (const id of ['public', 'protected', 'owned']) {
    assert.equal(await isVisible(snapshot(`gateway_conversations/${id}`) as unknown as DocumentSnapshot), id === 'public');
  }
  assert.deepEqual(accesses, [] as string[], 'conversation snapshots use their own data without parent reads');
  const message = snapshot('gateway_conversations/public/messages/0') as unknown as DocumentSnapshot;
  assert.equal(await isVisible(message), true);
  rows.set('gateway_conversations/public', { ...base, sanad: { protected: true } });
  assert.equal(await createMcpVisibilityChecker()(message), false, 'a new call rechecks parent visibility');
  assert.equal(accesses.length, 2, 'parent visibility is not cached across calls');
  const failure = new Error('fake parent read failure');
  useDb({ doc: () => ({ get: async () => { throw failure; } }) });
  assert.equal(await createMcpVisibilityChecker()(message), false, 'parent read errors fail closed');
  useDb(db);
  console.log('✓ MCP visibility memo: 50 messages share one parent read, own snapshots need none, calls stay isolated and errors propagate');

  // No provider, storage, or outbound-save implementation may run in this suite.
  const savedModules = new Map<string, NodeModule | undefined>();
  const mock = (file: string, exports: Record<string, unknown>) => {
    const path = require.resolve(resolve(file));
    savedModules.set(path, require.cache[path]);
    // tsx unwraps dynamic-import defaults only when the CommonJS exports carry this marker.
    require.cache[path] = { id: path, filename: path, loaded: true, exports: { __esModule: true, ...exports } } as NodeModule;
  };
  mock('src/lib/gateway/waha-client.ts', {
    sendWahaText: async () => { sends.push('text'); return 'fake-text'; },
    sendWahaTextGuarded: async (_s: string, _a: string, _t: string, guard: () => Promise<boolean>) => { if (!await guard()) return { aborted: true }; sends.push('text'); return 'fake-text'; },
    sendWahaMedia: async () => { sends.push('media'); return 'fake-media'; },
  });
  mock('src/lib/gateway/save.ts', { saveGatewayOutboundMessage: async () => {} });
  mock('src/lib/r2.ts', {});
  mock('src/lib/media-library.ts', {
    getMediaLibraryItem: async () => ({ r2Url: 'https://media.invalid/fake.png', mimeType: 'image/png', name: 'fake.png' }),
  });
  mock('src/lib/gateway/media-folders.ts', {});
  try {
    const generic = require(resolve('src/lib/mcp/generic-tools.ts')) as typeof import('../mcp/generic-tools');
    const reads = require(resolve('src/lib/mcp/read-tools.ts')) as typeof import('../mcp/read-tools');
    const typedWrites = require(resolve('src/lib/mcp/write-tools.ts')) as typeof import('../mcp/write-tools');
    const replies = require(resolve('src/lib/mcp/reply-tools.ts')) as typeof import('../mcp/reply-tools');
    const media = require(resolve('src/lib/mcp/media-tools.ts')) as typeof import('../mcp/media-tools');
    const shared = require(resolve('src/lib/mcp/send-shared.ts')) as typeof import('../mcp/send-shared');
    const previousSends = [...shared.recentSends];
    try {
      for (const role of ['admin', 'viewer'] as const) {
        const tools = new Map<string, (args: Row) => Promise<Result>>();
        const server = { registerTool(name: string, _definition: unknown, callback: (args: Row) => Promise<Result>) { tools.set(name, callback); } };
        const registered = server as unknown as Parameters<typeof generic.registerGenericTools>[0];
        generic.registerGenericTools(registered, role);
        reads.registerReadTools(registered);
        replies.registerReplyTools(registered, role);
        media.registerMediaReadTools(registered);
        media.registerMediaSendTools(registered, role);
        if (role === 'admin') typedWrites.registerWriteTools(registered);
        const call = async (name: string, args: Row) => tools.get(name)!(args);
        const data = async (name: string, args: Row) => {
          const result = await call(name, args);
          assert.equal(result.isError, undefined, `${role} ${name}: ${result.content[0].text}`);
          return JSON.parse(result.content[0].text);
        };
        const rejected = async (name: string, args: Row, pattern: RegExp) => {
          const result = await call(name, args);
          assert.equal(result.isError, true, `${role} ${name}`);
          assert.match(result.content[0].text, pattern, `${role} ${name}`);
        };
        reset();
        const collections = await data('list_collections', {});
        for (const name of sanadPrivate) {
          assert(!collections.collections.some((entry: { name: string }) => entry.name === name));
          for (const [tool, args] of [
            ['read_document', { collection: name, id: 'u' }],
            ['read_collection', { collection: name }],
            ['query_collection', { collection: name }],
            ['query_collection', { collection: name, countOnly: true }],
            ['describe_collection', { collection: name }],
            ['read_document', { collection: 'notes', id: 'n', parentPath: `${name}/u` }],
            ['read_collection', { collection: 'notes', parentPath: `tasks/t/${name}/u` }],
            ['query_collection', { collection: 'notes', parentPath: `${name}/u` }],
            ['describe_collection', { collection: 'notes', parentPath: `${name}/u` }],
          ] as const) {
            accesses.length = 0;
            await rejected(tool, args, /never readable|cannot access/);
            assert.deepEqual(accesses, [], `${role} ${tool}: refuse customer records before Firestore`);
          }
          rows.set(`${name}/u/notes/hidden`, { text: 'PRIVATE-CUSTOMER' });
        }
        const allNotes = await data('read_collection', { collection: 'notes' });
        assert(accesses.includes('notes'), `${role}: collection-group reads use the Sanad fixture`);
        for (const id of privateIds) {
          assert(accesses.includes(`gateway_conversations/${id}`), `${role}: notes check their protected parent`);
        }
        assert.deepEqual(allNotes.items, [], 'collection-group reads exclude private customer parents and protected notes');

        for (const id of privateIds) {
          for (const tool of ['send_reply', 'send_media']) {
            shared.recentSends.length = 0;
            await rejected(tool, { channel: 'gateway', conversationId: id, message: 'test', mediaLibraryId: 'fake' }, /Sanad-protected/);
            assert.deepEqual(sends, [], `${role} ${tool}: zero WAHA calls for ${id}`);
          }
          assert.equal((await data('read_document', { collection: 'gateway_conversations', id })).found, false);
          assert.equal((await data('get_conversation', { channel: 'gateway', conversationId: id })).found, false);
          assert.equal((await data('read_document', { collection: 'notes', id: 'n', parentPath: `gateway_conversations/${id}` })).found, false);
        }
        for (const [name, args] of [
          ['read_collection', { collection: 'gateway_conversations' }],
          ['query_collection', { collection: 'gateway_conversations', fields: ['clientName'] }],
          ['list_conversations', { channel: 'gateway', includeDeleted: true }],
        ] as const) {
          const result = await data(name, args);
          assert.deepEqual(result.items.map((item: { id: string }) => item.id), ['public'], `${role} ${name}: protected threads absent`);
          assert(!JSON.stringify(result).includes('PRIVATE'), name);
        }
        const overview = await data('get_client_360', { phone: base.clientPhone });
        assert.deepEqual(overview.conversations.map((item: { conversationId: string }) => item.conversationId), ['public']);
        const shape = await data('describe_collection', { collection: 'gateway_conversations', sampleSize: 10 });
        assert.equal(shape.sampledDocs, 1);
        assert(!shape.observedFields.some((field: { field: string }) => field.field === 'privateOnly'));
        await rejected('query_collection', { collection: 'gateway_conversations', countOnly: true }, /Aggregate counts are unavailable/);
        const privateMessage = await data('read_document', { collection: 'gateway_messages', id: 'private' });
        assert.equal(privateMessage.found, false, 'private messages are refused before serialization');
        assert(!JSON.stringify(privateMessage).includes('PRIVATE-MESSAGE'));

        assert.equal((await data('read_document', { collection: 'gateway_messages', id: 'untagged' })).found, false);
        for (const [tool, args] of [
          ['read_collection', { collection: 'gateway_messages' }],
          ['query_collection', { collection: 'gateway_messages', fields: ['content'] }],
          ['get_conversation_messages', { channel: 'gateway', conversationId: 'protected' }],
          ['get_conversation_files', { channel: 'gateway', conversationId: 'protected' }],
        ] as const) {
          const result = await data(tool, args);
          assert(!JSON.stringify(result).includes('PRIVATE-UNTAGGED'), tool);
        }
        await rejected('query_collection', { collection: 'gateway_messages', countOnly: true }, /Aggregate counts are unavailable/);

        // Exercise the generic list/query/sample loops with repeated parent paths.
        for (let i = 0; i < 50; i++) {
          rows.set(`gateway_conversations/public/notes/${i}`, { text: 'public note' });
        }
        for (const name of ['read_collection', 'query_collection', 'describe_collection']) {
          for (const id of ['public', 'protected']) {
            accesses.length = 0;
            const result = await data(name, { collection: 'notes', parentPath: `gateway_conversations/${id}`, limit: 50, sampleSize: 10 });
            assert.equal(accesses.filter(path => path === `gateway_conversations/${id}`).length, 1, `${role} ${name}: one parent read per call`);
            if (name !== 'describe_collection') assert.equal(result.items.length, id === 'public' ? 50 : 0);
          }
        }

        if (role === 'admin') {
          for (const id of privateIds) {
            const before = JSON.stringify([...rows]);
            for (const [tool, args] of [
              ['update_document', { collection: 'gateway_conversations', id, data: { sanad: null } }],
              ['update_document', { collection: 'gateway_conversations', id, data: { 'sanad.protected': false } }],
              ['update_document', { collection: 'gateway_conversations', id, data: { status: 'resolved' }, merge: false }],
              ['update_document', { collection: 'gateway_conversations', id, data: { status: 'resolved' } }],
              ['update_document', { collection: 'gateway_conversations', id, data: { assignedModerator: 'mod' } }],
              ['create_document', { collection: 'gateway_conversations', id, data: { assignedModerator: 'mod' } }],
              ['soft_delete_document', { collection: 'gateway_conversations', id }],
              ['restore_document', { collection: 'gateway_conversations', id }],
              ['create_document', { collection: 'notes', parentPath: `gateway_conversations/${id}`, data: { text: 'edit' } }],
              ['update_document', { collection: 'notes', parentPath: `gateway_conversations/${id}`, id: 'n', data: { text: 'edit' } }],
              ['soft_delete_document', { collection: 'notes', parentPath: `gateway_conversations/${id}`, id: 'n' }],
              ['restore_document', { collection: 'notes', parentPath: `gateway_conversations/${id}`, id: 'n' }],
              ['assign_conversation', { channel: 'gateway', conversationId: id, assignedModerator: 'mod' }],
              ['set_conversation_tags', { channel: 'gateway', conversationId: id, tags: ['test'], mode: 'replace' }],
              ['update_conversation_status', { channel: 'gateway', conversationId: id, status: 'resolved' }],
              ['add_conversation_note', { channel: 'gateway', conversationId: id, text: 'edit' }],
            ] as const) await rejected(tool, args, /Sanad-protected|can never be written|field-level locks/);
            assert.deepEqual(writes, [], 'refused writes do not mutate anything');
            assert.equal(JSON.stringify([...rows]), before, 'protected documents stay unchanged');
          }
          await data('update_document', { collection: 'gateway_conversations', id: 'public', data: { status: 'waiting' } });
          await data('set_conversation_tags', { channel: 'gateway', conversationId: 'public', tags: ['sales'], mode: 'replace' });
          await data('update_conversation_status', { channel: 'gateway', conversationId: 'public', status: 'resolved' });
          await data('add_conversation_note', { channel: 'gateway', conversationId: 'public', text: 'ordinary note' });
          await data('soft_delete_document', { collection: 'gateway_conversations', id: 'public' });
          await data('restore_document', { collection: 'gateway_conversations', id: 'public' });
          assert.equal(rows.get('gateway_conversations/public')?.status, 'resolved');
          assert.equal(rows.get('gateway_conversations/public/notes/new')?.text, 'ordinary note');
        }
        for (const tool of ['send_reply', 'send_media']) {
          shared.recentSends.length = 0;
          const sent = await data(tool, { channel: 'gateway', conversationId: 'public', message: 'test', mediaLibraryId: 'fake' });
          assert.equal(sent.sent, true, `${role}: ordinary sales-thread sends remain available`);
          assert.equal(sent.logged, true, `${role} ${tool}: outbound-save fake is available to dynamic imports`);
        }
        assert.deepEqual(sends, ['text', 'media']);

        // A private-only fetch window must not leak a cursor or end pagination early.
        rows.clear();
        for (let i = 0; i < 16; i++) rows.set(`gateway_conversations/private-${i}`, { ...base, sanad: { protected: true } });
        rows.set('gateway_conversations/public', base);
        rows.set('gateway_conversations/public-next', base);
        for (const [name, args] of [
          ['read_collection', { collection: 'gateway_conversations' }],
          ['query_collection', { collection: 'gateway_conversations', fields: ['clientName'] }],
          ['list_conversations', { channel: 'gateway' }],
        ] as const) {
          const first = await data(name, { ...args, limit: 1 });
          assert.equal(first.items[0].id, 'public', `${role} ${name}: skip private-only window`);
          assert.equal(first.nextCursor, 'public');
          const second = await data(name, { ...args, limit: 1, cursor: first.nextCursor });
          assert.equal(second.items[0].id, 'public-next', `${role} ${name}: paging progresses`);
        }

        // Protected-only ranges stop at four windows or 1,000 documents, whichever comes first.
        rows.clear();
        for (let i = 0; i < 10_000; i++) {
          rows.set(`gateway_conversations/PRIVATE-${i}`, { ...base, sanad: { protected: true } });
        }
        rows.set('gateway_conversations/public-after-budget', base);
        for (const [name, args, expectedReads] of [
          ['read_collection', { collection: 'gateway_conversations', limit: 1 }, [12, 12, 12, 12]],
          ['query_collection', { collection: 'gateway_conversations', fields: ['clientName'], limit: 1 }, [12, 12, 12, 12]],
          ['query_collection', { collection: 'gateway_conversations', includeDeleted: true, limit: 1 }, [1, 1, 1, 1]],
          ['list_conversations', { channel: 'gateway', limit: 1 }, [12, 12, 12, 12]],
          ['read_collection', { collection: 'gateway_conversations', limit: 200 }, [410, 410, 180]],
          ['list_conversations', { channel: 'gateway', limit: 200 }, [410, 410, 180]],
          ['list_conversations', { channel: 'gateway', status: 'active', limit: 1 }, [500, 500]],
        ] as const) {
          queryReads.length = 0;
          const result = await data(name, args);
          assert.deepEqual(queryReads.map(read => read.count), expectedReads, `${role} ${name}: bounded hidden scan`);
          assert.deepEqual(result.items, []);
          assert.equal(result.count, 0);
          assert.equal(result.hasMore, true);
          assert.equal(result.nextCursor, null, `${role} ${name}: no protected cursor`);
          assert.equal(result.scanLimited, true);
          assert.equal(typeof result.note, 'string');
          assert(result.note.length > 0);
          assert(!JSON.stringify(result).includes('PRIVATE'), `${role} ${name}: no protected id or path`);
          assert(!JSON.stringify(result).includes('public-after-budget'), `${role} ${name}: stop before distant visible row`);
          if (name === 'list_conversations') {
            assert.equal(result.scanned, queryReads.reduce((sum, read) => sum + read.count, 0));
            assert.equal(result.scanCapped, true);
          }
        }

        // Collection-group scans must not leak protected parent paths either.
        rows.clear();
        rows.set('gateway_conversations/PRIVATE-parent', { sanad: { protected: true } });
        for (let i = 0; i < 100; i++) rows.set(`gateway_conversations/PRIVATE-parent/notes/PRIVATE-${i}`, { text: 'hidden' });
        queryReads.length = 0;
        const hiddenNotes = await data('read_collection', { collection: 'notes', limit: 1 });
        assert.deepEqual(queryReads.map(read => read.count), [12, 12, 12, 12]);
        assert.deepEqual(hiddenNotes.items, []);
        assert.equal(hiddenNotes.hasMore, true);
        assert.equal(hiddenNotes.scanLimited, true);
        assert.equal(hiddenNotes.nextCursor, null);
        assert(!JSON.stringify(hiddenNotes).includes('PRIVATE'));

        // The generic soft-delete continuation uses the same budget.
        rows.clear();
        for (let i = 0; i < 100; i++) rows.set(`tasks/DELETED-${i}`, { deleted: true });
        for (const name of ['read_collection', 'query_collection']) {
          queryReads.length = 0;
          const result = await data(name, { collection: 'tasks', limit: 1 });
          assert.deepEqual(queryReads.map(read => read.count), [12, 12, 12, 12]);
          assert.deepEqual(result.items, []);
          assert.equal(result.hasMore, true);
          assert.equal(result.scanLimited, true);
          assert.equal(result.nextCursor, null);
          assert(!JSON.stringify(result).includes('DELETED'));
        }

        // A short final window ends normally, even on the fourth query.
        rows.clear();
        for (let i = 0; i < 47; i++) rows.set(`gateway_conversations/PRIVATE-${i}`, { sanad: { protected: true } });
        for (const [name, args] of [
          ['read_collection', { collection: 'gateway_conversations' }],
          ['list_conversations', { channel: 'gateway' }],
        ] as const) {
          queryReads.length = 0;
          const result = await data(name, { ...args, limit: 1 });
          assert.deepEqual(queryReads.map(read => read.count), [12, 12, 12, 11]);
          assert.deepEqual(result.items, []);
          assert.equal(result.nextCursor, null);
          assert.equal(result.scanLimited, undefined, `${role} ${name}: exhausted, not scan-limited`);
          assert.equal(result.hasMore, undefined);
        }

        // A visible row in a shortened budget window retains its ordinary cursor.
        rows.clear();
        for (let i = 0; i < 999; i++) rows.set(`gateway_conversations/PRIVATE-${i}`, { sanad: { protected: true } });
        rows.set('gateway_conversations/public', base);
        rows.set('gateway_conversations/public-next', base);
        for (const [name, args] of [
          ['read_collection', { collection: 'gateway_conversations' }],
          ['list_conversations', { channel: 'gateway' }],
        ] as const) {
          queryReads.length = 0;
          const first = await data(name, { ...args, limit: 200 });
          assert.deepEqual(queryReads.map(read => read.count), [410, 410, 180]);
          assert.equal(first.items[0].id, 'public');
          assert.equal(first.nextCursor, 'public');
          assert.equal(first.scanLimited, undefined);
          const second = await data(name, { ...args, limit: 200, cursor: first.nextCursor });
          assert.equal(second.items[0].id, 'public-next');
        }
      }
    } finally { shared.recentSends.splice(0, shared.recentSends.length, ...previousSends); }
    console.log('✓ both MCP roles: Sanad customer records denied, protected sends/writes refused, private threads omitted and paging preserved');
  } finally {
    for (const [path, previous] of savedModules) {
      if (previous) require.cache[path] = previous;
      else delete require.cache[path];
    }
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
