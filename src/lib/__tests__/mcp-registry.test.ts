import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SENSITIVE_PROFILE_FIELDS, profileDiff, profileRequiresReason } from '../access/profile';
import { MCP_COLLECTIONS, assertFieldsWritable, assertReadable, assertWritable, getCollectionMeta } from '../mcp/registry';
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
] as const;

function main() {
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
    assert.deepEqual(meta.sensitivity, [['sanad_files', 'sanad_file_subjects'].includes(meta.name) ? 'PII' : 'INT'], meta.name);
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
}
main();
