'use client';

/**
 * ATS JD Match panel — paste a job description, see how well the CV aligns.
 *
 * UX mirrors AuditPanel + CoverLetterPanel: toolbar button → modal with JD
 * textarea → Analyze → score hero + matched/missing keywords + per-section
 * coverage + bilingual advice.
 *
 * Distinct from Audit (no JD) and Cover Letter (uses JD for writing). Here
 * the JD is the central input — the comparison engine.
 */

import React, { useEffect, useState } from 'react';
import { useEditor } from '@/lib/cv-v2/editor/store';
import { cvV2AtsMatch, type AtsMatchOutput } from '@/lib/cv-v2/ai/client';
import { trackAi } from '@/lib/cv-v2/analytics';
import { useEntitlement } from '@/lib/cv-v2/entitlements/use-entitlement';
import { PanelTriggerButton } from './PanelTriggerButton';
import { AtsMatchIcon } from './panel-icons';

export function AtsMatchPanel() {
  const profile = useEditor((s) => s.profile);
  const language = useEditor((s) => s.language);
  const setJdHighlight = useEditor((s) => s.setJdHighlight);
  const isAr = language === 'ar';
  const { allowed, openPaywall } = useEntitlement('ai_ats_match');

  const [open, setOpen] = useState(false);
  const [jd, setJd] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<AtsMatchOutput | null>(null);

  // Closing the modal only HIDES it — the at-a-glance scorecard (jdHighlight)
  // survives so the user can consult matched/missing terms while editing. The
  // banner in LivePreview is independently dismissible (which also restores the
  // watermark notice). A fresh analysis still resets stale state in run().
  const close = () => {
    setOpen(false);
  };

  // Phase 24 a11y: global Escape closes modal — but not while an analysis is
  // in flight (closing would silently discard the run).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, busy]);

  // Matched/missing terms are language-specific. When the editor language flips
  // after a result exists, the scorecard would be stale — clear it (and the
  // local result) so a mismatched-language scorecard can't linger.
  useEffect(() => {
    if (result) {
      setResult(null);
      setJdHighlight(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language]);

  const run = async () => {
    if (jd.trim().length < 20) {
      setErr(isAr ? 'الرجاء لصق نص وظيفة كامل (20 حرفاً على الأقل).' : 'Paste a full job description (at least 20 characters).');
      return;
    }
    setBusy(true);
    setErr(null);
    setResult(null);
    setJdHighlight(null);
    try {
      const out = await cvV2AtsMatch({
        jobDescription: jd,
        jdLanguage: 'auto',
        cvJobTitleEn: profile.jobTitle.en,
        cvJobTitleAr: profile.jobTitle.ar,
        cvSummary: [profile.summary.en, profile.summary.ar].filter(Boolean).join(' / '),
        cvSkills: profile.skills
          .map((s) => [s.name.en, s.name.ar].filter(Boolean).join(' / '))
          .filter(Boolean)
          .slice(0, 40),
        cvExperiences: profile.experiences.slice(0, 8).map((e) => ({
          jobTitle: [e.jobTitle.en, e.jobTitle.ar].filter(Boolean).join(' / '),
          company: [e.company.en, e.company.ar].filter(Boolean).join(' / '),
          responsibilities: e.responsibilities
            .map((r) => [r.en, r.ar].filter(Boolean).join(' / '))
            .filter(Boolean),
        })),
      });
      // Defensive: the AI gateway's fallback (OpenAI-compatible) path can return
      // shape-invalid output on a total Zod-validation failure, so coerce the
      // arrays and drop any keyword lacking a string `term` before use (a missing
      // term would crash dedupe/render). Also normalize `importance` to a valid
      // enum — a missing/invalid one makes sortByImportance produce NaN (mis-
      // ordered chips) and forces every chip into the muted style branch.
      const normImp = (v: unknown): 'high' | 'medium' | 'low' =>
        v === 'high' || v === 'medium' || v === 'low' ? v : 'medium';
      out.matched = (Array.isArray(out.matched) ? out.matched : [])
        .filter((m) => typeof m?.term === 'string')
        .map((m) => ({ ...m, importance: normImp(m.importance) }));
      out.missing = (Array.isArray(out.missing) ? out.missing : [])
        .filter((m) => typeof m?.term === 'string')
        .map((m) => ({ ...m, importance: normImp(m.importance) }));
      out.sectionCoverage = Array.isArray(out.sectionCoverage) ? out.sectionCoverage : [];
      // The model sometimes repeats a term (e.g. once as high, once as medium).
      // De-duplicate by lowercased term so chips don't collide on React keys and
      // the matched/missing counts (shown here and in LivePreview) aren't inflated.
      const dedupeKw = <T extends { term: string }>(arr: T[]): T[] =>
        Array.from(new Map(arr.map((m) => [m.term.toLowerCase(), m])).values());
      out.matched = dedupeKw(out.matched);
      out.missing = dedupeKw(out.missing);
      setResult(out);
      // Push matched/missing keywords into the editor store so other surfaces
      // can read them without threading the data through props.
      setJdHighlight({
        matched: out.matched.map((m) => m.term),
        missing: out.missing.map((m) => m.term),
      });
      trackAi('cv_v2_ats_match_run', {
        score: out.matchScore,
        matched: out.matched.length,
        missing: out.missing.length,
      });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PanelTriggerButton
        panelId="jd-match"
        onClick={() => (allowed ? setOpen(true) : openPaywall())}
        icon={<AtsMatchIcon />}
        label={isAr ? 'مطابقة الوظيفة' : 'JD Match'}
        description={
          allowed
            ? isAr ? 'مطابقة السيرة مع وصف الوظيفة' : 'Match CV vs. job description'
            : isAr ? 'مدى ملاءمة سيرتك للوظيفة + الكلمات الناقصة — متاحة في Pro' : 'See how your CV fits a job + what keywords are missing — Pro'
        }
        allowed={allowed}
        isAr={isAr}
        tone="analyze"
      />

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => { if (!busy) close(); }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="ats-title"
        >
          <div
            className="h-full max-h-[100dvh] w-full overflow-y-auto rounded-none bg-card shadow-xl sm:h-auto sm:max-h-[90dvh] sm:max-w-3xl sm:rounded-lg"
            onClick={(e) => e.stopPropagation()}
            dir={isAr ? 'rtl' : 'ltr'}
          >
            <div className="flex items-center justify-between border-b px-5 py-3">
              <h2 id="ats-title" className="text-lg font-bold text-foreground">
                {isAr ? 'مطابقة السيرة مع الوظيفة' : 'JD Match Analyzer'}
              </h2>
              <button
                type="button"
                onClick={() => { if (!busy) close(); }}
                disabled={busy}
                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
              >
                ✕
              </button>
            </div>

            <div className="space-y-4 p-5">
              <div className="space-y-1">
                <label htmlFor="jd-match-input" className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {isAr ? 'الوصف الوظيفي' : 'Job description'}
                </label>
                <textarea
                  id="jd-match-input"
                  value={jd}
                  onChange={(e) => setJd(e.target.value)}
                  placeholder={
                    isAr
                      ? 'الصق نص الوظيفة هنا — يدعم العربية والإنجليزية.'
                      : 'Paste the full job description here — supports Arabic and English.'
                  }
                  rows={6}
                  className="w-full rounded border border-input bg-muted px-2 py-1 text-sm text-foreground placeholder:text-muted-foreground/70 focus:border-blue-500 focus:bg-card focus:outline-none"
                />
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-muted-foreground">
                    {jd.length} {isAr ? 'حرف' : 'chars'}
                  </span>
                  <button
                    type="button"
                    onClick={run}
                    disabled={busy || jd.trim().length < 20}
                    className="rounded bg-cvteal-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-cvteal-700 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {busy ? (isAr ? 'جارٍ التحليل…' : 'Analyzing…') : isAr ? '🎯 تحليل' : '🎯 Analyze'}
                  </button>
                </div>
              </div>

              {err && (
                <p className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
                  {err}
                </p>
              )}

              {result && (
                <div className="space-y-4 border-t pt-4">
                  <MatchHero score={result.matchScore} isAr={isAr} />
                  <SectionCoverage list={result.sectionCoverage} isAr={isAr} />
                  <KeywordLists matched={result.matched} missing={result.missing} isAr={isAr} />
                  <AdviceBox advice={isAr ? result.adviceAr : result.adviceEn} isAr={isAr} />
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** Recruiter-recommended minimum keyword-match rate before applying. */
const ATS_TARGET = 70;

function MatchHero({ score, isAr }: { score: number; isAr: boolean }) {
  const tier =
    score >= 75
      ? { label: isAr ? 'مطابقة قوية' : 'Strong match', text: 'text-emerald-700 dark:text-emerald-400' }
      : score >= 50
      ? { label: isAr ? 'مطابقة متوسطة' : 'Partial match', text: 'text-yellow-700 dark:text-yellow-400' }
      : { label: isAr ? 'مطابقة ضعيفة' : 'Weak match', text: 'text-red-700 dark:text-red-400' };
  return (
    <div className="flex items-center justify-between rounded border bg-muted px-5 py-4">
      <div>
        <p className="text-xs uppercase tracking-wide text-muted-foreground">
          {isAr ? 'نسبة المطابقة' : 'Match score'}
        </p>
        <p className={`text-5xl font-bold ${tier.text}`}>
          {score}
          <span className="text-2xl">%</span>
        </p>
        <p className={`mt-1 text-sm font-semibold ${tier.text}`}>{tier.label}</p>
        {/* Recruiter-recommended target band. Industry guidance (Jobscan et al.)
            is to clear ~70% keyword match before applying — surfacing the gap
            turns the score into an actionable goal, not just a number. */}
        <p className="mt-1 text-[11px] text-muted-foreground">
          {score >= ATS_TARGET
            ? isAr
              ? `✓ تجاوزت الحد الموصى به (${ATS_TARGET}%)`
              : `✓ Above the recommended ${ATS_TARGET}% target`
            : isAr
            ? `يتبقّى ${ATS_TARGET - score}% للوصول للحد الموصى به (${ATS_TARGET}%)`
            : `${ATS_TARGET - score}% to go to reach the recommended ${ATS_TARGET}%`}
        </p>
      </div>
      <div className="relative h-24 w-24">
        <svg viewBox="0 0 36 36" className="h-24 w-24 -rotate-90">
          <circle cx="18" cy="18" r="15.9" fill="none" className="stroke-border" strokeWidth="3" />
          <circle
            cx="18"
            cy="18"
            r="15.9"
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
            strokeDasharray={`${score} 100`}
            className={tier.text}
          />
        </svg>
      </div>
    </div>
  );
}

function SectionCoverage({ list, isAr }: { list: AtsMatchOutput['sectionCoverage']; isAr: boolean }) {
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-bold text-foreground">
        {isAr ? 'تغطية الأقسام' : 'Section coverage'}
      </h3>
      {list.map((s) => (
        <div key={s.name} className="space-y-1">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-foreground">{isAr ? s.nameAr || s.name : s.name}</span>
            <span className="font-mono text-muted-foreground">{s.coverage}%</span>
          </div>
          <div className="h-2 w-full rounded-full bg-muted">
            <div
              className={`h-2 rounded-full ${
                s.coverage >= 75 ? 'bg-emerald-500' : s.coverage >= 50 ? 'bg-yellow-500' : 'bg-red-500'
              }`}
              style={{ width: `${s.coverage}%` }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

function KeywordLists({
  matched,
  missing,
  isAr,
}: {
  matched: AtsMatchOutput['matched'];
  missing: AtsMatchOutput['missing'];
  isAr: boolean;
}) {
  const sortByImportance = (a: AtsMatchOutput['missing'][0], b: AtsMatchOutput['missing'][0]) =>
    ({ high: 0, medium: 1, low: 2 }[a.importance] - { high: 0, medium: 1, low: 2 }[b.importance]);
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div>
        <h3 className="mb-1 text-sm font-bold text-emerald-700 dark:text-emerald-400">
          ✓ {isAr ? `كلمات مطابقة (${matched.length})` : `Matched (${matched.length})`}
        </h3>
        <div className="flex flex-wrap gap-1">
          {[...matched].sort(sortByImportance).map((k, i) => (
            <span
              key={`${k.term}-${i}`}
              className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                k.importance === 'high'
                  ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200'
                  : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
              }`}
            >
              {k.term}
            </span>
          ))}
        </div>
      </div>
      <div>
        <h3 className="mb-1 text-sm font-bold text-red-700 dark:text-red-400">
          ✗ {isAr ? `كلمات مفقودة (${missing.length})` : `Missing (${missing.length})`}
        </h3>
        <div className="flex flex-wrap gap-1">
          {[...missing].sort(sortByImportance).map((k, i) => (
            <span
              key={`${k.term}-${i}`}
              className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                k.importance === 'high'
                  ? 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200'
                  : k.importance === 'medium'
                  ? 'bg-yellow-100 text-yellow-800 dark:bg-amber-900/40 dark:text-amber-200'
                  : 'bg-muted text-foreground'
              }`}
            >
              {k.term}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

function AdviceBox({ advice, isAr }: { advice: string; isAr: boolean }) {
  return (
    <div className="rounded border border-cvteal-100 bg-cvteal-50/50 p-3 dark:border-cvteal-500/30 dark:bg-cvteal-900/15">
      <h3 className="mb-1 text-sm font-bold text-cvteal-800 dark:text-cvteal-200">
        💡 {isAr ? 'كيف تسد الفجوة' : 'How to close the gap'}
      </h3>
      <p className="text-sm leading-relaxed text-foreground whitespace-pre-line">{advice}</p>
    </div>
  );
}
