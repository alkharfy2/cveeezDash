'use client';

// صفحة «المرتب» للموظف — بديلة «نسبتك الان» (قرار المالك، أغسطس 2026).
//
// بتعرض: المرتب الثابت + عدد مهام الشهر + الشريحة اللي وصلها + العمولة + الخصومات
// مفصّلة + المكافآت + الصافي. **مش** بتعرض إيرادات الشركة ولا صافي ربحها ولا نصيب
// الإعلان — الموظف يشوف شغله ومرتبه بس.
//
// كل الأرقام من `/api/my-earnings` اللي بيستخدم نفس معادلة صفحة المحاسبة بالحرف،
// فرقم الموظف = رقم المدير دايمًا. مفيش أي حسبة في الملف ده.
import { fmtNumber } from '@/components/ds';
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useUser } from '@/firebase';
import { Wallet, TrendingDown, TrendingUp, CalendarX2, Clock, Info } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { apiFetch } from '@/lib/api-client';

interface Entry { type: 'advance' | 'penalty' | 'bonus'; amount: number; reason: string }

interface DeductionDay {
  ymd: string;
  status: string;
  days: number;
  daysLabel: string | null;
  excused: boolean;
  reasons: string[];
  amount: number;
}

interface SalaryData {
  eligible: boolean;
  name?: string;
  monthLabel?: string;
  salaryModel?: 'percentage' | 'fixed' | 'fixed_plus_commission';
  isFixedSalary?: boolean;
  isLoss?: boolean;
  unrecovered?: number;
  current?: {
    baseSalary: number;
    ratingBonus: number;
    adjustmentAmount: number;
    entriesNet: number;
    finalSalary: number;
    tasksCount: number;
  };
  commission?: {
    fixedBase: number;
    amount: number;
    taskCount: number;
    freeTasks: number;
    topPercent: number;
    breakdown: Array<{ label: string; percent: number; tasks: number; amount: number }>;
  } | null;
  attendanceDeductions?: {
    enabled: boolean;
    dayValue: number;
    totalDays: number;
    postedAmount: number;
    computedAmount: number;
    totalAmount: number;
    lateLabel: string;
    absentCount: number;
    excusedCount: number;
    slaViolations: number;
    slaAmount: number;
    days: DeductionDay[];
  };
  entries?: Entry[];
}

const money = (n: number) => `${fmtNumber(Math.round(n))} ج`;

