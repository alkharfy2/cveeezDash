'use client';
import { mostSpecificSidebarHref } from '@/lib/sidebar-active';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  Sidebar,
  SidebarHeader,
  SidebarContent,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarGroupContent,
  SidebarSeparator,
  useSidebar,
} from "@/components/ui/sidebar";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  LayoutDashboard, PlusCircle, ListTodo, Users, Settings, LogOut,
  BarChart3, CheckSquare, Calculator, FileText, User, UserCheck,
  Moon, Sun, Monitor, MessageCircle,
  Activity, AlertTriangle, Megaphone, 
  ChevronDown, ClipboardCheck, Zap,
  ChevronsLeft, ChevronsRight, Bell, Calendar, CalendarRange, Inbox, FileSpreadsheet, Wallet, GraduationCap,
  Workflow, Star, CalendarClock,
  FlaskConical, Smartphone, Briefcase, Shuffle, Mail, ShieldAlert,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { getAuth, signOut } from "firebase/auth";
import { useFirebaseApp, useUser, useFirestore } from "@/firebase";
import { collection, query, where, onSnapshot, limit, orderBy } from "firebase/firestore";
import { meterSnapshot } from "@/lib/read-meter-client";
import { playAlertSound } from "@/lib/alert-sound";
import { detectInboundAlert } from "@/lib/whatsapp/inbound-alert";
import type { Viewer } from "@/lib/inbox/conversation-access";
import { useLanguage } from "@/contexts/LanguageContext";
import { useTheme } from "@/contexts/ThemeContext";
import { useQuickCreate } from "@/contexts/QuickCreateContext";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import type { AccessConfig } from '@/lib/access/capabilities';
import { canOpen, canOpenPath } from '@/lib/access/routes';
import { isAttendanceTracked } from '@/lib/attendance/employee-config';
import { cn } from "@/lib/utils";
import { useMediaQuery } from "@/hooks/use-media-query";
import NotificationsDropdown from "./notifications-dropdown";
import LanguageToggle from "../common/LanguageToggle";

// The top bar's bell + language, moved here on md+ (the layout stops rendering the top bar there).
const SIDEBAR_TOOLS = 'flex shrink-0 items-center text-slate-300 [&_button]:h-8 [&_button]:w-8 [&_button:hover]:bg-slate-700/60 [&_button:hover]:text-white';

// ─── Config Types ────────────────────────────────────────────
interface SidebarItem {
  id: string;
  label: string;
  icon: LucideIcon;
  /** Who sees it comes from the page's capability in src/lib/access/routes.ts. */
  href: string;
  badge?: number;
}

interface SidebarSection {
  id: string;
  title: string;
  items: SidebarItem[];
  collapsible?: boolean;
  defaultCollapsed?: boolean;
  /** If set, section only visible to these roles */
  visibleToRoles?: string[];
}

