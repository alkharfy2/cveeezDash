import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CAPABILITY_ROLES, LEGACY_ROLES, can, presetFor } from '../access/capabilities';

// Expected sets were read from the legacy guards, including their upstream auth guards.
// Separate entries cover files with different capabilities for different actions.
const routes = [
  { route: 'src/app/api/academy/admin/activate/route.ts', capability: 'academy.manage', roles: ['admin', 'team_leader', 'moderator_manager'],
    oldChecks: ['!MANAGER_ROLES.includes(op.role)', 'MANAGER_ROLES'] },
  { route: 'src/app/api/academy/admin/candidates/route.ts', capability: 'academy.manage', roles: ['admin', 'team_leader', 'moderator_manager'],
    oldChecks: ['!MANAGER_ROLES.includes(op.role)', 'MANAGER_ROLES'] },
  { route: 'src/app/api/academy/admin/exam-detail/route.ts', capability: 'academy.manage', roles: ['admin', 'team_leader', 'moderator_manager'],
    oldChecks: ['!MANAGER_ROLES.includes(op.role)', 'MANAGER_ROLES'] },
  { route: 'src/app/api/academy/admin/extract-personas/route.ts', capability: 'academy.manage', roles: ['admin', 'team_leader', 'moderator_manager'],
    oldChecks: ['!MANAGER_ROLES.includes(op.role)', 'MANAGER_ROLES'] },
  { route: 'src/app/api/academy/admin/retake/route.ts', capability: 'academy.manage', roles: ['admin', 'team_leader', 'moderator_manager'],
    oldChecks: ['!MANAGER_ROLES.includes(op.role)', 'MANAGER_ROLES'] },
  { route: 'src/app/api/academy/admin/review/route.ts', capability: 'academy.manage', roles: ['admin', 'team_leader', 'moderator_manager'],
    oldChecks: ['!MANAGER_ROLES.includes(op.role)', 'MANAGER_ROLES'] },
  { route: 'src/app/api/admin/create-user/route.ts', capability: 'settings.users', roles: ['admin'],
    oldChecks: ['op.role !== \'admin\''] },
  { route: 'src/app/api/admin/delete-user/route.ts', capability: 'settings.users', roles: ['admin'],
    oldChecks: ['op.role !== \'admin\''] },
  { route: 'src/app/api/admin/set-user-active/route.ts', capability: 'settings.users', roles: ['admin'],
    oldChecks: ['op.role !== \'admin\''] },
  { route: 'src/app/api/attendance/leave/decide/route.ts', capability: 'attendance.decideLeave', roles: ['admin'],
    oldChecks: ['op.role !== \'admin\''] },
  { route: 'src/app/api/attendance/month/route.ts', capability: 'attendance.viewMonth', roles: ['admin', 'team_leader', 'moderator_manager', 'designer_manager'],
    oldChecks: ['!ATTENDANCE_MANAGER_ROLES.has(op.role)', 'ATTENDANCE_MANAGER_ROLES'] },
  { route: 'src/app/api/attendance/override/route.ts', capability: 'attendance.manage', roles: ['admin', 'team_leader', 'moderator_manager', 'designer_manager'],
    oldChecks: ['!ATTENDANCE_MANAGER_ROLES.has(op.role)', 'ATTENDANCE_MANAGER_ROLES'] },
  { route: 'src/app/api/attendance/settings/route.ts', capability: 'attendance.manage', roles: ['admin', 'team_leader', 'moderator_manager', 'designer_manager'],
    oldChecks: ['!ATTENDANCE_MANAGER_ROLES.has(op.role)', 'ATTENDANCE_MANAGER_ROLES'] },
  { route: 'src/app/api/brands/route.ts', capability: 'brands.manage', roles: ['admin'],
    oldChecks: ['actor.role !== \'admin\''] },
  { route: 'src/app/api/cron/ledger-reconcile/route.ts', capability: 'ledger.reconcile', roles: ['admin'],
    oldChecks: ['op.role !== \'admin\''] },
  { route: 'src/app/api/dashboard/admin-overview/route.ts', capability: 'finance.dailyProfits', roles: ['admin'],
    oldChecks: ['!VIEWER_ROLES.has(op.role)', 'VIEWER_ROLES'] },
  { route: 'src/app/api/finance/receivables-settings/route.ts', capability: 'finance.receivables', roles: ['admin'],
    oldChecks: ['op.role !== \'admin\''] },
  { route: 'src/app/api/funnel/ai-edit/route.ts', capability: 'settings.funnel', roles: ['admin'],
    oldChecks: ['op.role !== \'admin\''] },
  { route: 'src/app/api/funnel/diagnose/route.ts', capability: 'settings.funnel', roles: ['admin'],
    oldChecks: ['op.role !== \'admin\''] },
  { route: 'src/app/api/funnel/flows/route.ts', capability: 'settings.funnel', roles: ['admin'],
    oldChecks: ['op.role !== \'admin\''] },
  { route: 'src/app/api/funnel/kill-switch/route.ts', capability: 'settings.funnel', roles: ['admin'],
    oldChecks: ['op.role !== \'admin\''] },
  { route: 'src/app/api/funnel/reset-test/route.ts', capability: 'settings.funnel', roles: ['admin'],
    oldChecks: ['op.role !== \'admin\''] },
  { route: 'src/app/api/funnel/test-send/route.ts', capability: 'settings.funnel', roles: ['admin'],
    oldChecks: ['op.role !== \'admin\''] },
  { route: 'src/app/api/media-library/folders/route.ts', capability: 'media.manage', roles: ['admin'],
    oldChecks: ['auth.role !== \'admin\''] },
  { route: 'src/app/api/moderator-ratings/route.ts', capability: 'performance.viewTeam', roles: ['admin', 'team_leader', 'moderator_manager'],
    oldChecks: ['!VIEWER_ROLES.has(op.role)', 'VIEWER_ROLES'] },
  { route: 'src/app/api/moderators/attendance/override/route.ts', capability: 'moderators.attendanceOverride', roles: ['admin', 'team_leader', 'moderator_manager'],
    oldChecks: ['!OVERRIDE_ROLES.has(staff.role)', 'OVERRIDE_ROLES'] },
  { route: 'src/app/api/moderators/cockpit/route.ts', capability: 'performance.viewTeam', roles: ['admin', 'team_leader', 'moderator_manager'],
    oldChecks: ['!VIEWER_ROLES.has(op.role)', 'VIEWER_ROLES'] },
  { route: 'src/app/api/moderators/cockpit/route.ts', capability: 'finance.accounting', roles: ['admin'],
    oldChecks: ['op.role !== \'admin\''] },
  { route: 'src/app/api/notifications/staff-line/route.ts', capability: 'settings.whatsapp', roles: ['admin'],
    oldChecks: ['op.role !== \'admin\''] },
  { route: 'src/app/api/notifications/staff-line/test/route.ts', capability: 'settings.whatsapp', roles: ['admin'],
    oldChecks: ['op.role !== \'admin\''] },
  { route: 'src/app/api/quality/settings/route.ts', capability: 'quality.settings', roles: ['admin'],
    oldChecks: ['op.role !== \'admin\''] },
  { route: 'src/app/api/tasks/unlink-payment/route.ts', capability: 'payments.unlink', roles: ['admin'],
    oldChecks: ['op.role !== \'admin\''] },
  { route: 'src/app/api/waha/brands/route.ts', capability: 'brands.manage', roles: ['admin'],
    oldChecks: ['auth.role !== \'admin\''] },
  { route: 'src/app/api/waha/campaigns/route.ts', capability: 'inbox.broadcast', roles: ['admin'],
    oldChecks: ['auth.role !== \'admin\''] },
  { route: 'src/app/api/waha/campaigns/preview/route.ts', capability: 'inbox.broadcast', roles: ['admin'],
    oldChecks: ['auth.role !== \'admin\''] },
  { route: 'src/app/api/waha/campaigns/upload-image/route.ts', capability: 'inbox.broadcast', roles: ['admin'],
    oldChecks: ['auth.role !== \'admin\''] },
  { route: 'src/app/api/waha/server/restart/route.ts', capability: 'settings.whatsapp', roles: ['admin'],
    oldChecks: ['auth.role !== \'admin\''] },
  { route: 'src/app/api/waha/sessions/route.ts', capability: 'settings.whatsapp', roles: ['admin'],
    oldChecks: ['isAdmin(', "auth.role === 'admin'"] },
  { route: 'src/app/api/waha/sessions/pairing/route.ts', capability: 'settings.whatsapp', roles: ['admin'],
    oldChecks: ['auth.role !== \'admin\''] },
  { route: 'src/app/api/waha/sessions/qr/route.ts', capability: 'settings.whatsapp', roles: ['admin'],
    oldChecks: ['auth.role !== \'admin\''] },
  { route: 'src/app/api/waha/sessions/reconnect/route.ts', capability: 'settings.whatsapp', roles: ['admin'],
    oldChecks: ['auth.role !== \'admin\''] },
  { route: 'src/app/api/waha/sessions/refresh-webhook/route.ts', capability: 'settings.whatsapp', roles: ['admin'],
    oldChecks: ['auth.role !== \'admin\''] },
  { route: 'src/app/api/whatsapp/experiment-settings/route.ts', capability: 'settings.whatsapp', roles: ['admin'],
    oldChecks: ['op.role !== \'admin\''] },
  { route: 'src/app/api/attendance/settings/route.ts', capability: 'settings.whatsapp', roles: ['admin'],
    oldChecks: ['op.role !== \'admin\''] },
  { route: 'src/app/api/dashboard/task-list/route.ts', capability: 'clients.view', roles: ['admin', 'team_leader', 'moderator_manager', 'designer_manager'],
    oldChecks: ['CLIENT_LIST_ROLES'] },
  { route: 'src/app/api/messenger/conversations/route.ts', capability: 'inbox.unlockOwnership', roles: ['admin', 'team_leader', 'moderator_manager'],
    oldChecks: ['[\'admin\', \'team_leader\', \'moderator_manager\'].includes(op.role)'] },
  { route: 'src/app/api/profile-upload/route.ts', capability: 'settings.users', roles: ['admin'],
    oldChecks: ['op.role !== \'admin\''] },
  { route: 'src/app/api/tasks/deliver/route.ts', capability: 'tasks.deliverUnpaid', roles: ['admin'],
    oldChecks: ['op.role === \'admin\''] },
  { route: 'src/app/api/whatsapp/settings/route.ts', capability: 'settings.whatsapp', roles: ['admin'],
    oldChecks: ['op.role === \'admin\''] },
  { route: 'src/app/api/whatsapp/transcribe-message/route.ts', capability: 'settings.whatsapp', roles: ['admin'],
    oldChecks: ['auth.role !== \'admin\''] },
  { route: 'src/app/api/whatsapp/conversations/route.ts', capability: 'inbox.unlockOwnership', roles: ['admin', 'team_leader', 'moderator_manager'],
    oldChecks: ['MANAGER_ROLES'] },
  { route: 'src/app/api/admin/reassign-orphaned/route.ts', capability: 'settings.users', roles: ['admin'],
    oldChecks: ['op.role !== \'admin\''] },
  { route: 'src/app/api/kpi/statement/route.ts', capability: 'kpi.statement', roles: ['admin'],
    oldChecks: ['requireStatementAdmin'] },
];

