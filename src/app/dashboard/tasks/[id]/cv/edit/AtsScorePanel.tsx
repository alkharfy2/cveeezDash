'use client';

/**
 * AtsScorePanel — slide-out detail panel showing the full ATS
 * breakdown: total score, per-category bars, and the ranked list of
 * fixes the user can act on.
 *
 * The panel is read-only — it doesn't mutate state, just visualizes
 * what computeAtsScore() returned. Each fix has its target section/
 * itemId in the type (defined in ats-score/types.ts) for a future
 * "scroll to this block" feature; today clicking a fix just dismisses
 * the panel.
 */

import React, { useEffect } from 'react';
import type { AtsScoreResult, RuleCategory } from '@/lib/cv-v2/ats-score';
import { useEntitlement } from '@/lib/cv-v2/entitlements/use-entitlement';

const CATEGORY_LABELS: Record<RuleCategory, { ar: string; en: string }> = {
  content: { ar: 'المحتوى', en: 'Content' },
  format: { ar: 'التنسيق', en: 'Format' },
  optimization: { ar: 'التحسين', en: 'Optimization' },
};

const TIER_HEADLINE: Record<
  AtsScoreResult['tier'],
  { ar: string; en: string; emoji: string }
> = {
  green: { ar: 'سيرتك جاهزة بدرجة عالية', en: 'Strong ATS readiness', emoji: '✓' },
  amber: { ar: 'مع تحسينات بسيطة تطلع ممتازة', en: 'Some improvements will help', emoji: '◐' },
  red: { ar: 'فيه فجوات مهمة قبل الإرسال', en: 'Significant gaps to address', emoji: '⚠' },
};

const SEVERITY_TONE: Record<'high' | 'med' | 'low', string> = {
  high: 'border-rose-300 bg-rose-50/70 text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200',
  med: 'border-amber-300 bg-amber-50/70 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200',
  low: 'border-slate-300 bg-slate-50/70 text-slate-800 dark:border-white/10 dark:bg-white/5 dark:text-slate-200',
};

interface Props {
  result: AtsScoreResult;
  language: 'ar' | 'en';
  onClose: () => void;
}

// How many fixes a Free-tier user sees uncovered. The rest are blurred
// with an "Unlock with Pro" CTA. The actual numeric score is always
// fully visible — gating is on the actionable detail, not the signal.
const FREE_TIER_VISIBLE_FIXES = 3;

