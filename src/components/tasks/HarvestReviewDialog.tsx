'use client';

/**
 * «اسحب البيانات» — review and approve what harvest found.
 *
 * The dialog is the point of the feature, not the API behind it. Extraction
 * that writes straight to the task would be faster and would be wrong: sources
 * disagree, models misread layouts, and a value that silently overwrites a
 * moderator's earlier correction is worse than no extraction at all.
 *
 * So every row shows WHERE its value came from, alternatives are one click
 * away, anything can be edited in place, and nothing is written until the
 * moderator presses save.
 */

import { useCallback, useMemo, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { apiFetch } from '@/lib/api-client';
/**
 * The SAME gate the server scores with, re-run in the browser.
 *
 * Imported rather than reimplemented: checkCompleteness is a pure function with
 * no server-only dependency (a type import plus the Arabic normaliser), and the
 * project forbids duplicating helpers that already live in src/lib. Running it
 * here is what makes the score track the moderator's ACTUAL picks instead of
 * freezing on the server's pre-selection — the difference between a number and
 * a live answer to "did I get everything?".
 */
import { checkCompleteness, type CvDataInput } from '@/lib/funnel/completeness';
import {
  AlertTriangle,
  Check,
  Download,
  FileText,
  Info,
  History,
  Loader2,
  MessageSquare,
  Sparkles,
  User,
} from 'lucide-react';

/**
 * IMPORTED, not redeclared.
 *
 * This file used to carry its own copy of this union. Adding a source on the
 * server therefore did not fail the build here — it produced
 * `SOURCE_META[source] === undefined`, and destructuring that threw inside the
 * render, so the whole task page fell to the error boundary with «حدث خطأ غير
 * متوقع» while the API happily returned 200.
 *
 * A duplicated type cannot protect anything. With the real union imported, the
 * next added source is a compile error in SOURCE_META, which is where it should
 * be caught.
 */
import type { HarvestSource } from '@/lib/cv-harvest/types';

interface FieldCandidate {
  value: string;
  source: HarvestSource;
  origin: string;
  confidence: number;
}

interface HarvestReport {
  candidates: Record<string, FieldCandidate[]>;
  suggested: Record<string, string>;
  notices: { level: 'info' | 'warn'; message: string }[];
  stats: { messagesRead: number; filesRead: number; filesSkipped: number; fromCache: boolean };
  completeness: { canGenerate: boolean; score: number; blocking: string[]; soft: string[] };
}

/**
 * IMPORTED, for the same reason HarvestSource is.
 *
 * These were local copies of the server's own lists, and a copy silently goes
 * stale: a field added to the harvest was collected, saved to the task, and
 * then simply never rendered here — no error, no gap, just a value the
 * moderator was never shown and could not approve. Importing them means the
 * dialog can only ever display exactly what the harvest can produce.
 */
import { FIELD_ORDER, FIELD_LABEL } from '@/lib/cv-harvest/types';

/**
 * Arabic label for a field key, falling back to the key itself.
 *
 * The imported map is keyed to the real field union, while several call sites
 * hold a plain `string` that came back over the wire. Showing the raw key for
 * something unlabelled is the honest failure: a moderator sees "clientFoo" and
 * asks, where `undefined` would render as an empty row they would never notice.
 */
const labelFor = (field: string): string =>
  (FIELD_LABEL as Record<string, string>)[field] || field;

/** Fields whose answers are paragraphs, not words. */
const LONG_FIELDS = new Set(['clientExperience', 'clientEducation', 'clientSkills', 'achievements']);

/**
 * Fields that are ALWAYS Latin/numeric and must not inherit the dialog's RTL.
 *
 * In an rtl container a phone number renders with its leading '+' pushed to the
 * wrong end and a URL's path reordered around its slashes — the value looks
 * subtly corrupted while being stored perfectly, which is worse than an obvious
 * break because a moderator will "fix" a value that was never wrong.
 */
const LTR_FIELDS = new Set(['clientPhone', 'clientEmail', 'clientLinkedIn']);

const SOURCE_META: Record<HarvestSource, { label: string; className: string; Icon: typeof User }> = {
  funnel: {
    label: 'إجابة العميل',
    className: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300',
    Icon: MessageSquare,
  },
  task: {
    label: 'المهمة',
    className: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300',
    Icon: User,
  },
  file: {
    label: 'ملف مرفوع',
    className: 'bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-300',
    Icon: FileText,
  },
  transcript: {
    label: 'من المحادثة',
    className: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
    Icon: Sparkles,
  },
  // A value an earlier harvest wrote onto the task. Deliberately muted: it is
  // the one source that is only ever an echo of this feature's own past output,
  // so it should never look as authoritative as something a human typed.
  'task-echo': {
    label: 'من سحب سابق',
    className: 'bg-slate-100 text-slate-600 dark:bg-slate-800/60 dark:text-slate-400',
    Icon: History,
  },
};

interface Props {
  taskId: string;
  conversationId?: string | null;
  /** Called after the task has been updated, so the parent can refresh. */
  onSaved?: (written: Record<string, string>) => void;
  trigger?: React.ReactNode;
}

export function HarvestReviewDialog({ taskId, conversationId, onSaved, trigger }: Props) {
  const { toast } = useToast();

  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [report, setReport] = useState<HarvestReport | null>(null);
  /** field → the value the moderator has settled on (edited or picked). */
  const [picked, setPicked] = useState<Record<string, string>>({});
  /** Fields the moderator explicitly unticked — excluded from the write. */
  const [dropped, setDropped] = useState<Set<string>>(new Set());
  /**
   * Set after a successful save. The dialog then shows WHAT WAS WRITTEN and
   * what is still empty, instead of closing.
   *
   * Closing on success felt tidy and left the moderator with a toast reading
   * "12 حقل اتحفظ" and no way to answer the only question that matters: which
   * twelve, and is anything still missing? The whole feature is a trust
   * exercise — a machine filled in a client's CV data — and it has to end with
   * evidence, not a count.
   */
  const [saved, setSaved] = useState<{ written: string[]; missing: string[] } | null>(null);

  const run = useCallback(async () => {
    setLoading(true);
    setReport(null);
    try {
      const res = await apiFetch('/api/cv/harvest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId, conversationId: conversationId || undefined }),
      });
      // res.ok BEFORE parsing. A gateway timeout or a platform error returns an
      // HTML page, so parsing first turns "the harvest took too long" into an
      // unreadable JSON syntax error — the moderator learns nothing about what
      // actually happened or what to do next.
      if (!res.ok) {
        const raw = await res.text().catch(() => '');
        let msg = '';
        try {
          const j = JSON.parse(raw);
          msg = j.message || j.error || '';
        } catch {
          /* not JSON — an HTML error page */
        }
        if (res.status === 504 || res.status === 408) {
          msg = 'السحب أخد وقت أطول من اللازم. جرّب تاني — هيكمّل من اللي وقف عنده.';
        } else if (res.status === 403) {
          msg = msg || 'مش مسموح لك تسحب بيانات المهمة دي';
        }
        throw new Error(msg || `فشل السحب (${res.status})`);
      }
      const json = await res.json();
      setReport(json.report);
      setPicked({ ...json.report.suggested });
      setDropped(new Set());
    } catch (e) {
      toast({
        variant: 'destructive',
        title: 'فشل سحب البيانات',
        description: e instanceof Error ? e.message : String(e),
      });
      setOpen(false);
    } finally {
      setLoading(false);
    }
  }, [taskId, conversationId, toast]);

  const openAndRun = useCallback(() => {
    setOpen(true);
    setSaved(null);
    void run();
  }, [run]);

  /**
   * EVERY field, including the ones nothing was found for.
   *
   * An earlier version listed only fields that had candidates, which answered
   * the wrong question: a moderator staring at six rows cannot tell whether the
   * other six were empty in the sources or simply not shown, so "did it get
   * everything?" is unanswerable — which is exactly what the owner asked after
   * the first real run. An empty row states the absence, and doubles as a place
   * to type the value in by hand.
   */
  const rows = useMemo(() => {
    if (!report) return [];
    return FIELD_ORDER.map((f) => ({
      field: f as string,
      candidates: report.candidates[f] || [],
    }));
  }, [report]);

  /** What will actually be written, given every pick, edit and untick. */
  const effective = useMemo(() => {
    const out: Record<string, string> = {};
    for (const { field } of rows) {
      if (dropped.has(field)) continue;
      const v = (picked[field] || '').trim();
      if (v) out[field] = v;
    }
    return out;
  }, [rows, picked, dropped]);

  /** Live, not the server's frozen score for its own suggestion. */
  const liveGate = useMemo(() => checkCompleteness(effective as CvDataInput), [effective]);

  const missingNow = useMemo(
    () => FIELD_ORDER.filter((f) => !effective[f]).map((f) => labelFor(f)),
    [effective],
  );

  const save = useCallback(async () => {
    if (!report) return;
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {};
      for (const { field } of rows) {
        if (dropped.has(field)) continue;
        const v = (picked[field] || '').trim();
        if (v) payload[field] = v;
      }
      if (Object.keys(payload).length === 0) {
        toast({ variant: 'destructive', title: 'مفيش حاجة متحددة', description: 'اختار حقل واحد على الأقل' });
        setSaving(false);
        return;
      }

      // Written through an Admin-SDK route, NOT a client updateDoc.
      //
      // firestore.rules allows a task update only for an admin, a team leader,
      // or the uid in that task's moderatorId/designerId. Tasks created by the
      // funnel, a night sale or a revision are born with `moderatorId: ''` —
      // and those are precisely the tasks this button exists for, since they
      // arrive with every client field null. A client-side write would fail on
      // the feature's main use case, after a 60-second wait and five paid AI
      // calls. The route re-authorises the actor against the task and applies a
      // strict field allowlist.
      const res = await apiFetch('/api/cv/harvest/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId, fields: payload }),
      });
      if (!res.ok) {
        const raw = await res.text().catch(() => '');
        let msg = '';
        try {
          msg = JSON.parse(raw).error || '';
        } catch {
          /* ignore */
        }
        throw new Error(
          res.status === 403
            ? 'مش مسموح لك تعدّل المهمة دي — كلّم المسؤول عنها'
            : msg || `فشل الحفظ (${res.status})`,
        );
      }

      const written = Object.keys(payload);
      // Recomputed from the payload, not from `missingNow`: what is missing is
      // a property of what was SAVED, and the two must not be able to drift.
      const stillMissing = FIELD_ORDER.filter((f) => !payload[f]).map((f) => labelFor(f));
      setSaved({ written: written.map((f) => labelFor(f)), missing: stillMissing });

      toast({ title: 'تم الحفظ', description: `اتحفظ ${written.length} حقل في المهمة` });
      onSaved?.(payload as Record<string, string>);
    } catch (e) {
      toast({
        variant: 'destructive',
        title: 'فشل الحفظ',
        description: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setSaving(false);
    }
  }, [report, rows, dropped, picked, taskId, toast, onSaved]);

  const selectedCount = rows.filter((r) => !dropped.has(r.field) && (picked[r.field] || '').trim()).length;

  return (
    <>
      {trigger ? (
        <span onClick={openAndRun}>{trigger}</span>
      ) : (
        <Button onClick={openAndRun} variant="outline" size="sm" className="gap-2">
          <Download className="h-4 w-4" />
          اسحب البيانات
        </Button>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-3xl" dir="rtl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Download className="h-5 w-5" />
              البيانات اللي لقيناها
            </DialogTitle>
            <DialogDescription>
              راجع كل حقل وشوف مصدره. اضغط على أي بديل عشان تختاره، أو عدّل النص بإيدك.
              مش هيتحفظ حاجة غير لما تدوس حفظ.
            </DialogDescription>
          </DialogHeader>

          {loading && (
            <div className="flex flex-col items-center justify-center gap-3 py-12">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
              <p className="text-sm text-muted-foreground">
                بنقرا المحادثة والمرفقات… ممكن ياخد شوية لو فيه ملفات
              </p>
            </div>
          )}

          {/* ── After a successful save: the receipt ── */}
          {saved && (
            <div className="space-y-3">
              <div className="rounded-lg border border-emerald-300/60 bg-emerald-50 p-3 dark:bg-emerald-950/30">
                <div className="mb-2 flex items-center gap-2 text-sm font-medium text-emerald-900 dark:text-emerald-200">
                  <Check className="h-4 w-4" />
                  اتسجّل في المهمة ({saved.written.length} حقل)
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {saved.written.map((f) => (
                    <Badge key={f} className="bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300">
                      {f}
                    </Badge>
                  ))}
                </div>
              </div>

              {saved.missing.length > 0 && (
                <div className="rounded-lg border border-amber-300/60 bg-amber-50 p-3 dark:bg-amber-950/30">
                  <div className="mb-2 flex items-center gap-2 text-sm font-medium text-amber-900 dark:text-amber-200">
                    <AlertTriangle className="h-4 w-4" />
                    لسه ناقص ({saved.missing.length})
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {saved.missing.map((f) => (
                      <Badge key={f} variant="outline" className="border-amber-400/60 text-amber-800 dark:text-amber-300">
                        {f}
                      </Badge>
                    ))}
                  </div>
                  <p className="mt-2 text-xs text-amber-800/80 dark:text-amber-300/70">
                    دي حقول ملقيناش ليها قيمة في المحادثة ولا المرفقات — اكتبها بإيدك من «تعديل»
                    أو اطلبها من العميل.
                  </p>
                </div>
              )}
            </div>
          )}

          {report && !loading && !saved && (
            <>
              {/* Summary strip — the score is LIVE, recomputed from the current
                  picks, so it answers "will this be enough?" not "was the
                  server's first guess enough?". */}
              <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 p-3 text-xs">
                <Badge variant="secondary">{report.stats.messagesRead} رسالة</Badge>
                <Badge variant="secondary">{report.stats.filesRead} ملف اتقرا</Badge>
                <Badge
                  className={
                    liveGate.canGenerate
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300'
                      : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
                  }
                >
                  اكتمال البيانات {liveGate.score}%
                </Badge>
                <Badge variant="outline">
                  {Object.keys(effective).length} / {FIELD_ORDER.length} حقل
                </Badge>
                {missingNow.length > 0 && (
                  <span className="text-amber-700 dark:text-amber-400">
                    فاضي: {missingNow.join(' • ')}
                  </span>
                )}
              </div>

              {report.notices.length > 0 && (
                <div className="space-y-1">
                  {report.notices.map((n, i) => (
                    <div
                      key={i}
                      className={`flex items-start gap-2 rounded-md border p-2 text-xs ${
                        n.level === 'warn'
                          ? 'border-amber-300/60 bg-amber-50 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200'
                          : 'border-border bg-muted/40 text-muted-foreground'
                      }`}
                    >
                      {n.level === 'warn' ? (
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      )}
                      <span>{n.message}</span>
                    </div>
                  ))}
                </div>
              )}

              {Object.keys(report.candidates).length === 0 ? (
                <div className="py-10 text-center text-sm text-muted-foreground">
                  ملقيناش أي بيانات. جرّب تربط المهمة بمحادثة، أو ارفع سيرة العميل القديمة في المرفقات.
                </div>
              ) : (
                /* Plain overflow container, NOT Radix ScrollArea: ScrollArea with
                   a max-h never actually scrolls in this codebase. */
                <div className="max-h-[52vh] space-y-3 overflow-y-auto pl-1">
                  {rows.map(({ field, candidates }) => {
                    const isDropped = dropped.has(field);
                    const current = picked[field] ?? '';
                    const activeIdx = candidates.findIndex((c) => c.value === current);
                    return (
                      <div
                        key={field}
                        className={`rounded-lg border p-3 transition-opacity ${isDropped ? 'opacity-40' : ''}`}
                      >
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <label className="flex items-center gap-2 text-sm font-medium">
                            <input
                              type="checkbox"
                              checked={!isDropped && !!current.trim()}
                              onChange={(e) => {
                                setDropped((prev) => {
                                  const next = new Set(prev);
                                  if (e.target.checked) next.delete(field);
                                  else next.add(field);
                                  return next;
                                });
                              }}
                              className="h-4 w-4 accent-primary"
                            />
                            {labelFor(field)}
                          </label>
                          {candidates.length > 1 ? (
                            <span className="text-[11px] text-muted-foreground">
                              {candidates.length} مصادر
                            </span>
                          ) : candidates.length === 0 ? (
                            /* States the absence. Without this row the moderator
                               cannot tell "nothing was found" from "not shown". */
                            <span className="text-[11px] text-amber-700 dark:text-amber-400">
                              ملقيناش قيمة — اكتبها بإيدك
                            </span>
                          ) : null}
                        </div>

                        {LONG_FIELDS.has(field) ? (
                          <Textarea
                            value={current}
                            onChange={(e) => setPicked((p) => ({ ...p, [field]: e.target.value }))}
                            disabled={isDropped}
                            rows={3}
                            className="text-sm"
                          />
                        ) : (
                          <Input
                            value={current}
                            onChange={(e) => setPicked((p) => ({ ...p, [field]: e.target.value }))}
                            disabled={isDropped}
                            dir={LTR_FIELDS.has(field) ? 'ltr' : 'auto'}
                            className={`text-sm ${LTR_FIELDS.has(field) ? 'text-left' : ''}`}
                          />
                        )}

                        {/* Alternatives. The whole justification for the review
                            step: a moderator can only judge a value if they can
                            see where it came from and what else was on offer. */}
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {candidates.map((c, i) => {
                            const meta = SOURCE_META[c.source];
                            const active = i === activeIdx;
                            return (
                              <button
                                key={i}
                                type="button"
                                disabled={isDropped}
                                onClick={() => setPicked((p) => ({ ...p, [field]: c.value }))}
                                title={`${c.origin}\n\n${c.value}`}
                                className={`flex max-w-full items-center gap-1 rounded-md border px-1.5 py-1 text-[11px] transition ${
                                  active
                                    ? 'border-primary ring-1 ring-primary'
                                    : 'border-transparent hover:border-border'
                                } ${meta.className}`}
                              >
                                <meta.Icon className="h-3 w-3 shrink-0" />
                                <span className="shrink-0">{meta.label}</span>
                                {/* bdi, not span: a candidate is usually mixed
                                    Arabic and Latin, and inside an rtl chip the
                                    Latin run would be reordered around the
                                    surrounding text. bdi isolates it so the
                                    preview matches the stored value. */}
                                <bdi className="min-w-0 truncate opacity-70">
                                  — {c.value.slice(0, 40)}
                                  {c.value.length > 40 ? '…' : ''}
                                </bdi>
                                {active && <Check className="h-3 w-3 shrink-0" />}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          <DialogFooter className="gap-2 sm:justify-between">
            <span className="text-xs text-muted-foreground">
              {saved ? '' : report ? `${selectedCount} حقل هيتحفظ` : ''}
            </span>
            <div className="flex gap-2">
              {saved ? (
                <>
                  <Button variant="ghost" onClick={openAndRun} disabled={loading}>
                    اسحب تاني
                  </Button>
                  <Button onClick={() => setOpen(false)}>تمام</Button>
                </>
              ) : (
                <>
                  <Button variant="ghost" onClick={() => setOpen(false)} disabled={saving}>
                    إلغاء
                  </Button>
                  <Button onClick={save} disabled={saving || loading || selectedCount === 0} className="gap-2">
                    {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                    احفظ في المهمة
                  </Button>
                </>
              )}
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
