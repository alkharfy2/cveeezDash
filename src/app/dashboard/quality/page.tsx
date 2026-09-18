'use client';

/**
 * Conversation scores (v2) — coaching view.
 *
 * Admin / team leader: every moderator's rollup + the newest scored
 * conversations, filterable by moderator. Moderator: their own numbers only
 * (the API enforces this; the page just hides the filter). Every score opens
 * to its five criteria with the quoted evidence, because a number without the
 * line it came from teaches nothing.
 *
 * Deliberately no ranking language and no payroll figures: the owner decided
 * (18-Sep-2026) to calibrate for two weeks before any pay linkage.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/hooks/use-toast';
import { apiFetch } from '@/lib/api-client';
import { useUser } from '@/firebase';
import { CRITERION_LABELS_AR, SCORE_CRITERIA, scoreBand, type ScoreCriterion, type ScoreWeights, type CriterionResult } from '@/lib/quality/score-model';
import { ChevronDown, ChevronUp, MessageSquare, RefreshCw, Save, TrendingDown, TrendingUp } from 'lucide-react';

interface Rollup { moderatorId: string; moderatorName: string; count: number; avg: number; sold: number; criteriaAvg: Record<ScoreCriterion, number>; weakest: ScoreCriterion | null; trend: number | null }
interface ScoreRow { id: string; conversationId: string; moderatorId: string; moderatorName: string; total: number; sold: boolean; clientIntent: 'hot' | 'warm' | 'cold'; summary: string; criteria: Record<ScoreCriterion, CriterionResult>; medianReplyMinutes: number | null; messageCount: number; createdAt: number }
interface Payload { days: number; scope: 'all' | 'moderator' | 'self'; weights: ScoreWeights; rollups: Rollup[]; scores: ScoreRow[] }

const bandClass: Record<'strong' | 'ok' | 'weak', string> = {
  strong: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300',
  ok: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
  weak: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300',
};
const intentLabel = { hot: 'ساخن', warm: 'دافئ', cold: 'بارد' } as const;

function ScoreChip({ total }: { total: number }) {
  const b = scoreBand(total);
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-bold ${bandClass[b.key]}`}>
      {total}<span className="font-normal opacity-80">/100 · {b.label}</span>
    </span>
  );
}

function weakestOf(rows: ScoreRow[]): ScoreCriterion | null {
  if (!rows.length) return null;
  let worst: ScoreCriterion = SCORE_CRITERIA[0];
  let worstSum = Infinity;
  for (const k of SCORE_CRITERIA) {
    const sum = rows.reduce((s, x) => s + (x.criteria?.[k]?.score ?? 0), 0);
    if (sum < worstSum) { worstSum = sum; worst = k; }
  }
  return worst;
}

export default function QualityPage() {
  const { user } = useUser();
  const { toast } = useToast();
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [days, setDays] = useState(14);
  const [moderator, setModerator] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [weights, setWeights] = useState<ScoreWeights | null>(null);
  const [savingWeights, setSavingWeights] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await apiFetch(`/api/quality/scores?days=${days}${moderator ? `&moderator=${encodeURIComponent(moderator)}` : ''}`);
      if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error || `HTTP ${r.status}`);
      const j: Payload = await r.json();
      setData(j);
      setWeights((w) => w ?? j.weights);
    } catch (e) {
      toast({ variant: 'destructive', title: 'تعذّر تحميل التقييمات', description: e instanceof Error ? e.message : String(e) });
    } finally {
      setLoading(false);
    }
  }, [days, moderator, toast]);
  useEffect(() => { void load(); }, [load]);

  const isAdminView = data?.scope !== 'self';
  const canEditWeights = user?.role === 'admin';

  const saveWeights = async () => {
    if (!weights) return;
    setSavingWeights(true);
    try {
      const r = await apiFetch('/api/quality/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(weights) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error || `HTTP ${r.status}`);
      toast({ title: 'اتحفظت الأوزان', description: 'بتتطبق على المحادثات اللي هتتقيّم من دلوقتي.' });
    } catch (e) {
      toast({ variant: 'destructive', title: 'ما اتحفظتش', description: e instanceof Error ? e.message : String(e) });
    } finally {
      setSavingWeights(false);
    }
  };

  const overall = useMemo(() => {
    if (!data?.scores.length) return null;
    const avg = Math.round(data.scores.reduce((s, x) => s + x.total, 0) / data.scores.length);
    return { avg, n: data.scores.length, sold: data.scores.filter((s) => s.sold).length, weakest: weakestOf(data.scores) };
  }, [data]);

  const selectedName = moderator ? data?.rollups.find((r) => r.moderatorId === moderator)?.moderatorName : '';

  return (
    <div className="space-y-6 p-4 md:p-6" dir="rtl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">{isAdminView ? 'جودة المحادثات' : 'سكور محادثاتي'}</h1>
          <p className="text-sm text-muted-foreground">
            كل محادثة بتتقيّم بعد ما تخلص على 5 معايير (من 20) بدليل مقتبس من المحادثة نفسها — الهدف تدريبي: تعرف بتكسب فين وبتخسر فين.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {[7, 14, 30].map((d) => (
            <Button key={d} size="sm" variant={days === d ? 'default' : 'outline'} onClick={() => setDays(d)}>{d} يوم</Button>
          ))}
          <Button size="sm" variant="ghost" onClick={() => void load()} title="تحديث"><RefreshCw className="h-4 w-4" /></Button>
        </div>
      </div>

      {loading && !data && (
        <div className="grid gap-4 md:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-28" />)}</div>
      )}

      {overall && (
        <div className="grid gap-4 md:grid-cols-4">
          <Card><CardHeader className="pb-1"><CardTitle className="text-sm text-muted-foreground">المتوسط</CardTitle></CardHeader><CardContent><div className="text-3xl font-bold">{overall.avg}<span className="text-base font-normal text-muted-foreground">/100</span></div><ScoreChip total={overall.avg} /></CardContent></Card>
          <Card><CardHeader className="pb-1"><CardTitle className="text-sm text-muted-foreground">محادثات متقيّمة</CardTitle></CardHeader><CardContent><div className="text-3xl font-bold">{overall.n}</div><div className="text-xs text-muted-foreground">آخر {data?.days} يوم</div></CardContent></Card>
          <Card><CardHeader className="pb-1"><CardTitle className="text-sm text-muted-foreground">منها اشترت</CardTitle></CardHeader><CardContent><div className="text-3xl font-bold">{overall.sold}</div><div className="text-xs text-muted-foreground">{overall.n ? Math.round((overall.sold / overall.n) * 100) : 0}%</div></CardContent></Card>
          <Card><CardHeader className="pb-1"><CardTitle className="text-sm text-muted-foreground">أضعف معيار</CardTitle></CardHeader><CardContent><div className="text-lg font-semibold">{overall.weakest ? CRITERION_LABELS_AR[overall.weakest] : '—'}</div><div className="text-xs text-muted-foreground">ركّز عليه الأسبوع ده</div></CardContent></Card>
        </div>
      )}

      {isAdminView && data && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-base">المودريتورز</CardTitle>
            {moderator && <Button size="sm" variant="outline" onClick={() => setModerator('')}>عرض الكل</Button>}
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-muted-foreground">
                <tr className="text-right">
                  <th className="py-2">المودريتور</th><th>محادثات</th><th>المتوسط</th><th>اشترت</th>
                  {SCORE_CRITERIA.map((k) => <th key={k} className="whitespace-nowrap px-1 text-xs">{CRITERION_LABELS_AR[k]}</th>)}
                  <th>الاتجاه</th>
                </tr>
              </thead>
              <tbody>
                {data.rollups.map((r) => (
                  <tr key={r.moderatorId} className="cursor-pointer border-t hover:bg-muted/40" onClick={() => setModerator(r.moderatorId)}>
                    <td className="py-2 font-medium">{r.moderatorName}</td>
                    <td>{r.count}</td>
                    <td><ScoreChip total={r.avg} /></td>
                    <td>{r.sold}</td>
                    {SCORE_CRITERIA.map((k) => <td key={k} className={`px-1 text-center ${r.weakest === k ? 'font-bold text-rose-600 dark:text-rose-400' : ''}`}>{r.criteriaAvg[k]}</td>)}
                    <td>
                      {r.trend === null ? '—' : r.trend >= 0
                        ? <span className="inline-flex items-center gap-1 text-emerald-600"><TrendingUp className="h-4 w-4" />+{r.trend}</span>
                        : <span className="inline-flex items-center gap-1 text-rose-600"><TrendingDown className="h-4 w-4" />{r.trend}</span>}
                    </td>
                  </tr>
                ))}
                {!data.rollups.length && <tr><td colSpan={10} className="py-6 text-center text-muted-foreground">مفيش محادثات متقيّمة في الفترة دي لسه — الكرون بيقيّم كل ساعة المحادثات اللي هدأت 12 ساعة.</td></tr>}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">المحادثات{selectedName ? ` — ${selectedName}` : ''}</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          {(data?.scores || []).map((s) => {
            const isOpen = open === s.id;
            return (
              <div key={s.id} className="rounded-lg border">
                <button type="button" className="flex w-full flex-wrap items-center gap-3 px-3 py-2 text-right" onClick={() => setOpen(isOpen ? null : s.id)}>
                  <ScoreChip total={s.total} />
                  {isAdminView && <span className="text-sm font-medium">{s.moderatorName}</span>}
                  <Badge variant="outline">{intentLabel[s.clientIntent]}</Badge>
                  {s.sold && <Badge className="bg-emerald-600">اشترى</Badge>}
                  <span className="text-xs text-muted-foreground">
                    {s.messageCount} رسالة{s.medianReplyMinutes !== null ? ` · وسيط الرد ${s.medianReplyMinutes} د` : ''} · {new Date(s.createdAt).toLocaleDateString('ar-EG')}
                  </span>
                  <span className="mr-auto flex items-center gap-2">
                    <Link href={`/dashboard/whatsapp?conversation=${encodeURIComponent(s.conversationId)}`} className="text-xs text-primary underline-offset-2 hover:underline" onClick={(e) => e.stopPropagation()}>
                      <MessageSquare className="inline h-3.5 w-3.5" /> افتح المحادثة
                    </Link>
                    {isOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                  </span>
                </button>
                {isOpen && (
                  <div className="space-y-3 border-t px-3 py-3">
                    <p className="text-sm leading-relaxed">{s.summary}</p>
                    <div className="grid gap-2 md:grid-cols-2">
                      {SCORE_CRITERIA.map((k) => {
                        const c = s.criteria[k];
                        return (
                          <div key={k} className="rounded-md bg-muted/40 p-2">
                            <div className="flex items-center justify-between">
                              <span className="text-sm font-semibold">{CRITERION_LABELS_AR[k]}</span>
                              <span className={`text-sm font-bold ${c.score >= 15 ? 'text-emerald-600' : c.score >= 10 ? 'text-amber-600' : 'text-rose-600'}`}>{c.score}/20</span>
                            </div>
                            <p className="mt-1 text-xs text-muted-foreground">{c.note}</p>
                            {c.evidence && c.evidence !== '—' && <blockquote className="mt-1 border-r-2 border-primary/40 pr-2 text-xs italic">«{c.evidence}»</blockquote>}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
          {data && !data.scores.length && <p className="py-6 text-center text-sm text-muted-foreground">مفيش تقييمات لسه.</p>}
        </CardContent>
      </Card>

      {canEditWeights && weights && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">أوزان المعايير</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <p className="text-xs text-muted-foreground">الدرجة الكلية = مجموع مرجّح من 100. متساوية افتراضيًا، والنتيجة (اشترى/ما اشتراش) بوزن ربع عشان المودريتور ما يتحاسبش على عميل مش مؤهل. بتتطبق على التقييمات الجديدة بس.</p>
            <div className="grid gap-3 md:grid-cols-3">
              {([...SCORE_CRITERIA, 'outcome'] as const).map((k) => (
                <label key={k} className="flex items-center justify-between gap-2 text-sm">
                  <span>{k === 'outcome' ? 'النتيجة (اشترى)' : CRITERION_LABELS_AR[k]}</span>
                  <Input type="number" step="0.25" min={0} max={10} className="w-24" value={weights[k]} onChange={(e) => setWeights({ ...weights, [k]: Number(e.target.value) })} />
                </label>
              ))}
            </div>
            <Button size="sm" onClick={() => void saveWeights()} disabled={savingWeights}><Save className="ml-1 h-4 w-4" /> حفظ</Button>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
