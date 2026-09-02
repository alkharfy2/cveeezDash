'use client';

/**
 * Cover Letter generator panel.
 *
 * UX: toolbar button → modal with optional JD + tone + target company →
 * generate → bilingual side-by-side result with copy-to-clipboard buttons.
 *
 * We don't persist the cover letter (yet). It's a one-shot output the user
 * copies into Word/email. If users use it heavily we'll add a saved
 * cover-letter document type — for now, MVP.
 */

import React, { useEffect, useState } from 'react';
import { useEditor } from '@/lib/cv-v2/editor/store';
import { PanelTriggerButton } from './PanelTriggerButton';
import { CoverLetterIcon } from './panel-icons';
import { useAuth } from '@/contexts/auth-provider';
import {
  saveCoverLetter,
  newCoverLetterId,
  type CoverLetterDoc,
} from '@/services/cv-v2-cover-letters';
import {
  cvV2GenerateCoverLetter,
  type CoverLetterInput,
  type CoverLetterOutput,
} from '@/lib/cv-v2/ai/client';
import { trackAi } from '@/lib/cv-v2/analytics';
import { useEntitlement } from '@/lib/cv-v2/entitlements/use-entitlement';

type Tone = CoverLetterInput['tone'];

export function CoverLetterPanel() {
  const profile = useEditor((s) => s.profile);
  const language = useEditor((s) => s.language);
  // A letter is stored under the CV it was written for, so the save needs the
  // document id — not the author's uid, which the server derives from the token.
  const docId = useEditor((s) => s.document.id);
  const { user } = useAuth();
  const { allowed, openPaywall } = useEntitlement('ai_cover_letter');
  // Saving cover letters to the cloud is a gated feature — Free tier can
  // generate + download but not persist. openPaywall() when not allowed.
  const { allowed: canSave, openPaywall: openSavePaywall } = useEntitlement('cover_letter_save');
  const [savedId, setSavedId] = useState<string | null>(null);
  // Preserve the ORIGINAL creation time across updates: set on the first save
  // and reused on every subsequent update so we never clobber createdAt.
  const [savedCreatedAt, setSavedCreatedAt] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  // Per-language PDF download state (server-rendered via Chromium).
  const [downloadingPdf, setDownloadingPdf] = useState<'ar' | 'en' | null>(null);

  const [open, setOpen] = useState(false);
  const [jd, setJd] = useState('');
  const [companyEn, setCompanyEn] = useState('');
  const [companyAr, setCompanyAr] = useState('');
  const [tone, setTone] = useState<Tone>('formal');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<CoverLetterOutput | null>(null);
  const [copied, setCopied] = useState<'en' | 'ar' | null>(null);

  const isAr = language === 'ar';

  // Phase 24 a11y: global Escape closes modal — but not while the letter is
  // being generated (closing would silently discard the run).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy]);

  const yearsOfExperience = (() => {
    // Collect [startYear, endYear] intervals and merge overlaps before summing,
    // so two concurrent roles (e.g. full-time + a parallel consultancy, both
    // 2018–2022) count as 4 calendar years, not 8. Un-merged summing inflated
    // the figure injected into the cover-letter prompt.
    const intervals: Array<[number, number]> = [];
    for (const e of profile.experiences) {
      const startY = parseInt((e.startDate || '').slice(0, 4), 10);
      const endY = e.isCurrent
        ? new Date().getFullYear()
        : parseInt((e.endDate || '').slice(0, 4), 10);
      if (!isNaN(startY) && !isNaN(endY) && endY >= startY) intervals.push([startY, endY]);
    }
    if (!intervals.length) return undefined;
    intervals.sort((a, b) => a[0] - b[0]);
    let total = 0;
    let [curStart, curEnd] = intervals[0];
    for (let i = 1; i < intervals.length; i++) {
      const [s, e] = intervals[i];
      if (s <= curEnd) {
        curEnd = Math.max(curEnd, e);
      } else {
        total += curEnd - curStart;
        [curStart, curEnd] = [s, e];
      }
    }
    total += curEnd - curStart;
    return total > 0 ? total : undefined;
  })();

  const generate = async () => {
    setBusy(true);
    setErr(null);
    setResult(null);
    try {
      const out = await cvV2GenerateCoverLetter({
        fullNameEn: profile.fullName.en,
        fullNameAr: profile.fullName.ar,
        jobTitleEn: profile.jobTitle.en,
        jobTitleAr: profile.jobTitle.ar,
        yearsOfExperience,
        topSkills: profile.skills.slice(0, 10).map((s) => s.name.en || s.name.ar).filter(Boolean),
        experiences: profile.experiences.slice(0, 3).map((e) => ({
          jobTitle: e.jobTitle.en || e.jobTitle.ar,
          company: e.company.en || e.company.ar,
          topAccomplishments: e.responsibilities.slice(0, 3).map((r) => r.en || r.ar).filter(Boolean),
        })),
        targetCompanyEn: companyEn || undefined,
        targetCompanyAr: companyAr || undefined,
        jobDescription: jd || undefined,
        tone,
      });
      setResult(out);
      trackAi('cv_v2_cover_letter_generated', { tone, hasJD: Boolean(jd) });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const saveToCloud = async () => {
    if (!user || !result) return;
    // Gated feature — Free tier can't persist cover letters.
    if (!canSave) {
      openSavePaywall();
      return;
    }
    setSaveStatus('saving');
    try {
      const id = savedId ?? newCoverLetterId();
      const now = new Date().toISOString();
      // Keep the original createdAt on update; stamp it now on first save.
      const createdAt = savedCreatedAt ?? now;
      const letter: CoverLetterDoc = {
        id,
        userId: user.uid,
        targetCompany: { ar: companyAr, en: companyEn },
        jobDescriptionSnippet: jd.slice(0, 200),
        tone,
        letterAr: result.letterAr,
        letterEn: result.letterEn,
        createdAt,
        updatedAt: now,
      };
      await saveCoverLetter(docId, letter);
      setSavedId(id);
      setSavedCreatedAt(createdAt);
      setSaveStatus('saved');
      setTimeout(() => setSaveStatus('idle'), 1800);
    } catch {
      setSaveStatus('error');
      setTimeout(() => setSaveStatus('idle'), 2500);
    }
  };

  // Server-rendered PDF download (Chromium) — fixes Arabic shaping and the
  // watermark is decided server-side from the caller's entitlement. Mirrors
  // Toolbar.performDownload: token → POST → blob → anchor download.
  const downloadPdf = async (pdfLanguage: 'ar' | 'en') => {
    if (!user || !result || downloadingPdf) return;
    setDownloadingPdf(pdfLanguage);
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/cv-v2/export-cover-letter', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          profile,
          letter: pdfLanguage === 'ar' ? result.letterAr : result.letterEn,
          language: pdfLanguage,
          targetCompany: { ar: companyAr, en: companyEn },
        }),
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody?.detail || errBody?.error || `HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = window.document.createElement('a');
      a.href = url;
      a.download = `cover-letter-${pdfLanguage}-${(companyEn || 'general').replace(/[^a-zA-Z0-9-]/g, '-').toLowerCase()}.pdf`;
      window.document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setDownloadingPdf(null);
    }
  };

  const copy = async (lang: 'en' | 'ar') => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(lang === 'en' ? result.letterEn : result.letterAr);
      setCopied(lang);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      // clipboard can be blocked — fall through silently
    }
  };

  const canGenerate = Boolean(profile.jobTitle.en || profile.jobTitle.ar);

  return (
    <>
      <PanelTriggerButton
        panelId="cover-letter"
        onClick={() => (allowed ? setOpen(true) : openPaywall())}
        icon={<CoverLetterIcon />}
        label={isAr ? 'رسالة تقديم' : 'Cover letter'}
        description={
          allowed
            ? isAr ? 'AI بيكتبلك رسالة تقديم احترافية في ثواني' : 'AI drafts a tailored cover letter in seconds'
            : isAr ? 'رسالة تقديم احترافية بالـ AI — متاحة في خطة Pro' : 'AI cover letters — available on Pro'
        }
        allowed={allowed}
        isAr={isAr}
        tone="ai"
      />

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => { if (!busy) setOpen(false); }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="cl-title"
        >
          <div
            className="h-full max-h-[100dvh] w-full overflow-y-auto rounded-none bg-card shadow-xl sm:h-auto sm:max-h-[90dvh] sm:max-w-4xl sm:rounded-lg"
            onClick={(e) => e.stopPropagation()}
            dir={isAr ? 'rtl' : 'ltr'}
          >
            <div className="flex items-center justify-between border-b px-5 py-3">
              <h2 id="cl-title" className="text-lg font-bold text-foreground">
                {isAr ? 'توليد رسالة تقديم' : 'Cover Letter Generator'}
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

            <div className="space-y-4 p-5">
              {/* Inputs */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    {isAr ? 'الشركة (عربي)' : 'Target company (Arabic)'}
                  </label>
                  <input
                    dir="rtl"
                    value={companyAr}
                    onChange={(e) => setCompanyAr(e.target.value)}
                    placeholder={isAr ? 'مثل: شركة الاتصالات' : 'e.g. شركة الاتصالات'}
                    className="w-full rounded border border-input bg-muted px-2 py-1 text-sm text-foreground placeholder:text-muted-foreground/70 focus:border-blue-500 focus:bg-card focus:outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    {isAr ? 'الشركة (إنجليزي)' : 'Target company (English)'}
                  </label>
                  <input
                    dir="ltr"
                    value={companyEn}
                    onChange={(e) => setCompanyEn(e.target.value)}
                    placeholder="e.g. STC, Aramco"
                    className="w-full rounded border border-input bg-muted px-2 py-1 text-sm text-foreground placeholder:text-muted-foreground/70 focus:border-blue-500 focus:bg-card focus:outline-none"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {isAr ? 'الوصف الوظيفي (اختياري)' : 'Job description (optional)'}
                </label>
                <textarea
                  value={jd}
                  onChange={(e) => setJd(e.target.value)}
                  placeholder={
                    isAr
                      ? 'الصق نص الوظيفة هنا. الذكاء الاصطناعي سيوائم الرسالة معه.'
                      : 'Paste the job posting here. The AI will tailor the letter to it.'
                  }
                  rows={4}
                  className="w-full rounded border border-input bg-muted px-2 py-1 text-sm text-foreground placeholder:text-muted-foreground/70 focus:border-blue-500 focus:bg-card focus:outline-none"
                />
              </div>

              <div className="flex items-center gap-3">
                <label className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {isAr ? 'النبرة' : 'Tone'}
                </label>
                <select
                  value={tone}
                  onChange={(e) => setTone(e.target.value as Tone)}
                  className="rounded border border-input bg-card px-2 py-1 text-sm"
                >
                  <option value="formal">{isAr ? 'رسمي' : 'Formal'}</option>
                  <option value="enthusiastic">{isAr ? 'حماسي' : 'Enthusiastic'}</option>
                  <option value="concise">{isAr ? 'مختصر' : 'Concise'}</option>
                </select>
                <button
                  type="button"
                  onClick={generate}
                  disabled={busy || !canGenerate}
                  className="ms-auto rounded bg-cvteal-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-cvteal-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {busy
                    ? (isAr ? 'جارٍ التوليد…' : 'Generating…')
                    : (isAr ? '✨ توليد' : '✨ Generate')}
                </button>
              </div>

              {/* In-modal progress — long AI calls (~up to a minute) need a
                  visible activity cue, not just a button label, or the panel
                  reads as frozen. */}
              {busy && (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex items-center gap-3 rounded-lg border border-border bg-muted/50 p-3 text-sm text-muted-foreground"
                >
                  <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-cvteal-500 border-t-transparent" aria-hidden="true" />
                  {isAr ? 'بيكتب رسالتك… ممكن ياخد لحد دقيقة.' : 'Writing your letter… this can take up to a minute.'}
                </div>
              )}

              {err && (
                <p className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
                  {err}
                </p>
              )}

              {/* Result */}
              {result && (
                <>
                <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-3">
                  {user && (
                    <button
                      type="button"
                      onClick={saveToCloud}
                      disabled={saveStatus === 'saving'}
                      className={`rounded border px-3 py-1 text-xs font-semibold disabled:opacity-50 ${
                        saveStatus === 'saved'
                          ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300'
                          : saveStatus === 'error'
                          ? 'border-red-300 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300'
                          : 'border-cvteal-300 bg-cvteal-50 text-cvteal-700 hover:bg-cvteal-100 dark:border-cvteal-500/60 dark:bg-cvteal-900/30 dark:text-cvteal-300 dark:hover:bg-cvteal-900/50'
                      }`}
                    >
                      {saveStatus === 'saving'
                        ? (isAr ? 'جارٍ الحفظ…' : 'Saving…')
                        : saveStatus === 'saved'
                        ? (isAr ? '✓ تم الحفظ' : '✓ Saved')
                        : saveStatus === 'error'
                        ? (isAr ? 'فشل الحفظ' : 'Save failed')
                        : !canSave
                        ? (isAr ? '🔒 حفظ' : '🔒 Save')
                        : savedId
                        ? (isAr ? '💾 تحديث' : '💾 Update')
                        : (isAr ? '💾 حفظ' : '💾 Save')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => downloadPdf('en')}
                    disabled={downloadingPdf !== null || !user}
                    title={!user ? (isAr ? 'سجّل الدخول للتحميل' : 'Sign in to download') : undefined}
                    className="rounded border border-blue-300 bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-blue-900/60 dark:bg-blue-950/40 dark:text-blue-300 dark:hover:bg-blue-900/50"
                  >
                    {downloadingPdf === 'en'
                      ? (isAr ? 'جارٍ التجهيز…' : 'Preparing…')
                      : (isAr ? 'تحميل PDF (EN)' : 'Download PDF (EN)')}
                  </button>
                  <button
                    type="button"
                    onClick={() => downloadPdf('ar')}
                    disabled={downloadingPdf !== null || !user}
                    title={!user ? (isAr ? 'سجّل الدخول للتحميل' : 'Sign in to download') : undefined}
                    className="rounded border border-blue-300 bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-blue-900/60 dark:bg-blue-950/40 dark:text-blue-300 dark:hover:bg-blue-900/50"
                  >
                    {downloadingPdf === 'ar'
                      ? (isAr ? 'جارٍ التجهيز…' : 'Preparing…')
                      : (isAr ? 'تحميل PDF (AR)' : 'Download PDF (AR)')}
                  </button>
                </div>
                {!user && (
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    {isAr ? 'سجّل الدخول لتحميل الخطاب PDF.' : 'Sign in to download the letter as PDF.'}
                  </p>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 border-t pt-4">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                        العربية
                      </span>
                      <button
                        type="button"
                        onClick={() => copy('ar')}
                        className="rounded border border-input bg-card px-2 py-0.5 text-[10px] font-semibold text-foreground hover:bg-muted"
                      >
                        {copied === 'ar' ? '✓' : isAr ? 'نسخ' : 'Copy AR'}
                      </button>
                    </div>
                    <textarea
                      dir="rtl"
                      value={result.letterAr}
                      onChange={(e) => setResult({ ...result, letterAr: e.target.value })}
                      rows={14}
                      className="w-full rounded border border-border bg-muted p-2 text-sm leading-relaxed focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                        English
                      </span>
                      <button
                        type="button"
                        onClick={() => copy('en')}
                        className="rounded border border-input bg-card px-2 py-0.5 text-[10px] font-semibold text-foreground hover:bg-muted"
                      >
                        {copied === 'en' ? '✓' : isAr ? 'نسخ' : 'Copy EN'}
                      </button>
                    </div>
                    <textarea
                      dir="ltr"
                      value={result.letterEn}
                      onChange={(e) => setResult({ ...result, letterEn: e.target.value })}
                      rows={14}
                      className="w-full rounded border border-border bg-muted p-2 text-sm leading-relaxed focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
