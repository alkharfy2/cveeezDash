'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { apiFetch } from '@/lib/api-client';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Eye, EyeOff, Wifi, WifiOff, Clock, LogIn, MessageSquare, UserPlus,
  RefreshCw, Download, Search, ChevronDown, ChevronUp, AlertTriangle, Timer,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { getLivePresenceStatus } from '@/lib/moderator-presence-utils';
import { formatBusinessTime, businessYmd } from '@/lib/tz';
import { SHIFT_LABELS_AR, type ShiftName } from '@/lib/shift-types';
import type { PresenceStatus } from '@/lib/types/moderator-presence';
import type { WorkSession, ModeratorDaySummary } from '@/lib/moderator-sessions';

interface ApiRow {
  uid: string;
  name: string;
  email: string;
  role: string;
  lastHeartbeatMs: number;
  tabVisible: boolean;
  currentPage: string;
  isOnWhatsappPage: boolean;
  scheduledShift: ShiftName | null;
  isOnScheduledShift: boolean;
  activeConversationId: string | null;
  sessionStartedMs: number;
  day: ModeratorDaySummary;
}

// Keep POLL_MS <= SNAPSHOT_TTL_MS in /api/moderators/live — a poll faster than the server cache
// makes every request rebuild the snapshot (full whole-day `activities` scan) instead of hitting it.
const POLL_MS = 60_000;
const TICK_MS = 15_000;

const STATUS_LABEL: Record<PresenceStatus, string> = {
  online: 'متصل', away: 'بعيد', offline: 'غير متصل',
};
const STATUS_COLOR: Record<PresenceStatus, string> = {
  online: 'bg-green-500', away: 'bg-amber-500', offline: 'bg-slate-400',
};
const STATUS_BG: Record<PresenceStatus, string> = {
  online: 'bg-green-50 dark:bg-green-950/30 border-green-200 dark:border-green-900',
  away: 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900',
  offline: 'bg-slate-50 dark:bg-slate-900/30 border-slate-200 dark:border-slate-800',
};
const ROLE_LABEL: Record<string, string> = {
  moderator: 'مودريتور', team_leader: 'قائد فريق', moderator_manager: 'مدير مودريتورز',
};

type FilterKey = 'all' | 'online' | 'on_shift' | 'offline';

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

function formatMinutes(m: number): string {
  if (m <= 0) return '—';
  if (m < 60) return `${m} د`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r > 0 ? `${h}س ${r}د` : `${h}س`;
}

interface DerivedRow extends ApiRow {
  liveStatus: PresenceStatus;
  lastSeenAgoMs: number;
  /** Online but parked off the WhatsApp inbox — a soft "not really working" flag. */
  idle: boolean;
}

