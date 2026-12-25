import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { can, presetFor, LEGACY_ROLES, CAPABILITIES } from '../access/capabilities';
import { canOpenPath, capabilitiesForPath } from '../access/routes';
const sidebarChecks = [
  // Sanad section (admin-only as a section; the review page itself opens for the inbox capability).
  ...['sanad-sim', 'sanad-plans', 'sanad-gateway', 'sanad-supply', 'sanad-talent', 'sanad-tailor', 'sanad-allocations', 'sanad-daily',
    'sanad-gmail', 'sanad-safety', 'sanad-metrics'].map(id => ({ id, cap: 'settings.funnel', roles: ['admin'] })),
  { id: 'sanad-review', cap: 'inbox.view', roles: ['admin', 'moderator', 'team_leader', 'moderator_manager'] },
  { "id": "courses", "cap": "courses.view", "roles": ["admin", "moderator", "designer", "team_leader", "designer_manager", "moderator_manager"] },
  { "id": "shift-swaps", "cap": "shifts.swap", "roles": ["admin", "moderator", "designer", "team_leader", "designer_manager", "moderator_manager"] },
  { "id": "help", "cap": "help.view", "roles": ["admin", "moderator", "designer", "team_leader", "designer_manager", "moderator_manager"] },
  {
    "id": "dashboard",
    "cap": "dashboard.view",
    "roles": [
      "admin",
      "moderator",
      "designer",
      "team_leader",
      "designer_manager",
      "moderator_manager",
      "client"
    ]
  },
  {
    "id": "whatsapp",
    "cap": "inbox.view",
    "roles": [
      "admin",
      "moderator",
      "team_leader",
      "moderator_manager"
    ]
  },
  {
    "id": "whatsapp-broadcast",
    "cap": "inbox.broadcast",
    "roles": [
      "admin"
    ]
  },
  {
    "id": "conversations-export",
    "cap": "export.conversations",
    "roles": [
      "admin"
    ]
  },
  {
    "id": "brand-catalog",
    "cap": "catalog.manage",
    "roles": [
      "admin"
    ]
  },
  {
    "id": "brand-inventory",
    "cap": "inventory.manage",
    "roles": [
      "admin"
    ]
  },
  {
    "id": "orders",
    "cap": "orders.view",
    "roles": [
      "admin",
      "moderator",
      "designer",
      "team_leader",
      "designer_manager",
      "moderator_manager"
    ]
  },
  {
    "id": "create-task",
    "cap": "tasks.create",
    "roles": [
      "admin",
      "moderator",
      "team_leader",
      "designer_manager",
      "moderator_manager"
    ]
  },
  {
    "id": "tasks",
    "cap": "tasks.viewAll",
    "roles": [
      "admin",
      "moderator",
      "designer",
      "team_leader",
      "designer_manager",
      "moderator_manager",
      "client"
    ]
  },
  {
    "id": "my-tasks",
    "cap": "tasks.viewOwn",
    "roles": [
      "moderator",
      "designer",
      "team_leader",
      "designer_manager",
      "moderator_manager"
    ]
  },
  {
    "id": "clients",
    "cap": "clients.view",
    "roles": [
      "admin",
      "team_leader",
      "designer_manager",
      "moderator_manager"
    ]
  },
  {
    "id": "pr",
    "cap": "pr.log",
    "roles": [
      "admin",
      "moderator",
      "designer",
      "team_leader",
      "designer_manager",
      "moderator_manager"
    ]
  },
  {
    "id": "kpi",
    "cap": "kpi.viewTeam",
    "roles": [
      "admin"
    ]
  },
  {
    "id": "moderators-live",
    "cap": "moderators.viewLive",
    "roles": [
      "admin",
      "moderator",
      "designer",
      "team_leader",
      "designer_manager",
      "moderator_manager",
      "client"
    ]
  },
  {
    "id": "moderator-performance",
    "cap": "performance.viewTeam",
    "roles": [
      "admin",
      "team_leader",
      "moderator_manager"
    ]
  },
  {
    "id": "quality",
    "cap": "quality.view",
    "roles": [
      "admin",
      "team_leader",
      "moderator_manager",
      "moderator"
    ]
  },
  {
    "id": "academy",
    "cap": "academy.manage",
    "roles": [
      "admin",
      "team_leader",
      "moderator_manager"
    ]
  },
  {
    "id": "attendance",
    "cap": "attendance.viewTeam",
    "roles": [
      "admin",
      "team_leader",
      "moderator_manager",
      "designer_manager"
    ]
  },
  {
    "id": "attendance-month",
    "cap": "attendance.viewMonth",
    "roles": [
      "admin",
      "team_leader",
      "moderator_manager",
      "designer_manager"
    ]
  },
  {
    "id": "leave-requests",
    "cap": "attendance.requests",
    "roles": [
      "admin",
      "team_leader",
      "moderator_manager",
      "designer_manager"
    ]
  },
  {
    "id": "shifts",
    "cap": "shifts.manage",
    "roles": [
      "admin"
    ]
  },
  {
    "id": "ledger",
    "cap": "ledger.view",
    "roles": [
      "admin"
    ]
  },
  {
    "id": "daily-profits",
    "cap": "finance.dailyProfits",
    "roles": [
      "admin"
    ]
  },
  {
    "id": "accounting",
    "cap": "finance.accounting",
    "roles": [
      "admin"
    ]
  },
  {
    "id": "receivables",
    "cap": "finance.receivables",
    "roles": [
      "admin"
    ]
  },
  {
    "id": "payment-verification",
    "cap": "finance.verifyPayments",
    "roles": [
      "admin",
      "moderator"
    ]
  },
  {
    "id": "sms-payments",
    "cap": "finance.smsPayments",
    "roles": [
      "admin",
      "moderator"
    ]
  },
  {
    "id": "users",
    "cap": "settings.users",
    "roles": [
      "admin"
    ]
  },
  {
    "id": "funnel",
    "cap": "settings.funnel",
    "roles": [
      "admin"
    ]
  },
  {
    "id": "wa-settings",
    "cap": "settings.whatsapp",
    "roles": [
      "admin"
    ]
  },
  {
    "id": "read-meter",
    "cap": "finance.accounting",
    "roles": [
      "admin"
    ]
  },
  {
    "id": "notif-settings",
    "cap": "settings.notifications",
    "roles": [
      "admin",
      "moderator",
      "designer",
      "team_leader",
      "designer_manager",
      "moderator_manager",
      "client"
    ]
  },
  {
    "id": "profile",
    "cap": "profile.viewOwn",
    "roles": [
      "admin",
      "moderator",
      "designer",
      "team_leader",
      "designer_manager",
      "moderator_manager",
      "client"
    ]
  },
  {
    "id": "salary",
    "cap": "salary.viewOwn",
    "roles": [
      "designer",
      "moderator"
    ]
  },
  {
    "id": "my-performance",
    "cap": "performance.viewOwn",
    "roles": [
      "designer",
      "team_leader",
      "designer_manager"
    ]
  }
];
const routeChecks = {
  "dashboard.view": [
    "admin",
    "moderator",
    "designer",
    "team_leader",
    "designer_manager",
    "moderator_manager",
    "client"
  ],
  "inbox.view": [
    "admin",
    "moderator",
    "team_leader",
    "moderator_manager"
  ],
  "inbox.broadcast": [
    "admin"
  ],
  "export.conversations": [
    "admin"
  ],
  "catalog.manage": [
    "admin"
  ],
  "inventory.manage": [
    "admin"
  ],
  "orders.create": [
    "admin",
    "moderator",
    "designer",
    "team_leader",
    "designer_manager",
    "moderator_manager"
  ],
  "tasks.create": [
    "admin",
    "moderator",
    "team_leader",
    "designer_manager",
    "moderator_manager"
  ],
  "tasks.viewAll": [
    "admin",
    "moderator",
    "designer",
    "team_leader",
    "designer_manager",
    "moderator_manager",
    "client"
  ],
  "tasks.viewOwn": [
    "moderator",
    "designer",
    "team_leader",
    "designer_manager",
    "moderator_manager"
  ],
  "clients.view": [
    "admin",
    "team_leader",
    "designer_manager",
    "moderator_manager"
  ],
  "pr.log": [
    "admin",
    "moderator",
    "designer",
    "team_leader",
    "designer_manager",
    "moderator_manager"
  ],
  "kpi.viewTeam": [
    "admin"
  ],
  "moderators.viewLive": [
    "admin",
    "moderator",
    "designer",
    "team_leader",
    "designer_manager",
    "moderator_manager",
    "client"
  ],
  "performance.viewTeam": [
    "admin",
    "team_leader",
    "moderator_manager"
  ],
  "quality.view": [
    "admin",
    "team_leader",
    "moderator_manager",
    "moderator"
  ],
  "academy.manage": [
    "admin",
    "team_leader",
    "moderator_manager"
  ],
  "attendance.viewTeam": [
    "admin",
    "team_leader",
    "moderator_manager",
    "designer_manager"
  ],
  "attendance.viewMonth": [
    "admin",
    "team_leader",
    "moderator_manager",
    "designer_manager"
  ],
  "attendance.requests": [
    "admin",
    "team_leader",
    "moderator_manager",
    "designer_manager"
  ],
  "shifts.manage": [
    "admin"
  ],
  "ledger.view": [
    "admin"
  ],
  "finance.dailyProfits": [
    "admin"
  ],
  "finance.accounting": [
    "admin"
  ],
  "finance.receivables": [
    "admin"
  ],
  "finance.verifyPayments": [
    "admin",
    "moderator"
  ],
  "finance.smsPayments": [
    "admin",
    "moderator"
  ],
  "settings.users": [
    "admin"
  ],
  "settings.funnel": [
    "admin"
  ],
  "settings.whatsapp": [
    "admin"
  ],
  "settings.notifications": [
    "admin",
    "moderator",
    "designer",
    "team_leader",
    "designer_manager",
    "moderator_manager",
    "client"
  ],
  "profile.viewOwn": [
    "admin",
    "moderator",
    "designer",
    "team_leader",
    "designer_manager",
    "moderator_manager",
    "client"
  ],
  "salary.viewOwn": [
    "designer",
    "moderator"
  ],
  "performance.viewOwn": [
    "designer",
    "team_leader",
    "designer_manager"
  ],
  "inbox.reply": [
    "admin",
    "moderator",
    "team_leader",
    "moderator_manager"
  ],
  "orders.view": [
    "admin",
    "moderator",
    "designer",
    "team_leader",
    "designer_manager",
    "moderator_manager"
  ],
  "orders.manageStatus": [
    "admin"
  ],
  "payments.verify": [
    "admin"
  ],
  "orders.approve": [
    "admin"
  ],
  "pr.approve": [
    "admin"
  ],
  "kpi.viewOwn": [
    "admin",
    "moderator",
    "designer",
    "team_leader",
    "designer_manager",
    "moderator_manager"
  ],
  "kpi.statement": [
    "admin"
  ],
  "catalog.view": [
    "admin",
    "moderator",
    "designer",
    "team_leader",
    "designer_manager",
    "moderator_manager"
  ],
  "inventory.view": [
    "admin",
    "moderator",
    "designer",
    "team_leader",
    "designer_manager",
    "moderator_manager"
  ]
};
// New KPI entries use capability gates; personal performance also has a moderator-only guard.
const kpiSidebarChecks = [
  { id: 'my-kpi-performance', cap: 'kpi.viewOwn', roles: ['moderator'], capabilityRoles: ['admin', 'moderator', 'designer', 'team_leader', 'designer_manager', 'moderator_manager'] },
  { id: 'team-hub', cap: 'kpi.viewTeam', roles: ['admin'], capabilityRoles: ['admin'] },
];
// Every item's visibility now comes from its page's capability in src/lib/access/routes.ts; the role
// sets above are what each item showed for before the map, so nothing moved for anyone.
const source = readFileSync('src/components/dashboard/sidebar.tsx', 'utf8');
const actualItems = [...source.matchAll(/\{ id: '([^']+)'[^\n]+href: '([^']+)' \}/g)];
assert.doesNotMatch(source, /roles: (ALL|STAFF|MANAGEMENT|\[)/);
assert.equal(actualItems.length, sidebarChecks.length + kpiSidebarChecks.length + 1);
for (const [, id, href] of actualItems) {
  const kpi = kpiSidebarChecks.find(check => check.id === id);
  const check: { cap: string; roles: readonly string[] } | undefined = id === 'brands' ? { cap: 'brands.manage', roles: ['admin'] } : sidebarChecks.find(check => check.id === id) ?? kpi;
  assert.ok(check, 'Uncovered sidebar item: ' + id);
  assert.deepEqual(capabilitiesForPath(href), [check.cap], id + ':capability');
  const visibleTo = kpi ? kpi.capabilityRoles : check.roles;
  for (const role of LEGACY_ROLES) assert.equal(canOpenPath(presetFor(role), href), visibleTo.includes(role), id + ':visible:' + role);
}
for (const check of sidebarChecks) {
  for (const role of LEGACY_ROLES) assert.equal(can(presetFor(role), check.cap), check.roles.includes(role), check.id + ':' + role);
}
assert.match(source, /if \(item.id === 'my-kpi-performance' && user.role !== 'moderator'\) return false;/);
for (const check of kpiSidebarChecks) {
  for (const role of LEGACY_ROLES) {
    assert.equal(can(presetFor(role), check.cap), check.capabilityRoles.includes(role), check.id + ':capability:' + role);
    const visible = (check.id !== 'my-kpi-performance' || role === 'moderator') && can(presetFor(role), check.cap);
    assert.equal(visible, check.roles.includes(role), check.id + ':visible:' + role);
  }
}
for (const [cap, roles] of Object.entries(routeChecks)) for (const role of LEGACY_ROLES) assert.equal(can(presetFor(role), cap), roles.includes(role), cap + ':' + role);
for (const cap of CAPABILITIES) {
  assert.equal(can({ role: 'client', grants: [cap] }, cap), true);
  assert.equal(can({ role: 'admin', grants: [cap], revokes: [cap] }, cap), false);
}
assert.equal(can({ role: 'client', presetId: 'admin' }, 'kpi.statement'), true);
assert.equal(can({ role: 'admin', presetId: 'missing' }, 'kpi.statement'), true);
assert.equal(can({ role: 'missing' }, 'dashboard.view'), false);
assert.equal(can({ grants: ['unknown'] }, 'unknown'), false);
console.log('✓ every sidebar item, legacy role, V2 gate, grants, revokes and preset fallback');

const migratedRoutes = [
  {
    "path": "src/app/api/orders/route.ts",
    "method": "GET",
    "cap": "orders.view",
    "roles": [
      "admin",
      "moderator",
      "designer",
      "team_leader",
      "designer_manager",
      "moderator_manager"
    ]
  },
  {
    "path": "src/app/api/orders/route.ts",
    "method": "POST",
    "cap": "orders.create",
    "roles": [
      "admin",
      "moderator",
      "designer",
      "team_leader",
      "designer_manager",
      "moderator_manager"
    ]
  },
  {
    "path": "src/app/api/orders/staff/route.ts",
    "method": "GET",
    "cap": "orders.view",
    "roles": [
      "admin",
      "moderator",
      "designer",
      "team_leader",
      "designer_manager",
      "moderator_manager"
    ]
  },
  {
    "path": "src/app/api/orders/[id]/route.ts",
    "method": "GET",
    "cap": "orders.view",
    "roles": [
      "admin",
      "moderator",
      "designer",
      "team_leader",
      "designer_manager",
      "moderator_manager"
    ]
  },
  {
    "path": "src/app/api/orders/[id]/route.ts",
    "method": "PATCH",
    "cap": "orders.view",
    "roles": [
      "admin",
      "moderator",
      "designer",
      "team_leader",
      "designer_manager",
      "moderator_manager"
    ]
  },
  {
    "path": "src/app/api/orders/[id]/credentials/route.ts",
    "method": "GET",
    "cap": "orders.view",
    "roles": [
      "admin",
      "moderator",
      "designer",
      "team_leader",
      "designer_manager",
      "moderator_manager"
    ]
  },
  {
    "path": "src/app/api/pr/route.ts",
    "method": "GET",
    "cap": "pr.log",
    "roles": [
      "admin",
      "moderator",
      "designer",
      "team_leader",
      "designer_manager",
      "moderator_manager"
    ]
  },
  {
    "path": "src/app/api/pr/route.ts",
    "method": "POST",
    "cap": "pr.log",
    "roles": [
      "admin",
      "moderator",
      "designer",
      "team_leader",
      "designer_manager",
      "moderator_manager"
    ]
  },
  {
    "path": "src/app/api/pr/[id]/route.ts",
    "method": "PATCH",
    "cap": "pr.log",
    "roles": [
      "admin",
      "moderator",
      "designer",
      "team_leader",
      "designer_manager",
      "moderator_manager"
    ]
  },
  {
    "path": "src/app/api/brands/[brandId]/catalog/route.ts",
    "method": "GET",
    "cap": "catalog.view",
    "roles": [
      "admin",
      "moderator",
      "designer",
      "team_leader",
      "designer_manager",
      "moderator_manager"
    ]
  },
  {
    "path": "src/app/api/brands/[brandId]/catalog/route.ts",
    "method": "POST",
    "cap": "catalog.manage",
    "roles": [
      "admin"
    ]
  },
  {
    "path": "src/app/api/brands/[brandId]/inventory/route.ts",
    "method": "GET",
    "cap": "inventory.view",
    "roles": [
      "admin",
      "moderator",
      "designer",
      "team_leader",
      "designer_manager",
      "moderator_manager"
    ]
  },
  {
    "path": "src/app/api/brands/[brandId]/inventory/route.ts",
    "method": "POST",
    "cap": "inventory.manage",
    "roles": [
      "admin"
    ]
  },
  {
    "path": "src/app/api/kpi/cycle/route.ts",
    "method": "GET",
    "cap": "kpi.viewOwn",
    "roles": [
      "admin",
      "moderator",
      "designer",
      "team_leader",
      "designer_manager",
      "moderator_manager"
    ]
  },
  {
    "path": "src/app/api/kpi/statement/route.ts",
    "method": "GET",
    "cap": "kpi.statement",
    "roles": [
      "admin"
    ]
  },
  {
    "path": "src/app/api/kpi/manual/route.ts",
    "method": "POST",
    "cap": "kpi.statement",
    "roles": [
      "admin"
    ]
  },
  {
    "path": "src/app/api/kpi/policy/route.ts",
    "method": "POST",
    "cap": "kpi.statement",
    "roles": [
      "admin"
    ]
  },
  {
    "path": "src/app/api/kpi/approve-statement/route.ts",
    "method": "POST",
    "cap": "kpi.statement.approve",
    "roles": [
      "admin"
    ]
  },
  {
    "path": "src/app/api/finance/ledger/route.ts",
    "method": "GET",
    "cap": "ledger.view",
    "roles": [
      "admin"
    ]
  },
  {
    "path": "src/app/api/admin/conversations-export/route.ts",
    "method": "POST",
    "cap": "export.conversations",
    "roles": [
      "admin"
    ]
  }
];
migratedRoutes.push(
  { path: 'src/app/api/kpi/refund/route.ts', method: 'POST', cap: 'kpi.refund', roles: ['admin'] },
  { path: 'src/app/api/kpi/refund/route.ts', method: 'GET', cap: 'kpi.refund', roles: ['admin'] },
  { path: 'src/app/api/kpi/void-refund/route.ts', method: 'POST', cap: 'kpi.refund', roles: ['admin'] },
  { path: 'src/app/api/kpi/statement/approve/route.ts', method: 'POST', cap: 'kpi.statement.approve', roles: ['admin'] },
  { path: 'src/app/api/kpi/statement/route.ts', method: 'POST', cap: 'kpi.statement', roles: ['admin'] },
);
for (const route of migratedRoutes) {
  const source = readFileSync(route.path, 'utf8');
  assert.ok(source.includes(route.method), route.path + ':' + route.method);
  assert.ok(source.includes('requireCapability') || source.includes('requireStatementAdmin'), route.path);
  assert.ok(source.includes(route.cap) || (route.cap === 'kpi.statement' && readFileSync('src/lib/kpi/server/statement-api.ts', 'utf8').includes(route.cap)), route.path + ':missing capability');
  for (const role of LEGACY_ROLES) assert.equal(can(presetFor(role), route.cap), route.roles.includes(role), route.path + ':' + route.method + ':' + role);
}
// Secondary admin checks retain creator/closer/involved-user exceptions in the stores.
for (const role of LEGACY_ROLES) for (const cap of ['orders.manageStatus', 'payments.verify', 'orders.approve', 'pr.approve', 'kpi.viewTeam', 'catalog.manage', 'inventory.manage']) {
  for (const owns of [false, true]) assert.equal(can(presetFor(role), cap) || owns, role === 'admin' || owns, cap + ':self-scope:' + role);
}
console.log('✓ ' + migratedRoutes.length + ' migrated method gates and secondary self-access role checks');

for (const role of ['constructor', 'toString', '__proto__']) assert.equal(can({ role }, 'dashboard.view'), false);
assert.equal(can({ role: 'admin', presetId: 'constructor' }, 'ledger.view'), true);
