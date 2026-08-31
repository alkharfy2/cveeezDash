'use client';

import { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  FileText,
  CheckCircle,
  AlertTriangle,
  Clock,
  Users,
  Eye,
  ArrowUp,
  ArrowDown,
  ExternalLink,
  ShieldAlert,
  Star,
  TrendingUp,
  BarChart3,
} from 'lucide-react';
import { useUser, useFirestore } from '@/firebase';
import { collection, query, where, getDocs, Timestamp } from 'firebase/firestore';
import { cn } from '@/lib/utils';
import { apiFetch } from '@/lib/api-client';
import { pipelineStage } from '@/lib/whatsapp/pipeline-stage';
import { getLivePresenceStatus } from '@/lib/moderator-presence-utils';
import { businessYmd, businessStartOfDayMsForYmd, businessWeekday } from '@/lib/tz';

// ─── Pipeline stages ───
const PIPELINE_STAGES = [
  { key: 'new', label: 'جديد', color: 'bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-400' },
  { key: 'in_conversation', label: 'في المحادثة', color: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-400' },
  { key: 'thinking', label: 'قال هفكر', color: 'bg-purple-100 text-purple-800 dark:bg-purple-900/30 dark:text-purple-400' },
  { key: 'sold', label: 'تم البيع', color: 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400' },
  { key: 'lost', label: 'خسرناه', color: 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400' },
];

interface AlertItem {
  type: 'error' | 'warning' | 'success';
  title: string;
  message: string;
  link?: string;
  linkText?: string;
}

export default function SupervisorDashboardPage() {
  const { user } = useUser();
  const firestore = useFirestore();
  const router = useRouter();

  const [loading, setLoading] = useState(true);
  const [tasks, setTasks] = useState<any[]>([]);
  const [users, setUsers] = useState<any[]>([]);
  const [leads, setLeads] = useState<any[]>([]);
  const [rejections, setRejections] = useState<any[]>([]);
  const [qcData, setQcData] = useState<any[]>([]);
  // الحضور الحي من نفس مصدر لوحة «المودريتورز مباشر» — uid → آخر نبضة/ظهور التاب
  const [presenceByUid, setPresenceByUid] = useState<Record<string, { lastHeartbeatMs: number; tabVisible: boolean }>>({});

  const hasAccess = user?.role === 'admin' || user?.role === 'team_leader' || user?.role === 'moderator_manager' || user?.role === 'designer_manager';

  useEffect(() => {
    if (user && !hasAccess) router.push('/dashboard');
  }, [user, hasAccess, router]);

  // ─── جلب البيانات بالتوازي ───
  useEffect(() => {
    if (!hasAccess || !firestore) return;

    const loadData = async () => {
      setLoading(true);
      try {
        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        const thirtyDaysTs = Timestamp.fromDate(thirtyDaysAgo);

        const [usersSnap, tasksSnap, openTasksSnap, leadsSnap, rejectionsSnap, qcSnap, liveRes] = await Promise.all([
          getDocs(query(collection(firestore, 'users'), where('isActive', '==', true))),
          getDocs(query(collection(firestore, 'tasks'), where('createdAt', '>=', thirtyDaysTs))),
          // المهام المفتوحة بلا حد زمني: نافذة الـ30 يوم كانت بتخفي بالظبط المهام
          // «العالقة» الأقدم — اللي الصفحة دي أصلاً معمولة عشان تكشفها. مهمة عمرها 45
          // يوم ومتأخرة 3 أسابيع كانت بتختفي من «تاسكات عنده» و«متأخر؟».
          getDocs(query(collection(firestore, 'tasks'), where('status', 'in', ['new', 'in_progress', 'submitted', 'to_review', 'revision', 'rejected']))).catch(() => ({ docs: [] as any[] })),
          // مجموعة `leads` اتشالت (أغسطس 2026) — المحادثة هي السجل، والمرحلة
          // بتتشتق منها. الاستعلام مقصور على نفس نافذة الـ30 يوم بتاعت الصفحة:
          // القديم كان بيقرا الـ1,423 lead **كلهم** بلا حد، والمجموعة الجديدة
          // 9,863 مستند فقراءتها كلها كانت هتبقى كارثة.
          getDocs(query(
            collection(firestore, 'whatsapp_conversations'),
            where('lastMessageAt', '>=', thirtyDaysTs),
          )).catch(() => ({ docs: [] })),
          getDocs(query(collection(firestore, 'rejections'), where('createdAt', '>=', thirtyDaysTs))).catch(() => ({ docs: [] })),
          getDocs(query(collection(firestore, 'conversation_quality'), where('createdAt', '>=', Timestamp.fromDate(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000))))).catch(() => ({ docs: [] })),
          // الحضور الحقيقي — عمود «أونلاين؟» كان بيتحسب من isActive (تفعيل الحساب) فوق
          // استعلام أصلاً مفلتر عليها: حشو دايماً «متصل» للجميع حتى الساعة 3 فجراً.
          apiFetch('/api/moderators/live').then(r => r.json()).catch(() => null),
        ]);

        setUsers(usersSnap.docs.map(d => ({ id: d.id, ...d.data() })));
        // دمج نافذة الـ30 يوم مع المفتوح الأقدم (إزالة التكرار بالمعرّف)
        const byId = new Map<string, any>();
        tasksSnap.docs.forEach(d => byId.set(d.id, { id: d.id, ...d.data() }));
        openTasksSnap.docs.forEach((d: any) => byId.set(d.id, { id: d.id, ...d.data() }));
        setTasks(Array.from(byId.values()));
        if (liveRes?.rows) {
          const map: Record<string, { lastHeartbeatMs: number; tabVisible: boolean }> = {};
          for (const row of liveRes.rows as Array<{ uid: string; lastHeartbeatMs: number; tabVisible: boolean }>) {
            map[row.uid] = { lastHeartbeatMs: row.lastHeartbeatMs, tabVisible: row.tabVisible };
          }
          setPresenceByUid(map);
        }
        // المرحلة بتتشتق هنا مرة واحدة، فباقي الصفحة (عدّادات المراحل،
        // «يفكر من زمان»، تحويل كل مودريتور) بتشتغل زي ما هي من غير تغيير.
        setLeads(leadsSnap.docs.map((d: any) => {
          const c = d.data();
          return {
            id: d.id,
            ...c,
            stage: pipelineStage(c),
            // الصفحة بتقيس «بقاله قد إيه في المرحلة دي» من `updatedAt`.
            updatedAt: c.stageOverrideAt || c.lastMessageAt || c.updatedAt,
          };
        }));
        setRejections(rejectionsSnap.docs.map(d => ({ id: d.id, ...d.data() })));
        setQcData(qcSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      } catch (error) {
        console.error('Error loading supervisor data:', error);
      } finally {
        setLoading(false);
      }
    };

    loadData();
  }, [firestore, hasAccess]);

  const toDateSafe = (ts: any): Date | null => {
    if (!ts) return null;
    return ts.toDate ? ts.toDate() : new Date(ts);
  };

  // ─── حسابات التواريخ — بتوقيت القاهرة ───
  // كانت بحدود متصفّح المشرف: مدير على جهاز بتوقيت مختلف كان «يومه» بيبدأ ساعتين
  // قبل/بعد يوم الشغل الفعلي، فأرقام الليل تتحسب على اليوم الغلط. والأسبوع كان بيبدأ
  // الأحد (getDay) بينما صفحة أداء المودريتورز تبدأه السبت — توحّدوا على السبت.
  const dateRanges = useMemo(() => {
    const nowMs = Date.now();
    const DAY_MS = 24 * 60 * 60 * 1000;
    const todayYmd = businessYmd(nowMs);
    const todayStartMs = businessStartOfDayMsForYmd(todayYmd);
    const ORDER = ['saturday', 'sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday'];
    const back = Math.max(0, ORDER.indexOf(businessWeekday(nowMs)));
    // نطرح الأيام من منتصف النهار عشان التوقيت الصيفي ما يزحلقش اليوم
    const weekStartMs = businessStartOfDayMsForYmd(businessYmd(todayStartMs + 12 * 60 * 60 * 1000 - back * DAY_MS));
    return {
      now: new Date(nowMs),
      todayStart: new Date(todayStartMs),
      yesterdayStart: new Date(businessStartOfDayMsForYmd(businessYmd(todayStartMs - 12 * 60 * 60 * 1000))),
      weekStart: new Date(weekStartMs),
    };
  }, []);

  // ─── القسم 1: أرقام اليوم ───
  const todayStats = useMemo(() => {
    const { todayStart, yesterdayStart, now } = dateRanges;

    const todayTasks = tasks.filter(t => {
      const d = toDateSafe(t.createdAt);
      return d && d >= todayStart;
    });
    const yesterdayTasks = tasks.filter(t => {
      const d = toDateSafe(t.createdAt);
      return d && d >= yesterdayStart && d < todayStart;
    });

    const todayCompleted = tasks.filter(t => {
      if (t.status !== 'done') return false;
      const d = toDateSafe(t.completedAt);
      return d && d >= todayStart;
    });
    const yesterdayCompleted = tasks.filter(t => {
      if (t.status !== 'done') return false;
      const d = toDateSafe(t.completedAt);
      return d && d >= yesterdayStart && d < todayStart;
    });

    const overdue = tasks.filter(t => {
      if (['done', 'cancelled'].includes(t.status)) return false;
      const due = toDateSafe(t.dueDate);
      if (!due) return false;
      const hoursOverdue = (now.getTime() - due.getTime()) / (1000 * 60 * 60);
      return hoursOverdue >= 24;
    });

    const awaitingReview = tasks.filter(t =>
      t.status === 'submitted' || t.status === 'to_review'
    );

    return {
      todayCount: todayTasks.length,
      yesterdayCount: yesterdayTasks.length,
      todayCompletedCount: todayCompleted.length,
      yesterdayCompletedCount: yesterdayCompleted.length,
      overdueCount: overdue.length,
      awaitingReviewCount: awaitingReview.length,
    };
  }, [tasks, dateRanges]);

  // ─── القسم 2: أداء الفريق ───
  const moderators = useMemo(() => {
    return users.filter(u => u.role === 'moderator');
  }, [users]);

  const designers = useMemo(() => {
    return users.filter(u => u.role === 'designer');
  }, [users]);

  const moderatorPerformance = useMemo(() => {
    return moderators.map(mod => {
      const uid = mod.uid || mod.id;
      const todayTasks = tasks.filter(t => {
        const modId = t.moderatorId || t.createdBy;
        if (modId !== uid) return false;
        const d = toDateSafe(t.createdAt);
        return d && d >= dateRanges.todayStart;
      }).length;

      const myLeads = leads.filter(l => l.assignedModerator === uid);

      return {
        uid,
        name: mod.name || mod.email || uid,
        tasksCreated: todayTasks,
        pipelineLeads: myLeads.length,
        // من نبضة الحضور الفعلية (نفس منطق لوحة «مباشر») — مش من isActive
        isOnline: presenceByUid[uid]
          ? getLivePresenceStatus({ lastHeartbeatAt: presenceByUid[uid].lastHeartbeatMs, tabVisible: presenceByUid[uid].tabVisible }) === 'online'
          : false,
      };
    }).sort((a, b) => b.tasksCreated - a.tasksCreated);
  }, [moderators, tasks, leads, dateRanges.todayStart, presenceByUid]);

  const designerPerformance = useMemo(() => {
    const { todayStart, weekStart } = dateRanges;
    return designers.map(des => {
      const uid = des.uid || des.id;
      const todayCompleted = tasks.filter(t => {
        if (t.designerId !== uid || t.status !== 'done') return false;
        const d = toDateSafe(t.completedAt);
        return d && d >= todayStart;
      }).length;

      const assigned = tasks.filter(t => {
        if (t.designerId !== uid) return false;
        return !['done', 'cancelled'].includes(t.status);
      }).length;

      const isDelayed = tasks.some(t => {
        if (t.designerId !== uid || ['done', 'cancelled'].includes(t.status)) return false;
        const due = toDateSafe(t.dueDate);
        return due && due < dateRanges.now;
      });

      // نسبة الرفض هذا الأسبوع
      const weekRej = rejections.filter(r => {
        if (r.designerId !== uid) return false;
        const d = toDateSafe(r.createdAt);
        return d && d >= weekStart;
      }).length;
      const weekDone = tasks.filter(t => {
        if (t.designerId !== uid || t.status !== 'done') return false;
        const d = toDateSafe(t.completedAt);
        return d && d >= weekStart;
      }).length;
      const rejRate = (weekDone + weekRej) > 0 ? Math.round((weekRej / (weekDone + weekRej)) * 100) : 0;

      return {
        uid,
        name: des.name || des.email || uid,
        todayCompleted,
        assigned,
        isDelayed,
        rejRate,
      };
    }).sort((a, b) => b.todayCompleted - a.todayCompleted);
  }, [designers, tasks, rejections, dateRanges]);

  // ─── القسم 3: تنبيهات عاجلة ───
  const urgentAlerts: AlertItem[] = useMemo(() => {
    const list: AlertItem[] = [];

    // مصممين بنسبة رفض عالية هذا الأسبوع
    for (const d of designerPerformance) {
      if (d.rejRate > 10) {
        list.push({
          type: 'error',
          title: `${d.name} — ${d.rejRate}% نسبة رفض هذا الأسبوع`,
          message: `نسبة الرفض مرتفعة وتحتاج متابعة`,
          link: '/dashboard/reports',
          linkText: 'عرض المصمم',
        });
      }
    }

    // تاسكات متأخرة أكتر من 48 ساعة
    const veryOverdue = tasks.filter(t => {
      if (['done', 'cancelled'].includes(t.status)) return false;
      const due = toDateSafe(t.dueDate);
      if (!due) return false;
      const hoursOverdue = (dateRanges.now.getTime() - due.getTime()) / (1000 * 60 * 60);
      return hoursOverdue >= 48;
    });
    for (const t of veryOverdue.slice(0, 3)) {
      list.push({
        type: 'error',
        title: `${t.clientName} — متأخر +48 ساعة`,
        message: `التاسك بدون تسليم لأكتر من 48 ساعة`,
        link: `/dashboard/tasks/${t.id}`,
        linkText: 'عرض التاسك',
      });
    }

    // مهام بمبلغ مدفوع غير مربوطة برسالة دفع (كل النظام)
    const unlinkedPaid = tasks.filter(t => (Number(t.financialPaid) || 0) > 0 && !t.linkedSmsPaymentId).length;
    if (unlinkedPaid > 0) {
      list.push({
        type: 'warning',
        title: `${unlinkedPaid} مهمة بدون رسالة دفع مربوطة`,
        message: 'مهام بمبلغ مدفوع لكن غير مربوطة برسالة دفع — راجِعها',
        link: '/dashboard/tasks?unlinked=1',
        linkText: 'عرض المهام',
      });
    }

    // عملاء في "يفكر" أكتر من 48 ساعة بدون متابعة
    const staleThinking = leads.filter(l => {
      if (l.stage !== 'thinking') return false;
      const updated = toDateSafe(l.updatedAt || l.createdAt);
      if (!updated) return false;
      return (dateRanges.now.getTime() - updated.getTime()) > 48 * 60 * 60 * 1000;
    });
    if (staleThinking.length > 0) {
      list.push({
        type: 'warning',
        title: `${staleThinking.length} عملاء في "قال هفكر" بدون متابعة`,
        message: 'أكتر من 48 ساعة بدون متابعة',
        link: '/dashboard/follow-up',
        linkText: 'عرض Pipeline',
      });
    }

    // أفضل مصمم الأسبوع
    const bestDesigner = designerPerformance
      .filter(d => d.todayCompleted > 0 && d.rejRate === 0)
      .sort((a, b) => b.todayCompleted - a.todayCompleted)[0];
    if (bestDesigner) {
      list.push({
        type: 'success',
        title: `${bestDesigner.name} — أفضل أداء اليوم`,
        message: `${bestDesigner.todayCompleted} تاسكات مكتملة بدون رفض`,
        link: '/dashboard/reports',
        linkText: 'عرض المصمم',
      });
    }

    return list;
  }, [tasks, leads, designerPerformance, dateRanges]);

  // ─── القسم 4: ملخص Pipeline ───
  const pipelineSummary = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const stage of PIPELINE_STAGES) {
      counts[stage.key] = leads.filter(l => l.stage === stage.key).length;
    }
    return counts;
  }, [leads]);

  // ─── القسم 5: جودة المحادثات ───
  const qcSummary = useMemo(() => {
    if (qcData.length === 0) return null;

    const totalScore = qcData.reduce((sum, q) => sum + (q.scores?.score || 0), 0);
    const avgScore = totalScore / qcData.length;

    // Per-moderator averages
    const byModerator: Record<string, { name: string; totalScore: number; count: number }> = {};
    for (const q of qcData) {
      const modId = q.moderatorId || 'unknown';
      const modName = q.moderatorName || 'غير معيّن';
      if (!byModerator[modId]) byModerator[modId] = { name: modName, totalScore: 0, count: 0 };
      byModerator[modId].totalScore += (q.scores?.score || 0);
      byModerator[modId].count += 1;
    }

    const moderatorScores = Object.entries(byModerator).map(([id, data]) => ({
      id,
      name: data.name,
      avg: data.totalScore / data.count,
      count: data.count,
    })).sort((a, b) => b.avg - a.avg);

    // Criteria performance
    const criteriaKeys = ['responseTime', 'diagnosticQuestion', 'rightPackage', 'valueBeforePrice', 'downsell', 'followUp'] as const;
    const criteriaLabels: Record<string, string> = {
      responseTime: 'زمن الرد',
      diagnosticQuestion: 'السؤال التشخيصي',
      rightPackage: 'عرض الباقة',
      valueBeforePrice: 'القيمة قبل السعر',
      downsell: 'Downsell',
      followUp: 'المتابعة',
    };

    const criteriaStats = criteriaKeys.map(key => {
      const passed = qcData.filter(q => q.scores?.[key]?.passed).length;
      return {
        key,
        label: criteriaLabels[key],
        passRate: qcData.length > 0 ? Math.round((passed / qcData.length) * 100) : 0,
      };
    }).sort((a, b) => a.passRate - b.passRate);

    return { avgScore, totalChecked: qcData.length, moderatorScores, criteriaStats };
  }, [qcData]);

  if (!user || !hasAccess || loading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-10 w-64" />
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map(i => <Skeleton key={i} className="h-28" />)}
        </div>
        <Skeleton className="h-96" />
        <Skeleton className="h-48" />
      </div>
    );
  }

  // Helper for difference arrow
  const DiffBadge = ({ current, previous }: { current: number; previous: number }) => {
    const diff = current - previous;
    if (diff === 0) return null;
    const isUp = diff > 0;
    return (
      <span className={`flex items-center gap-0.5 text-xs ${isUp ? 'text-green-600' : 'text-red-600'}`}>
        {isUp ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />}
        {isUp ? '+' : ''}{diff}
      </span>
    );
  };

  return (
    <div className="space-y-6">
      {/* العنوان */}
      <div>
        <h1 className="text-xl sm:text-2xl font-bold flex items-center gap-2">
          <Eye className="h-6 w-6 text-indigo-600" />
          لوحة المشرفة
        </h1>
        <p className="text-muted-foreground mt-1">نظرة شاملة على أداء الفريق اليوم</p>
      </div>

      {/* القسم 1 — أرقام اليوم */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4">
        <Card>
          <CardContent className="p-4 sm:p-6">
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <p className="text-xs sm:text-sm text-muted-foreground">تاسكات اليوم</p>
                <FileText className="h-4 w-4 text-teal-600" />
              </div>
              <p className="text-xl sm:text-2xl font-bold">{todayStats.todayCount}</p>
              <DiffBadge current={todayStats.todayCount} previous={todayStats.yesterdayCount} />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4 sm:p-6">
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <p className="text-xs sm:text-sm text-muted-foreground">مكتملة اليوم</p>
                <CheckCircle className="h-4 w-4 text-green-600" />
              </div>
              <p className="text-xl sm:text-2xl font-bold">{todayStats.todayCompletedCount}</p>
              <DiffBadge current={todayStats.todayCompletedCount} previous={todayStats.yesterdayCompletedCount} />
            </div>
          </CardContent>
        </Card>

        <Card className={todayStats.overdueCount > 5 ? 'border-red-300 dark:border-red-800' : ''}>
          <CardContent className="p-4 sm:p-6">
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <p className="text-xs sm:text-sm text-muted-foreground">متأخرة (+24h)</p>
                <AlertTriangle className={cn('h-4 w-4', todayStats.overdueCount > 5 ? 'text-red-600' : 'text-orange-600')} />
              </div>
              <p className={cn('text-xl sm:text-2xl font-bold', todayStats.overdueCount > 5 && 'text-red-600')}>{todayStats.overdueCount}</p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4 sm:p-6">
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <p className="text-xs sm:text-sm text-muted-foreground">بانتظار المراجعة</p>
                <Clock className="h-4 w-4 text-yellow-600" />
              </div>
              <p className="text-xl sm:text-2xl font-bold">{todayStats.awaitingReviewCount}</p>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* القسم 2 — أداء الفريق */}
      <Card>
        <CardHeader>
          <CardTitle className="text-lg flex items-center gap-2">
            <Users className="h-5 w-5" />
            أداء الفريق النهارده
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Tabs defaultValue="moderators" className="w-full">
            <TabsList className="grid w-full grid-cols-2 mb-4">
              <TabsTrigger value="moderators">المودريتور</TabsTrigger>
              <TabsTrigger value="designers">المصممين</TabsTrigger>
            </TabsList>

            <TabsContent value="moderators">
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>الاسم</TableHead>
                      <TableHead className="text-center">تاسكات أنشأها</TableHead>
                      <TableHead className="text-center">عملاء Pipeline</TableHead>
                      <TableHead className="text-center">أونلاين؟</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {moderatorPerformance.map(m => (
                      <TableRow key={m.uid}>
                        <TableCell className="font-medium">{m.name}</TableCell>
                        <TableCell className="text-center font-medium">{m.tasksCreated}</TableCell>
                        <TableCell className="text-center">{m.pipelineLeads}</TableCell>
                        <TableCell className="text-center">
                          <Badge variant="outline" className={cn('text-xs', m.isOnline ? 'text-green-600 border-green-300' : 'text-gray-400 border-gray-300')}>
                            {m.isOnline ? '● متصل' : '○ غير متصل'}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    ))}
                    {moderatorPerformance.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={4} className="text-center py-6 text-muted-foreground">لا يوجد مودريتور</TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
            </TabsContent>

            <TabsContent value="designers">
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>الاسم</TableHead>
                      <TableHead className="text-center">سلّمها اليوم</TableHead>
                      <TableHead className="text-center">تاسكات عنده</TableHead>
                      <TableHead className="text-center">متأخر؟</TableHead>
                      <TableHead className="text-center">% رفض الأسبوع</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {designerPerformance.map(d => (
                      <TableRow key={d.uid} className={cn(d.isDelayed && 'bg-red-50/50 dark:bg-red-950/10')}>
                        <TableCell className="font-medium">{d.name}</TableCell>
                        <TableCell className="text-center font-medium">{d.todayCompleted}</TableCell>
                        <TableCell className="text-center">{d.assigned}</TableCell>
                        <TableCell className="text-center">
                          {d.isDelayed ? (
                            <Badge variant="outline" className="text-xs text-red-600 border-red-400">⚠️ متأخر</Badge>
                          ) : (
                            <Badge variant="outline" className="text-xs text-green-600 border-green-300">✓</Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-center">
                          <span className={cn(d.rejRate > 10 ? 'text-red-600 font-bold' : 'text-muted-foreground')}>
                            {d.rejRate}%
                          </span>
                        </TableCell>
                      </TableRow>
                    ))}
                    {designerPerformance.length === 0 && (
                      <TableRow>
                        <TableCell colSpan={5} className="text-center py-6 text-muted-foreground">لا يوجد مصممين</TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>

      {/* القسم 3 — تنبيهات عاجلة */}
      {urgentAlerts.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg flex items-center gap-2">
              <ShieldAlert className="h-5 w-5 text-red-600" />
              تنبيهات عاجلة
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {urgentAlerts.map((alert, i) => (
              <div
                key={i}
                className={cn(
                  'flex items-start justify-between gap-3 p-3 rounded-lg border',
                  alert.type === 'error' && 'border-red-200 bg-red-50 dark:bg-red-950/20 dark:border-red-800',
                  alert.type === 'warning' && 'border-yellow-200 bg-yellow-50 dark:bg-yellow-950/20 dark:border-yellow-800',
                  alert.type === 'success' && 'border-green-200 bg-green-50 dark:bg-green-950/20 dark:border-green-800',
                )}
              >
                <div className="flex items-start gap-2">
                  {alert.type === 'error' && <span className="text-lg mt-0.5">🔴</span>}
                  {alert.type === 'warning' && <span className="text-lg mt-0.5">🟡</span>}
                  {alert.type === 'success' && <span className="text-lg mt-0.5">🟢</span>}
                  <div>
                    <p className="font-medium text-sm">{alert.title}</p>
                    <p className="text-xs text-muted-foreground">{alert.message}</p>
                  </div>
                </div>
                {alert.link && (
                  <Link href={alert.link}>
                    <Button variant="ghost" size="sm" className="shrink-0 text-xs gap-1">
                      {alert.linkText || 'عرض'}
                      <ExternalLink className="h-3 w-3" />
                    </Button>
                  </Link>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* القسم 4 — ملخص Pipeline */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center justify-between">
            <span className="text-lg flex items-center gap-2">
              <TrendingUp className="h-5 w-5 text-indigo-600" />
              ملخص Pipeline
            </span>
            <Link href="/dashboard/follow-up">
              <Button variant="ghost" size="sm" className="text-xs">
                عرض التفاصيل <ExternalLink className="h-3 w-3 mr-1" />
              </Button>
            </Link>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            {PIPELINE_STAGES.map(stage => (
              <div
                key={stage.key}
                className={cn('p-4 rounded-lg text-center', stage.color)}
              >
                <p className="text-xs font-medium mb-1">{stage.label}</p>
                <p className="text-2xl sm:text-3xl font-bold">{pipelineSummary[stage.key] || 0}</p>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* القسم 5 — جودة المحادثات */}
      {qcSummary && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-base">
                <BarChart3 className="h-5 w-5 text-violet-600" />
                جودة المحادثات (آخر 7 أيام)
              </span>
              <Badge variant="outline">{qcSummary.totalChecked} محادثة</Badge>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {/* المتوسط العام */}
            <div className="flex items-center gap-3 p-3 rounded-lg bg-muted/50">
              <span className="text-sm text-muted-foreground">متوسط الدرجة:</span>
              <span className={cn(
                'text-2xl font-bold',
                qcSummary.avgScore >= 4.5 ? 'text-green-600' :
                qcSummary.avgScore >= 3 ? 'text-amber-600' : 'text-red-600'
              )}>
                {qcSummary.avgScore.toFixed(1)}/6
              </span>
            </div>

            {/* تقييم كل مودريتور */}
            {qcSummary.moderatorScores.length > 0 && (
              <div className="space-y-2">
                <p className="text-sm font-medium text-muted-foreground">أداء المودريتور:</p>
                {qcSummary.moderatorScores.map(mod => (
                  <div key={mod.id} className="flex items-center justify-between p-2 rounded border">
                    <span className="text-sm font-medium">{mod.name}</span>
                    <div className="flex items-center gap-2">
                      <span className={cn(
                        'text-sm font-bold',
                        mod.avg >= 4.5 ? 'text-green-600' :
                        mod.avg >= 3 ? 'text-amber-600' : 'text-red-600'
                      )}>
                        {mod.avg.toFixed(1)}/6
                      </span>
                      {mod.avg >= 4.5 ? (
                        <Badge variant="outline" className="text-green-600 border-green-200 bg-green-50 dark:bg-green-900/20 text-xs">✅</Badge>
                      ) : mod.avg >= 3 ? (
                        <Badge variant="outline" className="text-amber-600 border-amber-200 bg-amber-50 dark:bg-amber-900/20 text-xs">⚠️</Badge>
                      ) : (
                        <Badge variant="outline" className="text-red-600 border-red-200 bg-red-50 dark:bg-red-900/20 text-xs">محتاج تدريب</Badge>
                      )}
                      <span className="text-xs text-muted-foreground">({mod.count} محادثة)</span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* أداء المعايير */}
            {qcSummary.criteriaStats.length > 0 && (
              <div className="space-y-2">
                <p className="text-sm font-medium text-muted-foreground">نقاط القوة والضعف:</p>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {qcSummary.criteriaStats.map(c => (
                    <div
                      key={c.key}
                      className={cn(
                        'p-2 rounded-lg text-center text-sm',
                        c.passRate >= 70 ? 'bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-400' :
                        c.passRate >= 40 ? 'bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-400' :
                        'bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400'
                      )}
                    >
                      <p className="font-medium">{c.label}</p>
                      <p className="text-lg font-bold">{c.passRate}%</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
