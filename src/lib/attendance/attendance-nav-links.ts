import { ATTENDANCE_MANAGER_ROLES } from './settings-types';
import type { AccessConfig } from '../access/capabilities';
import { isPathRevoked } from '../access/routes';

// Today has its own role array; the other manager views share the settings guard.
const TODAY_VIEWERS = ['admin', 'team_leader', 'moderator_manager', 'designer_manager'];
// Swaps has no page guard. Reuse STAFF from the dashboard sidebar.
const SWAP_VIEWERS = ['admin', 'moderator', 'designer', 'team_leader', 'designer_manager', 'moderator_manager'];

type NavUser = AccessConfig | null | undefined;
type NavDependencies = { managerRoles?: ReadonlySet<string> };
export type AttendanceNavLink = { href: string; label: string };

export function getAttendanceNavLinks(
  user: NavUser,
  { managerRoles = ATTENDANCE_MANAGER_ROLES }: NavDependencies = {},
): AttendanceNavLink[] {
  if (!user) return [];
  const role = user.role ?? '';
  const links = [
    { href: '/dashboard/attendance', label: 'اليوم', visible: TODAY_VIEWERS.includes(role) },
    { href: '/dashboard/attendance/month', label: 'الشهر', visible: managerRoles.has(role) },
    { href: '/dashboard/attendance/requests', label: 'الطلبات', visible: managerRoles.has(role) },
    { href: '/dashboard/attendance/swaps', label: 'التبديلات', visible: SWAP_VIEWERS.includes(role) },
    { href: '/dashboard/shifts', label: 'الشيفتات', visible: role === 'admin' },
    { href: '/dashboard/attendance/settings', label: 'الإعدادات', visible: managerRoles.has(role) },
  ];
  // A page taken away in «الصلاحيات» drops out of the strip too.
  return links.filter(link => link.visible && !isPathRevoked(user, link.href)).map(({ href, label }) => ({ href, label }));
}
