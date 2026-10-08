'use client';

import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Checkbox } from '@/components/ui/checkbox';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useToast } from '@/hooks/use-toast';
import { useUser, useFirestore } from '@/firebase';
import { useCollection } from '@/firebase/firestore/use-collection';
import { collection, query, where } from 'firebase/firestore';
import { apiFetch } from '@/lib/api-client';
import type { User as UserType } from '@/lib/types';
import { isActiveUser } from '@/lib/users';
import {
  Search,
  UserPlus,
  Edit,
  Trash2,
  MoreVertical,
  Download,
  Users as UsersIcon,
  Crown,
  Headset,
  Paintbrush,
  UserRound,
  Target,
  PencilRuler,
  ClipboardList,
  ShieldCheck,
  ShieldOff,
  Copy,
  CheckCircle2,
  Ban,
  Loader2,
  RefreshCw,
  ArrowUpDown,
  UserCheck,
} from 'lucide-react';

// ─────────────────────────── Helpers & config ───────────────────────────

type RoleKey =
  | 'admin'
  | 'moderator'
  | 'designer'
  | 'client'
  | 'team_leader'
  | 'designer_manager'
  | 'moderator_manager';

const ROLE_CONFIG: Record<
  RoleKey,
  { label: string; Icon: React.ElementType; badge: string; ring: string }
> = {
  admin: {
    label: 'مدير',
    Icon: Crown,
    badge: 'bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-300 border-red-200 dark:border-red-900',
    ring: 'ring-red-400/60',
  },
  team_leader: {
    label: 'قائد فريق',
    Icon: Target,
    badge: 'bg-orange-100 text-orange-700 dark:bg-orange-950/40 dark:text-orange-300 border-orange-200 dark:border-orange-900',
    ring: 'ring-orange-400/60',
  },
  moderator_manager: {
    label: 'مدير المودريتور',
    Icon: ClipboardList,
    badge: 'bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 border-amber-200 dark:border-amber-900',
    ring: 'ring-amber-400/60',
  },
  designer_manager: {
    label: 'مدير المصممين',
    Icon: PencilRuler,
    badge: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300 border-indigo-200 dark:border-indigo-900',
    ring: 'ring-indigo-400/60',
  },
  moderator: {
    label: 'مشرف',
    Icon: Headset,
    badge: 'bg-blue-100 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300 border-blue-200 dark:border-blue-900',
    ring: 'ring-blue-400/60',
  },
  designer: {
    label: 'مصمم',
    Icon: Paintbrush,
    badge: 'bg-purple-100 text-purple-700 dark:bg-purple-950/40 dark:text-purple-300 border-purple-200 dark:border-purple-900',
    ring: 'ring-purple-400/60',
  },
  client: {
    label: 'عميل',
    Icon: UserRound,
    badge: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border-emerald-200 dark:border-emerald-900',
    ring: 'ring-emerald-400/60',
  },
};

// Display order for chips / role grouping (managers & leaders first, clients last).
const ROLE_ORDER: RoleKey[] = [
  'admin',
  'team_leader',
  'moderator_manager',
  'designer_manager',
  'moderator',
  'designer',
  'client',
];

const roleLabel = (role?: string) =>
  (role && ROLE_CONFIG[role as RoleKey]?.label) || role || '—';

function toJsDate(v: unknown): Date | null {
  if (!v) return null;
  try {
    if (typeof v === 'object' && v !== null && 'toDate' in v && typeof (v as any).toDate === 'function') {
      return (v as any).toDate();
    }
    const d = new Date(v as any);
    return isNaN(d.getTime()) ? null : d;
  } catch {
    return null;
  }
}

function fmtDate(v: unknown): string {
  const d = toJsDate(v);
  if (!d) return '—';
  return d.toLocaleDateString('ar-EG', { year: 'numeric', month: 'short', day: 'numeric' });
}

function getInitials(name?: string): string {
  if (!name?.trim()) return 'U';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].charAt(0).toUpperCase();
  return (parts[0].charAt(0) + parts[1].charAt(0)).toUpperCase();
}

// ─────────────────────────── Small presentational bits ───────────────────────────

