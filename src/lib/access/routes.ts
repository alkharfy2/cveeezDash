// Which capability opens which dashboard page — one map shared by the sidebar, the bottom bar, the
// route guard and the «الصلاحيات» screen.
//
// The role stays the ceiling: a person's permissions can only take a page away from what their role
// already opens. The pages, APIs and Firestore rules behind most tabs still check the role, so a
// grant beyond it would show a tab whose page refuses — the screen saves take-aways only.
import { can, PRESETS, CAPABILITIES, type AccessConfig } from './capabilities';

type AccessUser = AccessConfig | null | undefined;
type RouteRule = { path: string; caps: readonly string[]; exact?: boolean };

// Sidebar order first (the permissions screen lists tabs in this order), then pages off the menu.
// A page matches its own path and everything under it; the longest path wins.
const ROUTE_RULES: readonly RouteRule[] = [
  { path: '/dashboard', caps: ['dashboard.view'], exact: true },
  { path: '/dashboard/whatsapp', caps: ['inbox.view'] },
  { path: '/dashboard/whatsapp-broadcast', caps: ['inbox.broadcast'] },
  { path: '/dashboard/conversations-export', caps: ['export.conversations'] },
  { path: '/dashboard/brands', caps: ['brands.manage'] },
  { path: '/dashboard/brands/catalog', caps: ['catalog.manage'] },
  { path: '/dashboard/brands/inventory', caps: ['inventory.manage'] },
  { path: '/dashboard/orders', caps: ['orders.view'] },
  { path: '/dashboard/create-task', caps: ['tasks.create'] },
  { path: '/dashboard/tasks', caps: ['tasks.viewAll'], exact: true },
  // A task opens from «مهامي» too, so either permission opens the task pages.
  { path: '/dashboard/tasks', caps: ['tasks.viewAll', 'tasks.viewOwn'] },
  { path: '/dashboard/my-tasks', caps: ['tasks.viewOwn'] },
  { path: '/dashboard/clients', caps: ['clients.view'] },
  { path: '/dashboard/academy/courses', caps: ['courses.view'] },
  { path: '/dashboard/attendance/swaps', caps: ['shifts.swap'] },
  { path: '/dashboard/help', caps: ['help.view'] },
  { path: '/dashboard/me/performance', caps: ['kpi.viewOwn'] },
  { path: '/dashboard/team', caps: ['kpi.viewTeam'] },
  { path: '/dashboard/pr', caps: ['pr.log'] },
  { path: '/dashboard/kpi', caps: ['kpi.viewTeam'] },
  { path: '/dashboard/moderators-live', caps: ['moderators.viewLive'] },
  { path: '/dashboard/moderator-performance', caps: ['performance.viewTeam'] },
  { path: '/dashboard/quality', caps: ['quality.view'] },
  { path: '/dashboard/academy', caps: ['academy.manage'] },
  { path: '/dashboard/attendance', caps: ['attendance.viewTeam'] },
  { path: '/dashboard/attendance/month', caps: ['attendance.viewMonth'] },
  { path: '/dashboard/attendance/requests', caps: ['attendance.requests'] },
  { path: '/dashboard/shifts', caps: ['shifts.manage'] },
  { path: '/dashboard/finance/ledger', caps: ['ledger.view'] },
  { path: '/dashboard/daily-profits', caps: ['finance.dailyProfits'] },
  { path: '/dashboard/accounting', caps: ['finance.accounting'] },
  { path: '/dashboard/receivables', caps: ['finance.receivables'] },
  { path: '/dashboard/payment-verification', caps: ['finance.verifyPayments'] },
  { path: '/dashboard/sms-payments', caps: ['finance.smsPayments'] },
  { path: '/dashboard/users', caps: ['settings.users'] },
  { path: '/dashboard/settings/funnel', caps: ['settings.funnel'] },
  { path: '/dashboard/whatsapp/settings', caps: ['settings.whatsapp'] },
  { path: '/dashboard/read-meter', caps: ['finance.accounting'] },
  // Sanad staff tools (supply report, simulator): admin-only; their APIs check the admin role too.
  { path: '/dashboard/sanad', caps: ['settings.funnel'] },
  { path: '/dashboard/sanad/tailor', caps: ['settings.funnel'] },
  // Sanad quality review (K3): the reviewers are moderators. The page shell opens for the inbox capability; the
  // API itself admits only the reviewers named on the page's settings, plus admins.
  { path: '/dashboard/sanad/review', caps: ['inbox.view'] },
  { path: '/dashboard/settings/notifications', caps: ['settings.notifications'] },
  { path: '/dashboard/profile', caps: ['profile.viewOwn'] },
  { path: '/dashboard/salary', caps: ['salary.viewOwn'] },
  { path: '/dashboard/my-performance', caps: ['performance.viewOwn'] },
  // Off the menu.
  { path: '/dashboard/kpi/statement', caps: ['kpi.statement'] },
  { path: '/dashboard/attendance/settings', caps: ['attendance.manage'] },
  { path: '/dashboard/unverified-payments', caps: ['payments.verify'] },
  { path: '/dashboard/whatsapp/campaigns', caps: ['inbox.broadcast'] },
  { path: '/dashboard/whatsapp/numbers', caps: ['settings.whatsapp'] },
  { path: '/dashboard/whatsapp/sendpulse', caps: ['settings.whatsapp'] },
  { path: '/dashboard/whatsapp/catalog', caps: ['settings.whatsapp'] },
  { path: '/dashboard/whatsapp/experiment', caps: ['settings.whatsapp'] },
];

