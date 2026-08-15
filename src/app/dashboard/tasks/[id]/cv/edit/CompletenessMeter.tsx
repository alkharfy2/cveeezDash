'use client';

/**
 * CV completeness meter — a guided-UX nudge inspired by resume.io / jobseeker.
 *
 * Pure client-side heuristic (NO AI call, no quota cost): scores the profile
 * across the sections recruiters expect, shows a % ring + the next missing
 * item. At 100% it stays visible with a quiet completed state (🎉) instead of
 * vanishing abruptly — steady positive feedback, no nag.
 *
 * Language-aware: a field counts as filled if EITHER language has content,
 * matching the bilingual "fill one, AI translates the other" workflow.
 */

import { useMemo } from 'react';
import { useEditor } from '@/lib/cv-v2/editor/store';

function filled(t: { ar?: string; en?: string } | undefined): boolean {
  if (!t) return false;
  return Boolean((t.ar && t.ar.trim()) || (t.en && t.en.trim()));
}

export function CompletenessMeter() {
  const profile = useEditor((s) => s.profile);
  const language = useEditor((s) => s.language);
  const isAr = language === 'ar';

  const { pct, nextLabel } = useMemo(() => {
    // WEIGHTED checks with partial credit — the % should track real effort,
    // not check-count (7 equal checks made name+title+email jump to 43%).
    // Experience carries the largest weight because it IS the CV. The photo is
    // deliberately NOT here: it's optional (and actively discouraged in Western
    // markets), so including it capped a photoless-but-complete CV below 100%
    // and the meter nagged forever.
    const bullets = (profile.experiences ?? []).reduce(
      (n, e) => n + (e.responsibilities ?? []).filter((r) => filled(r)).length,
      0,
    );
    const skillCount = profile.skills?.length ?? 0;
    const items: { earned: number; max: number; ar: string; en: string }[] = [
      { earned: filled(profile.fullName) ? 5 : 0, max: 5, ar: 'الاسم الكامل', en: 'Full name' },
      { earned: filled(profile.jobTitle) ? 5 : 0, max: 5, ar: 'المسمى الوظيفي', en: 'Job title' },
      {
        earned: (profile.contact?.email ? 5 : 0) + (profile.contact?.phone ? 5 : 0),
        max: 10,
        ar: profile.contact?.email || profile.contact?.phone ? 'أكمل بيانات التواصل' : 'بيانات التواصل',
        en: profile.contact?.email || profile.contact?.phone ? 'Complete contact info' : 'Contact info',
      },
      { earned: filled(profile.summary) ? 15 : 0, max: 15, ar: 'الملخص المهني', en: 'Professional summary' },
      {
        earned:
          ((profile.experiences?.length ?? 0) > 0 ? 10 : 0) +
          (bullets >= 2 ? 10 : 0) +
          (bullets >= 4 ? 10 : 0),
        max: 30,
        ar:
          (profile.experiences?.length ?? 0) === 0
            ? 'خبرة عملية واحدة على الأقل'
            : 'مهام أكثر في خبراتك (٤+ نقاط)',
        en:
          (profile.experiences?.length ?? 0) === 0
            ? 'At least one experience'
            : 'More bullets in your experiences (4+)',
      },
      {
        earned: (profile.education?.length ?? 0) > 0 ? 10 : 0,
        max: 10,
        ar: 'مؤهل تعليمي',
        en: 'Education entry',
      },
      {
        earned: skillCount >= 6 ? 15 : skillCount >= 3 ? 10 : skillCount >= 1 ? 5 : 0,
        max: 15,
        ar: skillCount === 0 ? 'المهارات' : '٦ مهارات أو أكثر',
        en: skillCount === 0 ? 'Skills' : '6+ skills',
      },
      {
        earned: (profile.languages?.length ?? 0) > 0 ? 5 : 0,
        max: 5,
        ar: 'اللغات',
        en: 'Languages',
      },
    ];
    const total = items.reduce((n, c) => n + c.earned, 0);
    const pct = Math.min(100, total);
    // Next hint = the incomplete item with the most missing weight (ties →
    // earlier in the list), so the nudge always points at the biggest win.
    const next = items
      .filter((c) => c.earned < c.max)
      .sort((a, b) => (b.max - b.earned) - (a.max - a.earned))[0];
    return {
      pct,
      nextLabel: next ? (isAr ? next.ar : next.en) : null,
    };
  }, [profile, isAr]);

  const color =
    pct >= 66 ? 'text-emerald-500' : pct >= 33 ? 'text-amber-500' : 'text-rose-500';
  const barColor =
    pct >= 66 ? 'bg-emerald-500' : pct >= 33 ? 'bg-amber-500' : 'bg-rose-500';

  return (
    <div
      className="mb-4 rounded-xl border border-border bg-card p-3 shadow-sm"
      dir={isAr ? 'rtl' : 'ltr'}
    >
      <div className="flex items-center gap-3">
        <div className="relative h-12 w-12 shrink-0">
          <svg viewBox="0 0 36 36" className="h-12 w-12 -rotate-90">
            <circle
              cx="18"
              cy="18"
              r="15.9"
              fill="none"
              className="stroke-border"
              strokeWidth="3"
            />
            <circle
              cx="18"
              cy="18"
              r="15.9"
              fill="none"
              stroke="currentColor"
              strokeWidth="3"
              strokeDasharray={`${pct} 100`}
              strokeLinecap="round"
              className={`${color} transition-all duration-500`}
            />
          </svg>
          <span
            className={`absolute inset-0 flex items-center justify-center text-xs font-bold ${color}`}
          >
            {pct}%
          </span>
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-foreground">
            {isAr ? 'اكتمال سيرتك' : 'CV completeness'}
          </p>
          {nextLabel ? (
            <p className="truncate text-xs text-muted-foreground">
              {isAr ? 'التالي: ' : 'Next: '}
              <span className="font-semibold text-foreground">{nextLabel}</span>
            </p>
          ) : (
            <p className="text-xs text-emerald-600">
              {isAr ? 'سيرتك مكتملة 🎉' : 'Your CV is complete 🎉'}
            </p>
          )}
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div
              className={`h-1.5 rounded-full transition-all duration-500 ${barColor}`}
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
