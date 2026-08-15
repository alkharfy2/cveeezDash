'use client';

/**
 * QualityCheckPanel — deterministic CV-quality lints (banned phrases, verb
 * diversity, quantification rate).
 *
 * Sister to MenaWarningsPanel but covers WRITING quality rather than
 * regional/cultural compliance. Same UI vocabulary so the editor toolbar
 * has a consistent "check before publish" pattern.
 *
 * Why separate from the AI Audit panel: this lint is INSTANT and FREE
 * (regex scan). The AI audit is paid + ~10s wait. The lint catches the
 * obvious stuff (Responsible for, no metrics) so the AI audit can focus
 * on substantive feedback.
 *
 * The 70% quantification target and the banned-phrase list come from
 * CV_Reference_Guide.md, Sections 3 + 7.
 */

import React, { useEffect, useMemo, useState } from 'react';
import { useEditor } from '@/lib/cv-v2/editor/store';
import { analyzeBulletQuality, type QualityWarning } from '@/lib/cv-v2/lint/bullet-quality';
import { analyzeRoleCompleteness } from '@/lib/cv-v2/lint/industry-checklists';
import type { MenaSeverity } from '@/lib/cv-v2/mena/rules';
import { PanelTriggerButton } from './PanelTriggerButton';
import { QualityCheckIcon } from './panel-icons';

const SEVERITY_STYLE: Record<
  MenaSeverity,
  { badge: string; icon: string; label: { en: string; ar: string } }
> = {
  critical: {
    badge: 'border-red-300 bg-red-50 text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300',
    icon: '🚨',
    label: { en: 'Critical', ar: 'حرج' },
  },
  important: {
    badge: 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300',
    icon: '⚠️',
    label: { en: 'Important', ar: 'مهم' },
  },
  info: {
    badge: 'border-sky-300 bg-sky-50 text-sky-800 dark:border-sky-900/60 dark:bg-sky-950/40 dark:text-sky-300',
    icon: '💡',
    label: { en: 'Suggestion', ar: 'اقتراح' },
  },
};

function suppressionKey(uid: string | null): string {
  return `cv-v2/quality-suppressed:${uid ?? 'anon'}`;
}

function loadSuppressed(uid: string | null): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = localStorage.getItem(suppressionKey(uid));
    return raw ? new Set(JSON.parse(raw) as string[]) : new Set();
  } catch {
    return new Set();
  }
}

function saveSuppressed(uid: string | null, ids: Set<string>) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(suppressionKey(uid), JSON.stringify(Array.from(ids)));
  } catch {
    /* localStorage full / disabled */
  }
}