function matches(rule: RouteRule, path: string): boolean {
  return path === rule.path || (!rule.exact && path.startsWith(rule.path + '/'));
}

/** The capabilities that open a page (any one is enough); [] = the page isn't permission-gated. */
export function capabilitiesForPath(pathname: string): readonly string[] {
  const path = pathname.split(/[?#]/)[0].replace(/\/+$/, '');
  let best: RouteRule | undefined;
  for (const rule of ROUTE_RULES) {
    if (!matches(rule, path)) continue;
    if (!best || rule.path.length > best.path.length || (rule.path.length === best.path.length && rule.exact)) best = rule;
  }
  return best?.caps ?? [];
}

function roleCaps(role: string | undefined): readonly string[] {
  return role && Object.prototype.hasOwnProperty.call(PRESETS, role) ? PRESETS[role] : [];
}

/** Does the role itself open this capability (before any per-person permission)? */
export function roleOpens(user: AccessUser, capability: string): boolean {
  return roleCaps(user?.role).includes(capability);
}

/** Allowed AND inside the role — what decides whether a tab shows. */
export function canOpen(user: AccessUser, capability: string): boolean {
  return can(user, capability) && roleOpens(user, capability);
}

export function canOpenPath(user: AccessUser, pathname: string): boolean {
  const caps = capabilitiesForPath(pathname);
  return caps.length === 0 || caps.some(cap => canOpen(user, cap));
}

/**
 * Route guard: true only for a page the role opens but this person's permissions took away. A page
 * the role never opened is left to its own guard, exactly as before this map existed.
 */
export function isPathRevoked(user: AccessUser, pathname: string): boolean {
  const caps = capabilitiesForPath(pathname);
  return caps.some(cap => roleOpens(user, cap)) && !caps.some(cap => can(user, cap));
}

/** Capabilities that open a page, in menu order; the rest are actions inside pages. */
export const PAGE_CAPABILITIES: readonly string[] = [...new Set(ROUTE_RULES.flatMap(rule => rule.caps))];
export const ACTION_CAPABILITIES: readonly string[] = CAPABILITIES.filter(cap => !PAGE_CAPABILITIES.includes(cap));

/** What the «الصلاحيات» screen saves: take-aways inside the role — no grants, no preset. */
export function normalizeAccess(role: string, revokes: readonly string[]): { presetId: string; grants: string[]; revokes: string[] } {
  const inRole = roleCaps(role);
  return { presetId: '', grants: [], revokes: [...new Set(revokes)].filter(cap => inRole.includes(cap)) };
}

/** False for an older save: a grant, a preset, or a take-away outside the role. */
export function isNormalizedAccess(role: string, stored: { presetId?: string | null; grants?: readonly string[] | null; revokes?: readonly string[] | null }): boolean {
  const current = { presetId: stored.presetId || '', grants: stored.grants || [], revokes: stored.revokes || [] };
  return JSON.stringify(normalizeAccess(role, current.revokes)) === JSON.stringify(current);
}