function Kpi({
  title,
  value,
  Icon,
  tone = 'default',
}: {
  title: string;
  value: React.ReactNode;
  Icon: React.ElementType;
  tone?: 'default' | 'good' | 'warn' | 'info';
}) {
  const toneRing: Record<string, string> = {
    default: '',
    good: 'border-emerald-200 dark:border-emerald-900',
    warn: 'border-red-200 dark:border-red-900',
    info: 'border-blue-200 dark:border-blue-900',
  };
  const toneIcon: Record<string, string> = {
    default: 'text-primary bg-primary/10',
    good: 'text-emerald-600 bg-emerald-100 dark:bg-emerald-900/30',
    warn: 'text-red-600 bg-red-100 dark:bg-red-900/30',
    info: 'text-blue-600 bg-blue-100 dark:bg-blue-900/30',
  };
  return (
    <Card className={toneRing[tone]}>
      <CardContent className="p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-xs sm:text-sm font-medium text-muted-foreground">{title}</p>
            <p className="text-2xl sm:text-3xl font-bold mt-1 tabular-nums">{value}</p>
          </div>
          <div className={`p-2.5 rounded-full shrink-0 ${toneIcon[tone]}`}>
            <Icon className="h-5 w-5" />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function RoleBadge({ role }: { role?: string }) {
  const cfg = (role && ROLE_CONFIG[role as RoleKey]) || null;
  const Icon = cfg?.Icon || UserRound;
  return (
    <Badge
      variant="outline"
      className={`gap-1.5 font-medium ${
        cfg?.badge ||
        'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300 border-gray-200 dark:border-gray-700'
      }`}
    >
      <Icon className="h-3.5 w-3.5" />
      {cfg?.label || role || '—'}
    </Badge>
  );
}

function StatusPill({ active }: { active: boolean }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
        active
          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
          : 'bg-rose-100 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300'
      }`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${active ? 'bg-emerald-500' : 'bg-rose-500'}`} />
      {active ? 'نشط' : 'معطل'}
    </span>
  );
}

function UserAvatar({ u }: { u: UserType }) {
  const cfg = ROLE_CONFIG[u.role as RoleKey];
  const active = isActiveUser(u);
  return (
    <div className="relative shrink-0">
      <Avatar className={`h-10 w-10 ring-2 ${cfg?.ring || 'ring-border'} ${active ? '' : 'grayscale opacity-70'}`}>
        {u.photoURL ? <AvatarImage src={u.photoURL} alt={u.name} /> : null}
        <AvatarFallback className="bg-gradient-to-br from-slate-500 to-slate-700 text-white text-sm font-bold">
          {getInitials(u.name)}
        </AvatarFallback>
      </Avatar>
      <span
        className={`absolute -bottom-0.5 -left-0.5 h-3 w-3 rounded-full ring-2 ring-background ${
          active ? 'bg-emerald-500' : 'bg-gray-400'
        }`}
        title={active ? 'نشط' : 'معطل'}
      />
    </div>
  );
}

// Per-row action menu (shared by table + cards). Module-scoped so it isn't
// remounted on every parent render.
function RowActions({
  u,
  myUid,
  busyId,
  onEdit,
  onCopyEmail,
  onToggle,
  onDelete,
}: {
  u: UserType;
  myUid?: string;
  busyId: string | null;
  onEdit: (id: string) => void;
  onCopyEmail: (email: string) => void;
  onToggle: (u: UserType) => void;
  onDelete: (u: UserType) => void;
}) {
  const isSelf = u.id === myUid;
  const active = isActiveUser(u);
  const busy = busyId === u.id;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" disabled={busy} aria-label={`إجراءات ${u.name}`}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <MoreVertical className="h-4 w-4" />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuLabel>إجراءات</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => onEdit(u.id)}>
          <Edit className="h-4 w-4 ml-2" />
          تعديل البيانات
        </DropdownMenuItem>
        {u.email && (
          <DropdownMenuItem onClick={() => onCopyEmail(u.email)}>
            <Copy className="h-4 w-4 ml-2" />
            نسخ البريد
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        {isSelf ? (
          <DropdownMenuItem disabled>
            <UserCheck className="h-4 w-4 ml-2" />
            حسابك الحالي
          </DropdownMenuItem>
        ) : active ? (
          <DropdownMenuItem className="text-rose-600 focus:text-rose-600" onClick={() => onToggle(u)}>
            <Ban className="h-4 w-4 ml-2" />
            تعطيل الحساب
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem className="text-emerald-600 focus:text-emerald-600" onClick={() => onToggle(u)}>
            <ShieldCheck className="h-4 w-4 ml-2" />
            تفعيل الحساب
          </DropdownMenuItem>
        )}
        {!isSelf && (
          <DropdownMenuItem className="text-red-600 focus:text-red-600" onClick={() => onDelete(u)}>
            <Trash2 className="h-4 w-4 ml-2" />
            أرشفة
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ─────────────────────────── Page ───────────────────────────

type SortKey = 'name' | 'newest' | 'lastLogin' | 'status';

function PageSkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-12 w-full" />
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-24" />
        ))}
      </div>
      <Skeleton className="h-96" />
    </div>
  );
}