export function LiveBoard() {
  const [rows, setRows] = useState<ApiRow[]>([]);
  const [generatedAt, setGeneratedAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const [filter, setFilter] = useState<FilterKey>('all');
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const firstLoadRef = useRef(true);

  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      const res = await apiFetch('/api/moderators/live');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setRows(Array.isArray(data.rows) ? data.rows : []);
      setGeneratedAt(data.generatedAt || Date.now());
      setError(null);
    } catch (err) {
      console.error('[moderators-live] load failed', err);
      if (firstLoadRef.current) setError('تعذّر تحميل البيانات. حاول تحديث الصفحة.');
    } finally {
      firstLoadRef.current = false;
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  // Initial load + poll, PAUSED while the tab is hidden. This board is open to all staff and tends
  // to sit forgotten in a background tab all day; every poll is a server-side rebuild of the whole
  // day's activity, so a hidden tab was burning compute for a screen nobody was looking at.
  // Re-focusing refreshes immediately, so the board is never stale when actually on screen.
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    const stop = () => {
      if (timer) { clearInterval(timer); timer = null; }
    };
    const start = () => {
      if (!timer) timer = setInterval(() => void load(), POLL_MS);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void load();
        start();
      } else {
        stop();
      }
    };

    void load();
    if (document.visibilityState === 'visible') start();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [load]);

  // Local tick so "آخر نشاط" / live status drift between polls.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(t);
  }, []);

  const derived: DerivedRow[] = useMemo(() => {
    return rows.map((r) => {
      const liveStatus = getLivePresenceStatus(
        { lastHeartbeatAt: r.lastHeartbeatMs, tabVisible: r.tabVisible },
        now,
      );
      return {
        ...r,
        liveStatus,
        lastSeenAgoMs: r.lastHeartbeatMs > 0 ? now - r.lastHeartbeatMs : 0,
        idle: liveStatus === 'online' && !r.isOnWhatsappPage,
      };
    }).sort((a, b) => {
      const order: Record<PresenceStatus, number> = { online: 0, away: 1, offline: 2 };
      if (order[a.liveStatus] !== order[b.liveStatus]) return order[a.liveStatus] - order[b.liveStatus];
      return (a.name || '').localeCompare(b.name || '');
    });
  }, [rows, now]);

  const summary = useMemo(() => {
    const onShift = derived.filter((r) => r.isOnScheduledShift);
    return {
      total: derived.length,
      online: derived.filter((r) => r.liveStatus === 'online').length,
      away: derived.filter((r) => r.liveStatus === 'away').length,
      offline: derived.filter((r) => r.liveStatus === 'offline').length,
      onScheduledShift: onShift.length,
      onShiftOnline: onShift.filter((r) => r.liveStatus === 'online').length,
      onShiftMissing: onShift.filter((r) => r.liveStatus === 'offline').length,
      replies: derived.reduce((s, r) => s + r.day.replies, 0),
      clients: derived.reduce((s, r) => s + r.day.distinctClients, 0),
    };
  }, [derived]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return derived.filter((r) => {
      if (filter === 'online' && r.liveStatus !== 'online') return false;
      if (filter === 'offline' && r.liveStatus !== 'offline') return false;
      if (filter === 'on_shift' && !r.isOnScheduledShift) return false;
      if (q && !(`${r.name} ${r.email}`.toLowerCase().includes(q))) return false;
      return true;
    });
  }, [derived, filter, search]);

  const toggleExpand = useCallback((uid: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid); else next.add(uid);
      return next;
    });
  }, []);

  function exportCsv() {
    const headers = ['المودريتور', 'الدور', 'الحالة', 'أول ظهور', 'آخر نشاط', 'دقايق نشاط', 'عدد الفترات', 'ردود', 'محادثات مفتوحة', 'عملاء'];
    const lines = derived.map((r) => [
      r.name,
      ROLE_LABEL[r.role] || r.role,
      STATUS_LABEL[r.liveStatus],
      formatBusinessTime(r.day.firstSeenMs),
      formatBusinessTime(r.day.lastSeenMs),
      r.day.activeMinutes,
      r.day.sessions.length,
      r.day.replies,
      r.day.conversationsOpened,
      r.day.distinctClients,
    ].map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','));
    const csv = '﻿' + headers.join(',') + '\n' + lines.join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `moderators_live_${businessYmd()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const filterChips: { key: FilterKey; label: string; count: number }[] = [
    { key: 'all', label: 'الكل', count: summary.total },
    { key: 'online', label: 'متصلين', count: summary.online },
    { key: 'on_shift', label: 'على الشيفت', count: summary.onScheduledShift },
    { key: 'offline', label: 'غير متصل', count: summary.offline },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between flex-wrap gap-3">
        <p className="text-sm text-muted-foreground">
          مين شغّال دلوقتي، فتح الساعة كام، اشتغل من إمتى لإمتى، رد على كام رسالة، وخدم كام عميل النهارده.
        </p>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground hidden sm:inline">
            آخر تحديث {generatedAt ? formatBusinessTime(generatedAt) : '—'}
          </span>
          <Button onClick={() => void load()} size="sm" variant="outline" disabled={refreshing}>
            <RefreshCw className={cn('h-4 w-4 me-1', refreshing && 'animate-spin')} /> تحديث
          </Button>
          <Button onClick={exportCsv} size="sm" variant="outline" disabled={derived.length === 0}>
            <Download className="h-4 w-4 me-1" /> CSV
          </Button>
        </div>
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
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
        <Card><CardContent className="pt-4">
          <div className="text-xs text-muted-foreground flex items-center gap-1"><MessageSquare className="h-3 w-3" />ردود اليوم</div>
          <div className="text-2xl font-bold mt-1">{summary.replies}</div>
        </CardContent></Card>
        <Card><CardContent className="pt-4">
          <div className="text-xs text-muted-foreground flex items-center gap-1"><UserPlus className="h-3 w-3" />عملاء اليوم</div>
          <div className="text-2xl font-bold mt-1">{summary.clients}</div>
        </CardContent></Card>
      </div>

      {/* Filters */}
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-1.5 flex-wrap">
          {filterChips.map((c) => (
            <button
              key={c.key}
              onClick={() => setFilter(c.key)}
              className={cn(
                'text-xs px-3 py-1.5 rounded-full border transition-colors',
                filter === c.key
                  ? 'bg-primary text-primary-foreground border-primary'
                  : 'bg-background hover:bg-muted border-input',
              )}
            >
              {c.label} <span className="opacity-70">({c.count})</span>
            </button>
          ))}
        </div>
        <div className="relative w-full sm:w-56">
          <Search className="absolute start-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="بحث بالاسم أو الإيميل…"
            className="ps-8 h-9"
          />
        </div>
      </div>

      {error && (
        <Card className="border-red-300 dark:border-red-900">
          <CardContent className="pt-4 text-sm text-red-600 dark:text-red-400">{error}</CardContent>
        </Card>
      )}

      {loading ? (
        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3, 4, 5, 6].map((i) => <Skeleton key={i} className="h-44" />)}
        </div>
      ) : visible.length === 0 ? (
        <Card><CardContent className="pt-6 pb-6 text-center text-sm text-muted-foreground">
          مفيش مودريتور مطابق للفلتر الحالي.
        </CardContent></Card>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {visible.map((r) => {
            const isOpen = expanded.has(r.uid);
            return (
              <Card key={r.uid} className={cn('border-2', STATUS_BG[r.liveStatus])}>
                <CardHeader className="pb-2">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 min-w-0">
                      <Avatar className="h-8 w-8">
                        <AvatarFallback className="text-xs">{(r.name || '?').slice(0, 2)}</AvatarFallback>
                      </Avatar>
                      <div className="min-w-0">
                        <CardTitle className="text-sm truncate flex items-center gap-1">
                          {r.name}
                          {r.idle && (
                            <span title="متصل لكن مش على صفحة الواتس">
                              <AlertTriangle className="h-3 w-3 text-amber-500" />
                            </span>
                          )}
                        </CardTitle>
                        <div className="text-xs text-muted-foreground truncate">
                          {ROLE_LABEL[r.role] || r.role}{r.email ? ` · ${r.email}` : ''}
                        </div>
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
                    <span className="text-muted-foreground flex items-center gap-1"><Clock className="h-3 w-3" />آخر نشاط</span>
                    <span>{formatAgo(r.lastSeenAgoMs)}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">الشيفت الحالي</span>
                    <span>
                      {r.scheduledShift ? (
                        <span className={r.isOnScheduledShift ? 'text-green-700 dark:text-green-400 font-medium' : 'text-muted-foreground'}>
                          {SHIFT_LABELS_AR[r.scheduledShift]}{!r.isOnScheduledShift ? ' (غير مجدول)' : ''}
                        </span>
                      ) : <span className="text-muted-foreground">خارج الشيفتات</span>}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground flex items-center gap-1">
                      {r.tabVisible ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                      على صفحة الواتس
                    </span>
                    <span className={r.isOnWhatsappPage ? '' : 'text-muted-foreground'}>{r.isOnWhatsappPage ? 'نعم' : 'لا'}</span>
                  </div>

                  {/* Today's work window */}
                  <div className="pt-2 mt-1 border-t grid grid-cols-2 gap-1.5">
                    <Stat icon={<LogIn className="h-3 w-3" />} label="فتح الساعة" value={formatBusinessTime(r.day.firstSeenMs)} />
                    <Stat icon={<Clock className="h-3 w-3" />} label="آخر ظهور" value={formatBusinessTime(r.day.lastSeenMs)} />
                    <Stat icon={<Timer className="h-3 w-3" />} label="مدة الشغل" value={formatMinutes(r.day.activeMinutes)} />
                    <Stat label="عدد الفترات" value={String(r.day.sessions.length || 0)} />
                    <Stat icon={<MessageSquare className="h-3 w-3" />} label="ردود اليوم" value={String(r.day.replies)} strong />
                    <Stat icon={<UserPlus className="h-3 w-3" />} label="عملاء اليوم" value={String(r.day.distinctClients)} strong />
                  </div>

                  {r.day.sessions.length > 0 && (
                    <>
                      <button
                        onClick={() => toggleExpand(r.uid)}
                        className="w-full flex items-center justify-center gap-1 pt-1 text-muted-foreground hover:text-foreground transition-colors"
                      >
                        {isOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                        {isOpen ? 'إخفاء الفترات' : `عرض فترات الشغل (${r.day.sessions.length})`}
                      </button>
                      {isOpen && (
                        <div className="space-y-1.5 pt-1">
                          {r.day.sessions.map((s, i) => <SessionRow key={i} s={s} />)}
                        </div>
                      )}
                    </>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        الحالة والأوقات تُحسب من نشاط المودريتور الفعلي على الواتس (فتح محادثة، رد، متابعة AI) بتوقيت القاهرة، وتتحدّث تلقائياً كل {POLL_MS / 1000} ثانية.
        «عملاء اليوم» = عدد المحادثات المختلفة اللي اشتغل عليها. ⚠️ معناها متصل بس مش فاتح صفحة الواتس.
      </p>
    </div>
  );
}

function Stat({ icon, label, value, strong }: { icon?: ReactNode; label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-1 bg-background/60 rounded-md px-2 py-1">
      <span className="text-muted-foreground flex items-center gap-1 truncate">{icon}{label}</span>
      <span className={cn('shrink-0', strong && 'font-bold')}>{value}</span>
    </div>
  );
}

function SessionRow({ s }: { s: WorkSession }) {
  return (
    <div className="flex items-center justify-between text-[11px] bg-background/60 rounded-md px-2 py-1.5 border">
      <span className="font-medium tabular-nums">
        {formatBusinessTime(s.startMs)} – {formatBusinessTime(s.endMs)}
      </span>
      <span className="flex items-center gap-2 text-muted-foreground">
        <span className="flex items-center gap-0.5"><Timer className="h-3 w-3" />{formatMinutes(s.durationMin)}</span>
        <span className="flex items-center gap-0.5"><MessageSquare className="h-3 w-3" />{s.replies}</span>
        <span className="flex items-center gap-0.5"><UserPlus className="h-3 w-3" />{s.distinctClients}</span>
      </span>
    </div>
  );
}
