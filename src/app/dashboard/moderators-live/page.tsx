'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { collection, onSnapshot, query, where, getDocs, Timestamp } from 'firebase/firestore';
import { useFirestore, useUser } from '@/firebase';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Skeleton } from '@/components/ui/skeleton';
import { Users, Eye, EyeOff, Wifi, WifiOff, Clock } from 'lucide-react';
import { cn } from '@/lib/utils';
import { getLivePresenceStatus, getLastSeenMs } from '@/lib/moderator-presence-utils';
import { SHIFT_LABELS_AR } from '@/lib/shift-types';
import type { ModeratorPresence, PresenceStatus } from '@/lib/types/moderator-presence';

interface Row extends Partial<ModeratorPresence> {
  uid: string;
  liveStatus: PresenceStatus;
  lastSeenAgoMs: number;
  todayActivities: number;
  todayReplies: number;
}

function formatAgo(ms: number): string {
  if (ms <= 0) return '—';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s} ثانية`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} دقيقة`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} ساعة`;
  return `${Math.floor(h / 24)} يوم`;
}

const STATUS_LABEL: Record<PresenceStatus, string> = {
  online: 'متصل',
  away: 'بعيد',
  offline: 'غير متصل',
};

const STATUS_COLOR: Record<PresenceStatus, string> = {
  online: 'bg-green-500',
  away: 'bg-amber-500',
  offline: 'bg-slate-400',
};

const STATUS_BG: Record<PresenceStatus, string> = {
  online: 'bg-green-50 dark:bg-green-950/30 border-green-200 dark:border-green-900',
  away: 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900',
  offline: 'bg-slate-50 dark:bg-slate-900/30 border-slate-200 dark:border-slate-800',
};

export default function ModeratorsLivePage() {
  const { user } = useUser();
  const firestore = useFirestore();
  const router = useRouter();

  const [presence, setPresence] = useState<Map<string, Partial<ModeratorPresence>>>(new Map());
  const [moderators, setModerators] = useState<{ uid: string; name: string; email: string; role: string }[]>([]);
  const [activitiesByUid, setActivitiesByUid] = useState<Map<string, { activities: number; replies: number }>>(new Map());
  const [now, setNow] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);

  const hasAccess = user?.role === 'admin' || user?.role === 'team_leader' || user?.role === 'moderator_manager';

  useEffect(() => {
    if (user && !hasAccess) router.push('/dashboard');
  }, [user, hasAccess, router]);

  // Tick every 15s to refresh "last seen" labels and live status
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);

  // Subscribe to presence
  useEffect(() => {
    if (!hasAccess || !firestore) return;
    const unsub = onSnapshot(collection(firestore, 'moderator_presence'), (snap) => {
      const map = new Map<string, Partial<ModeratorPresence>>();
      snap.forEach((d) => {
        map.set(d.id, { uid: d.id, ...(d.data() as Partial<ModeratorPresence>) });
      });
      setPresence(map);
      setLoading(false);
    });
    return () => unsub();
  }, [firestore, hasAccess]);

  // Load all tracked users once (moderators + team_leader + moderator_manager)
  useEffect(() => {
    if (!hasAccess || !firestore) return;
    (async () => {
      try {
        const snap = await getDocs(query(
          collection(firestore, 'users'),
          where('isActive', '==', true),
        ));
        const list: typeof moderators = [];
        snap.forEach((d) => {
          const data = d.data() as { uid?: string; name?: string; email?: string; role?: string };
          if (data.role === 'moderator' || data.role === 'team_leader' || data.role === 'moderator_manager') {
            list.push({
              uid: data.uid || d.id,
              name: data.name || data.email || 'مشرف',
              email: data.email || '',
              role: data.role || 'moderator',
            });
          }
        });
        setModerators(list);
      } catch (err) {
        console.error('[wallboard] load users failed', err);
      }
    })();
  }, [firestore, hasAccess]);

  // Load today's activity counts per moderator (refreshed every 60s)
  useEffect(() => {
    if (!hasAccess || !firestore) return;
    let cancelled = false;
    const load = async () => {
      try {
        const todayStart = new Date();
        todayStart.setHours(0, 0, 0, 0);
        const snap = await getDocs(query(
          collection(firestore, 'activities'),
          where('createdAt', '>=', Timestamp.fromDate(todayStart)),
          where('entityType', '==', 'conversation'),
        ));
        const map = new Map<string, { activities: number; replies: number }>();
        snap.forEach((d) => {
          const data = d.data() as { userId?: string; type?: string };
          const uid = data.userId;
          if (!uid) return;
          const prev = map.get(uid) || { activities: 0, replies: 0 };
          prev.activities += 1;
          if (data.type === 'moderator_reply_sent') prev.replies += 1;
          map.set(uid, prev);
        });
        if (!cancelled) setActivitiesByUid(map);
      } catch (err) {
        console.error('[wallboard] load activities failed', err);
      }
    };
    void load();
    const t = setInterval(load, 60_000);
    return () => { cancelled = true; clearInterval(t); };
  }, [firestore, hasAccess]);

  const rows: Row[] = useMemo(() => {
    return moderators.map((m) => {
      const p = presence.get(m.uid);
      const liveStatus = getLivePresenceStatus(p, now);
      const lastSeenMs = getLastSeenMs(p);
      const a = activitiesByUid.get(m.uid) || { activities: 0, replies: 0 };
      return {
        uid: m.uid,
        name: p?.name || m.name,
        email: m.email,
        role: m.role,
        liveStatus,
        lastSeenAgoMs: lastSeenMs > 0 ? now - lastSeenMs : 0,
        scheduledShift: p?.scheduledShift ?? null,
        isOnScheduledShift: p?.isOnScheduledShift,
        currentPage: p?.currentPage,
        isOnWhatsappPage: p?.isOnWhatsappPage,
        tabVisible: p?.tabVisible,
        activeConversationId: p?.activeConversationId,
        todayActivities: a.activities,
        todayReplies: a.replies,
      } as Row;
    }).sort((a, b) => {
      // online first, then away, then offline; within each by name
      const order: Record<PresenceStatus, number> = { online: 0, away: 1, offline: 2 };
      if (order[a.liveStatus] !== order[b.liveStatus]) return order[a.liveStatus] - order[b.liveStatus];
      return (a.name || '').localeCompare(b.name || '');
    });
  }, [moderators, presence, activitiesByUid, now]);

  const summary = useMemo(() => {
    const onShift = rows.filter((r) => r.isOnScheduledShift);
    return {
      total: rows.length,
      online: rows.filter((r) => r.liveStatus === 'online').length,
      away: rows.filter((r) => r.liveStatus === 'away').length,
      offline: rows.filter((r) => r.liveStatus === 'offline').length,
      onScheduledShift: onShift.length,
      onShiftOnline: onShift.filter((r) => r.liveStatus === 'online').length,
      onShiftMissing: onShift.filter((r) => r.liveStatus === 'offline').length,
    };
  }, [rows]);

  if (!hasAccess) return null;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Users className="h-6 w-6" />
            المودريتورز — مباشر
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            حالة كل مودريتور الآن. يتحدث تلقائياً.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Card><CardContent className="pt-4">
          <div className="text-xs text-muted-foreground">إجمالي المودريتورز</div>
          <div className="text-2xl font-bold mt-1">{summary.total}</div>
        </CardContent></Card>
        <Card><CardContent className="pt-4">
          <div className="text-xs text-muted-foreground flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-full bg-green-500" />متصلين الآن
          </div>
          <div className="text-2xl font-bold mt-1 text-green-700 dark:text-green-400">{summary.online}</div>
        </CardContent></Card>
        <Card><CardContent className="pt-4">
          <div className="text-xs text-muted-foreground">على الشيفت المجدول</div>
          <div className="text-2xl font-bold mt-1">{summary.onShiftOnline}<span className="text-sm font-normal text-muted-foreground"> / {summary.onScheduledShift}</span></div>
        </CardContent></Card>
        <Card className={cn(summary.onShiftMissing > 0 ? 'border-red-300 dark:border-red-900' : '')}>
          <CardContent className="pt-4">
            <div className="text-xs text-muted-foreground">غايبين رغم الشيفت</div>
            <div className={cn('text-2xl font-bold mt-1', summary.onShiftMissing > 0 ? 'text-red-600 dark:text-red-400' : '')}>
              {summary.onShiftMissing}
            </div>
          </CardContent>
        </Card>
      </div>

      {loading ? (
        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3, 4, 5, 6].map((i) => <Skeleton key={i} className="h-32" />)}
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {rows.map((r) => (
            <Card key={r.uid} className={cn('border-2', STATUS_BG[r.liveStatus])}>
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 min-w-0">
                    <Avatar className="h-8 w-8">
                      <AvatarFallback className="text-xs">
                        {(r.name || '?').slice(0, 2)}
                      </AvatarFallback>
                    </Avatar>
                    <div className="min-w-0">
                      <CardTitle className="text-sm truncate">{r.name}</CardTitle>
                      <div className="text-xs text-muted-foreground truncate">{r.email}</div>
                    </div>
                  </div>
                  <span className={cn('h-3 w-3 rounded-full shrink-0', STATUS_COLOR[r.liveStatus])} />
                </div>
              </CardHeader>
              <CardContent className="space-y-1.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground flex items-center gap-1">
                    {r.liveStatus === 'online' ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
                    الحالة
                  </span>
                  <Badge variant={r.liveStatus === 'online' ? 'default' : 'secondary'}>
                    {STATUS_LABEL[r.liveStatus]}
                  </Badge>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground flex items-center gap-1">
                    <Clock className="h-3 w-3" />آخر نشاط
                  </span>
                  <span>{formatAgo(r.lastSeenAgoMs)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">الشيفت الحالي</span>
                  <span>
                    {r.scheduledShift ? (
                      <span className={r.isOnScheduledShift ? 'text-green-700 dark:text-green-400 font-medium' : 'text-muted-foreground'}>
                        {SHIFT_LABELS_AR[r.scheduledShift]}
                        {!r.isOnScheduledShift ? ' (غير مجدول)' : ''}
                      </span>
                    ) : <span className="text-muted-foreground">خارج الشيفتات</span>}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground flex items-center gap-1">
                    {r.tabVisible ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                    على صفحة الواتس
                  </span>
                  <span>{r.isOnWhatsappPage ? 'نعم' : 'لا'}</span>
                </div>
                <div className="flex items-center justify-between pt-1 border-t mt-1">
                  <span className="text-muted-foreground">ردود اليوم</span>
                  <span className="font-bold">{r.todayReplies}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">إجمالي الأحداث اليوم</span>
                  <span>{r.todayActivities}</span>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