export default function SalaryPage() {
  const { user, loading: userLoading } = useUser();
  const router = useRouter();
  const [data, setData] = useState<SalaryData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!userLoading && !user) router.push('/login');
  }, [user, userLoading, router]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch('/api/my-earnings');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setData((await res.json()) as SalaryData);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'failed');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { if (user) void load(); }, [user, load]);

  if (userLoading || loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-56" />
        <Skeleton className="h-40" />
        <Skeleton className="h-64" />
      </div>
    );
  }

  if (error) {
    return (
      <Card><CardContent className="py-10 text-center text-muted-foreground">
        متعرفناش نحمّل بيانات المرتب. جرّب تحدّث الصفحة.
      </CardContent></Card>
    );
  }

  if (!data?.eligible) {
    return (
      <Card><CardContent className="py-10 text-center text-muted-foreground">
        الصفحة دي للمصممين والمودريتور بس.
      </CardContent></Card>
    );
  }

  const c = data.current!;
  const comm = data.commission;
  const att = data.attendanceDeductions;
  // الكشف بيتبني على **المقيّد** مش على الحساب الحي، عشان بنوده تجمع للصافي بالظبط.
  const postedDeductions = att?.postedAmount || 0;
  const pendingDeductions = Math.max(0, (att?.computedAmount || 0) - postedDeductions);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl sm:text-3xl font-headline font-bold flex items-center gap-2">
          <Wallet className="h-7 w-7 text-emerald-600" /> المرتب
        </h1>
        <p className="text-muted-foreground">{data.monthLabel}</p>
      </div>

      {/* الصافي */}
      <Card className="border-emerald-200 dark:border-emerald-900/50 bg-emerald-50/50 dark:bg-emerald-950/20">
        <CardContent className="py-6 text-center">
          <p className="text-sm text-muted-foreground">الصافي المستحق</p>
          <p className="text-4xl font-bold text-emerald-700 dark:text-emerald-300 mt-1">{money(c.finalSalary)}</p>
          {data.isLoss && (
            <p className="text-xs text-rose-600 mt-2">الشهر ده طلع خسارة على مستوى الشركة، فالعمولة بتتصفّر — المرتب الثابت بيتدفع كامل.</p>
          )}
        </CardContent>
      </Card>

      {/* بنود المرتب */}
      <Card>
        <CardHeader><CardTitle className="text-lg">بنود المرتب</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm">
          {comm ? (
            <>
              <Line label="المرتب الثابت" value={money(comm.fixedBase)} />
              <Line
                label={`مهام الشهر (${comm.taskCount})`}
                value={comm.topPercent > 0 ? `وصلت شريحة ${comm.topPercent}%` : 'لسه في المرحلة الثابتة'}
                muted
              />
              <Line label="العمولة" value={money(comm.amount)} />
            </>
          ) : (
            <>
              <Line label={data.isFixedSalary ? 'المرتب الثابت' : 'المرتب'} value={money(c.baseSalary)} />
              <Line label={`عدد مهام الشهر`} value={String(c.tasksCount)} muted />
            </>
          )}
          {c.ratingBonus !== 0 && <Line label="مكافأة التقييمات" value={money(c.ratingBonus)} />}
          {c.adjustmentAmount !== 0 && <Line label="تعديل الإدارة" value={money(c.adjustmentAmount)} />}
          {postedDeductions > 0 && <Line label="خصومات الحضور والرد" value={`− ${money(postedDeductions)}`} negative />}
          {c.entriesNet !== 0 && <Line label="سلف / جزاءات / مكافآت" value={money(c.entriesNet)} negative={c.entriesNet < 0} />}
          <div className="border-t pt-2 flex justify-between font-semibold">
            <span>الصافي</span><span>{money(c.finalSalary)}</span>
          </div>
          {pendingDeductions > 0 && (
            <p className="text-xs text-muted-foreground bg-muted/50 rounded p-2 mt-2">
              فيه {money(pendingDeductions)} خصم محسوب لسه ما اتقيّدش على المرتب — بيتقيّد مع أول تشغيل يومي للنظام،
              وساعتها الصافي فوق هينزل بالمبلغ ده.
            </p>
          )}
          {!!data.unrecovered && data.unrecovered > 0 && (
            <p className="text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 rounded p-2 mt-2">
              فيه {money(data.unrecovered)} من الخصم الشهر ده المرتب مكفّاش يغطيه — الإدارة هي اللي تقرر ترحيله للشهر الجاي.
            </p>
          )}
        </CardContent>
      </Card>

      {/* تفصيل العمولة */}
      {comm && comm.breakdown.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg flex items-center gap-2"><TrendingUp className="h-5 w-5 text-emerald-600" /> تفصيل العمولة</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p className="text-xs text-muted-foreground flex items-start gap-1.5">
              <Info className="h-3.5 w-3.5 mt-0.5 shrink-0" />
              أول {comm.freeTasks} مهمة في الشهر مغطّاة بالمرتب الثابت. اللي بعدها كل مهمة بتاخد نسبة الشريحة اللي وقع فيها ترتيبها.
            </p>
            {comm.breakdown.map((b) => (
              <div key={b.label} className="flex justify-between">
                <span className="text-muted-foreground">مهام {b.label} — {b.tasks} مهمة × {b.percent}%</span>
                <span className="font-medium">{money(b.amount)}</span>
              </div>
            ))}
            <div className="border-t pt-2 flex justify-between font-semibold">
              <span>إجمالي العمولة</span><span>{money(comm.amount)}</span>
            </div>
          </CardContent>
        </Card>
      )}

      {/* الخصومات */}
      {att && (att.days.length > 0 || att.slaViolations > 0) && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg flex items-center gap-2"><TrendingDown className="h-5 w-5 text-rose-600" /> الخصومات</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {!att.enabled && (
              <p className="text-xs text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/40 rounded p-2">
                الخصومات مش مفعّلة على حسابك دلوقتي — الأيام تحت للعلم بس ومش بتتخصم من مرتبك.
              </p>
            )}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <MiniStat icon={<Clock className="h-4 w-4" />} label="إجمالي التأخير" value={att.lateLabel} />
              <MiniStat icon={<CalendarX2 className="h-4 w-4" />} label="أيام الغياب" value={String(att.absentCount)} />
              <MiniStat label="أيام معذورة" value={String(att.excusedCount)} />
              <MiniStat label="مخالفات الرد" value={String(att.slaViolations)} />
            </div>

            {att.days.length > 0 && (
              <div className="space-y-1.5">
                {att.days.map((d) => (
                  <div key={d.ymd} className="flex items-start justify-between gap-3 border-b last:border-0 pb-1.5">
                    <div className="min-w-0">
                      <div className="font-medium">{d.ymd}</div>
                      <div className="text-xs text-muted-foreground">
                        {d.excused ? 'معذور — بقرار الإدارة' : d.reasons.join(' · ') || '—'}
                      </div>
                    </div>
                    <div className={`shrink-0 font-medium ${d.amount > 0 ? 'text-rose-600' : 'text-emerald-600'}`}>
                      {d.amount > 0 ? `− ${money(d.amount)}` : '0 ج'}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {att.slaAmount > 0 && (
              <div className="flex justify-between border-t pt-2">
                <span className="text-muted-foreground">خصم مخالفات تأخير الرد</span>
                <span className="font-medium text-rose-600">− {money(att.slaAmount)}</span>
              </div>
            )}
            {att.dayValue > 0 && (
              <p className="text-xs text-muted-foreground">قيمة اليوم الواحد: {money(att.dayValue)}</p>
            )}
          </CardContent>
        </Card>
      )}

      {/* سلف / جزاءات / مكافآت */}
      {data.entries && data.entries.length > 0 && (
        <Card>
          <CardHeader><CardTitle className="text-lg">سلف ومكافآت</CardTitle></CardHeader>
          <CardContent className="space-y-1.5 text-sm">
            {data.entries.map((e, i) => (
              <div key={i} className="flex justify-between border-b last:border-0 pb-1.5">
                <div>
                  <span className="font-medium">
                    {e.type === 'bonus' ? 'مكافأة' : e.type === 'advance' ? 'سلفة' : 'جزاء'}
                  </span>
                  {e.reason && <span className="text-xs text-muted-foreground block">{e.reason}</span>}
                </div>
                <span className={e.type === 'bonus' ? 'text-emerald-600 font-medium' : 'text-rose-600 font-medium'}>
                  {e.type === 'bonus' ? '+' : '−'} {money(e.amount)}
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function Line({ label, value, muted, negative }: { label: string; value: string; muted?: boolean; negative?: boolean }) {
  return (
    <div className="flex justify-between">
      <span className="text-muted-foreground">{label}</span>
      <span className={muted ? 'text-muted-foreground' : negative ? 'text-rose-600 font-medium' : 'font-medium'}>{value}</span>
    </div>
  );
}

function MiniStat({ icon, label, value }: { icon?: React.ReactNode; label: string; value: string }) {
  return (
    <div className="rounded-lg border p-2.5">
      <div className="text-xs text-muted-foreground flex items-center gap-1">{icon}{label}</div>
      <div className="font-semibold mt-0.5">{value}</div>
    </div>
  );
}