// ─── Sidebar Configuration ──────────────────────────────────
// `title`/`label` hold i18n keys resolved with t() at render time (see translations.ts).
const SIDEBAR_SECTIONS: SidebarSection[] = [
  { id: 'main', title: 'sidebar.main', items: [
    { id: 'dashboard',    label: 'nav.dashboard',  icon: LayoutDashboard,  href: '/dashboard' },
  ] },
  { id: 'conversations', title: 'sidebar.conversations', items: [
    { id: 'whatsapp',             label: 'whatsapp.title',               icon: MessageCircle,     href: '/dashboard/whatsapp' },
    { id: 'whatsapp-broadcast',   label: 'sidebar.whatsapp_broadcast',         icon: Megaphone,         href: '/dashboard/whatsapp-broadcast' },
    { id: 'conversations-export',  label: 'sidebar.conversations_export',      icon: FileSpreadsheet,   href: '/dashboard/conversations-export' },
  ] },
  { id: 'sales', title: 'sidebar.sales', items: [
    { id: 'brands', label: 'sidebar.brands', icon: ListTodo, href: '/dashboard/brands' },
    { id: 'brand-catalog', label: 'sidebar.brand_catalog', icon: ListTodo, href: '/dashboard/brands/catalog' },
    { id: 'brand-inventory', label: 'sidebar.brand_inventory', icon: ListTodo, href: '/dashboard/brands/inventory' },
    { id: 'orders', label: 'sidebar.orders', icon: ListTodo, href: '/dashboard/orders' },
    { id: 'create-task',  label: 'nav.create_task',   icon: PlusCircle,       href: '/dashboard/create-task' },
    { id: 'tasks',        label: 'nav.tasks',        icon: ListTodo,         href: '/dashboard/tasks' },
    { id: 'my-tasks',     label: 'nav.my_tasks',         icon: CheckSquare,      href: '/dashboard/my-tasks' },
    { id: 'clients',              label: 'sidebar.clients',              icon: User,              href: '/dashboard/clients' },
  ] },
  { id: 'team', title: 'sidebar.team', items: [
    { id: 'courses', label: 'الكورسات', icon: GraduationCap, href: '/dashboard/academy/courses' },
    { id: 'shift-swaps', label: 'طلبات التبديل', icon: Calendar, href: '/dashboard/attendance/swaps' },
    { id: 'help', label: 'دليل الاستخدام', icon: FileText, href: '/dashboard/help' },
    { id: 'my-kpi-performance', label: 'sidebar.my_performance', icon: BarChart3, href: '/dashboard/me/performance' },
    { id: 'team-hub', label: 'sidebar.team_hub', icon: Users, href: '/dashboard/team' },
    { id: 'pr', label: 'sidebar.pr', icon: Users, href: '/dashboard/pr' },
    { id: 'kpi', label: 'sidebar.kpi', icon: BarChart3, href: '/dashboard/kpi' },
    { id: 'moderators-live', label: 'sidebar.moderators_live', icon: Activity,      href: '/dashboard/moderators-live' },
    { id: 'moderator-performance', label: 'sidebar.moderators_cockpit',        icon: UserCheck,         href: '/dashboard/moderator-performance' },
    { id: 'quality',               label: 'sidebar.quality',                    icon: Star,              href: '/dashboard/quality' },
    { id: 'academy',               label: 'sidebar.academy',                    icon: GraduationCap,     href: '/dashboard/academy' },
    { id: 'attendance',              label: 'sidebar.attendance',         icon: ClipboardCheck,    href: '/dashboard/attendance' },
    { id: 'attendance-month',        label: 'sidebar.attendance_month',   icon: CalendarRange,     href: '/dashboard/attendance/month' },
    { id: 'leave-requests',          label: 'sidebar.leave_requests',     icon: Inbox,             href: '/dashboard/attendance/requests' },
    { id: 'shifts',     label: 'sidebar.shifts', icon: Calendar,  href: '/dashboard/shifts' },
  ] },
  { id: 'financial', title: 'sidebar.financial', collapsible: true, defaultCollapsed: true, items: [
    { id: 'ledger', label: 'دفتر الفلوس (تجريبي)', icon: Wallet, href: '/dashboard/finance/ledger' },
    { id: 'daily-profits', label: 'sidebar.daily_profits', icon: BarChart3, href: '/dashboard/daily-profits' },
    { id: 'accounting',            label: 'sidebar.accounting',   icon: Calculator,        href: '/dashboard/accounting' },
    { id: 'receivables',           label: 'sidebar.receivables',  icon: AlertTriangle,     href: '/dashboard/receivables' },
    { id: 'payment-verification',  label: 'sidebar.payment_verification', icon: ClipboardCheck,    href: '/dashboard/payment-verification' },
    { id: 'sms-payments', label: 'sidebar.sms_payments', icon: FileText, href: '/dashboard/sms-payments' },
  ] },
  // Sanad staff tools. Admin-only as a section: «مراجعة جودة سند» opens for moderators too (routes.ts), but its
  // reviewers reach it by link until the owner names them.
  { id: 'sanad', title: 'sidebar.sanad', collapsible: true, defaultCollapsed: true, visibleToRoles: ['admin'], items: [
    { id: 'sanad-sim',         label: 'sidebar.sanad_sim',         icon: FlaskConical,  href: '/dashboard/sanad/sim' },
    { id: 'sanad-plans',       label: 'sidebar.sanad_plans',       icon: Wallet,        href: '/dashboard/sanad/plans' },
    { id: 'sanad-gateway',     label: 'sidebar.sanad_gateway',     icon: Smartphone,    href: '/dashboard/sanad/gateway' },
    { id: 'sanad-supply',      label: 'sidebar.sanad_supply',      icon: Briefcase,     href: '/dashboard/sanad/supply' },
    { id: 'sanad-talent',      label: 'sidebar.sanad_talent',      icon: Users,         href: '/dashboard/sanad/talent' },
    { id: 'sanad-tailor',      label: 'sidebar.sanad_tailor',      icon: FileText,      href: '/dashboard/sanad/tailor' },
    { id: 'sanad-allocations', label: 'sidebar.sanad_allocations', icon: Shuffle,       href: '/dashboard/sanad/allocations' },
    { id: 'sanad-daily',       label: 'sidebar.sanad_daily',       icon: CalendarClock, href: '/dashboard/sanad/daily' },
    { id: 'sanad-gmail',       label: 'sidebar.sanad_gmail',       icon: Mail,          href: '/dashboard/sanad/gmail' },
    { id: 'sanad-safety',      label: 'sidebar.sanad_safety',      icon: ShieldAlert,   href: '/dashboard/sanad/safety' },
    { id: 'sanad-review',      label: 'sidebar.sanad_review',      icon: Star,          href: '/dashboard/sanad/review' },
    { id: 'sanad-metrics',     label: 'sidebar.sanad_metrics',     icon: BarChart3,     href: '/dashboard/sanad/metrics' },
  ] },
  { id: 'settings', title: 'nav.settings', collapsible: true, defaultCollapsed: true, items: [
    { id: 'users',      label: 'nav.users',       icon: Users,     href: '/dashboard/users' },
    { id: 'funnel',     label: 'sidebar.funnel',   icon: Workflow,  href: '/dashboard/settings/funnel' },
    { id: 'wa-settings', label: 'sidebar.wa_settings', icon: Settings, href: '/dashboard/whatsapp/settings' },
    { id: 'read-meter', label: 'استهلاك القراءات', icon: Activity, href: '/dashboard/read-meter' },
    { id: 'notif-settings', label: 'sidebar.notif_settings', icon: Bell,  href: '/dashboard/settings/notifications' },
    { id: 'profile',        label: 'nav.profile',           icon: User,  href: '/dashboard/profile' },
  ] },
  { id: 'personal', title: 'sidebar.personal', items: [
    { id: 'salary', label: 'sidebar.salary', icon: Wallet, href: '/dashboard/salary' },
    { id: 'my-performance', label: 'sidebar.my_performance', icon: Activity, href: '/dashboard/my-performance' },
  ] },
];

