import assert from 'node:assert/strict';
import { getAttendanceNavLinks } from '../attendance/attendance-nav-links';

const routes = (role: string, managerRoles?: ReadonlySet<string>) =>
  getAttendanceNavLinks({ role }, { managerRoles }).map(link => link.href);
const all = [
  '/dashboard/attendance',
  '/dashboard/attendance/month',
  '/dashboard/attendance/requests',
  '/dashboard/attendance/swaps',
  '/dashboard/shifts',
  '/dashboard/attendance/settings',
];
assert.deepEqual(routes('admin'), all);
assert.deepEqual(routes('moderator'), ['/dashboard/attendance/swaps']);
assert.deepEqual(routes('designer'), ['/dashboard/attendance/swaps']);
for (const role of ['team_leader', 'moderator_manager', 'designer_manager']) {
  assert.deepEqual(routes(role), all.filter(href => href !== '/dashboard/shifts'));
}
assert.deepEqual(getAttendanceNavLinks(null), []);
assert.deepEqual(getAttendanceNavLinks({}), []);
assert.deepEqual(routes('unknown'), []);
// Inject the shared manager guard without loading or mocking Firebase/Next modules.
assert.deepEqual(routes('designer', new Set(['designer'])), [
  '/dashboard/attendance/month',
  '/dashboard/attendance/requests',
  '/dashboard/attendance/swaps',
  '/dashboard/attendance/settings',
]);
assert.deepEqual(routes('admin', new Set()), [
  '/dashboard/attendance', '/dashboard/attendance/swaps', '/dashboard/shifts',
]);
console.log('✓ attendance navigation follows page guards and sidebar staff access');
