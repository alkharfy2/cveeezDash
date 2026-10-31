import assert from 'node:assert/strict';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CAPABILITIES, LEGACY_ROLES, PRESETS, presetFor } from '../access/capabilities';
import {
  ACTION_CAPABILITIES, PAGE_CAPABILITIES, canOpen, canOpenPath, capabilitiesForPath, isNormalizedAccess,
  isPathRevoked, normalizeAccess,
} from '../access/routes';

// Every dashboard page is mapped, except the ones anyone signed in may open.
const UNGATED = new Set(['/dashboard/notifications', '/dashboard/notifications/diagnostic']);
function pages(dir: string, route: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return pages(full, route + '/' + name.replace(/^\[(.+)\]$/, 'x-$1'));
    return name === 'page.tsx' ? [route] : [];
  });
}
const routes = pages('src/app/dashboard', '/dashboard');
assert.ok(routes.length > 60, 'found the dashboard pages');
for (const route of routes) {
  assert.equal(capabilitiesForPath(route).length > 0, !UNGATED.has(route), route);
}

// Segment-aware prefixes, longest path wins, query strings ignored.
assert.deepEqual(capabilitiesForPath('/dashboard/whatsapp-broadcast'), ['inbox.broadcast']);
assert.deepEqual(capabilitiesForPath('/dashboard/whatsapp/settings'), ['settings.whatsapp']);
assert.deepEqual(capabilitiesForPath('/dashboard/whatsapp/follow-up-settings'), ['inbox.view']);
assert.deepEqual(capabilitiesForPath('/dashboard/whatsapp?conversation=cveeez:1'), ['inbox.view']);
assert.deepEqual(capabilitiesForPath('/dashboard/'), ['dashboard.view']);
assert.deepEqual(capabilitiesForPath('/dashboard/tasks'), ['tasks.viewAll']);
assert.deepEqual(capabilitiesForPath('/dashboard/tasks/abc/cv/edit'), ['tasks.viewAll', 'tasks.viewOwn']);
assert.deepEqual(capabilitiesForPath('/dashboard/attendance/swaps'), ['shifts.swap']);
assert.deepEqual(capabilitiesForPath('/dashboard/academy/courses'), ['courses.view']);
// The screen's two groups cover every capability exactly once.
assert.deepEqual([...PAGE_CAPABILITIES, ...ACTION_CAPABILITIES].sort(), [...CAPABILITIES].sort());

// Zero change: nobody without saved permissions is blocked anywhere.
for (const role of LEGACY_ROLES) {
  for (const route of routes) assert.equal(isPathRevoked(presetFor(role), route), false, role + ' ' + route);
}

// The «واتساب بس» moderator: every page capability taken away except the inbox.
const moderatorPages = PAGE_CAPABILITIES.filter(cap => PRESETS.moderator.includes(cap));
const waOnly = { role: 'moderator', revokes: moderatorPages.filter(cap => cap !== 'inbox.view') };
assert.equal(canOpenPath(waOnly, '/dashboard/whatsapp'), true);
assert.equal(isPathRevoked(waOnly, '/dashboard/whatsapp'), false);
for (const path of ['/dashboard', '/dashboard/tasks', '/dashboard/tasks/abc', '/dashboard/my-tasks', '/dashboard/orders', '/dashboard/quality', '/dashboard/salary', '/dashboard/profile', '/dashboard/moderators-live']) {
  assert.equal(isPathRevoked(waOnly, path), true, path);
  assert.equal(canOpenPath(waOnly, path), false, path);
}
// Pages a moderator never had keep their own guard (not this one); ungated pages stay open.
assert.equal(isPathRevoked(waOnly, '/dashboard/clients'), false);
assert.equal(isPathRevoked(waOnly, '/dashboard/notifications'), false);
// A task still opens from «مهامي» when only «عرض المهام» is taken away.
assert.equal(isPathRevoked({ role: 'moderator', revokes: ['tasks.viewAll'] }, '/dashboard/tasks/abc'), false);
assert.equal(isPathRevoked({ role: 'moderator', revokes: ['tasks.viewAll'] }, '/dashboard/tasks'), true);

// The role is the ceiling: a grant beyond it (or a bigger preset) never shows a tab.
assert.equal(canOpen({ role: 'moderator', grants: ['academy.manage'] }, 'academy.manage'), false);
assert.equal(canOpen({ role: 'moderator', presetId: 'admin' }, 'settings.users'), false);
assert.equal(canOpenPath({ role: 'moderator', grants: ['clients.view'] }, '/dashboard/clients'), false);
assert.equal(canOpen(null, 'dashboard.view'), false);
assert.equal(canOpen({ role: 'constructor' }, 'dashboard.view'), false);

// No redirect loop: wherever a tab shows, the guard lets the page open.
for (const role of LEGACY_ROLES) {
  const inRole = PRESETS[role];
  for (let i = 0; i < inRole.length; i++) {
    const user = { role, revokes: inRole.filter((_, j) => (j + i) % 3 === 0) };
    for (const route of routes) if (canOpenPath(user, route)) assert.equal(isPathRevoked(user, route), false, role + ' ' + route);
  }
}

// The live record that showed the old two-list trap (Oct-31): inbox.view ticked in both lists.
const rami = {
  role: 'moderator', presetId: '',
  grants: ['academy.manage', 'orders.create', 'salary.viewOwn', 'inbox.reply', 'pr.log', 'inbox.view'],
  revokes: ['orders.create', 'catalog.manage', 'inbox.reply', 'orders.manageStatus', 'orders.approve', 'catalog.view', 'performance.viewOwn', 'profile.viewOwn', 'attendance.viewTeam', 'inbox.view'],
};
assert.equal(canOpenPath(rami, '/dashboard/whatsapp'), false, 'take-away wins, as can() always did');
assert.equal(isNormalizedAccess('moderator', rami), false);
assert.deepEqual(normalizeAccess('moderator', rami.revokes), {
  presetId: '', grants: [], revokes: ['orders.create', 'inbox.reply', 'catalog.view', 'profile.viewOwn', 'inbox.view'],
});
assert.equal(isNormalizedAccess('moderator', {}), true);
assert.equal(isNormalizedAccess('moderator', { presetId: '', grants: [], revokes: ['inbox.view'] }), true);
assert.equal(isNormalizedAccess('moderator', { revokes: ['settings.users'] }), false);
assert.deepEqual(normalizeAccess('admin', ['inbox.view', 'inbox.view']).revokes, ['inbox.view']);

console.log('✓ page map, zero change per role, «واتساب بس», role ceiling, no redirect loop, old-save cleanup');
