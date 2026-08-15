'use client';

/**
 * Resume Audit panel — surfaces an AI quality score + actionable suggestions.
 *
 * UX: button in the toolbar → click → modal overlay with score + dimensions +
 * suggestions. The audit runs on-demand only (no auto-trigger) — each run
 * costs an AI call, and the user explicitly asks for it.
 */

import React, { useEffect, useState } from 'react';
import { useEditor } from '@/lib/cv-v2/editor/store';
import { cvV2AuditResume, type AuditOutput } from '@/lib/cv-v2/ai/client';
import { trackAi } from '@/lib/cv-v2/analytics';
import { useEntitlement } from '@/lib/cv-v2/entitlements/use-entitlement';
import { PanelTriggerButton } from './PanelTriggerButton';
import { AuditIcon } from './panel-icons';

export function AuditPanel() {
  const profile = useEditor((s) => s.profile);
  const language = useEditor((s) => s.language);
  const { allowed, openPaywall } = useEntitlement('ai_audit');

  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<AuditOutput | null>(null);

  const isAr = language === 'ar';

  // Phase 24 a11y: Escape closes modal from anywhere in the page — but not
  // while an audit is in flight (closing would silently discard the run).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy]);

  const run = async () => {
    // Phase 0 paywall: Free tier doesn't include audit. Surface the upgrade
    // modal instead of running the AI call (and silently failing later).
    if (!allowed) {
      openPaywall();
      return;
    }
    setBusy(true);
    setErr(null);
    setResult(null); // clear the previous result so a failed re-run doesn't show stale data
    setOpen(true);
    try {
      const out = await cvV2AuditResume({
        fullNameEn: profile.fullName.en,
        fullNameAr: profile.fullName.ar,
        jobTitleEn: profile.jobTitle.en,
        jobTitleAr: profile.jobTitle.ar,
        summaryEn: profile.summary.en,
        summaryAr: profile.summary.ar,
        experiences: profile.experiences.slice(0, 8).map((e) => ({
          jobTitleEn: e.jobTitle.en,
          jobTitleAr: e.jobTitle.ar,
          companyEn: e.company.en,
          companyAr: e.company.ar,
          startDate: e.startDate,
          endDate: e.endDate,
          responsibilitiesEn: e.responsibilities.map((r) => r.en).filter(Boolean),
          responsibilitiesAr: e.responsibilities.map((r) => r.ar).filter(Boolean),
        })),
        skillCount: profile.skills.length,
        educationCount: profile.education.length,
        hasPhoto: Boolean(profile.photoUrl),
        hasContact: Boolean(profile.contact.email || profile.contact.phone),
      });
      setResult(out);
      trackAi('cv_v2_audit_run', { score: out.overallScore, dimensions: out.dimensions.length });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PanelTriggerButton
        panelId="audit"
        onClick={run}
        icon={<AuditIcon />}
        label={isAr ? 'تقييم السيرة' : 'Audit CV'}
        description={
          allowed
            ? isAr ? 'تقييم جودة السيرة الذاتية ونقاط للتحسين' : 'Score your CV + actionable suggestions'
            : isAr ? 'احصل على تقييم مفصّل لسيرتك — متاحة في خطة Pro' : 'Detailed CV scoring — available on Pro'
        }
        allowed={allowed}
        isAr={isAr}
        tone="ai"
        busy={busy}
      />

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => { if (!busy) setOpen(false); }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="audit-title"
        >
          <div
            className="h-full max-h-[100dvh] w-full overflow-y-auto rounded-none bg-card shadow-xl sm:h-auto sm:max-h-[90dvh] sm:max-w-2xl sm:rounded-lg"
            onClick={(e) => e.stopPropagation()}
            dir={isAr ? 'rtl' : 'ltr'}
          >
            <div className="flex items-center justify-between border-b px-5 py-3">
              <h2 id="audit-title" className="text-lg font-bold text-foreground">
                {isAr ? 'تقييم السيرة الذاتية' : 'Resume Audit'}
              </h2>
              <button
                type="button"
                onClick={() => { if (!busy) setOpen(false); }}
                disabled={busy}
                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
              >
                ✕
              </button>
            </div>

            <div className="p-5">
              {busy && (
                <div className="flex flex-col items-center gap-3 py-12">
                  <div className="h-8 w-8 animate-spin rounded-full border-2 border-cvteal-300 border-t-cvteal-600" />
                  <p className="text-sm text-muted-foreground">
                    {isAr ? 'جارٍ تحليل السيرة الذاتية…' : 'Analyzing your CV…'}
                  </p>
                </div>
              )}

              {err && (
                <p className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
                  {err}
                </p>
              )}

              {result && !busy && (
                <div className="space-y-5">
                  <ScoreHero score={result.overallScore} isAr={isAr} />
                  <Dimensions dims={result.dimensions} isAr={isAr} />
                  <Suggestions list={result.suggestions} isAr={isAr} />
                  <button
                    type="button"
                    onClick={run}
                    className="w-full rounded border border-cvteal-300 bg-cvteal-50 py-2 text-sm font-semibold text-cvteal-700 hover:bg-cvteal-100 dark:border-cvteal-500/60 dark:bg-cvteal-900/30 dark:text-cvteal-300 dark:hover:bg-cvteal-900/50"
                  >
                    {isAr ? '↻ تشغيل التقييم مرة أخرى' : '↻ Run audit again'}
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

function ScoreHero({ score, isAr }: { score: number; isAr: boolean }) {
  const tier =
    score >= 80
      ? { label: isAr ? 'ممتاز' : 'Excellent', color: 'bg-emerald-500', text: 'text-emerald-700 dark:text-emerald-400' }
      : score >= 60
      ? { label: isAr ? 'جيد' : 'Good', color: 'bg-yellow-500', text: 'text-yellow-700 dark:text-yellow-400' }
      : { label: isAr ? 'يحتاج تحسين' : 'Needs work', color: 'bg-red-500', text: 'text-red-700 dark:text-red-400' };
  return (
    <div className="flex items-center justify-between rounded border bg-muted px-5 py-4">
      <div>
        <p className="text-xs uppercase tracking-wide text-muted-foreground">
          {isAr ? 'الدرجة الإجمالية' : 'Overall score'}
        </p>
        <p className={`text-5xl font-bold ${tier.text}`}>{score}<span className="text-2xl">/100</span></p>
        <p className={`mt-1 text-sm font-semibold ${tier.text}`}>{tier.label}</p>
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

function Dimensions({ dims, isAr }: { dims: AuditOutput['dimensions']; isAr: boolean }) {
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-bold text-foreground">
        {isAr ? 'تفاصيل الأبعاد' : 'By dimension'}
      </h3>
      {dims.map((d) => (
        <div key={d.name} className="space-y-1">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-foreground">{isAr ? d.nameAr || d.name : d.name}</span>
            <span className="font-mono text-muted-foreground">{d.score}/100</span>
          </div>
          <div className="h-2 w-full rounded-full bg-muted">
            <div
              className={`h-2 rounded-full ${
                d.score >= 80 ? 'bg-emerald-500' : d.score >= 60 ? 'bg-yellow-500' : 'bg-red-500'
              }`}
              style={{ width: `${d.score}%` }}
            />
          </div>
          <p className="text-[11px] text-muted-foreground">{isAr ? d.commentAr || d.comment : d.comment}</p>
        </div>
      ))}
    </div>
  );
}

function Suggestions({ list, isAr }: { list: AuditOutput['suggestions']; isAr: boolean }) {
  const sorted = [...list].sort((a, b) => a.priority - b.priority);
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-bold text-foreground">
        {isAr ? 'أولويات التحسين' : 'Top improvements'}
      </h3>
      <ol className="space-y-2">
        {sorted.map((s, i) => (
          <li key={i} className="flex gap-3 rounded border border-cvteal-100 bg-cvteal-50/40 p-3 dark:border-cvteal-500/30 dark:bg-cvteal-900/15">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-cvteal-600 text-xs font-bold text-white">
              {s.priority}
            </span>
            <p className="text-sm text-foreground">{isAr ? s.textAr : s.textEn}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}
