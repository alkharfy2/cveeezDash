'use client';

import Link from 'next/link';
import React, { useCallback, useEffect, useState } from 'react';
import { PageHeader, Section, StatusBadge } from '@/components/ds';
import { useUser } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CardContent } from '@/components/ui/card';
import { GraduationCap, Plus, Copy, Loader2, ShieldAlert, KeyRound, Database, Play, Gavel, UserCheck, Eye, RotateCcw } from 'lucide-react';

const MANAGER_ROLES = ['admin', 'moderator_manager', 'team_leader'];

interface Candidate {
  id: string; name: string; username: string; status: string;
  currentStage: number; createdByName?: string; retakeAllowed: boolean;
  results?: { stage: number; score: number; passed: boolean }[];
  examOutcome?: string; promotedUserUid?: string;
}
interface Created { name: string; username: string; password: string; inviteUrl: string; }
interface ReviewItem {
  id: string; userId: string; name: string; reason: string; aiVerdict: string;
  aiOutcomeDetail?: { mean: number; margin: number; closeRate: number; hardFailConvos: number; n: number } | null;
  resolved: boolean; humanVerdict?: string | null; reviewedByName?: string | null;
}

const STATUS_AR: Record<string, string> = {
  invited: 'مدعو', in_progress: 'قيد التنفيذ', passed: 'ناجح', failed: 'راسب', locked: 'مقفول',
};
const REC: Record<string, { t: string; c: string }> = {
  pass: { t: 'نجاح', c: 'bg-success/10 text-success' },
  fail: { t: 'رسوب', c: 'bg-danger/10 text-danger' },
  borderline: { t: 'حدّي', c: 'bg-warning/10 text-warning' },
};
const REASON_AR: Record<string, string> = {
  borderline: 'حدّي — محتاج قرارك', ai_pass: 'ترشيح نجاح', ai_fail: 'ترشيح رسوب',
  grader_error: '⚠️ عطل في المُقيِّم — راجع يدويًا',
};
interface ExamConversation {
  label: string; verdict: string; weightedScore: number; hardFailCount: number;
  reachedClose: boolean; graderError: boolean;
  correction: { idealModel: string; whatWasWrong: string; quotedTraineeLine: string };
}

