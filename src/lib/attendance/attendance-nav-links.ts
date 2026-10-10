import { ATTENDANCE_MANAGER_ROLES } from './settings-types';

// Today has its own role array; the other manager views share the settings guard.
const TODAY_VIEWERS = ['admin', 'team_leader', 'moderator_manager', 'designer_manager'];
// Swaps has no page guard. Reuse STAFF from the dashboard sidebar.
const SWAP_VIEWERS = ['admin', 'moderator', 'designer', 'team_leader', 'designer_manager', 'moderator_manager'];

type NavUser = { role?: string | null } | null | undefined;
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
  return links.filter(link => link.visible).map(({ href, label }) => ({ href, label }));
}