type SidebarUser = AccessConfig & { attendanceProfile?: { track?: boolean | null } | null };

function isSidebarItemVisible(user: SidebarUser, item: SidebarItem): boolean {
  if (item.id === 'my-kpi-performance' && user.role !== 'moderator') return false;
  // Check-in/out lives on the home page, so taking «لوحة التحكم» away keeps it as «تسجيل الحضور».
  if (item.id === 'dashboard') return canOpenPath(user, item.href) || isAttendanceTracked(user);
  return canOpenPath(user, item.href);
}

/** Where to send someone whose page was taken away: their first visible tab, or null if none. */
export function firstAllowedSidebarHref(user: SidebarUser | null | undefined): string | null {
  if (!user?.role) return null;
  for (const section of SIDEBAR_SECTIONS) {
    for (const item of section.items) if (isSidebarItemVisible(user, item)) return item.href;
  }
  return null;
}

// ─── localStorage key for collapsed state ────────────────────
const COLLAPSED_KEY = 'cveeez-sidebar-collapsed';

function getStoredCollapsed(): Record<string, boolean> {
  if (typeof window === 'undefined') return {};
  try {
    return JSON.parse(localStorage.getItem(COLLAPSED_KEY) || '{}');
  } catch { return {}; }
}

function storeCollapsed(state: Record<string, boolean>) {
  if (typeof window === 'undefined') return;
  localStorage.setItem(COLLAPSED_KEY, JSON.stringify(state));
}

