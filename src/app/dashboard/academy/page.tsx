'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useUser } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { GraduationCap, Plus, Copy, Loader2, ShieldAlert, KeyRound, Database, Play } from 'lucide-react';

const MANAGER_ROLES = ['admin', 'moderator_manager', 'team_leader'];

interface Candidate {
  id: string; name: string; username: string; status: string;
  currentStage: number; createdByName?: string; retakeAllowed: boolean;
  results?: { stage: number; score: number; passed: boolean }[];
}
interface Created { name: string; username: string; password: string; inviteUrl: string; }

const STATUS_AR: Record<string, string> = {
  invited: 'مدعو', in_progress: 'قيد التنفيذ', passed: 'ناجح', failed: 'راسب', locked: 'مقفول',
};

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

  useEffect(() => {
    if (isManager) load();
    else setLoading(false);
  }, [isManager, load]);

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
      <div className="max-w-md mx-auto mt-20 text-center text-slate-500">
        <ShieldAlert className="w-10 h-10 mx-auto mb-3 text-amber-500" />
        الصفحة دي للمدير فقط.
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto p-4 space-y-6">
      <div className="flex items-center gap-3">
        <div className="p-2.5 bg-emerald-500/10 rounded-xl">
          <GraduationCap className="w-6 h-6 text-emerald-600 dark:text-emerald-400" />
        </div>
        <div>
          <h1 className="text-xl font-bold">أكاديمية المودريتور</h1>
          <p className="text-sm text-slate-500">توليد حسابات المرشّحين ومتابعة نتايجهم.</p>
        </div>
      </div>

      {/* Create */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Plus className="w-4 h-4" /> مرشّح جديد
          </CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={create} className="flex flex-col sm:flex-row gap-2">
            <Input
              placeholder="اسم المرشّح"
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={creating}
              className="flex-1"
            />
            <Button type="submit" disabled={creating || !name.trim()} className="bg-emerald-600 hover:bg-emerald-700 text-white">
              {creating ? <Loader2 className="w-4 h-4 animate-spin" /> : 'إنشاء'}
            </Button>
          </form>
          {error && <p className="text-sm text-red-600 mt-2">{error}</p>}

          {created && (
            <div className="mt-4 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/60 dark:bg-emerald-950/20 p-4 text-sm space-y-2">
              <p className="flex items-center gap-2 font-semibold text-emerald-800 dark:text-emerald-300">
                <KeyRound className="w-4 h-4" /> اتعمل حساب «{created.name}» — انسخ البيانات دي دلوقتي (الباسورد بيظهر مرة واحدة):
              </p>
              <CredRow label="اسم المستخدم" value={created.username} onCopy={copy} />
              <CredRow label="كلمة المرور" value={created.password} onCopy={copy} />
              <CredRow label="لينك الدخول" value={created.inviteUrl} onCopy={copy} />
            </div>
          )}
        </CardContent>
      </Card>

      {/* Personas (P2) */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Database className="w-4 h-4" /> شخصيات المحاكاة (من المحادثات المدفوعة)
            {personaCount != null && (
              <span className="text-xs text-slate-400 font-normal">— {personaCount} شخصية</span>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-slate-500 mb-3">
            بنبني شخصيات المحاكاة من محادثات «تمت البيع» فقط (مُنقّاة من البيانات الحساسة قبل ما توصل للـAI).
          </p>
          <Button onClick={extract} disabled={extracting} variant="outline">
            {extracting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <>
                <Play className="w-4 h-4 ml-1" /> استخرج / حدّث الشخصيات
              </>
            )}
          </Button>
          {extractMsg && <p className="text-sm text-emerald-600 dark:text-emerald-400 mt-2">{extractMsg}</p>}
        </CardContent>
      </Card>

      {/* List */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">المرشّحون ({candidates.length})</CardTitle>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center gap-2 text-slate-500 py-6 justify-center">
              <Loader2 className="w-5 h-5 animate-spin" /> جارٍ التحميل…
            </div>
          ) : candidates.length === 0 ? (
            <p className="text-slate-500 text-sm py-6 text-center">لسه مفيش مرشّحين.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-right text-slate-500 border-b border-slate-100 dark:border-slate-800">
                    <th className="py-2 font-medium">الاسم</th>
                    <th className="py-2 font-medium">اسم المستخدم</th>
                    <th className="py-2 font-medium">المرحلة</th>
                    <th className="py-2 font-medium">الحالة</th>
                    <th className="py-2 font-medium">النتيجة</th>
                    <th className="py-2 font-medium">أنشأه</th>
                  </tr>
                </thead>
                <tbody>
                  {candidates.map((c) => (
                    <tr key={c.id} className="border-b border-slate-50 dark:border-slate-800/50">
                      <td className="py-2.5">{c.name}</td>
                      <td className="py-2.5 font-mono text-xs">{c.username}</td>
                      <td className="py-2.5">{c.currentStage}</td>
                      <td className="py-2.5">{STATUS_AR[c.status] || c.status}</td>
                      <td className="py-2.5">
                        {c.results && c.results.length ? (
                          <span className="flex flex-wrap gap-1.5">
                            {c.results.map((r) => (
                              <span
                                key={r.stage}
                                className={`text-xs px-1.5 py-0.5 rounded ${
                                  r.passed
                                    ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400'
                                    : 'bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-400'
                                }`}
                              >
                                م{r.stage}: {Math.round(r.score * 100)}% {r.passed ? '✓' : '✗'}
                              </span>
                            ))}
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-2.5 text-slate-500">{c.createdByName || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function CredRow({ label, value, onCopy }: { label: string; value: string; onCopy: (t: string) => void }) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-slate-500 w-24 shrink-0">{label}:</span>
      <code className="flex-1 truncate bg-white/70 dark:bg-black/20 rounded px-2 py-1 text-xs">{value}</code>
      <button type="button" onClick={() => onCopy(value)} className="text-slate-400 hover:text-emerald-600" title="نسخ">
        <Copy className="w-4 h-4" />
      </button>
    </div>
  );
}
