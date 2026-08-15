'use client';

/**
 * AtsScoreBadge — small toolbar widget that shows the live ATS score
 * with a traffic-light color and the count of fixable issues. Clicking
 * it toggles the AtsScorePanel.
 *
 * Reads profile + document from the editor store and recomputes inside
 * a useMemo on every change, so the badge updates as the user types.
 * Pure-deterministic scoring (no LLM) keeps this cheap — sub-ms even
 * on a fully populated CV.
 */

import React, { useMemo, useState } from 'react';
import { useEditor } from '@/lib/cv-v2/editor/store';
import { computeAtsScore } from '@/lib/cv-v2/ats-score';
import { AtsScorePanel } from './AtsScorePanel';

export function AtsScoreBadge({ compact = false }: { compact?: boolean } = {}) {
  const profile = useEditor((s) => s.profile);
  const document = useEditor((s) => s.document);
  const language = useEditor((s) => s.language);
  // JD-match output (when the user pasted a job description this session) —
  // sharpens the keyword-coverage rule from a structural heuristic into real
  // coverage against the target job. Null until the JD tool runs.
  const jdHighlight = useEditor((s) => s.jdHighlight);
  const isAr = language === 'ar';
  const [open, setOpen] = useState(false);

  const result = useMemo(
    () => computeAtsScore(profile, document, { jd: jdHighlight }),
    [profile, document, jdHighlight],
  );

  // An ATS score is meaningless for a cover-letter document (only summary +
  // custom-text blocks) — section-structure would wrongly flag Experience/
  // Education/Skills as "missing" and tell the user to add sections a cover
  // letter must not have. Detect that shape (no CV-structural blocks) and hide
  // the badge entirely. Any real CV always carries at least one of these.
  const hasCvStructure = useMemo(
    () =>
      Array.isArray(document.blocks) &&
      document.blocks.some((b) => b.type === 'experience' || b.type === 'education' || b.type === 'skills'),
    [document.blocks],
  );

  // Tailwind colors per tier — green for strong CVs, amber for mid,
  // red for "needs work". The dot + text both follow the tier so the
  // signal reads at a glance even from peripheral vision.
  const tone =
    result.tier === 'green'
      ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300'
      : result.tier === 'amber'
        ? 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300'
        : 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300';

  const dot =
    result.tier === 'green' ? 'bg-emerald-500' : result.tier === 'amber' ? 'bg-amber-500' : 'bg-rose-500';

  const explainer = isAr
    ? 'ATS هي أنظمة تتبّع المتقدّمين اللي بتفلتر السير قبل ما توصل للموظف. كل ما الرقم أعلى، كل ما سيرتك تعدّي الفلتر بسهولة. اضغط للتفاصيل والإصلاحات.'
    : 'ATS = Applicant Tracking Systems — the software that filters resumes before a recruiter sees them. The higher this score, the more likely your CV passes. Click for breakdown + fixes.';

  // Cover-letter / structureless document → no ATS badge (see hasCvStructure).
  if (!hasCvStructure) return null;

  // Compact = phone top-bar chip: dot + "ATS" + score, no ?-hint, no fix
  // count. Tapping still opens the full breakdown panel.
  if (compact) {
    return (
      <>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className={`inline-flex h-9 shrink-0 items-center gap-1 rounded-full border px-2 text-[11px] font-bold transition ${tone}`}
          title={explainer}
          aria-label={explainer}
        >
          <span className={`h-2 w-2 rounded-full ${dot}`} />
          <span>ATS</span>
          <span dir="ltr" className="tabular-nums">{result.total}</span>
        </button>
        {open && (
          <AtsScorePanel result={result} language={language} onClose={() => setOpen(false)} />
        )}
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-bold transition hover:shadow-sm ${tone}`}
        title={explainer}
        aria-label={explainer}
      >
        <span className={`h-2 w-2 rounded-full ${dot}`} />
        <span>ATS</span>
        <span dir="ltr" className="tabular-nums">
          {result.total}/100
        </span>
        <span
          className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-black/15 text-[9px] font-bold dark:bg-white/20"
          aria-hidden
        >
          ?
        </span>
        {result.fixes.length > 0 && (
          <span className="rounded-full bg-black/10 px-1.5 py-0.5 text-[10px] font-bold dark:bg-white/10">
            {result.fixes.length} {isAr ? 'إصلاح' : result.fixes.length === 1 ? 'fix' : 'fixes'}
          </span>
        )}
      </button>
      {open && (
        <AtsScorePanel result={result} language={language} onClose={() => setOpen(false)} />
      )}
    </>
  );
}