for (const { route, capability, roles, oldChecks } of routes) {
  assert.deepEqual(new Set(CAPABILITY_ROLES[capability]), new Set(roles), route + ':' + capability);
  const source = readFileSync(route, 'utf8');
  assert.ok(source.includes("'" + capability + "'"), route + ':missing capability');
  assert.ok(source.includes('requireCapability') || source.includes('can('), route + ':missing capability guard');
  assert.ok(source.includes("'" + capability + "'"), route + ':capability string missing: ' + capability);
  for (const check of oldChecks) assert.ok(!source.includes(check), route + ':legacy check remains: ' + check);
  for (const role of LEGACY_ROLES) {
    assert.equal(can(presetFor(role), capability), roles.includes(role), route + ':' + role);
    assert.equal(can({ role, grants: [capability] }, capability), true, route + ':grant:' + role);
    assert.equal(can({ role, grants: [capability], revokes: [capability] }, capability), false, route + ':revoke:' + role);
  }
}

// Phase 8: statement snapshots are admin-only writes, even when a capability
// is delegated. GET retains its capability guard; the role fence is deliberate.
assert.ok(readFileSync('src/app/api/kpi/statement/route.ts', 'utf8').includes("viewer.role !== 'admin'"));

// Scope-only branches and credential protocols retain their legacy rules.
const retainedChecks = [
  { route: 'attendance/leave', check: 'ATTENDANCE_MANAGER_ROLES.has(op.role)' },
  { route: 'cron/attendance-summary', check: 'TRACKED_ROLES.has(data.role)' },
  { route: 'moderators/attendance', check: 'TRACKED_ROLES.has(data.role)' },
  // The live board's snapshot moved to a shared module (also read by Today); its staff scope stays role-based.
  { route: 'moderators/live', file: 'src/lib/moderators/live-snapshot.ts', check: 'TRACKED_ROLES.has(data.role)' },
  { route: 'moderators/cockpit', check: "op.role === 'admin' ? data : stripPay(data)" },
  { route: 'mcp-oauth/authorize', check: 'isStaticToken(token, result.role)' },
  { route: 'list-templates/seed', check: "if (role !== 'admin')" },
  { route: 'media-library', check: "auth.role !== 'admin' && data.uploadedBy !== auth.uid" },
  // Task actors also admit any assigned account: roles other than designer cannot be a finite role set.
  { route: 'tasks/deliver', check: "op.role === 'designer' && wantStatus === 'to_review'" },
  { route: 'tasks/deliver', check: 'requireTaskActorOrSecret(request, taskId)' },
  { route: 'admin/reassign-orphaned', check: 'requireOperatorOrSecret(req)' },
  { route: 'admin/reassign-orphaned', check: "if (op.access && !can(op.access, 'settings.users'))" },
  { route: 'cron/ledger-reconcile', check: "request.headers.get('authorization') !== 'Bearer ' + secret" },
];
for (const { route, check, file } of retainedChecks as { route: string; check: string; file?: string }[]) {
  assert.ok(readFileSync(file ?? 'src/app/api/' + route + '/route.ts', 'utf8').includes(check), route + ':retained check');
}
console.log('✓ ' + new Set(routes.map(({ route }) => route)).size + ' route files / ' + routes.length + ' exact capability role sets');
