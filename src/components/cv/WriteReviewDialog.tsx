'use client';

/**
 * «اكتب السيرة» — review what the AI wrote before any of it becomes the client's CV.
 *
 * Same contract as the harvest dialog, for a stronger reason: harvest COPIES
 * things the client said, this one WRITES sentences nobody said. Every bullet is
 * a claim that will be read by an employer, so every bullet is a checkbox.
 *
 * Anything the fabrication checker could not trace back to the source arrives
 * FLAGGED and PRE-UNCHECKED — the burden of proof is on the machine, not on the
 * moderator noticing.
 */

import { useCallback, useMemo, useState } from 'react';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/hooks/use-toast';
import { apiFetch } from '@/lib/api-client';
import {
  AlertTriangle, Check, Copy, Loader2, MessageCircleQuestion, PenLine, ShieldCheck, Sparkles,
} from 'lucide-react';

interface Bi { en: string; ar: string }
interface Violation { kind: string; path: string; token: string; message: string }

interface WriteResponse {
  written: {
    summary: Bi;
    roles: Array<{ id: string; jobTitle: Bi; company: Bi; bullets: Bi[] }>;
    skills: Array<{ en: string; ar: string; reason: string }>;
    needsInput: Array<{ field: string; question: string }>;
  };
  structured: {
    roles: Array<{ id: string; startDate: string | null; endDate: string | null }>;
    skills: string[];
    education: Array<{ degree?: string | null; institution?: string | null; endDate?: string | null }>;
    languages?: Array<{ name: string; proficiency?: string | null }>;
    confidence: number;
  };
  violations: Violation[];
  flaggedPaths: string[];
  stats: { messagesRead: number; rawChars: number; roleCount: number };
}

interface Props {
  taskId: string;
  language: 'en' | 'ar';
  /** Called after a successful apply so the page can reload the document. */
  onApplied?: (docId: string) => void;
}