export default function AcademyManagerPage() {
  const { user } = useUser();
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<Created | null>(null);
  const [error, setError] = useState('');
  const [personaCount, setPersonaCount] = useState<number | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [extractMsg, setExtractMsg] = useState('');
  const [reviews, setReviews] = useState<ReviewItem[]>([]);
  const [resolvingId, setResolvingId] = useState('');
  const [activateFor, setActivateFor] = useState<Candidate | null>(null);
  const [actEmail, setActEmail] = useState('');
  const [actPhone, setActPhone] = useState('');
  const [actPassword, setActPassword] = useState('');
  const [activating, setActivating] = useState(false);
  const [actMsg, setActMsg] = useState('');
  const [actCreated, setActCreated] = useState<{ email: string } | null>(null);
  const [openDetail, setOpenDetail] = useState('');
  const [detail, setDetail] = useState<{ conversations: ExamConversation[] } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [retakingId, setRetakingId] = useState('');

  const isManager = !!user?.role && MANAGER_ROLES.includes(user.role);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch('/api/academy/admin/candidates');
      if (res.ok) {
        const d = await res.json();
        setCandidates(d.candidates || []);
      }
    } catch {
      /* ignore */
    } finally {
      setLoading(false);
    }
  }, []);

  const loadReviews = useCallback(async () => {
    try {
      const res = await apiFetch('/api/academy/admin/review');
      if (res.ok) { const d = await res.json(); setReviews(d.items || []); }
    } catch { /* ignore */ }
  }, []);

  const resolveReview = async (reviewId: string, humanVerdict: 'pass' | 'fail') => {
    setResolvingId(reviewId);
    try {
      const res = await apiFetch('/api/academy/admin/review', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reviewId, humanVerdict }),
      });
      if (res.ok) { await loadReviews(); await load(); }
    } catch { /* ignore */ } finally { setResolvingId(''); }
  };

  const submitActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activateFor) return;
    setActivating(true); setActMsg(''); setActCreated(null);
    try {
      const res = await apiFetch('/api/academy/admin/activate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ candidateId: activateFor.id, email: actEmail.trim(), phoneNumber: actPhone.trim(), password: actPassword }),
      });
      const d = await res.json();
      if (res.ok) {
        setActCreated({ email: actEmail.trim() });
        setActEmail(''); setActPhone(''); setActPassword(''); setActivateFor(null);
        await load();
      } else {
        setActMsg(d.error || 'فشل التفعيل.');
      }
    } catch { setActMsg('تعذّر الاتصال.'); } finally { setActivating(false); }
  };

  const toggleDetail = async (userId: string) => {
    if (openDetail === userId) { setOpenDetail(''); setDetail(null); return; }
    setOpenDetail(userId); setDetail(null); setDetailLoading(true);
    try {
      const res = await apiFetch(`/api/academy/admin/exam-detail?userId=${encodeURIComponent(userId)}`);
      if (res.ok) setDetail(await res.json());
    } catch { /* ignore */ } finally { setDetailLoading(false); }
  };

  const doRetake = async (candidateId: string, toStage: number) => {
    setRetakingId(candidateId);
    try {
      const res = await apiFetch('/api/academy/admin/retake', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ candidateId, toStage }),
      });
      if (res.ok) await load();
    } catch { /* ignore */ } finally { setRetakingId(''); }
  };

  useEffect(() => {
    if (isManager) { load(); loadReviews(); }
    else setLoading(false);
  }, [isManager, load, loadReviews]);

  useEffect(() => {
    if (!isManager) return;
    apiFetch('/api/academy/admin/extract-personas')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d) setPersonaCount(d.count); })
      .catch(() => {});
  }, [isManager]);

  const extract = async () => {
    setExtracting(true);
    setExtractMsg('');
    try {
      const res = await apiFetch('/api/academy/admin/extract-personas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ limit: 60 }),
      });
      if (res.ok) {
        const d = await res.json();
        setExtractMsg(`تم: ${d.created} شخصية · اتفحص ${d.scanned} محادثة مدفوعة · اتخطّى ${d.skipped}.`);
        const cnt = await apiFetch('/api/academy/admin/extract-personas').then((r) => r.json()).catch(() => null);
        if (cnt) setPersonaCount(cnt.count);
      } else {
        setExtractMsg('فشل الاستخراج.');
      }
    } catch {
      setExtractMsg('تعذّر الاتصال (ممكن يكون خد وقت أطول من اللازم — قلّل الحد).');
    } finally {
      setExtracting(false);
    }
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setCreating(true);
    setError('');
    setCreated(null);
    try {
      const res = await apiFetch('/api/academy/admin/candidates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim() }),
      });
      if (res.ok) {
        setCreated(await res.json());
        setName('');
        load();
      } else {
        setError('فشل إنشاء المرشّح.');
      }
    } catch {
      setError('تعذّر الاتصال.');
    } finally {
      setCreating(false);
    }
  };

  const copy = (t: string) => navigator.clipboard?.writeText(t).catch(() => {});

  if (!isManager) {
    return (
      <div className="max-w-md mx-auto mt-20 text-center text-text-muted">
        <ShieldAlert className="w-10 h-10 mx-auto mb-3 text-warning" />
        الصفحة دي للمدير فقط.
      </div>
    );
  }

  return (
    <div className="w-full min-w-0 p-4 sm:p-6 space-y-6 text-text">
      <PageHeader title={<span className="flex items-center gap-2"><GraduationCap className="w-6 h-6 text-primary" />أكاديمية المودريتور</span>} description={<>توليد حسابات المرشّحين ومتابعة نتايجهم.</>} actions={<Link href="/dashboard/academy/courses" className="inline-flex min-h-[36px] items-center rounded-lg border border-border bg-surface px-3 text-sm text-primary">إدارة الكورسات ونتائج الموظفات</Link>} />

      {/* Create */}
      <Section className="rounded-2xl p-5 shadow-sm" title={<span className="flex flex-wrap items-center gap-2">
            <Plus className="w-4 h-4" /> مرشّح جديد
          </span>}>
        <CardContent>
          <form onSubmit={create} className="flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-center">
            <Input
              placeholder="اسم المرشّح"
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={creating}
              className="flex-1"
            />
            <Button type="submit" disabled={creating || !name.trim()} className="bg-primary hover:bg-primary/90 text-primary-foreground min-h-[36px]">
              {creating ? <Loader2 className="w-4 h-4 animate-spin" /> : 'إنشاء'}
            </Button>
          </form>
          {error && <p className="text-sm text-danger mt-2">{error}</p>}

          {created && (
            <div className="mt-4 rounded-lg border border-success/30 bg-success/10 p-4 text-sm space-y-2">
              <p className="flex items-center gap-2 font-semibold text-success">
                <KeyRound className="w-4 h-4" /> اتعمل حساب «{created.name}» — انسخ البيانات دي دلوقتي (الباسورد بيظهر مرة واحدة):
              </p>
              <CredRow label="اسم المستخدم" value={created.username} onCopy={copy} />
              <CredRow label="كلمة المرور" value={created.password} onCopy={copy} />
              <CredRow label="لينك الدخول" value={created.inviteUrl} onCopy={copy} />
            </div>
          )}
        </CardContent> </Section>

      {/* Personas (P2) */}
      <Section className="rounded-2xl p-5 shadow-sm" title={<span className="flex flex-wrap items-center gap-2">
            <Database className="w-4 h-4" /> شخصيات المحاكاة (من المحادثات المدفوعة)
            {personaCount != null && (
              <span className="text-xs text-text-muted font-normal">— {personaCount} شخصية</span>
            )}
          </span>}>
        <CardContent>
          <p className="text-sm text-text-muted mb-3">
            بنبني شخصيات المحاكاة من محادثات «تمت البيع» فقط (مُنقّاة من البيانات الحساسة قبل ما توصل للـAI).
          </p>
          <Button onClick={extract} disabled={extracting} variant="outline" className="min-h-[36px]">
            {extracting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <>
                <Play className="w-4 h-4 ml-1" /> استخرج / حدّث الشخصيات
              </>
            )}
          </Button>
          {extractMsg && <p className="text-sm text-success mt-2">{extractMsg}</p>}
        </CardContent> </Section>

      {/* Stage-3 review queue — manager is the final authority */}
      {reviews.filter((r) => !r.resolved).length > 0 && (
        <Section className="rounded-2xl p-5 shadow-sm" title={<span className="flex flex-wrap items-center gap-2">
              <Gavel className="w-4 h-4" /> اعتماد المرحلة 3 ({reviews.filter((r) => !r.resolved).length})
            </span>}>
          <CardContent className="space-y-2">
            <p className="text-sm text-text-muted">الـAI بيرشّح — القرار النهائي (نجاح/رسوب) قرارك إنت.</p>
            {reviews.filter((r) => !r.resolved).map((r) => (
              <div key={r.id} className="rounded-lg border border-border p-3 text-sm">
                <div className="flex flex-wrap items-center gap-2 justify-between">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-medium">{r.name}</span>
                    <StatusBadge variant={r.aiVerdict === 'pass' ? 'success' : r.aiVerdict === 'fail' ? 'danger' : 'warning'} label={<>توصية: {REC[r.aiVerdict]?.t || r.aiVerdict}</>} />
                    <span className={`text-xs ${r.reason === 'grader_error' ? 'text-warning' : 'text-text-muted'}`}>{REASON_AR[r.reason] || r.reason}</span>
                    {r.aiOutcomeDetail && (
                      <span className="text-xs text-text-muted basis-full">متوسط {r.aiOutcomeDetail.mean} · إغلاق {Math.round(r.aiOutcomeDetail.closeRate * 100)}% · {r.aiOutcomeDetail.n} محادثة</span>
                    )}
                  </div>
                  <div className="flex gap-2">
                    <Button size="sm" variant="ghost" className="h-8 text-xs min-h-[36px]" onClick={() => toggleDetail(r.userId)}>
                      <Eye className="w-3.5 h-3.5 ml-1" /> {openDetail === r.userId ? 'إخفاء' : 'التفاصيل'}
                    </Button>
                    <Button size="sm" className="bg-primary hover:bg-primary/90 text-primary-foreground h-8 text-xs min-h-[36px]" disabled={resolvingId === r.id} onClick={() => resolveReview(r.id, 'pass')}>
                      {resolvingId === r.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'اعتماد نجاح'}
                    </Button>
                    <Button size="sm" variant="outline" className="h-8 text-xs text-danger min-h-[36px]" disabled={resolvingId === r.id} onClick={() => resolveReview(r.id, 'fail')}>
                      رسوب
                    </Button>
                  </div>
                </div>
                {openDetail === r.userId && (
                  <div className="mt-3 border-t border-border pt-3">
                    {detailLoading ? (
                      <div className="text-text-muted text-xs flex items-center gap-1"><Loader2 className="w-3.5 h-3.5 animate-spin" /> جارٍ تحميل الامتحان…</div>
                    ) : detail && detail.conversations.length ? (
                      <div className="space-y-1.5">
                        {detail.conversations.map((cv, i) => (
                          <div key={i} className="text-xs rounded-lg border border-border bg-surface p-3">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium">محادثة {i + 1}</span>
                              <span className={cv.weightedScore >= 75 ? 'text-success' : cv.weightedScore >= 50 ? 'text-warning' : 'text-danger'}>{cv.weightedScore}%</span>
                              {cv.hardFailCount > 0 && <span className="text-danger">✗ خطأ جسيم</span>}
                              {cv.graderError && <span className="text-warning">⚠️ عطل تقييم</span>}
                              <span className="text-text-muted">{cv.reachedClose ? 'وصل إغلاق' : 'مقفلش'}</span>
                            </div>
                            {cv.correction?.whatWasWrong && <p className="text-text-muted mt-0.5">{cv.correction.whatWasWrong}</p>}
                            {cv.correction?.quotedTraineeLine && <p className="text-text-muted mt-0.5">من كلامه: «{cv.correction.quotedTraineeLine}»</p>}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-text-muted text-xs">مفيش تفاصيل امتحان.</p>
                    )}
                  </div>
                )}
              </div>
            ))}
          </CardContent> </Section>
      )}

      {/* D8 activation form */}
      {activateFor && (
        <Section className="rounded-2xl p-5 shadow-sm" title={<span className="flex flex-wrap items-center gap-2">
              <UserCheck className="w-4 h-4" /> تفعيل حساب داشبورد لـ«{activateFor.name}»
            </span>}>
          <CardContent>
            <form onSubmit={submitActivate} className="space-y-2 max-w-md">
              <Input placeholder="البريد الإلكتروني" type="email" value={actEmail} onChange={(e) => setActEmail(e.target.value)} required />
              <Input placeholder="رقم الموبايل (01xxxxxxxxx)" value={actPhone} onChange={(e) => setActPhone(e.target.value)} />
              <Input placeholder="كلمة مرور مبدئية (6 أحرف على الأقل)" value={actPassword} onChange={(e) => setActPassword(e.target.value)} required />
              <div className="flex gap-2">
                <Button type="submit" disabled={activating} className="bg-primary hover:bg-primary/90 text-primary-foreground min-h-[36px]">
                  {activating ? <Loader2 className="w-4 h-4 animate-spin" /> : 'إنشاء الحساب وتفعيله'}
                </Button>
                <Button type="button" variant="outline" onClick={() => { setActivateFor(null); setActMsg(''); }} className="min-h-[36px]">إلغاء</Button>
              </div>
              {actMsg && <p className="text-sm text-danger">{actMsg}</p>}
              <p className="text-xs text-text-muted">هيتعمل حساب مودريتور حقيقي (دور moderator، مُفعّل) بالبيانات دي. الاسم متعبّى من الأكاديمية.</p>
            </form>
          </CardContent> </Section>
      )}
      {actCreated && (
        <div className="rounded-lg border border-success/30 bg-success/10 p-3 text-sm text-success">
          ✅ اتفعّل الحساب «{actCreated.email}» — المودريتور يقدر يسجّل دخول الداشبورد بالبريد + الباسورد اللي كتبته.
        </div>
      )}

      {/* List */}
      <Section className="rounded-2xl p-5 shadow-sm" title={<span className="flex flex-wrap items-center gap-2">المرشّحون ({candidates.length})</span>}>
        <CardContent>
          {loading ? (
            <div className="flex items-center gap-2 text-text-muted py-6 justify-center">
              <Loader2 className="w-5 h-5 animate-spin" /> جارٍ التحميل…
            </div>
          ) : candidates.length === 0 ? (
            <p className="text-text-muted text-sm py-6 text-center">لسه مفيش مرشّحين.</p>
          ) : (
            <div className="max-h-[70vh] overflow-x-auto rounded-2xl border border-border bg-surface shadow-sm">
              <table className="w-full text-sm">
                <thead className="sticky top-0 z-10 bg-muted/40 text-text-muted sr-only sm:not-sr-only sm:table-header-group">
                  <tr className="text-right text-text-muted border-b border-border transition-colors hover:bg-muted/20">
                    <th className="px-4 py-3 text-start text-xs font-bold text-text-muted">الاسم</th>
                    <th className="px-4 py-3 text-start text-xs font-bold text-text-muted">اسم المستخدم</th>
                    <th className="px-4 py-3 text-start text-xs font-bold text-text-muted">المرحلة</th>
                    <th className="px-4 py-3 text-start text-xs font-bold text-text-muted">الحالة</th>
                    <th className="px-4 py-3 text-start text-xs font-bold text-text-muted">النتيجة</th>
                    <th className="px-4 py-3 text-start text-xs font-bold text-text-muted">أنشأه</th>
                    <th className="px-4 py-3 text-start text-xs font-bold text-text-muted">التفعيل</th>
                  </tr>
                </thead>
                <tbody className="block space-y-3 p-3 sm:table-row-group sm:space-y-0 sm:p-0">
                  {candidates.map((c) => (
                    <tr key={c.id} className="transition-colors hover:bg-muted/20 grid grid-cols-2 gap-2 rounded-xl border border-border bg-surface p-3 shadow-sm sm:table-row sm:rounded-none sm:border-t sm:p-0 sm:shadow-none">
                      <td className="border-border block min-w-0 border-0 p-0 text-start sm:table-cell sm:px-4 sm:py-3"><span className="mb-1 block text-xs font-bold text-text-muted sm:hidden">الاسم</span>{c.name}</td>
                      <td className="font-mono text-xs border-border block min-w-0 border-0 p-0 text-start sm:table-cell sm:px-4 sm:py-3"><span className="mb-1 block text-xs font-bold text-text-muted sm:hidden">اسم المستخدم</span>{c.username}</td>
                      <td className="border-border block min-w-0 border-0 p-0 text-start sm:table-cell sm:px-4 sm:py-3"><span className="mb-1 block text-xs font-bold text-text-muted sm:hidden">المرحلة</span>{c.currentStage}</td>
                      <td className="border-border block min-w-0 border-0 p-0 text-start sm:table-cell sm:px-4 sm:py-3"><span className="mb-1 block text-xs font-bold text-text-muted sm:hidden">الحالة</span>{STATUS_AR[c.status] || c.status}</td>
                      <td className="border-border block min-w-0 border-0 p-0 text-start sm:table-cell sm:px-4 sm:py-3"><span className="mb-1 block text-xs font-bold text-text-muted sm:hidden">النتيجة</span>
                        {c.results && c.results.length ? (
                          <span className="flex flex-wrap gap-1.5">
                            {c.results.map((r) => (
                              <span
                                key={r.stage}
                                className={`text-xs px-1.5 py-0.5 rounded ${
                                  r.passed
                                    ? 'bg-success/10 text-success'
                                    : 'bg-danger/10 text-danger'
                                }`}
                              >
                                م{r.stage}: {Math.round(r.score * 100)}% {r.passed ? '✓' : '✗'}
                              </span>
                            ))}
                          </span>
                        ) : (
                          <span className="text-text-muted">—</span>
                        )}
                      </td>
                      <td className="text-text-muted border-border block min-w-0 border-0 p-0 text-start sm:table-cell sm:px-4 sm:py-3"><span className="mb-1 block text-xs font-bold text-text-muted sm:hidden">أنشأه</span>{c.createdByName || '—'}</td>
                      <td className="border-border block min-w-0 border-0 p-0 text-start sm:table-cell sm:px-4 sm:py-3"><span className="mb-1 block text-xs font-bold text-text-muted sm:hidden">التفعيل</span>
                        {c.promotedUserUid ? (
                          <span className="text-xs px-1.5 py-0.5 rounded bg-success/10 text-success">مُفعّل ✓</span>
                        ) : c.status === 'passed' ? (
                          <Button size="sm" className="bg-primary hover:bg-primary/90 text-primary-foreground h-7 text-xs min-h-[36px]" onClick={() => { setActivateFor(c); setActCreated(null); setActMsg(''); }}>
                            فعّل الحساب
                          </Button>
                        ) : c.status === 'failed' ? (
                          <Button size="sm" variant="outline" className="h-7 text-xs min-h-[36px]" disabled={retakingId === c.id} onClick={() => doRetake(c.id, 3)} title="إعادة الامتحان (المرحلة 3)">
                            {retakingId === c.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <><RotateCcw className="w-3.5 h-3.5 ml-1" /> إعادة محاولة</>}
                          </Button>
                        ) : c.examOutcome ? (
                          <span className="text-xs text-text-muted">توصية م3: {REC[c.examOutcome]?.t || c.examOutcome}</span>
                        ) : (
                          <span className="text-text-muted">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent> </Section>
    </div>
  );
}

function CredRow({ label, value, onCopy }: { label: string; value: string; onCopy: (t: string) => void }) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-text-muted w-24 shrink-0">{label}:</span>
      <code className="flex-1 min-w-0 overflow-x-auto bg-muted rounded px-2 py-1 text-xs font-mono select-all text-text">{value}</code>
      <button type="button" onClick={() => onCopy(value)} className="text-text-muted hover:text-success min-h-[36px]" title="نسخ">
        <Copy className="w-4 h-4" />
      </button>
    </div>
  );
}