export function QualityCheckPanel() {
  const profile = useEditor((s) => s.profile);
  const language = useEditor((s) => s.language);
  const ownerUid = useEditor((s) => s.ownerUid);

  const isAr = language === 'ar';

  const [open, setOpen] = useState(false);
  const [suppressed, setSuppressed] = useState<Set<string>>(() => loadSuppressed(ownerUid));

  useEffect(() => {
    setSuppressed(loadSuppressed(ownerUid));
  }, [ownerUid]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const report = useMemo(() => analyzeBulletQuality(profile), [profile]);
  const roleReport = useMemo(() => analyzeRoleCompleteness(profile), [profile]);
  // Merge: bullet-quality warnings + role-completeness warnings. Both share
  // the QualityWarning shape and the same severity vocabulary so the panel
  // renders them in one list.
  const visibleWarnings = useMemo(
    () =>
      [...report.warnings, ...roleReport.warnings].filter((w) => !suppressed.has(w.id)),
    [report.warnings, roleReport.warnings, suppressed],
  );

  const counts = useMemo(() => {
    const c: Record<MenaSeverity, number> = { critical: 0, important: 0, info: 0 };
    for (const w of visibleWarnings) c[w.severity] += 1;
    return c;
  }, [visibleWarnings]);
  const total = counts.critical + counts.important + counts.info;

  const toggleSuppress = (id: string) => {
    setSuppressed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      saveSuppressed(ownerUid, next);
      return next;
    });
  };

  const groupedBySeverity = useMemo(() => {
    const g: Record<MenaSeverity, QualityWarning[]> = { critical: [], important: [], info: [] };
    for (const w of visibleWarnings) g[w.severity].push(w);
    return g;
  }, [visibleWarnings]);

  // Trigger color is now driven by PanelTriggerButton's tone="analyze" +
  // count-based countTone (warn/danger). The old btnColour ladder was
  // replaced when the trigger was unified across all panels.

  const quantTier =
    report.stats.quantificationPct >= 70
      ? { color: 'text-emerald-700 dark:text-emerald-300', bg: 'bg-emerald-50 dark:bg-emerald-950/40' }
      : report.stats.quantificationPct >= 40
        ? { color: 'text-amber-700 dark:text-amber-300', bg: 'bg-amber-50 dark:bg-amber-950/40' }
        : { color: 'text-red-700 dark:text-red-300', bg: 'bg-red-50 dark:bg-red-950/40' };

  return (
    <>
      <PanelTriggerButton
        panelId="quality"
        onClick={() => setOpen(true)}
        icon={<QualityCheckIcon />}
        label={isAr ? 'فحص الكتابة' : 'Quality'}
        description={
          isAr
            ? `فحص جودة الكتابة (${total} ملاحظة)`
            : `Writing-quality lint (${total} note${total === 1 ? '' : 's'})`
        }
        allowed={true}
        isAr={isAr}
        tone="analyze"
        count={total}
        countTone={total >= 5 ? 'danger' : total >= 1 ? 'warn' : 'info'}
      />

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="quality-title"
        >
          <div
            className="h-full max-h-[100dvh] w-full overflow-y-auto bg-card shadow-xl sm:h-auto sm:max-h-[92dvh] sm:max-w-3xl sm:rounded-lg"
            onClick={(e) => e.stopPropagation()}
            dir={isAr ? 'rtl' : 'ltr'}
          >
            <div className="sticky top-0 z-10 flex items-center justify-between border-b bg-card px-5 py-3">
              <div>
                <h2 id="quality-title" className="text-lg font-bold text-foreground">
                  🔍 {isAr ? 'فحص جودة الكتابة' : 'Writing Quality'}
                </h2>
                {roleReport.role && (
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {isAr
                      ? `الدور المكتشف: ${roleReport.role.labelAr}`
                      : `Detected role: ${roleReport.role.labelEn}`}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                aria-label={isAr ? 'إغلاق' : 'Close'}
              >
                ✕
              </button>
            </div>

            <div className="px-5 py-4">
              {/* Stats banner — quantification + counts */}
              <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className={`rounded-lg border px-3 py-2 ${quantTier.bg}`}>
                  <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
                    {isAr ? 'نقاط بأرقام' : 'Quantified'}
                  </p>
                  <p className={`text-xl font-bold ${quantTier.color}`}>
                    {report.stats.quantificationPct}
                    <span className="text-sm">%</span>
                  </p>
                  <p className="text-[10px] text-muted-foreground">
                    {report.stats.quantifiedBullets}/{report.stats.totalBullets}
                    {isAr ? ' · الهدف 70%+' : ' · target 70%+'}
                  </p>
                </div>
                <div className="rounded-lg border bg-muted px-3 py-2">
                  <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
                    {isAr ? 'عبارات ممنوعة' : 'Banned phrases'}
                  </p>
                  <p
                    className={`text-xl font-bold ${
                      report.stats.bannedHits > 0 ? 'text-red-700 dark:text-red-300' : 'text-emerald-700 dark:text-emerald-300'
                    }`}
                  >
                    {report.stats.bannedHits}
                  </p>
                  <p className="text-[10px] text-muted-foreground">
                    {isAr ? 'مرات الاستخدام' : 'occurrences'}
                  </p>
                </div>
                <div className="rounded-lg border bg-muted px-3 py-2">
                  <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
                    {isAr ? 'تكرار الأفعال' : 'Verb repeats'}
                  </p>
                  <p
                    className={`text-xl font-bold ${
                      report.stats.verbRepeatCases > 0 ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-300'
                    }`}
                  >
                    {report.stats.verbRepeatCases}
                  </p>
                  <p className="text-[10px] text-muted-foreground">
                    {isAr ? 'حالات' : 'cases'}
                  </p>
                </div>
                <div className="rounded-lg border bg-muted px-3 py-2">
                  <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
                    {isAr ? 'إجمالي النقاط' : 'Total bullets'}
                  </p>
                  <p className="text-xl font-bold text-foreground">{report.stats.totalBullets}</p>
                  <p className="text-[10px] text-muted-foreground">
                    {isAr ? 'عبر كل الخبرات' : 'across all roles'}
                  </p>
                </div>
              </div>

              {/* Counts pills */}
              <div className="mb-4 flex flex-wrap gap-2 text-xs">
                {(['critical', 'important', 'info'] as MenaSeverity[]).map((sev) => (
                  <span
                    key={sev}
                    className={`rounded-full border px-2.5 py-0.5 font-semibold ${SEVERITY_STYLE[sev].badge}`}
                  >
                    {SEVERITY_STYLE[sev].icon}{' '}
                    {isAr ? SEVERITY_STYLE[sev].label.ar : SEVERITY_STYLE[sev].label.en}: {counts[sev]}
                  </span>
                ))}
              </div>

              {total === 0 && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-6 text-center dark:border-emerald-900/60 dark:bg-emerald-950/40">
                  <p className="text-2xl">✅</p>
                  <p className="mt-2 text-sm font-semibold text-emerald-900 dark:text-emerald-200">
                    {isAr
                      ? 'كل النقاط نضيفة — مفيش عبارات ممنوعة ولا تكرار أفعال.'
                      : 'All clean — no banned phrases or verb repetition detected.'}
                  </p>
                  {report.stats.quantificationPct < 70 && report.stats.totalBullets > 0 && (
                    <p className="mt-1 text-xs text-emerald-800 dark:text-emerald-300">
                      {isAr
                        ? `(لكن نسبة النقاط بأرقام لسه ${report.stats.quantificationPct}% — حاول توصلها 70%+.)`
                        : `(But quantification is still ${report.stats.quantificationPct}% — push it toward 70%+.)`}
                    </p>
                  )}
                </div>
              )}

              {(['critical', 'important', 'info'] as MenaSeverity[]).map((sev) => {
                const list = groupedBySeverity[sev];
                if (list.length === 0) return null;
                return (
                  <section key={sev} className="mb-4">
                    <h3 className="mb-2 text-sm font-semibold text-foreground">
                      {SEVERITY_STYLE[sev].icon}{' '}
                      {isAr ? SEVERITY_STYLE[sev].label.ar : SEVERITY_STYLE[sev].label.en}{' '}
                      <span className="text-muted-foreground">({list.length})</span>
                    </h3>
                    <ul className="space-y-2">
                      {list.map((w) => (
                        <li
                          key={w.id}
                          className={`rounded-lg border px-4 py-3 ${SEVERITY_STYLE[sev].badge}`}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <p className="text-sm font-semibold">
                              {isAr ? w.titleAr : w.titleEn}
                            </p>
                            <button
                              type="button"
                              onClick={() => toggleSuppress(w.id)}
                              className="shrink-0 rounded border border-current bg-card/60 px-2 py-0.5 text-[10px] font-semibold hover:bg-card"
                              title={isAr ? 'تجاهل هذه الملاحظة' : 'Dismiss this note'}
                            >
                              {isAr ? 'تجاهل' : 'Dismiss'}
                            </button>
                          </div>
                          <p className="mt-1 text-xs leading-relaxed">
                            {isAr ? w.bodyAr : w.bodyEn}
                          </p>
                          {(isAr ? w.fixHintAr : w.fixHintEn) && (
                            <p className="mt-2 rounded bg-card/70 px-2 py-1 text-[11px] font-semibold">
                              💡 {isAr ? w.fixHintAr : w.fixHintEn}
                            </p>
                          )}
                        </li>
                      ))}
                    </ul>
                  </section>
                );
              })}

              {suppressed.size > 0 && (
                <div className="mt-2 text-end">
                  <button
                    type="button"
                    onClick={() => {
                      setSuppressed(new Set());
                      saveSuppressed(ownerUid, new Set());
                    }}
                    className="text-xs text-muted-foreground underline hover:text-foreground"
                  >
                    {isAr
                      ? `استرجاع ${suppressed.size} ملاحظة متجاهلة`
                      : `Restore ${suppressed.size} dismissed note${suppressed.size === 1 ? '' : 's'}`}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