export function AtsScorePanel({ result, language, onClose }: Props) {
  const isAr = language === 'ar';
  const headline = TIER_HEADLINE[result.tier];
  // Reuse the existing ai_audit entitlement key — Pro users already have
  // it (it grants the deep AI audit panel), and conceptually "deep fixes"
  // sits in the same value bucket. Avoids adding a new entitlement key
  // for one tiny gate.
  const { granted: deepFixesGranted, openPaywall } = useEntitlement('ai_audit');
  const fixesToShow = deepFixesGranted ? result.fixes : result.fixes.slice(0, FREE_TIER_VISIBLE_FIXES);
  const lockedCount = deepFixesGranted ? 0 : Math.max(0, result.fixes.length - FREE_TIER_VISIBLE_FIXES);

  // Esc closes — same pattern as other editor panels.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Group dimensions by category for the breakdown.
  const grouped: Record<RuleCategory, typeof result.dimensions> = {
    content: [],
    format: [],
    optimization: [],
  };
  for (const d of result.dimensions) grouped[d.category].push(d);

  // Category subtotals rounded independently can disagree with the rounded
  // headline (38+26+28=92 vs a headline of 91). Largest-remainder rounding:
  // floor each subtotal, then hand the leftover points to the categories
  // with the biggest fractional parts so the three ALWAYS sum to the
  // headline total.
  const CATS: RuleCategory[] = ['content', 'format', 'optimization'];
  const rawByCat = CATS.map((c) => grouped[c].reduce((s, d) => s + d.score, 0));
  const displayByCat = rawByCat.map(Math.floor);
  let leftover = result.total - displayByCat.reduce((a, b) => a + b, 0);
  const byFrac = rawByCat
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac);
  for (const { i } of byFrac) {
    if (leftover <= 0) break;
    displayByCat[i] += 1;
    leftover -= 1;
  }

  // Tier-driven ring color for the big score circle.
  const ringColor =
    result.tier === 'green' ? 'text-emerald-500' : result.tier === 'amber' ? 'text-amber-500' : 'text-rose-500';

  return (
    <div
      className="fixed inset-0 z-110 flex justify-end bg-black/40 backdrop-blur-[2px]"
      dir={isAr ? 'rtl' : 'ltr'}
      onClick={onClose}
    >
      <div
        className="flex w-full max-w-md flex-col overflow-hidden bg-card shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <h2 className="text-base font-extrabold text-foreground">
            {isAr ? 'تقييم ATS' : 'ATS Readiness'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-muted-foreground hover:bg-muted"
            title={isAr ? 'إغلاق (Esc)' : 'Close (Esc)'}
          >
            ✕
          </button>
        </div>

        {/* Scrollable body */}
        <div className="flex-1 overflow-y-auto p-4">
          {/* Big score */}
          <div className="mb-5 flex items-center gap-4 rounded-2xl border border-border bg-muted/30 p-4">
            <div className="relative h-20 w-20 shrink-0">
              <svg viewBox="0 0 36 36" className={`h-full w-full ${ringColor}`}>
                <path
                  className="text-slate-200 dark:text-white/10"
                  stroke="currentColor"
                  strokeWidth="3"
                  fill="none"
                  d="M18 2 a 16 16 0 0 1 0 32 a 16 16 0 0 1 0 -32"
                />
                <path
                  stroke="currentColor"
                  strokeWidth="3"
                  fill="none"
                  strokeLinecap="round"
                  strokeDasharray={`${result.total}, 100`}
                  d="M18 2 a 16 16 0 0 1 0 32 a 16 16 0 0 1 0 -32"
                />
              </svg>
              <span className="absolute inset-0 flex items-center justify-center text-xl font-extrabold text-foreground" dir="ltr">
                {result.total}
              </span>
            </div>
            <div className="min-w-0">
              <p className="text-sm font-bold text-foreground">
                <span className="me-1">{headline.emoji}</span>
                {isAr ? headline.ar : headline.en}
              </p>
              <p className="mt-1 text-[11px] text-muted-foreground">
                {isAr
                  ? 'النتيجة بتتحدّث مع كل تعديل · ١٢ معيار محسوب فوراً'
                  : '12 deterministic checks · updates live as you edit'}
              </p>
            </div>
          </div>

          {/* Top fixes — first FREE_TIER_VISIBLE_FIXES open to everyone;
              the rest blurred with a Pro upgrade CTA. The deepFixesGranted
              check reads the existing ai_audit entitlement so we don't add
              a new feature key for a single gating decision. */}
          {result.fixes.length > 0 && (
            <section className="mb-5">
              <h3 className="mb-2 text-xs font-extrabold uppercase tracking-wide text-muted-foreground">
                {isAr ? `🎯 إصلاحات مرتّبة حسب الأثر (${result.fixes.length})` : `🎯 Top Fixes (${result.fixes.length})`}
              </h3>
              <ul className="space-y-2">
                {fixesToShow.map((f, i) => (
                  <li
                    key={i}
                    className={`flex items-start gap-2 rounded-lg border p-2.5 text-xs ${SEVERITY_TONE[f.severity]}`}
                  >
                    <span
                      className="inline-flex h-6 min-w-10 items-center justify-center rounded bg-white px-1.5 text-[11px] font-bold text-foreground shadow-sm dark:bg-black/40"
                      dir="ltr"
                    >
                      +{f.points}
                    </span>
                    <span className="flex-1 leading-relaxed">
                      {isAr ? f.labelAr : f.labelEn}
                    </span>
                  </li>
                ))}
              </ul>

              {/* Pro upgrade CTA — only when the user has more fixes than
                  the Free tier shows. Blurred preview of one locked fix
                  to telegraph "there's more here." */}
              {lockedCount > 0 && (
                <div className="mt-3 overflow-hidden rounded-xl border border-cvteal-300 bg-gradient-to-br from-cvteal-50 to-amber-50 dark:border-cvteal-900/60 dark:from-cvteal-950/40 dark:to-amber-950/30">
                  <div className="relative">
                    {/* Blurred peek of the next fix so the locked content
                        looks real, not just an empty box. */}
                    <div className="select-none px-3 pt-3 opacity-40 blur-[2px]">
                      <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50/70 p-2.5 text-xs text-amber-900 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100">
                        <span className="inline-flex h-6 min-w-10 items-center justify-center rounded bg-white px-1.5 text-[11px] font-bold text-foreground shadow-sm dark:bg-black/40">
                          +{result.fixes[FREE_TIER_VISIBLE_FIXES]?.points ?? 4}
                        </span>
                        <span className="flex-1 leading-relaxed">
                          {isAr ? result.fixes[FREE_TIER_VISIBLE_FIXES]?.labelAr : result.fixes[FREE_TIER_VISIBLE_FIXES]?.labelEn}
                        </span>
                      </div>
                    </div>
                    {/* Overlay CTA */}
                    <div className="px-4 py-3 text-center">
                      <p className="mb-1 text-sm font-extrabold text-cvteal-900 dark:text-cvteal-200">
                        🔓 {isAr ? `+${lockedCount} إصلاح إضافي مع Pro` : `+${lockedCount} more fixes with Pro`}
                      </p>
                      <p className="mb-3 text-[11px] leading-relaxed text-foreground/70">
                        {isAr
                          ? 'افتح كل التحليل المفصّل + AI rewriting + premium templates'
                          : 'Unlock the full breakdown + AI rewriting + premium templates'}
                      </p>
                      <button
                        type="button"
                        onClick={openPaywall}
                        className="rounded-lg bg-gradient-to-l from-cvteal-600 to-cvteal-700 px-4 py-2 text-xs font-bold text-white shadow-sm hover:from-cvteal-700 hover:to-cvteal-800"
                      >
                        {isAr ? 'ترقية إلى Pro ←' : 'Upgrade to Pro →'}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Breakdown by category */}
          <section className="space-y-4">
            <h3 className="text-xs font-extrabold uppercase tracking-wide text-muted-foreground">
              {isAr ? '📊 التفاصيل' : '📊 Breakdown'}
            </h3>
            {CATS.map((cat, ci) => {
              const items = grouped[cat];
              const max = items.reduce((s, d) => s + d.weight, 0);
              return (
                <div key={cat} className="rounded-lg border border-border bg-background/60 p-3">
                  <div className="mb-2 flex items-center justify-between text-xs">
                    <span className="font-bold text-foreground">
                      {isAr ? CATEGORY_LABELS[cat].ar : CATEGORY_LABELS[cat].en}
                    </span>
                    <span className="tabular-nums text-muted-foreground" dir="ltr">
                      {displayByCat[ci]} / {max}
                    </span>
                  </div>
                  <ul className="space-y-1.5">
                    {items.map((d) => (
                      <li key={d.id} className="text-[11px]">
                        <div className="mb-0.5 flex items-center justify-between gap-2">
                          <span className="text-foreground/90">
                            {isAr ? d.nameAr : d.nameEn}
                          </span>
                          <span className="tabular-nums text-muted-foreground" dir="ltr">
                            {Math.round(d.score)} / {d.weight}
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                          <div
                            className={`h-full transition-all ${
                              d.pct >= 80 ? 'bg-emerald-500' : d.pct >= 50 ? 'bg-amber-500' : 'bg-rose-500'
                            }`}
                            style={{ width: `${d.pct}%` }}
                          />
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </section>

          {/* Disclaimer — important for honesty + legal */}
          <p className="mt-5 text-[10px] leading-relaxed text-muted-foreground">
            {isAr
              ? 'هذا تقييم تقديري لجاهزية الـ ATS بناءً على معايير عامة. كل نظام توظيف فعلي (Workday, Taleo, Greenhouse…) له قواعده الخاصة، فاعتبر الرقم مؤشّراً مفيداً وليس قاعدة مطلقة.'
              : 'This is an estimated ATS readiness score based on industry-standard signals. Real ATS platforms (Workday, Taleo, Greenhouse…) each have their own rules — treat this as a useful indicator, not a hard guarantee.'}
          </p>
        </div>
      </div>
    </div>
  );
}
