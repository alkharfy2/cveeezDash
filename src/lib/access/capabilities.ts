// Presets derived from the legacy sidebar and V2 server checks.
export interface AccessConfig {
  role?: string;
  presetId?: string;
  grants?: string[];
  revokes?: string[];
}
export const LEGACY_ROLES = ["admin","moderator","designer","team_leader","designer_manager","moderator_manager","client"] as const;
export const CAPABILITY_ROLES: Readonly<Record<string, readonly string[]>> = {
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
  "courses.view": [
    "admin",
    "moderator",
    "designer",
    "team_leader",
    "designer_manager",
    "moderator_manager"
  ],
  "shifts.swap": [
    "admin",
    "moderator",
    "designer",
    "team_leader",
    "designer_manager",
    "moderator_manager"
  ],
  "help.view": [
    "admin",
    "moderator",
    "designer",
    "team_leader",
    "designer_manager",
    "moderator_manager"
  ],
  "kpi.viewOwn": [
    "admin",
    "moderator",
    "designer",
    "team_leader",
    "designer_manager",
    "moderator_manager"
  ],
  "kpi.refund": ["admin"],
  "kpi.statement.approve": ["admin"],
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
  ],
  "inbox.unlockOwnership": [
    "admin",
    "team_leader",
    "moderator_manager"
  ],
  "attendance.manage": [
    "admin",
    "team_leader",
    "moderator_manager",
    "designer_manager"
  ],
  "moderators.attendanceOverride": [
    "admin",
    "team_leader",
    "moderator_manager"
  ],
  "brands.manage": [
    "admin"
  ],
  "quality.settings": [
    "admin"
  ],
  "tasks.deliverUnpaid": [
    "admin"
  ],
  "attendance.decideLeave": [
    "admin"
  ],
  "media.manage": [
    "admin"
  ],
  "ledger.reconcile": [
    "admin"
  ],
  "payments.unlink": [
    "admin"
  ]
};
export const CAPABILITIES = Object.keys(CAPABILITY_ROLES);
export const PRESETS: Readonly<Record<string, readonly string[]>> = Object.fromEntries(LEGACY_ROLES.map(role => [role, CAPABILITIES.filter(cap => CAPABILITY_ROLES[cap].includes(role))]));
export function presetFor(role: string): AccessConfig {
  return { role };
}
export function can(user: AccessConfig | null | undefined, capability: string): boolean {
  if (!user || !CAPABILITIES.includes(capability)) return false;
  const preset = (user.presetId && Object.prototype.hasOwnProperty.call(PRESETS, user.presetId) ? PRESETS[user.presetId] : undefined)
    ?? (user.role && Object.prototype.hasOwnProperty.call(PRESETS, user.role) ? PRESETS[user.role] : undefined)
    ?? [];
  return !user.revokes?.includes(capability) && (preset.includes(capability) || user.grants?.includes(capability) === true);
}
