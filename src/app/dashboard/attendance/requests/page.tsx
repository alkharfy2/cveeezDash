'use client';

import { AttendanceNav } from '@/components/attendance/attendance-nav';

// طلبات الإجازة والتظلّمات — شاشة قرار المدير.
// الموافقة بتتنفّذ فعلاً على أيام الحضور في السيرفر (إجازة معتمدة / يوم معذور)،
// فالقرار هنا بيغيّر المرتب مباشرة مش بس بيقفل الطلب.
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useUser } from '@/firebase';
import { Loader2, Check, X, Inbox } from 'lucide-react';
import { PageHeader, Section, EmptyState } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { apiFetch } from '@/lib/api-client';
import { ATTENDANCE_MANAGER_ROLES } from '@/lib/attendance/settings-types';

interface Row {
  id: string;
  userId: string;
  userName: string;
  kind: 'leave' | 'appeal';
  fromYmd: string;
  toYmd: string;
  dayCount: number;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  decisionNote: string | null;
  decidedByName: string | null;
  createdAtMs: number;
}

/** أخطاء السيرفر بالعربي — المدير كان بيشوف كود إنجليزي خام في الـ toast. */
const DECIDE_ERRORS: Record<string, string> = {
  'self-decision': 'مينفعش تقرّر في طلبك إنت — لازم مدير تاني.',
  'already-decided': 'الطلب ده اتقرّر فيه قبل كده — حدّث الصفحة.',
  'not-found': 'الطلب مش موجود — يمكن اتمسح.',
  'bad-input': 'بيانات الطلب مش سليمة.',
  forbidden: 'مالكش صلاحية القرار ده.',
};

const STATUS_META: Record<Row['status'], { label: string; cls: string }> = {
  pending: { label: 'بانتظار القرار', cls: 'bg-amber-500/10 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300' },
  approved: { label: 'مقبول', cls: 'bg-success/10 text-success' },
  rejected: { label: 'مرفوض', cls: 'bg-danger/10 text-danger' },
};

export default function LeaveRequestsPage() {
  const { user, loading: userLoading } = useUser();
  const router = useRouter();
  const { toast } = useToast();
  const role = (user as { role?: string })?.role;

  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});

  useEffect(() => {
    if (userLoading) return;
    if (!user) router.push('/login');
    else if (!role || !ATTENDANCE_MANAGER_ROLES.has(role)) router.push('/dashboard');
  }, [user, userLoading, role, router]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch('/api/attendance/leave');
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as { rows: Row[] };
      setRows(data.rows || []);
    } catch {
      toast({ title: 'متعرفناش نحمّل الطلبات', variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    if (!userLoading && user && role && ATTENDANCE_MANAGER_ROLES.has(role)) void load();
  }, [userLoading, user, role, load]);

  const decide = async (id: string, decision: 'approved' | 'rejected') => {
    setBusy(id);
    try {
      const res = await apiFetch('/api/attendance/leave/decide', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, decision, note: notes[id] || '' }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(DECIDE_ERRORS[data.error || ''] || data.error || String(res.status));
      toast({
        title: decision === 'approved' ? 'اتقبل ✅' : 'اترفض',
        description: decision === 'approved' ? 'الأيام اتعدّلت والخصم اتشال منها.' : 'الموظف هيوصله إشعار.',
      });
      await load();
    } catch (e) {
      toast({ title: 'مانفعش', description: String(e), variant: 'destructive' });
    } finally {
      setBusy(null);
    }
  };

  if (userLoading || loading) {
    return <div className="flex items-center justify-center py-24"><Loader2 className="h-6 w-6 animate-spin text-text-muted" /></div>;
  }

  const pending = rows.filter((r) => r.status === 'pending');
  const decided = rows.filter((r) => r.status !== 'pending');

  return (
    <div className="min-w-0 max-w-full space-y-6 text-text">
      <AttendanceNav />
      <PageHeader title="طلبات الإجازة والتظلّمات" description="الموافقة بتشيل الخصم من الأيام على طول." />

      <Section title={<>بانتظار القرار (<bdi className="tabular-nums">{pending.length}</bdi>)</>} className="min-w-0 rounded-2xl">
        <div className="space-y-3">
          {pending.length === 0 && (
            <EmptyState icon={Inbox} title="مفيش طلبات مستنية." description="" />
          )}
          {pending.map((r) => (
            <div key={r.id} className="rounded-xl border border-border bg-surface p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-medium">{r.userName}</span>
                  <span className="text-xs font-semibold ms-2 rounded-full bg-primary/10 text-primary px-2.5 py-0.5">
                    {r.kind === 'appeal' ? 'تظلّم' : 'إجازة'}
                  </span>
                </div>
                <bdi className="text-sm text-text-muted font-mono tabular-nums">
                  {r.fromYmd}{r.toYmd !== r.fromYmd ? ` → ${r.toYmd} (${r.dayCount} يوم)` : ''}
                </bdi>
              </div>
              <p className="text-sm">{r.reason}</p>
              <Input
                placeholder="ملاحظة للموظف (اختياري)"
                value={notes[r.id] || ''}
                onChange={(e) => setNotes({ ...notes, [r.id]: e.target.value })} className="border-border bg-surface text-text rounded-lg h-9 tabular-nums"
              />
              {/* السيرفر بيرفض إن حد يقرّر على طلبه هو — فمنعرضش زراير بتفشل دايمًا. */}
              {role !== 'admin' ? (
                <p className="text-sm text-text-muted">القرار للأدمن فقط.</p>
              ) : r.userId === user?.uid ? (
                <p className="text-sm text-text-muted">ده طلبك إنت — لازم مدير تاني يقرّر فيه.</p>
              ) : (
                <div className="flex gap-2">
                  <Button size="sm" disabled={busy === r.id} onClick={() => void decide(r.id, 'approved')} className="gap-1.5 bg-success text-white hover:bg-success/90">
                    {busy === r.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} موافقة
                  </Button>
                  <Button size="sm" variant="outline" disabled={busy === r.id} onClick={() => void decide(r.id, 'rejected')} className="gap-1.5 border-danger/30 text-danger hover:bg-danger/10">
                    <X className="h-4 w-4" /> رفض
                  </Button>
                </div>
              )}
            </div>
          ))}
        </div>
      </Section>

      {decided.length > 0 && (
        <Section title={<>قرارات سابقة</>} className="min-w-0 rounded-2xl">
          <div className="space-y-2 text-sm">
            {decided.slice(0, 50).map((r) => (
              <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-border last:border-0 py-2.5">
                <div className="min-w-0">
                  <span className="font-medium">{r.userName}</span>
                  <span className="text-text-muted text-xs ms-2">
                    {r.kind === 'appeal' ? 'تظلّم' : 'إجازة'} · <bdi className="tabular-nums">{r.fromYmd}{r.toYmd !== r.fromYmd ? ` → ${r.toYmd}` : ''}</bdi>
                  </span>
                  {r.decisionNote && <div className="text-xs text-text-muted">{r.decisionNote}</div>}
                </div>
                <span className={`text-xs rounded-full px-2 py-0.5 ${STATUS_META[r.status].cls}`}>
                  {STATUS_META[r.status].label}
                  {r.decidedByName ? ` · ${r.decidedByName}` : ''}
                </span>
              </div>
            ))}
          </div>
        </Section>
      )}
    </div>
  );
}