export default function UsersPage() {
  const { user } = useUser();
  const firestore = useFirestore();
  const router = useRouter();
  const { toast } = useToast();

  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [sortKey, setSortKey] = useState<SortKey>('name');

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busyId, setBusyId] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const [userToDelete, setUserToDelete] = useState<UserType | null>(null);
  // سبب التعطيل/الأرشفة — بيتسجل مع مين وإمتى (قرار المالك، أكتوبر 2026).
  const [statusReason, setStatusReason] = useState('');
  const [userToDeactivate, setUserToDeactivate] = useState<UserType | null>(null);
  const [bulkConfirm, setBulkConfirm] = useState<null | { activate: boolean; count: number }>(null);

  // Current user's Firestore record (for admin gate + self-row protection).
  const currentUserQuery = useMemo(() => {
    if (!firestore || !user) return null;
    return query(collection(firestore, 'users'), where('uid', '==', user.uid));
  }, [firestore, user]);
  const { data: currentUserData, loading: currentUserLoading } = useCollection<UserType>(currentUserQuery);
  const currentUser = currentUserData?.[0];
  const isAdmin = currentUser?.role === 'admin';

  /**
   * إعادة توزيع محادثات الموظفين اللي مبقوش شغالين.
   *
   * خطوتين عن قصد: تجربة بلا كتابة الأول عشان الأدمن يشوف كام محادثة وكام عميل
   * مستني، وبعدين تأكيد. ده مش زرار بيتداس بالغلط — بيغيّر ملكية مئات المحادثات.
   */
  const [reassigning, setReassigning] = useState(false);
  const [reassignProgress, setReassignProgress] = useState(0);
  const reassignOrphaned = useCallback(async () => {
    setReassigning(true);
    try {
      const preview = await apiFetch('/api/admin/reassign-orphaned').then(r => r.json());
      if (!preview?.ok) throw new Error(preview?.error || 'فشل الفحص');
      if (preview.planned === 0) {
        toast({ title: 'مفيش حاجة تتوزّع', description: 'كل المحادثات مع موظفين شغالين.' });
        return;
      }
      const ok = window.confirm(
        `${preview.orphanedTotal} محادثة بلا صاحب شغّال، منهم ${preview.customersWaiting} عميل مستني رد.\n\n`
        + `هتتوزّع على ${preview.activeModerators} مودريتور نشط.\n\n`
        + 'العمولة والإيراد مش هيتغيروا — دي بتتحسب من سجل المبيعات مش من ملكية المحادثة.\n\n'
        + 'تكمّل؟',
      );
      if (!ok) return;
      // كل تشغيلة بتكتب 2000 محادثة كحد أقصى (سقف الدفعة). أول مرة اتشغّل الزرار
      // على الإنتاج كان فيه ~6800 محادثة، فوقف عند 2000 والباقي فضل مكانه والمالك
      // مكانش يعرف. بنلفّ لحد ما يخلص بدل ما نسيبه يفتكر إنه خلص وهو لأ.
      let total = 0;
      for (let round = 0; round < 12; round++) {
        const res = await apiFetch('/api/admin/reassign-orphaned?dry=0', { method: 'POST' }).then(r => r.json());
        if (!res?.ok) throw new Error(res?.error || 'فشل التوزيع');
        total += res.written;
        if (res.written === 0) break;
        setReassignProgress(total);
      }
      toast({
        title: `تم توزيع ${total} محادثة`,
        description: 'كل محادثة عليها سجل «متحوّلة من» باسم صاحبها الأصلي.',
      });
    } catch (e) {
      toast({
        variant: 'destructive',
        title: 'فشل التوزيع',
        description: e instanceof Error ? e.message : 'خطأ غير متوقع',
      });
    } finally {
      setReassigning(false);
      setReassignProgress(0);
    }
  }, [toast]);
  const myUid = user?.uid;

  // All users (live).
  const usersQuery = useMemo(() => {
    if (!firestore) return null;
    return query(collection(firestore, 'users'));
  }, [firestore]);
  const { data: users, loading: usersLoading } = useCollection<UserType>(usersQuery);

  // Stats.
  const stats = useMemo(() => {
    const list = users || [];
    const byRole: Record<string, number> = {};
    let active = 0;
    let inactive = 0;
    let staff = 0;
    for (const u of list) {
      byRole[u.role] = (byRole[u.role] || 0) + 1;
      if (isActiveUser(u)) active++;
      else inactive++;
      if (u.role !== 'client') staff++;
    }
    return { total: list.length, active, inactive, staff, byRole };
  }, [users]);

  // Filter + sort.
  const filteredUsers = useMemo(() => {
    let list = [...(users || [])];

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      list = list.filter(
        (u) =>
          u.name?.toLowerCase().includes(q) ||
          u.email?.toLowerCase().includes(q) ||
          u.phoneNumber?.includes(q)
      );
    }
    if (roleFilter !== 'all') list = list.filter((u) => u.role === roleFilter);
    if (statusFilter !== 'all') {
      list = list.filter((u) => (statusFilter === 'active' ? isActiveUser(u) : !isActiveUser(u)));
    }

    list.sort((a, b) => {
      switch (sortKey) {
        case 'newest':
          return (toJsDate(b.createdAt)?.getTime() || 0) - (toJsDate(a.createdAt)?.getTime() || 0);
        case 'lastLogin':
          return (toJsDate(b.lastLoginAt)?.getTime() || 0) - (toJsDate(a.lastLoginAt)?.getTime() || 0);
        case 'status':
          return Number(isActiveUser(b)) - Number(isActiveUser(a)) ||
            (a.name || '').localeCompare(b.name || '', 'ar');
        case 'name':
        default:
          return (a.name || '').localeCompare(b.name || '', 'ar');
      }
    });
    return list;
  }, [users, searchQuery, roleFilter, statusFilter, sortKey]);

  // Selection helpers (scoped to the currently filtered list).
  const selectableIds = useMemo(() => filteredUsers.map((u) => u.id), [filteredUsers]);
  const allSelected = selectableIds.length > 0 && selectableIds.every((id) => selected.has(id));
  const someSelected = selectableIds.some((id) => selected.has(id));

  const toggleSelectAll = useCallback(
    (checked: boolean) => {
      setSelected((prev) => {
        const next = new Set(prev);
        if (checked) selectableIds.forEach((id) => next.add(id));
        else selectableIds.forEach((id) => next.delete(id));
        return next;
      });
    },
    [selectableIds]
  );

  const toggleSelect = useCallback((id: string, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  // Drop selections that no longer match the filter.
  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev;
      const valid = new Set(selectableIds);
      const next = new Set<string>();
      prev.forEach((id) => valid.has(id) && next.add(id));
      return next.size === prev.size ? prev : next;
    });
  }, [selectableIds]);

  const selectedUsers = useMemo(
    () => filteredUsers.filter((u) => selected.has(u.id)),
    [filteredUsers, selected]
  );

  // ── Active/inactive toggle (server route — also disables Firebase Auth) ──
  const setActiveApi = useCallback(async (uid: string, isActive: boolean, reason?: string) => {
    const res = await apiFetch('/api/admin/set-user-active', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uid, isActive, reason: reason?.trim() || undefined }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || data.error || 'فشل تحديث حالة المستخدم');
    return data as { authUpdated?: boolean; openTasks?: number | null; fixedSalary?: number | null };
  }, []);

  const runToggle = useCallback(
    async (u: UserType, nextActive: boolean) => {
      setBusyId(u.id);
      try {
        const data = await setActiveApi(u.id, nextActive, nextActive ? undefined : statusReason);
        // مهام مفتوحة باسم الموظف اللي اتعطّل — التوزيع قرار بشري، فبنقولها للأدمن هنا وحالًا.
        const openTasksNote = !nextActive && data.openTasks ? ` ⚠️ عنده ${data.openTasks} مهمة مفتوحة محتاجة إعادة توزيع.` : '';
        // المحاسبة بتحسب المرتب الثابت كامل لحد ما يتصفّر من ملف الموظف.
        const salaryNote = !nextActive && data.fixedSalary ? ` 💰 لسه في ملفه مرتب ثابت ${Math.round(data.fixedSalary).toLocaleString('en-US')} ج — المحاسبة هتحسبه لحد ما تصفّره من ملفه.` : '';
        toast({
          title: 'تم التحديث',
          description:
            data.authUpdated === false
              ? `تم ${nextActive ? 'تفعيل' : 'تعطيل'} ${u.name}، لكن تعذّر تحديث حساب الدخول — برجاء إعادة المحاولة.`
              : `تم ${nextActive ? 'تفعيل' : 'تعطيل'} ${u.name} بنجاح${openTasksNote}${salaryNote}`,
          variant: data.authUpdated === false ? 'destructive' : (openTasksNote || salaryNote) ? 'destructive' : 'default',
        });
      } catch (error: any) {
        toast({ variant: 'destructive', title: 'فشل', description: error.message });
      } finally {
        setBusyId(null);
        setUserToDeactivate(null);
        setStatusReason('');
      }
    },
    [setActiveApi, toast, statusReason]
  );

  // Deactivating blocks login entirely → confirm. Activating restores → run directly.
  const requestToggle = useCallback(
    (u: UserType) => {
      if (isActiveUser(u)) setUserToDeactivate(u);
      else runToggle(u, true);
    },
    [runToggle]
  );

  // Users a bulk action would actually change (excludes self + no-op state changes).
  const bulkTargets = useCallback(
    (activate: boolean) =>
      selectedUsers.filter((u) => u.id !== myUid && isActiveUser(u) !== activate),
    [selectedUsers, myUid]
  );

  const openBulk = useCallback(
    (activate: boolean) => {
      const n = bulkTargets(activate).length;
      if (n === 0) {
        toast({
          title: 'لا توجد تغييرات لتطبيقها',
          description: activate
            ? 'كل المستخدمين المحددين مُفعّلين بالفعل.'
            : 'كل المستخدمين المحددين معطّلون بالفعل (أو لم يتبقَّ سوى حسابك).',
        });
        return;
      }
      setBulkConfirm({ activate, count: n });
    },
    [bulkTargets, toast]
  );

  const runBulk = useCallback(
    async (activate: boolean) => {
      setBulkBusy(true);
      const targets = bulkTargets(activate);
      let ok = 0;
      let fail = 0;
      for (const u of targets) {
        try {
          await setActiveApi(u.id, activate, activate ? undefined : statusReason);
          ok++;
        } catch {
          fail++;
        }
      }
      setBulkBusy(false);
      setBulkConfirm(null);
      setSelected(new Set());
      setStatusReason('');
      toast({
        title: activate ? 'تم التفعيل' : 'تم التعطيل',
        description: `${ok} مستخدم${fail ? ` — فشل ${fail}` : ''}`,
        variant: fail ? 'destructive' : 'default',
      });
    },
    [bulkTargets, setActiveApi, toast, statusReason]
  );

  // «حذف» = أرشفة (قرار المالك ق32، أكتوبر 2026): الحساب بيتعطّل ويتخبى، والبيانات وحساب الدخول
  // المعطّل بيفضلوا. إعادة التفعيل من الصفحة بترجّعه.
  const handleDeleteUser = useCallback(async () => {
    if (!isAdmin || !userToDelete) return;
    setDeleting(true);
    try {
      const res = await apiFetch('/api/admin/delete-user', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uid: userToDelete.id, reason: statusReason.trim() || undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error || 'فشلت أرشفة المستخدم');
      toast({
        title: 'اتأرشف',
        description:
          data.authUpdated === false
            ? `اتأرشف ${userToDelete.name}، لكن تعذّر قفل حساب الدخول — برجاء إعادة المحاولة.`
            : `اتأرشف ${userToDelete.name}: الحساب اتقفل وبياناته محفوظة، وتقدر ترجّعه بإعادة التفعيل.`,
        variant: data.authUpdated === false ? 'destructive' : 'default',
      });
      setUserToDelete(null);
      setStatusReason('');
    } catch (error: any) {
      toast({ variant: 'destructive', title: 'فشل', description: error.message });
    } finally {
      setDeleting(false);
    }
  }, [isAdmin, userToDelete, toast, statusReason]);

  const copy = useCallback(
    (text: string, label: string) => {
      if (!text) return;
      navigator.clipboard?.writeText(text).then(
        () => toast({ title: 'تم النسخ', description: `${label}: ${text}` }),
        () => {}
      );
    },
    [toast]
  );

  const exportToCSV = useCallback(() => {
    const headers = ['الاسم', 'البريد الإلكتروني', 'رقم الهاتف', 'الدور', 'الحالة', 'تاريخ الإنشاء', 'آخر دخول'];
    const rows = filteredUsers.map((u) => [
      u.name || '',
      u.email || '',
      u.phoneNumber || '-',
      roleLabel(u.role),
      isActiveUser(u) ? 'نشط' : 'معطل',
      fmtDate(u.createdAt),
      fmtDate(u.lastLoginAt),
    ]);
    const csv = [headers, ...rows]
      .map((row) => row.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `users_${new Date().toISOString().split('T')[0]}.csv`;
    link.click();
  }, [filteredUsers]);

  // Redirect non-admins.
  useEffect(() => {
    if (!currentUserLoading && currentUser && !isAdmin) router.push('/dashboard');
  }, [isAdmin, currentUserLoading, currentUser, router]);

  if (usersLoading || currentUserLoading) return <PageSkeleton />;
  if (!isAdmin) return <PageSkeleton />;

  const sortLabels: Record<SortKey, string> = {
    name: 'الاسم (أ-ي)',
    newest: 'الأحدث إضافة',
    lastLogin: 'آخر دخول',
    status: 'النشط أولاً',
  };

  const rowActionProps = {
    myUid,
    busyId,
    onEdit: (id: string) => router.push(`/dashboard/users/${id}/edit`),
    onCopyEmail: (email: string) => copy(email, 'البريد'),
    onToggle: requestToggle,
    onDelete: setUserToDelete,
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-3xl font-headline font-bold flex items-center gap-2">
            <UsersIcon className="h-7 w-7 text-primary" />
            إدارة المستخدمين
          </h1>
          <p className="text-muted-foreground mt-1">
            {stats.total} مستخدم — {stats.active} نشط، {stats.inactive} معطل
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Button variant="outline" onClick={exportToCSV} className="min-h-[42px]">
            <Download className="h-4 w-4 ml-2" />
            تصدير CSV
          </Button>
          {/* محادثات الموظفين الخارجين. التعطيل بقى بيوزّعها أوتوماتيك، بس ده
              الردم الأثري لأي حد اتعطّل قبل كده — ومخرج يدوي لو التوزيع اللحظي
              فشل. بيبدأ بتجربة بلا كتابة عشان الأدمن يشوف الرقم الأول. */}
          <Button
            variant="outline"
            onClick={reassignOrphaned}
            disabled={reassigning}
            className="min-h-[42px]"
          >
            {reassigning
              ? <Loader2 className="h-4 w-4 ml-2 animate-spin" />
              : <RefreshCw className="h-4 w-4 ml-2" />}
            {reassigning && reassignProgress > 0 ? `جارٍ التوزيع… ${reassignProgress}` : 'توزيع محادثات الخارجين'}
          </Button>
          <Button onClick={() => router.push('/dashboard/users/add')} className="min-h-[42px]">
            <UserPlus className="h-4 w-4 ml-2" />
            إضافة مستخدم
          </Button>
        </div>
      </div>

      {/* KPI cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <Kpi title="إجمالي المستخدمين" value={stats.total} Icon={UsersIcon} tone="default" />
        <Kpi title="نشط" value={stats.active} Icon={CheckCircle2} tone="good" />
        <Kpi title="معطل" value={stats.inactive} Icon={ShieldOff} tone="warn" />
        <Kpi title="فريق العمل" value={stats.staff} Icon={UserCheck} tone="info" />
      </div>

      {/* Role distribution chips (click to filter) */}
      <div className="flex flex-wrap gap-2">
        <button
          onClick={() => setRoleFilter('all')}
          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium transition-colors ${
            roleFilter === 'all'
              ? 'bg-primary text-primary-foreground border-primary'
              : 'bg-background hover:bg-muted'
          }`}
        >
          الكل
          <span className="tabular-nums opacity-80">{stats.total}</span>
        </button>
        {ROLE_ORDER.filter((r) => (stats.byRole[r] || 0) > 0).map((r) => {
          const cfg = ROLE_CONFIG[r];
          const Icon = cfg.Icon;
          const activeChip = roleFilter === r;
          return (
            <button
              key={r}
              onClick={() => setRoleFilter(activeChip ? 'all' : r)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium transition-colors ${
                activeChip ? `${cfg.badge} ring-2 ${cfg.ring}` : 'bg-background hover:bg-muted'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {cfg.label}
              <span className="tabular-nums opacity-80">{stats.byRole[r]}</span>
            </button>
          );
        })}
      </div>

      {/* Toolbar */}
      <Card>
        <CardContent className="p-4 space-y-3">
          <div className="flex flex-col lg:flex-row gap-3">
            <div className="flex-1 relative">
              <Search className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="ابحث بالاسم، البريد، أو رقم الهاتف..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pr-10"
              />
            </div>
            <Tabs value={statusFilter} onValueChange={(v) => setStatusFilter(v as any)}>
              <TabsList className="grid grid-cols-3 w-full lg:w-auto">
                <TabsTrigger value="all">الكل</TabsTrigger>
                <TabsTrigger value="active">نشط</TabsTrigger>
                <TabsTrigger value="inactive">معطل</TabsTrigger>
              </TabsList>
            </Tabs>
            <Select value={sortKey} onValueChange={(v) => setSortKey(v as SortKey)}>
              <SelectTrigger className="w-full lg:w-44">
                <ArrowUpDown className="h-4 w-4 ml-2 shrink-0" />
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(sortLabels) as SortKey[]).map((k) => (
                  <SelectItem key={k} value={k}>
                    {sortLabels[k]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Bulk action bar */}
          {selected.size > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/50 px-3 py-2">
              <span className="text-sm font-medium">
                تم تحديد {selected.size} مستخدم
              </span>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  className="text-emerald-700 border-emerald-300 hover:bg-emerald-50 dark:text-emerald-300 dark:border-emerald-800 dark:hover:bg-emerald-950/30"
                  disabled={bulkBusy}
                  onClick={() => openBulk(true)}
                >
                  <ShieldCheck className="h-4 w-4 ml-1.5" />
                  تفعيل المحدد
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="text-rose-700 border-rose-300 hover:bg-rose-50 dark:text-rose-300 dark:border-rose-800 dark:hover:bg-rose-950/30"
                  disabled={bulkBusy}
                  onClick={() => openBulk(false)}
                >
                  <Ban className="h-4 w-4 ml-1.5" />
                  تعطيل المحدد
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
                  إلغاء التحديد
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Results */}
      {filteredUsers.length === 0 ? (
        <Card>
          <CardContent className="text-center py-16 text-muted-foreground">
            <UsersIcon className="h-12 w-12 mx-auto mb-4 opacity-40" />
            <p className="font-medium">لا يوجد مستخدمون مطابقون</p>
            <p className="text-sm mt-1">جرّب تغيير البحث أو الفلاتر</p>
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Desktop table */}
          <Card className="hidden md:block">
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-10">
                        <Checkbox
                          checked={allSelected ? true : someSelected ? 'indeterminate' : false}
                          onCheckedChange={(c) => toggleSelectAll(c === true)}
                          aria-label="تحديد الكل"
                        />
                      </TableHead>
                      <TableHead>المستخدم</TableHead>
                      <TableHead>رقم الهاتف</TableHead>
                      <TableHead>الدور</TableHead>
                      <TableHead>الحالة</TableHead>
                      <TableHead>آخر دخول</TableHead>
                      <TableHead className="text-left">إجراءات</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredUsers.map((u) => {
                      const isSelf = (u.id) === myUid;
                      return (
                        <TableRow key={u.id} data-state={selected.has(u.id) ? 'selected' : undefined}>
                          <TableCell>
                            <Checkbox
                              checked={selected.has(u.id)}
                              onCheckedChange={(c) => toggleSelect(u.id, c === true)}
                              aria-label={`تحديد ${u.name}`}
                            />
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-3">
                              <UserAvatar u={u} />
                              <div className="min-w-0">
                                <button
                                  onClick={() => router.push(`/dashboard/users/${u.id}/edit`)}
                                  className="font-medium hover:underline text-right flex items-center gap-1.5"
                                >
                                  {u.name}
                                  {isSelf && (
                                    <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                                      أنت
                                    </Badge>
                                  )}
                                </button>
                                <button
                                  onClick={() => copy(u.email, 'البريد')}
                                  className="block text-xs text-muted-foreground hover:text-foreground truncate max-w-[220px] text-right"
                                  title={u.email}
                                >
                                  {u.email}
                                </button>
                              </div>
                            </div>
                          </TableCell>
                          <TableCell dir="ltr" className="text-right tabular-nums">
                            {u.phoneNumber || '—'}
                          </TableCell>
                          <TableCell>
                            <RoleBadge role={u.role} />
                          </TableCell>
                          <TableCell>
                            <StatusPill active={isActiveUser(u)} />
                          </TableCell>
                          <TableCell className="text-sm text-muted-foreground">
                            {fmtDate(u.lastLoginAt)}
                          </TableCell>
                          <TableCell className="text-left">
                            <RowActions u={u} {...rowActionProps} />
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>

          {/* Mobile cards */}
          <div className="grid gap-3 md:hidden">
            {filteredUsers.map((u) => {
              const isSelf = (u.id) === myUid;
              return (
                <Card key={u.id} data-state={selected.has(u.id) ? 'selected' : undefined}>
                  <CardContent className="p-4">
                    <div className="flex items-start gap-3">
                      <Checkbox
                        className="mt-1"
                        checked={selected.has(u.id)}
                        onCheckedChange={(c) => toggleSelect(u.id, c === true)}
                        aria-label={`تحديد ${u.name}`}
                      />
                      <UserAvatar u={u} />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5">
                          <p className="font-semibold truncate">{u.name}</p>
                          {isSelf && (
                            <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                              أنت
                            </Badge>
                          )}
                        </div>
                        <button
                          onClick={() => copy(u.email, 'البريد')}
                          className="block text-xs text-muted-foreground truncate max-w-full text-right"
                          title={u.email}
                        >
                          {u.email}
                        </button>
                        <p dir="ltr" className="text-xs text-muted-foreground text-right tabular-nums mt-0.5">
                          {u.phoneNumber || '—'}
                        </p>
                        <div className="flex items-center flex-wrap gap-2 mt-2.5">
                          <RoleBadge role={u.role} />
                          <StatusPill active={isActiveUser(u)} />
                        </div>
                      </div>
                      <RowActions u={u} {...rowActionProps} />
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </>
      )}

      {/* Archive confirmation (the old «delete» — nothing is deleted) */}
      <AlertDialog open={!!userToDelete} onOpenChange={(o) => { if (!o) { setUserToDelete(null); setStatusReason(''); } }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>أرشفة {userToDelete?.name}؟</AlertDialogTitle>
            <AlertDialogDescription>
              الحساب هيتقفل ومش هيقدر يدخل، وهيتخبى من قايمة الشغل. <strong>مفيش أي بيانات بتتمسح</strong> —
              مهامه ومحادثاته ومرتباته بتفضل زي ما هي، وتقدر ترجّعه في أي وقت بإعادة التفعيل.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Input
            value={statusReason}
            onChange={(e) => setStatusReason(e.target.value)}
            placeholder="السبب (هيتسجل مع اسمك والتاريخ)"
            maxLength={500}
          />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>إلغاء</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                handleDeleteUser();
              }}
              disabled={deleting}
              className="bg-red-600 hover:bg-red-700"
            >
              {deleting ? (
                <>
                  <Loader2 className="h-4 w-4 ml-2 animate-spin" />
                  جاري الأرشفة...
                </>
              ) : (
                'أرشفة'
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Deactivate confirmation */}
      <AlertDialog open={!!userToDeactivate} onOpenChange={(o) => { if (!o) { setUserToDeactivate(null); setStatusReason(''); } }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>تعطيل حساب {userToDeactivate?.name}؟</AlertDialogTitle>
            <AlertDialogDescription>
              سيتم منع هذا المستخدم من تسجيل الدخول إلى لوحة التحكم نهائياً، وسيظهر له أن الحساب
              معطّل من المدير. يمكنك إعادة تفعيله في أي وقت.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Input
            value={statusReason}
            onChange={(e) => setStatusReason(e.target.value)}
            placeholder="سبب التعطيل (هيتسجل مع اسمك والتاريخ)"
            maxLength={500}
          />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busyId === userToDeactivate?.id}>إلغاء</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                if (userToDeactivate) runToggle(userToDeactivate, false);
              }}
              disabled={busyId === userToDeactivate?.id}
              className="bg-rose-600 hover:bg-rose-700"
            >
              {busyId === userToDeactivate?.id ? (
                <>
                  <Loader2 className="h-4 w-4 ml-2 animate-spin" />
                  جاري التعطيل...
                </>
              ) : (
                'تعطيل الحساب'
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Bulk confirmation */}
      <AlertDialog open={!!bulkConfirm} onOpenChange={(o) => !o && !bulkBusy && setBulkConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {bulkConfirm?.activate ? 'تفعيل' : 'تعطيل'} {bulkConfirm?.count} مستخدم؟
            </AlertDialogTitle>
            <AlertDialogDescription>
              {bulkConfirm?.activate
                ? 'سيُسمح لهؤلاء المستخدمين بتسجيل الدخول مرة أخرى.'
                : 'سيتم منع هؤلاء المستخدمين من تسجيل الدخول نهائياً. سيتم تخطّي حسابك الشخصي تلقائياً.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {bulkConfirm && !bulkConfirm.activate && (
            <Input
              value={statusReason}
              onChange={(e) => setStatusReason(e.target.value)}
              placeholder="سبب التعطيل (هيتسجل مع اسمك والتاريخ)"
              maxLength={500}
            />
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={bulkBusy}>إلغاء</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                if (bulkConfirm) runBulk(bulkConfirm.activate);
              }}
              disabled={bulkBusy}
              className={bulkConfirm?.activate ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-rose-600 hover:bg-rose-700'}
            >
              {bulkBusy ? (
                <>
                  <Loader2 className="h-4 w-4 ml-2 animate-spin" />
                  جاري التنفيذ...
                </>
              ) : bulkConfirm?.activate ? (
                'تفعيل الكل'
              ) : (
                'تعطيل الكل'
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