export function WriteReviewDialog({ taskId, language, onApplied }: Props) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [data, setData] = useState<WriteResponse | null>(null);
  const [excludedRoles, setExcludedRoles] = useState<Set<string>>(new Set());
  const [excludedBullets, setExcludedBullets] = useState<Set<string>>(new Set());

  const run = useCallback(async () => {
    setLoading(true);
    setData(null);
    try {
      const res = await apiFetch('/api/cv/write', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId, language }),
      });
      if (!res.ok) {
        const raw = await res.text().catch(() => '');
        let msg = '';
        try { msg = JSON.parse(raw).error || ''; } catch { /* html error page */ }
        throw new Error(msg || `فشلت الكتابة (${res.status})`);
      }
      const json: WriteResponse = await res.json();
      setData(json);
      // Pre-uncheck every bullet the verifier could not trace. The moderator
      // opts IN to an unproven claim; they never have to spot it.
      setExcludedBullets(new Set(json.flaggedPaths.filter((p) => p.includes('.bullets['))));
      setExcludedRoles(new Set());
    } catch (e) {
      toast({ variant: 'destructive', title: 'فشلت الكتابة', description: e instanceof Error ? e.message : String(e) });
      setOpen(false);
    } finally {
      setLoading(false);
    }
  }, [taskId, language, toast]);

  const openAndRun = useCallback(() => { setOpen(true); void run(); }, [run]);

  const stats = useMemo(() => {
    if (!data) return { roles: 0, bullets: 0 };
    let bullets = 0;
    data.written.roles.forEach((r, i) => {
      if (excludedRoles.has(r.id)) return;
      r.bullets.forEach((_, j) => { if (!excludedBullets.has(`roles[${i}].bullets[${j}]`)) bullets++; });
    });
    return { roles: data.written.roles.length - excludedRoles.size, bullets };
  }, [data, excludedRoles, excludedBullets]);

  const apply = useCallback(async () => {
    if (!data) return;
    setSaving(true);
    try {
      const res = await apiFetch('/api/cv/write/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          taskId,
          language,
          written: data.written,
          structured: data.structured,
          excludeRoleIds: [...excludedRoles],
          excludeBulletPaths: [...excludedBullets],
        }),
      });
      if (!res.ok) {
        const raw = await res.text().catch(() => '');
        let msg = '';
        try { msg = JSON.parse(raw).error || ''; } catch { /* ignore */ }
        throw new Error(msg || `فشل الحفظ (${res.status})`);
      }
      const json = await res.json();
      toast({ title: 'اتكتبت', description: `${json.rolesWritten} وظيفة و${json.skillsWritten} مهارة` });
      onApplied?.(json.docId);
      setOpen(false);
    } catch (e) {
      toast({ variant: 'destructive', title: 'فشل الحفظ', description: e instanceof Error ? e.message : String(e) });
    } finally {
      setSaving(false);
    }
  }, [data, taskId, language, excludedRoles, excludedBullets, toast, onApplied]);

  const copyQuestions = useCallback(() => {
    if (!data?.written.needsInput.length) return;
    const text = data.written.needsInput.map((q, i) => `${i + 1}. ${q.question}`).join('\n');
    void navigator.clipboard.writeText(text);
    toast({ title: 'اتنسخت', description: 'الأسئلة جاهزة تبعتها للعميل' });
  }, [data, toast]);

  return (
    <>
      <Button onClick={openAndRun} variant="outline" className="gap-2">
        <PenLine className="h-4 w-4" />
        اكتب السيرة بالذكاء
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-4xl" dir="rtl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Sparkles className="h-5 w-5" />
              مراجعة اللي الذكاء كتبه
            </DialogTitle>
            <DialogDescription>
              كل نقطة دي جملة هيقراها صاحب العمل. شيل أي حاجة مش مظبوطة — مش هيتحفظ
              حاجة غير لما تدوس اعتمد.
            </DialogDescription>
          </DialogHeader>

          {loading && (
            <div className="flex flex-col items-center gap-3 py-16">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
              <p className="text-sm text-muted-foreground">
                بنقرا المحادثة، نهيكل الخبرات، وبعدين نكتب… ممكن ياخد دقيقة
              </p>
            </div>
          )}

          {data && !loading && (
            <div className="max-h-[60vh] space-y-4 overflow-y-auto pl-1">
              {/* Verifier verdict — the first thing the moderator should see. */}
              <div
                className={`flex items-start gap-2 rounded-lg border p-3 text-xs ${
                  data.violations.length === 0
                    ? 'border-emerald-300/60 bg-emerald-50 text-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200'
                    : 'border-amber-300/60 bg-amber-50 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200'
                }`}
              >
                {data.violations.length === 0
                  ? <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
                  : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />}
                <div className="space-y-1">
                  {data.violations.length === 0 ? (
                    <span>كل رقم وكل جهة عمل في النص ده اتأكدنا إنهم موجودين في كلام العميل.</span>
                  ) : (
                    <>
                      <span className="font-medium">
                        {data.violations.length} حاجة مقدرناش نتأكد منها — اتشالت من التحديد
                      </span>
                      {data.violations.slice(0, 6).map((v, i) => (
                        <div key={i} className="opacity-90">• {v.message}</div>
                      ))}
                    </>
                  )}
                </div>
              </div>

              {/* Summary */}
              <section className="rounded-lg border p-3">
                <h3 className="mb-2 text-sm font-semibold">الملخص المهني</h3>
                <p className="text-sm" dir="ltr">{data.written.summary.en}</p>
                <p className="mt-1 text-sm text-muted-foreground">{data.written.summary.ar}</p>
              </section>

              {/* Roles */}
              {data.written.roles.map((r, i) => {
                const src = data.structured.roles.find((x) => x.id === r.id);
                const roleOff = excludedRoles.has(r.id);
                return (
                  <section key={r.id} className={`rounded-lg border p-3 ${roleOff ? 'opacity-40' : ''}`}>
                    <label className="mb-2 flex items-center gap-2">
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-primary"
                        checked={!roleOff}
                        onChange={(e) => setExcludedRoles((prev) => {
                          const n = new Set(prev);
                          if (e.target.checked) n.delete(r.id); else n.add(r.id);
                          return n;
                        })}
                      />
                      <span className="text-sm font-semibold" dir="ltr">{r.jobTitle.en || r.jobTitle.ar}</span>
                      <span className="text-xs text-muted-foreground">
                        {r.company.en || r.company.ar || '— بدون جهة عمل'}
                        {src ? ` · ${src.startDate ?? '?'} → ${src.endDate ?? '?'}` : ''}
                      </span>
                    </label>

                    <div className="space-y-2 pr-6">
                      {r.bullets.map((b, j) => {
                        const path = `roles[${i}].bullets[${j}]`;
                        const off = excludedBullets.has(path);
                        const flagged = data.flaggedPaths.some((p) => p.startsWith(path));
                        return (
                          <label key={j} className={`flex items-start gap-2 ${off ? 'opacity-40' : ''}`}>
                            <input
                              type="checkbox"
                              className="mt-1 h-3.5 w-3.5 shrink-0 accent-primary"
                              checked={!off}
                              disabled={roleOff}
                              onChange={(e) => setExcludedBullets((prev) => {
                                const n = new Set(prev);
                                if (e.target.checked) n.delete(path); else n.add(path);
                                return n;
                              })}
                            />
                            <span className="min-w-0 text-xs">
                              <span className="block" dir="ltr">{b.en}</span>
                              <span className="block text-muted-foreground">{b.ar}</span>
                              {flagged && (
                                <Badge variant="outline" className="mt-1 border-amber-400/60 text-amber-700 dark:text-amber-300">
                                  مش متأكدين منها
                                </Badge>
                              )}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </section>
                );
              })}

              {/* Skills */}
              <section className="rounded-lg border p-3">
                <h3 className="mb-2 text-sm font-semibold">
                  المهارات ({data.structured.skills.length + data.written.skills.length})
                </h3>
                <div className="flex flex-wrap gap-1.5">
                  {data.structured.skills.map((s) => (
                    <Badge key={s} variant="secondary" dir="auto">{s}</Badge>
                  ))}
                  {data.written.skills.map((s) => (
                    <Badge key={s.en} title={s.reason} className="bg-teal-100 text-teal-800 dark:bg-teal-900/40 dark:text-teal-300" dir="auto">
                      {s.en} <span className="opacity-60">+</span>
                    </Badge>
                  ))}
                </div>
              </section>

              {/* Questions for the client */}
              {data.written.needsInput.length > 0 && (
                <section className="rounded-lg border border-sky-300/60 bg-sky-50 p-3 dark:bg-sky-950/30">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <h3 className="flex items-center gap-2 text-sm font-semibold text-sky-900 dark:text-sky-200">
                      <MessageCircleQuestion className="h-4 w-4" />
                      اسأل العميل ده عشان السيرة تبقى أقوى
                    </h3>
                    <Button size="sm" variant="ghost" onClick={copyQuestions} className="gap-1 text-xs">
                      <Copy className="h-3 w-3" /> انسخ الكل
                    </Button>
                  </div>
                  <ol className="list-decimal space-y-1 pr-4 text-xs text-sky-900 dark:text-sky-200">
                    {data.written.needsInput.map((q, i) => <li key={i}>{q.question}</li>)}
                  </ol>
                </section>
              )}
            </div>
          )}

          <DialogFooter className="gap-2 sm:justify-between">
            <span className="text-xs text-muted-foreground">
              {data ? `${stats.roles} وظيفة · ${stats.bullets} نقطة هتتحفظ` : ''}
            </span>
            <div className="flex gap-2">
              <Button variant="ghost" onClick={() => setOpen(false)} disabled={saving}>إلغاء</Button>
              <Button onClick={apply} disabled={saving || loading || !data || stats.roles === 0} className="gap-2">
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                اعتمد واكتب في السيرة
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
