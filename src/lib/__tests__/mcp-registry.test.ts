import './sanad-test-guard';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { SENSITIVE_PROFILE_FIELDS, profileDiff, profileRequiresReason } from '../access/profile';
import { MCP_COLLECTIONS, assertFieldsWritable, assertPathAllowed, assertReadable, assertWritable, getCollectionMeta } from '../mcp/registry';
import { docToJson } from '../mcp/serialize';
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
  'sanad_employer_alias', 'sanad_vacancy_rounds', 'sanad_vacancies', 'sanad_searches', 'sanad_files', 'sanad_file_subjects',
  'sanad_subscriptions', 'sanad_activations', 'sanad_seats', 'sanad_waitlist', 'sanad_config_audit',
  'sanad_allocations', 'sanad_alloc_vacancy', 'sanad_alloc_employer', 'sanad_alloc_inbox', 'sanad_alloc_customer_day',
  'sanad_alloc_runs', 'sanad_job_briefs',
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
  assert.deepEqual(sanadEntries.map(meta => meta.name).sort(), [...sanad].sort(), 'expose every top-level Sanad collection');
  for (const meta of sanadEntries) {
    assert.equal(assertReadable(meta.name), meta);
    assert.equal(meta.scope, 'top', meta.name);
    assert.equal(meta.readable, true, meta.name);
    assert.equal(meta.write, 'locked', meta.name);
    assert(meta.lockReason?.trim(), `${meta.name} needs a concrete write lock reason`);
    const sensitivity = ['sanad_subscriptions', 'sanad_activations'].includes(meta.name) ? ['FIN', 'PII']
      : ['sanad_files', 'sanad_file_subjects', 'sanad_waitlist', 'sanad_allocations'].includes(meta.name) ? ['PII'] : ['INT'];
    assert.deepEqual(meta.sensitivity, sensitivity, meta.name);
    assert(meta.defaultOrderBy, `${meta.name} needs a default order`);
    if (meta.defaultOrderBy !== '__name__') assert(meta.keyFields[meta.defaultOrderBy], `${meta.name}: describe the ordering field`);
    assert.throws(() => assertWritable(meta.name), /write-locked via MCP/);
  }
  assert.equal(getCollectionMeta('reservations'), undefined, 'budget reservation subcollections stay unexposed');
  assert(!MCP_COLLECTIONS.some(meta => meta.name.startsWith('sanad_oauth')));
  for (const name of ['sanad_oauth', 'sanad_oauth_tokens', 'sanad_oauth_', 'sanad_oauth_gmail_tokens']) {
    assert.equal(getCollectionMeta(name), undefined, name);
    for (const guard of [assertReadable, assertWritable]) {
      assert.throws(() => guard(name), /Sanad's OAuth\/token credential store.*never readable or writable through MCP/, name);
    }
  }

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
  adminModule.exports = { getAdminDb: () => { calls.push('db'); return db; } };
  try {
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
    // countOnly stays a server-side aggregate (no per-document reads); credential collections are
    // flat documents with no subcollections, so a collection-group count cannot include them.
  } finally { adminModule.exports = originalExports; }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