// ─── Component ───────────────────────────────────────────────
export function DashboardSidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const app = useFirebaseApp();
  const auth = getAuth(app);
  const firestore = useFirestore();
  const { t, dir } = useLanguage();
  const { user } = useUser();
  const { setOpenMobile, state, toggleSidebar } = useSidebar();
  const { theme, setTheme, resolvedTheme } = useTheme();
  const { openQuickCreate, canCreate } = useQuickCreate();
  const isCollapsed = state === 'collapsed';
  const isDesktop = useMediaQuery('(min-width: 768px)');

  // WhatsApp unread count for badge
  const [waUnreadCount, setWaUnreadCount] = useState(0);
  const [waSalesUnreadCount, setWaSalesUnreadCount] = useState(0);
  // Per-channel baseline of unread counts for the loud-alert detector (null until the first snapshot).
  const officialUnreadSeenRef = useRef<Map<string, number> | null>(null);
  const salesUnreadSeenRef = useRef<Map<string, number> | null>(null);
  // Read from inside the snapshot listeners without re-subscribing them when the user doc refreshes.
  const alertViewerRef = useRef<Viewer | null>(null);
  alertViewerRef.current = user?.uid && user?.role
    ? { uid: user.uid, role: user.role, allowedBrands: (user as { allowedBrands?: string[] }).allowedBrands }
    : null;

  // No badge or loud alert for someone whose «واتساب» tab was taken away.
  const inboxOpen = !!user && canOpen(user, 'inbox.view');

  // Listen to WhatsApp conversations with unread messages
  useEffect(() => {
    if (!firestore || !inboxOpen) return;

    // orderBy DESC matters: with a range filter and no explicit orderBy, Firestore
    // orders ASCENDING on the range field, so this was summing the fifty
    // LEAST-unread conversations and under-reporting the badge whenever more than
    // 50 threads had unread messages. Served by the automatic single-field index —
    // no composite index needed. The limit stays at 50: lowering it made the badge
    // stop reacting to new messages during a backlog, when it matters most.
    // (Proper fix — scope to `assignedModerator` and use a count() aggregate —
    // needs a composite index; scheduled with the Phase-3 index deploy.)
    const q = query(
      collection(firestore, 'whatsapp_conversations'),
      where('unreadCount', '>', 0),
      orderBy('unreadCount', 'desc'),
      limit(50)
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      meterSnapshot('sidebar-unread-cveeez', snapshot);
      const totalUnread = snapshot.docs.reduce((sum, doc) => {
        const data = doc.data();
        return sum + (data.unreadCount || 0);
      }, 0);
      setWaUnreadCount(totalUnread);

      // Loud 2-second alert for a NEW customer message on a conversation that's mine / unclaimed / AI's
      const viewer = alertViewerRef.current;
      if (viewer) {
        const r = detectInboundAlert(snapshot, officialUnreadSeenRef.current, viewer, 'cveeez');
        officialUnreadSeenRef.current = r.seen;
        if (r.alert) void playAlertSound();
      }
    }, () => {
      // Silently ignore errors (missing index, etc.)
    });

    return () => unsubscribe();
  }, [firestore, inboxOpen]);

  // Listen to Sales WhatsApp conversations with unread messages
  useEffect(() => {
    if (!firestore || !inboxOpen) return;

    const q = query(
      collection(firestore, 'sales_whatsapp_conversations'),
      where('unreadCount', '>', 0),
      orderBy('unreadCount', 'desc'),
      limit(50)
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      meterSnapshot('sidebar-unread-promptmaster', snapshot);
      const totalUnread = snapshot.docs.reduce((sum, doc) => {
        const data = doc.data();
        return sum + (data.unreadCount || 0);
      }, 0);
      setWaSalesUnreadCount(totalUnread);

      const viewer = alertViewerRef.current;
      if (viewer) {
        const r = detectInboundAlert(snapshot, salesUnreadSeenRef.current, viewer, 'promptmaster');
        salesUnreadSeenRef.current = r.seen;
        if (r.alert) void playAlertSound();
      }
    }, () => {});

    return () => unsubscribe();
  }, [firestore, inboxOpen]);

  // Collapsible sections state
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const stored = getStoredCollapsed();
    // Apply stored state, falling back to section defaults
    const initial: Record<string, boolean> = {};
    for (const section of SIDEBAR_SECTIONS) {
      if (section.collapsible) {
        if (stored[section.id] !== undefined) {
          initial[section.id] = stored[section.id];
        } else {
          // For admin, financial is open by default; for others, use defaultCollapsed
          initial[section.id] = user?.role === 'admin' ? false : (section.defaultCollapsed ?? false);
        }
      }
    }
    setCollapsedSections(initial);
  }, [user?.role]);

  const toggleSection = useCallback((sectionId: string) => {
    setCollapsedSections(prev => {
      const next = { ...prev, [sectionId]: !prev[sectionId] };
      storeCollapsed(next);
      return next;
    });
  }, []);

  const handleLogout = async () => {
    const { Capacitor } = await import('@capacitor/core');
    if (Capacitor.isNativePlatform()) {
      try {
        const { FirebaseAuthentication } = await import('@capacitor-firebase/authentication');
        await FirebaseAuthentication.signOut();
      } catch { /* non-fatal */ }
      // Clear stored credentials so app doesn't auto-restore on next open
      try {
        const { clearCredentials } = await import('@/lib/native/auth-storage');
        await clearCredentials();
      } catch { /* non-fatal */ }
    }
    await signOut(auth);
    router.push('/login');
  };

  const handleLinkClick = () => {
    setOpenMobile(false);
  };

  // Filter items by the role and this person's «الصلاحيات»
  const filterByRole = useCallback((items: SidebarItem[]) => {
    if (!user?.role) return [];
    return items.filter(item => isSidebarItemVisible(user, item));
  }, [user]);

  // Check if section is visible to user
  const isSectionVisible = useCallback((section: SidebarSection) => {
    if (!user?.role) return false;
    if (!section.visibleToRoles || section.visibleToRoles.length === 0) return true;
    return section.visibleToRoles.includes(user.role!);
  }, [user?.role]);

  // Theme options
  const themeOptions = [
    { value: 'light' as const, icon: Sun, color: 'text-amber-500' },
    { value: 'dark' as const, icon: Moon, color: 'text-indigo-500' },
    { value: 'system' as const, icon: Monitor, color: 'text-slate-500' },
  ];

  const getRoleBadge = (role: string) => {
    const colors: Record<string, string> = {
      admin: 'bg-red-500/10 text-red-600 dark:text-red-400',
      moderator: 'bg-teal-500/10 text-teal-600 dark:text-teal-400',
      team_leader: 'bg-cyan-500/10 text-cyan-600 dark:text-cyan-400',
      designer_manager: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400',
      moderator_manager: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
      designer: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
    };
    return { label: t(`role.${role}`), color: colors[role] || 'bg-gray-500/10 text-gray-600 dark:text-gray-400' };
  };

  const roleBadge = user?.role ? getRoleBadge(user.role) : null;

  // Visible sections with filtered items
  const visibleSections = useMemo(() => {
    return SIDEBAR_SECTIONS
      .filter(isSectionVisible)
      .map(section => ({
        ...section,
        items: filterByRole(section.items).map(item => {
          // Inject real-time WhatsApp unread badge
          if (item.id === 'whatsapp' && (waUnreadCount + waSalesUnreadCount) > 0) {
            return { ...item, badge: waUnreadCount + waSalesUnreadCount };
          }
          // «لوحة التحكم» taken away: the home page shows check-in only.
          if (item.id === 'dashboard' && user && !canOpenPath(user, item.href)) {
            return { ...item, label: 'تسجيل الحضور', icon: CalendarClock };
          }
          return item;
        }),
      }))
      .filter(section => section.items.length > 0);
  }, [isSectionVisible, filterByRole, waUnreadCount, waSalesUnreadCount, user]);

  const activeHref = mostSpecificSidebarHref(pathname, visibleSections.flatMap(section => section.items.map(item => item.href)));
  const isActive = (href: string) => href === activeHref;

  return (
    <Sidebar side={dir === 'rtl' ? 'right' : 'left'} collapsible="icon" className="bg-[#0F172A] text-slate-400 border-r border-slate-800/50 [&>[data-sidebar=sidebar]]:text-slate-400">
      <SidebarHeader className="border-b border-slate-800/50 pb-4">
        <div className="flex items-center gap-3 px-3 pt-4">
          <div className="relative shrink-0">
            <div className="absolute inset-0 bg-primary rounded-xl blur opacity-75"></div>
            <div className="relative bg-primary p-2 rounded-xl shadow-lg shadow-primary/30">
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" className="w-6 h-6 text-white fill-current">
                <path d="M12 2L2 7v10c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V7l-10-5z"/>
                <path d="M10 17l-4-4 1.41-1.41L10 14.17l6.59-6.59L18 9l-8 8z" fill="white" opacity="0.9"/>
              </svg>
            </div>
          </div>
          {!isCollapsed && (
            <div className="flex-1 min-w-0">
              <span className="font-bold text-xl text-white block">
                Cveezy
              </span>
              <p className="text-[10px] text-slate-500 dark:text-slate-400 font-medium truncate">{t('sidebar.tagline')}</p>
            </div>
          )}
        </div>

        {/* User Profile Section */}
        {user && !isCollapsed && (
          <div className="mt-3 mx-3 p-3 rounded-xl bg-slate-800/50 border border-slate-800/50">
            <div className="flex items-center gap-3">
              <Avatar className="h-10 w-10 border-2 border-primary/20">
                <AvatarImage src={user?.photoURL || undefined} alt={user?.displayName || ''} />
                <AvatarFallback className="bg-primary/20 text-white/90 text-sm font-semibold">
                  {user?.displayName?.charAt(0) || user?.email?.charAt(0) || 'U'}
                </AvatarFallback>
              </Avatar>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-slate-100 truncate">
                  {user?.displayName || user?.email?.split('@')[0]}
                </p>
                {roleBadge && (
                  <span className={`inline-block mt-1 px-2 py-0.5 rounded-full text-[10px] font-semibold ${roleBadge.color}`}>
                    {roleBadge.label}
                  </span>
                )}
              </div>
              {isDesktop && <div className={SIDEBAR_TOOLS}><NotificationsDropdown /><LanguageToggle /></div>}
            </div>
          </div>
        )}
        {user && isCollapsed && (
          <div className="flex flex-col items-center gap-1 mt-2">
            <Avatar className="h-8 w-8 border-2 border-primary/20">
              <AvatarImage src={user?.photoURL || undefined} alt={user?.displayName || ''} />
              <AvatarFallback className="bg-primary/20 text-white/90 text-xs font-semibold">
                {user?.displayName?.charAt(0) || user?.email?.charAt(0) || 'U'}
              </AvatarFallback>
            </Avatar>
            {isDesktop && <div className={cn(SIDEBAR_TOOLS, 'flex-col')}><NotificationsDropdown /><LanguageToggle /></div>}
          </div>
        )}
      </SidebarHeader>

      <SidebarContent className="px-2 py-2">
        {/* Quick Create Button — role allows it and «إنشاء المهام» wasn't taken away */}
        {canCreate && !isCollapsed && (
          <div className="px-2 mb-2">
            <button
              onClick={() => { openQuickCreate(); handleLinkClick(); }}
              className="w-full flex items-center gap-2 px-3 py-2.5 rounded-lg text-sm font-medium bg-gradient-to-l from-amber-500/10 to-emerald-500/10 hover:from-amber-500/20 hover:to-emerald-500/20 border border-amber-500/20 dark:border-amber-500/30 text-amber-700 dark:text-amber-400 transition-all"
            >
              <Zap className="w-4 h-4" />
              {t('sidebar.quick_create')}
              <kbd className="mr-auto text-[10px] opacity-60 bg-white/50 dark:bg-black/20 px-1.5 py-0.5 rounded hidden lg:inline-block">
                Ctrl+Shift+N
              </kbd>
            </button>
          </div>
        )}
        {canCreate && isCollapsed && (
          <div className="flex justify-center mb-2">
            <button
              onClick={() => { openQuickCreate(); handleLinkClick(); }}
              title={t('sidebar.quick_create')}
              className="p-2 rounded-lg text-amber-700 dark:text-amber-400 hover:bg-amber-500/10 transition-all"
            >
              <Zap className="w-5 h-5" />
            </button>
          </div>
        )}

        {visibleSections.map((section, idx) => (
          <div key={section.id}>
            {idx > 0 && <SidebarSeparator className="my-2" />}
            <SidebarGroup>
              {section.collapsible ? (
                <Collapsible
                  open={!collapsedSections[section.id]}
                  onOpenChange={() => toggleSection(section.id)}
                >
                  <CollapsibleTrigger asChild>
                    <SidebarGroupLabel className="px-2 text-[10px] font-semibold uppercase tracking-wide text-slate-500 mb-1 cursor-pointer hover:text-white flex items-center justify-between w-full">
                      <span>{t(section.title)}</span>
                      <ChevronDown className={cn(
                        "w-3.5 h-3.5 transition-transform duration-200",
                        collapsedSections[section.id] && "-rotate-90"
                      )} />
                    </SidebarGroupLabel>
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <SidebarGroupContent>
                      <SidebarMenu className="gap-1">
                        {section.items.map(item => (
                          <SidebarMenuItem key={item.id}>
                            <SidebarMenuButton asChild isActive={isActive(item.href)} tooltip={t(item.label)} className="rounded-xl text-slate-400 hover:bg-slate-800 hover:text-white data-[active=true]:bg-primary data-[active=true]:text-white data-[active=true]:shadow-lg data-[active=true]:shadow-primary/30">
                              <Link href={item.href} onClick={handleLinkClick} className="flex items-center gap-3 px-3 py-2.5 rounded-xl transition-all">
                                <item.icon className="w-5 h-5" />
                                <span className="font-medium">{t(item.label)}</span>
                                {item.badge != null && item.badge > 0 && (
                                  <span className="mr-auto text-[10px] font-bold bg-red-500 text-white rounded-full px-2 py-0.5 min-w-[18px] text-center">
                                    {item.badge > 99 ? '99+' : item.badge}
                                  </span>
                                )}
                              </Link>
                            </SidebarMenuButton>
                          </SidebarMenuItem>
                        ))}
                      </SidebarMenu>
                    </SidebarGroupContent>
                  </CollapsibleContent>
                </Collapsible>
              ) : (
                <>
                  <SidebarGroupLabel className="px-2 text-[10px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                    {t(section.title)}
                  </SidebarGroupLabel>
                  <SidebarGroupContent>
                    <SidebarMenu className="gap-1">
                      {section.items.map(item => (
                        <SidebarMenuItem key={item.id}>
                          <SidebarMenuButton asChild isActive={isActive(item.href)} tooltip={t(item.label)} className="rounded-xl text-slate-400 hover:bg-slate-800 hover:text-white data-[active=true]:bg-primary data-[active=true]:text-white data-[active=true]:shadow-lg data-[active=true]:shadow-primary/30">
                            <Link href={item.href} onClick={handleLinkClick} className="flex items-center gap-3 px-3 py-2.5 rounded-xl transition-all">
                              <item.icon className="w-5 h-5" />
                              <span className="font-medium">{t(item.label)}</span>
                              {item.badge != null && item.badge > 0 && (
                                <span className="mr-auto text-[10px] font-bold bg-red-500 text-white rounded-full px-2 py-0.5 min-w-[18px] text-center">
                                  {item.badge > 99 ? '99+' : item.badge}
                                </span>
                              )}
                            </Link>
                          </SidebarMenuButton>
                        </SidebarMenuItem>
                      ))}
                    </SidebarMenu>
                  </SidebarGroupContent>
                </>
              )}
            </SidebarGroup>
          </div>
        ))}
      </SidebarContent>

      <SidebarFooter className="border-t border-slate-800/50 mt-auto p-2">
        {/* Theme Toggle */}
        {!isCollapsed && (
        <div className="px-2 py-2 mb-1">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {t('sidebar.appearance')}
            </span>
            <div className="flex items-center gap-1">
              <div className={cn(
                "w-1.5 h-1.5 rounded-full transition-colors",
                resolvedTheme === 'dark' ? "bg-indigo-400" : "bg-amber-400"
              )} />
              <span className="text-[10px] text-slate-500 dark:text-slate-400">
                {resolvedTheme === 'dark' ? t('theme.dark') : t('theme.light')}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-0.5 p-0.5 rounded-xl bg-slate-800">
            {themeOptions.map((opt) => (
              <button
                key={opt.value}
                onClick={() => setTheme(opt.value)}
                className={cn(
                  "flex-1 flex items-center justify-center p-1.5 rounded-md transition-all duration-200",
                  theme === opt.value
                    ? "bg-slate-700 shadow-sm"
                    : "hover:bg-slate-700/50"
                )}
                title={opt.value === 'light' ? t('theme.light') : opt.value === 'dark' ? t('theme.dark') : t('theme.system')}
              >
                <opt.icon className={cn("h-3.5 w-3.5", theme === opt.value ? opt.color : "text-slate-400")} />
              </button>
            ))}
          </div>
        </div>
        )}

        <SidebarMenu className="gap-1">
          {user && canOpenPath(user, '/dashboard/profile') && <SidebarMenuItem>
            <SidebarMenuButton asChild tooltip={t('nav.settings')} isActive={pathname === '/dashboard/profile'} className="rounded-xl hover:bg-slate-800 hover:text-white data-[active=true]:bg-primary data-[active=true]:text-white data-[active=true]:shadow-lg data-[active=true]:shadow-primary/30">
              <Link href="/dashboard/profile" onClick={handleLinkClick} className="flex items-center gap-3 px-3 py-2.5 rounded-xl transition-all">
                <Settings className="w-5 h-5" />
                <span className="font-medium">{t('nav.settings')}</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>}
          <SidebarMenuItem>
            <SidebarMenuButton onClick={handleLogout} tooltip={t('nav.logout')} className="flex items-center gap-3 px-3 py-2.5 rounded-xl transition-all hover:bg-red-950/20 hover:text-red-400">
              <LogOut className="w-5 h-5" />
              <span className="font-medium">{t('nav.logout')}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>

          {/* Toggle collapse/expand */}
          <SidebarMenuItem>
            <SidebarMenuButton
              onClick={toggleSidebar}
              tooltip={isCollapsed ? t('sidebar.expand') : t('sidebar.collapse')}
              className="flex items-center gap-3 px-3 py-2.5 rounded-xl transition-all hover:bg-slate-800 hover:text-white"
            >
              {dir === 'rtl' ? (
                isCollapsed ? <ChevronsLeft className="w-5 h-5" /> : <ChevronsRight className="w-5 h-5" />
              ) : (
                isCollapsed ? <ChevronsRight className="w-5 h-5" /> : <ChevronsLeft className="w-5 h-5" />
              )}
              <span className="font-medium">{isCollapsed ? t('sidebar.expand') : t('sidebar.collapse')}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  );
}
