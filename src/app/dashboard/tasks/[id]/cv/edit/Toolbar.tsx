'use client';

/**
 * Editor top bar — slim, dark, Jobseeker-style.
 *
 * Holds only the high-level actions: back to "My CVs", the editable document
 * title + autosave cloud, undo/redo, a compact language toggle, a kebab "⋮"
 * overflow menu (AI tools / public / share / reset / shortcuts), and the
 * primary Download button.
 *
 * All theme/formatting controls (font, size, spacing, color, templates) live
 * in the BottomToolbar now — this bar stays clean.
 */

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/contexts/auth-provider';
import { useEditor, useEditorUndoRedo } from '@/lib/cv-v2/editor/store';
import { saveNow } from '@/lib/cv-v2/editor/sync';
import { SaveStatusBadge } from './SaveStatusBadge';
import { AtsScoreBadge } from './AtsScoreBadge';
import { AtsModeToggle } from './AtsModeToggle';
import { DocxDownloadButton } from './DocxDownloadButton';
import { pickBilingual, dominantBilingualLang, isBilingualEmpty } from '@/lib/cv-v2/schema/bilingual';
import type { BilingualText } from '@/lib/cv-v2/schema/bilingual';
import { AuditPanel } from './AuditPanel';
import { CoverLetterPanel } from './CoverLetterPanel';
import { AtsMatchPanel } from './AtsMatchPanel';
import { ImportPdfPanel } from './ImportPdfPanel';
import { ImportTextPanel } from './ImportTextPanel';
import { EnrichPanel } from './EnrichPanel';
import { CommandEditPanel } from './CommandEditPanel';
import { MenaWarningsPanel } from './MenaWarningsPanel';
import { QualityCheckPanel } from './QualityCheckPanel';
import { VersionHistoryPanel } from './VersionHistoryPanel';
import { SharePanel } from './SharePanel';
import { ErrorBoundary } from './ErrorBoundary';
import { UndoIcon, RedoIcon, ResetIcon, DownloadIcon, BackIcon, KebabIcon } from './icons';
import { trackInitiateCheckout } from '@/lib/meta-pixel';
import { useToast } from '@/hooks/use-toast';
import { saveVersion, newVersionId } from '@/services/cv-v2-versions';

export function Toolbar() {
  const presetId = useEditor((s) => s.document.preset);
  const language = useEditor((s) => s.language);
  const profile = useEditor((s) => s.profile);
  const document = useEditor((s) => s.document);
  const atsMode = useEditor((s) => s.atsMode);
  const docTitle = useEditor((s) => s.document.title);

  const isPublic = useEditor((s) => Boolean(s.document.isPublic));
  const { user } = useAuth();

  const setLanguage = useEditor((s) => s.setLanguage);
  const setDocumentField = useEditor((s) => s.setDocumentField);
  const reset = useEditor((s) => s.reset);

  const { undo, redo, canUndo, canRedo } = useEditorUndoRedo();

  // One overflow menu per breakpoint (each kebab anchors its own dropdown);
  // 'm' = mobile row kebab, 'd' = desktop row kebab, null = closed.
  const [menuOpen, setMenuOpen] = useState<null | 'm' | 'd'>(null);
  const [downloading, setDownloading] = useState(false);
  // Two modals share the download click flow: GuestSignup for anonymous
  // users (the editor is public, but downloads require an account) and
  // DownloadLimit for signed-in Free users who burned their 3 lifetime
  // exports. Both are presentational — actual state changes happen
  // server-side via /api/cv-v2/render-pdf.
  const [guestPromptOpen, setGuestPromptOpen] = useState(false);
  const [limitModal, setLimitModal] = useState<{ open: boolean; used: number; limit: number }>({
    open: false,
    used: 0,
    limit: 3,
  });
  // Shown when a Free user tries to export a PAID (Pro) template. Replaces the
  // old silent redirect to /cv-v2/pricing that looked like "the English UI
  // requires a subscription".
  const [templateLockedOpen, setTemplateLockedOpen] = useState(false);
  // 50 EGP single-CV unlock (the cheap, no-AI, no-subscription path).
  const [unlockBusy, setUnlockBusy] = useState(false);
  // Mixed-language download guard — replaces a blocking, unstyled, RTL-blind
  // browser confirm() with a designed modal (set when the chosen language
  // differs from the CV's dominant language; null = hidden).
  const [langGuard, setLangGuard] = useState<{ dominant: 'ar' | 'en'; chosen: 'ar' | 'en' } | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const isAr = language === 'ar';
  const { toast } = useToast();

  // Reset is destructive and (intentionally) not undoable via Ctrl+Z — so for
  // signed-in users we first write the pre-reset state to Version History as a
  // recoverable checkpoint, then reset, then tell them where to find it. Guests
  // (no uid / no doc id) can't snapshot to Firestore, so the confirm modal is
  // their only guard (unchanged).
  const handleReset = async () => {
    /**
     * Did the checkpoint actually land?
     *
     * The toast below promised "you can restore the previous version" no matter
     * what happened above it — and the save it depends on was rejected by
     * firestore.rules on every single attempt, so that promise was never once
     * true. A moderator reset the editor, read that they were covered, and had
     * lost the work outright. Saving now works, but a failed save must never
     * again be reported as a successful one.
     */
    let checkpointed = false;
    if (user?.uid && document.id) {
      try {
        await saveVersion(user.uid, document.id, {
          id: newVersionId(),
          label: `${isAr ? 'قبل إعادة الضبط' : 'Before reset'} · ${new Date().toLocaleString(isAr ? 'ar-EG' : 'en-GB')}`,
          profile,
          document,
          source: 'manual',
        });
        checkpointed = true;
      } catch {
        // Best-effort — never block the reset over a failed checkpoint.
      }
    }
    reset();
    setResetOpen(false);
    if (user?.uid && document.id) {
      toast(
        checkpointed
          ? {
              title: isAr ? 'تمت إعادة الضبط' : 'Editor reset',
              description: isAr
                ? 'تقدر تسترجع النسخة القديمة من سجل النسخ.'
                : 'You can restore the previous version from Version History.',
            }
          : {
              variant: 'destructive',
              title: isAr ? 'تمت إعادة الضبط بدون نسخة احتياطية' : 'Reset without a checkpoint',
              description: isAr
                ? 'مقدرناش نحفظ نسخة قبل إعادة الضبط — النسخة القديمة مش موجودة في السجل.'
                : 'The pre-reset snapshot could not be saved — there is nothing to restore.',
            },
      );
    }
  };

  // Watermark is decided SERVER-SIDE from the entitlement; the client no
  // longer passes it. (Kept only for the advisory banner in LivePreview.)

  // Keyboard shortcuts: Ctrl/Cmd+Z undo, +Shift+Z / Y redo, +S save.
  // Matched on e.code (physical key) not e.key — under an Arabic keyboard
  // layout e.key is 'ئ'/'س'/'غ', so key-based matching left the shortcuts
  // dead for the primary audience.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const insideTextField = tag === 'INPUT' || tag === 'TEXTAREA' || (e.target as HTMLElement | null)?.isContentEditable;
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      if (e.code === 'KeyS') {
        e.preventDefault();
        if (user?.uid) saveNow(user.uid);
        return;
      }
      if (insideTextField) return;
      if (e.code === 'KeyZ' && !e.shiftKey) { e.preventDefault(); undo(); }
      else if ((e.code === 'KeyZ' && e.shiftKey) || e.code === 'KeyY') { e.preventDefault(); redo(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo, user]);

  // Export filename — computed from the language ACTUALLY printed (the
  // langGuard modal can pick the other language than the UI one), so the
  // saved file never claims "-ar" while containing the English CV.
  const buildFileName = (fileLang: 'ar' | 'en', ext: 'pdf' | 'docx') => {
    const name = pickBilingual(profile.fullName, fileLang) || 'CV';
    const safeName = name.replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s+/g, '-');
    return `${safeName || 'cv'}-${presetId}-${fileLang}.${ext}`;
  };

  // Passive mixed-language advisory: across the key fields, count how many have
  // the CHOSEN-language side filled vs the OTHER side. If the chosen side is
  // clearly thinner, the user is about to download a CV that's mostly the other
  // language — surface a small hint (not a gate; the langGuard confirm below
  // still handles the actual click). Reuses the bilingual helpers.
  const otherLang: 'ar' | 'en' = isAr ? 'en' : 'ar';
  const keyFields: (BilingualText | undefined)[] = [
    profile.fullName,
    profile.jobTitle,
    profile.summary,
    ...profile.experiences.map((e) => e.jobTitle),
    ...profile.education.map((ed) => ed.degree),
  ];
  // Only weigh fields that have SOME content (skip blank-both fields so an
  // empty CV doesn't trip the hint). A side is "filled" when picking that
  // language with no cross-fallback returns text — implemented via the
  // chosen/other sides of the bilingual object.
  let chosenFilled = 0;
  let otherFilled = 0;
  for (const f of keyFields) {
    if (!f || isBilingualEmpty(f)) continue;
    if (f[language]?.trim()) chosenFilled += 1;
    if (f[otherLang]?.trim()) otherFilled += 1;
  }
  // "Clearly lower" = chosen side has under half the other side's fill count,
  // and the other side has a meaningful amount (≥2) so a 0-vs-1 case is ignored.
  const showLangHint = otherFilled >= 2 && chosenFilled * 2 < otherFilled;

  // Download = ask the server to print the SAME tree via Chromium (correct
  // Arabic + server-authoritative watermark). No client react-pdf anymore.
  // Performs the actual PDF render+download for an explicit language.
  const performDownload = async (pdfLanguage: 'ar' | 'en') => {
    if (!user) {
      setGuestPromptOpen(true);
      return;
    }
    setDownloading(true);
    try {
      // Downloading is an EXPLICIT action, so it materializes the CV even in a
      // scratch session that hasn't earned a document yet (see
      // mayPersistDocument in editor/sync.ts). Without this the user would
      // download a PDF of a CV that never appears in My CVs, and the
      // server-side per-CV unlock check would have no document to verify
      // against. Best-effort: a save failure must not block the download.
      try {
        await saveNow(user.uid);
      } catch {
        /* the save badge surfaces its own error — don't block the export */
      }
      const token = await user.getIdToken();
      const res = await fetch('/api/cv-v2/render-pdf', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        // Forward atsMode so the server-rendered PDF matches what the
        // user sees in the live preview (visual mode by default; ATS
        // text-fallback when the user toggled the toolbar pill ON).
        // cvDocId lets the server honor a 50 EGP single-CV unlock for this CV.
        body: JSON.stringify({ profile, document, language: pdfLanguage, atsMode, cvDocId: document.id }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (res.status === 403 && err?.error === 'template_locked') {
          // Designed modal with clear choices — NOT a silent hard redirect.
          // This gate keys on the CV's template (preset.paid), never on the UI
          // language, so it now reads consistently in both Arabic and English.
          setTemplateLockedOpen(true);
          return;
        }
        // Free-tier lifetime download cap hit — show the upgrade modal
        // with the exact "used/limit" numbers from the server so the
        // copy reads "3 of 3 used" not a vague "you're out."
        if (res.status === 402 && err?.error === 'free_download_limit_exceeded') {
          setLimitModal({
            open: true,
            used: Number(err.used) || 3,
            limit: Number(err.limit) || 3,
          });
          return;
        }
        throw new Error(err?.detail || err?.error || `HTTP ${res.status}`);
      }
      const fileName = buildFileName(pdfLanguage, 'pdf');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = window.document.createElement('a');
      a.href = url;
      a.download = fileName;
      window.document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast({
        title: isAr ? '✓ تم تنزيل الـ PDF' : '✓ PDF downloaded',
        description: fileName,
      });
    } catch (e) {
      toast({
        variant: 'destructive',
        title: isAr ? 'تعذّر تجهيز الـ PDF' : 'Could not generate the PDF',
        description: e instanceof Error ? e.message : 'unknown',
      });
    } finally {
      setDownloading(false);
    }
  };

  // Buy the 50 EGP single-CV unlock → clean PDF + unlimited downloads for THIS
  // CV, no subscription, no AI. Redirects to Kashier; the webhook writes the
  // unlock and the next download comes out clean.
  const handleUnlockCv = async () => {
    if (!user) { setGuestPromptOpen(true); return; }
    if (unlockBusy) return;
    setUnlockBusy(true);
    try {
      const token = await user.getIdToken();
      trackInitiateCheckout(
        [{ id: document.id, name: 'single-cv-unlock', price: 49, quantity: 1 }],
        49,
        'EGP',
      );
      const res = await fetch('/api/cv-v2/per-cv-unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ cvDocId: document.id }),
      });
      const d = await res.json().catch(() => ({}));
      if (res.ok && d.alreadyUnlocked) {
        setLimitModal((s) => ({ ...s, open: false }));
        toast({ title: isAr ? '✓ هذا الـ CV مفتوح بالفعل' : '✓ This CV is already unlocked' });
        void performDownload(language);
        return;
      }
      if (res.ok && d.paymentUrl) {
        window.location.href = d.paymentUrl;
        return;
      }
      throw new Error(d?.error || `HTTP ${res.status}`);
    } catch (e) {
      toast({
        variant: 'destructive',
        title: isAr ? 'تعذّر بدء الدفع' : 'Could not start payment',
        description: e instanceof Error ? e.message : 'unknown',
      });
    } finally {
      setUnlockBusy(false);
    }
  };

  const handleDownload = async () => {
    if (downloading) return;
    // Guest UX: don't redirect blindly — the user spent 10+ minutes building
    // this CV; the GuestSignupPromptModal explains what happens next.
    if (!user) {
      setGuestPromptOpen(true);
      return;
    }
    /**
     * The DOCUMENT's language decides, not the interface's.
     *
     * This printed `language` — the editor's UI language, which is Arabic for
     * every Arabic-speaking moderator. On an English order it produced a
     * fully-translated ARABIC PDF while the preview beside it showed English:
     * the client would have received a CV in the wrong language, and the one
     * rule this renderer is built on is that the screen and the file cannot
     * disagree.
     *
     * The dominant-language guard did not catch it. After the AI rewrite the
     * profile carries BOTH sides of every field, so there is no dominant
     * language to compare against, the guard stays silent, and the mismatch
     * ships quietly. A bilingual profile is exactly when the document's own
     * declared language is the only thing that knows the answer.
     */
    const docLang = document.language;
    const target: 'ar' | 'en' = docLang === 'ar' || docLang === 'en' ? docLang : language;

    // Still ask when the CV's CONTENT leans the other way — that is a real
    // half-translated export and worth a human decision.
    const dominant = dominantBilingualLang(profile);
    if ((dominant === 'ar' || dominant === 'en') && dominant !== target) {
      setLangGuard({ dominant, chosen: target });
      return;
    }
    void performDownload(target);
  };

  // Small icon button, theme-aware (the bar is bg-card in both modes now).
  const iconBtn =
    'flex h-10 w-10 md:h-8 md:w-8 items-center justify-center rounded-lg text-muted-foreground transition hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-30';

  // Overflow menu items, shared by the mobile + desktop kebabs. `mobile`
  // adds the items that lost their inline spot on the phone row (Word,
  // undo/redo, save status).
  const renderMenu = (which: 'm' | 'd') => (
    <>
      <button
        type="button"
        aria-label={isAr ? 'إغلاق' : 'Close'}
        onClick={() => setMenuOpen(null)}
        className="fixed inset-0 z-40 cursor-default bg-transparent"
      />
      <div
        className="absolute inset-e-0 top-11 z-50 w-64 animate-scale-in space-y-1 rounded-2xl border border-border bg-popover p-2 text-popover-foreground shadow-xl"
        dir={isAr ? 'rtl' : 'ltr'}
        role="menu"
      >
        {which === 'm' && (
          <>
            {/* Autosave status — passive info row (no inline spot on phones). */}
            <div className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5">
              <span className="text-xs font-semibold text-muted-foreground">{isAr ? 'الحفظ' : 'Saving'}</span>
              <SaveStatusBadge />
            </div>
            <div className="flex items-center gap-1 px-1">
              <button
                type="button"
                onClick={undo}
                disabled={!canUndo}
                className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg border border-border text-sm font-semibold text-foreground transition hover:bg-muted disabled:opacity-30"
              >
                <UndoIcon className="h-4 w-4" />
                {isAr ? 'تراجع' : 'Undo'}
              </button>
              <button
                type="button"
                onClick={redo}
                disabled={!canRedo}
                className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg border border-border text-sm font-semibold text-foreground transition hover:bg-muted disabled:opacity-30"
              >
                <RedoIcon className="h-4 w-4" />
                {isAr ? 'إعادة' : 'Redo'}
              </button>
            </div>
            <div className="px-1">
              <DocxDownloadButton variant="menu" language={language} profile={profile} document={document} />
            </div>
            <div className="my-1 h-px bg-border" />
          </>
        )}
        {user && (
          <>
            <label className="flex min-h-[44px] cursor-pointer select-none items-center gap-2 rounded-lg px-2 py-1.5 text-sm transition hover:bg-muted">
              <input
                type="checkbox"
                checked={isPublic}
                onChange={(e) => setDocumentField('isPublic', e.target.checked)}
                className="h-4 w-4 accent-cvteal-600"
              />
              {isAr ? 'سيرة عامة (رابط مشاركة)' : 'Public (shareable link)'}
            </label>
            <div className="px-1"><SharePanel /></div>
            <div className="my-1 h-px bg-border" />
          </>
        )}
        {which === 'd' && (
          <button
            type="button"
            onClick={() => {
              setMenuOpen(null);
              window.dispatchEvent(new KeyboardEvent('keydown', { key: '?', shiftKey: true, bubbles: true }));
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start text-sm transition hover:bg-muted"
            role="menuitem"
          >
            <span className="font-mono">?</span>
            {isAr ? 'اختصارات لوحة المفاتيح' : 'Keyboard shortcuts'}
          </button>
        )}
        <button
          type="button"
          onClick={() => { setMenuOpen(null); setResetOpen(true); }}
          className="flex min-h-[44px] w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start text-sm text-rose-600 transition hover:bg-rose-50 md:min-h-0 dark:text-rose-400 dark:hover:bg-rose-950/40"
          role="menuitem"
        >
          <ResetIcon className="h-4 w-4" />
          {isAr ? 'إعادة ضبط' : 'Reset editor'}
        </button>
      </div>
    </>
  );

  return (
    <div className="border-b border-border bg-card text-foreground" dir={isAr ? 'rtl' : 'ltr'}>
      {/* ═══ MOBILE — one calm row: back · title · ATS · download · menu ═══ */}
      <div className="flex items-center gap-1.5 px-2 py-1.5 md:hidden">
        <Link
          href="/cv-v2/my-cvs"
          aria-label={isAr ? 'الرجوع إلى سيراتي' : 'Back to My CVs'}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition hover:bg-muted hover:text-foreground"
        >
          <BackIcon className={`h-5 w-5 ${isAr ? '' : 'rotate-180'}`} />
        </Link>
        <input
          value={docTitle ?? ''}
          onChange={(e) => setDocumentField('title', e.target.value)}
          placeholder={isAr ? 'سيرة بدون عنوان' : 'Untitled CV'}
          aria-label={isAr ? 'عنوان السيرة' : 'CV title'}
          enterKeyHint="done"
          className="h-10 min-w-0 flex-1 truncate rounded-lg border border-transparent bg-transparent px-2 text-start text-sm font-bold text-foreground placeholder:text-muted-foreground/70 transition hover:bg-muted/60 focus:border-border focus:bg-muted/60 focus:outline-none"
        />
        <AtsScoreBadge compact />
        <button
          type="button"
          onClick={handleDownload}
          disabled={downloading}
          className="flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-cvteal-600 px-3 text-sm font-bold text-white shadow-sm transition hover:bg-cvteal-700 active:scale-95 disabled:opacity-60"
        >
          <DownloadIcon className="h-4 w-4" />
          {downloading ? '…' : 'PDF'}
        </button>
        <div className="relative shrink-0">
          <button
            type="button"
            onClick={() => setMenuOpen((v) => (v === 'm' ? null : 'm'))}
            className={iconBtn}
            aria-label={isAr ? 'خيارات' : 'More options'}
            aria-haspopup="menu"
            aria-expanded={menuOpen === 'm'}
          >
            <KebabIcon className="h-4 w-4" />
          </button>
          {menuOpen === 'm' && renderMenu('m')}
        </div>
      </div>

      {/* Mixed-language advisory — full-width slim strip (never truncated). */}
      {showLangHint && (
        <div
          className="flex items-center gap-1.5 border-t border-amber-500/20 bg-amber-500/10 px-3 py-1 text-[11px] font-medium leading-tight text-amber-700 md:hidden dark:text-amber-400"
          role="status"
        >
          <span aria-hidden="true">⚠</span>
          {isAr
            ? `محتوى ${otherLang === 'ar' ? 'العربي' : 'الإنجليزي'} أكتر — راجع قبل التنزيل`
            : `Mostly ${otherLang === 'ar' ? 'Arabic' : 'English'} — review before download`}
        </div>
      )}

      {/* ═══ DESKTOP — download · language · undo/redo · title cluster · menu ═══ */}
      <div className="hidden items-center gap-2 px-4 py-2 md:flex md:flex-wrap">
        <div className="flex flex-col items-start gap-0.5">
          <div className="flex items-stretch gap-px overflow-hidden rounded-xl shadow-sm">
            <button
              type="button"
              onClick={handleDownload}
              disabled={downloading}
              className="flex h-9 items-center gap-1.5 bg-cvteal-600 px-3.5 text-sm font-bold text-white transition hover:bg-cvteal-700 disabled:opacity-60"
            >
              <DownloadIcon className="h-4 w-4" />
              {downloading
                ? (isAr ? 'جارٍ التجهيز…' : 'Preparing…')
                : (isAr ? 'تنزيل PDF' : 'PDF')}
            </button>
            <DocxDownloadButton language={language} profile={profile} document={document} />
          </div>
          {showLangHint && (
            <span
              className="inline-flex max-w-[16rem] items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium leading-tight text-amber-700 dark:text-amber-400"
              role="status"
            >
              <span aria-hidden="true">⚠</span>
              <span className="truncate">
                {isAr
                  ? `محتوى ${otherLang === 'ar' ? 'العربي' : 'الإنجليزي'} أكتر — راجع قبل التنزيل`
                  : `Mostly ${otherLang === 'ar' ? 'Arabic' : 'English'} — review before download`}
              </span>
            </span>
          )}
        </div>

        {/* Compact language toggle */}
        <div className="flex rounded-lg bg-muted p-0.5" role="group" aria-label={isAr ? 'لغة السيرة' : 'CV language'}>
          <button
            type="button"
            aria-pressed={isAr}
            aria-label="العربية"
            className={`h-8 rounded-md px-2.5 text-xs font-bold transition ${
              isAr ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
            }`}
            onClick={() => setLanguage('ar')}
          >
            ع
          </button>
          <button
            type="button"
            aria-pressed={!isAr}
            aria-label="English"
            className={`h-8 rounded-md px-2.5 text-xs font-bold transition ${
              !isAr ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
            }`}
            onClick={() => setLanguage('en')}
          >
            EN
          </button>
        </div>

        {/* Undo / Redo */}
        <div className="flex items-center">
          <button type="button" onClick={undo} disabled={!canUndo} className={iconBtn}
            title={isAr ? 'تراجع (Ctrl/Cmd+Z)' : 'Undo (Ctrl/Cmd+Z)'} aria-label={isAr ? 'تراجع' : 'Undo'}>
            <UndoIcon className="h-4 w-4" />
          </button>
          <button type="button" onClick={redo} disabled={!canRedo} className={iconBtn}
            title={isAr ? 'إعادة (Ctrl/Cmd+Shift+Z)' : 'Redo (Ctrl/Cmd+Shift+Z)'} aria-label={isAr ? 'إعادة' : 'Redo'}>
            <RedoIcon className="h-4 w-4" />
          </button>
        </div>

        {/* Center — editable title + autosave + tier + live ATS cluster. */}
        <div className="flex flex-1 items-center justify-center gap-2 px-2">
          <input
            value={docTitle ?? ''}
            onChange={(e) => setDocumentField('title', e.target.value)}
            placeholder={isAr ? 'سيرة بدون عنوان' : 'Untitled CV'}
            aria-label={isAr ? 'عنوان السيرة' : 'CV title'}
            enterKeyHint="done"
            className="h-8 max-w-[40vw] truncate rounded-md border border-transparent bg-transparent px-2 text-center text-sm font-semibold text-foreground placeholder:text-muted-foreground/70 transition hover:bg-muted/60 focus:border-border focus:bg-muted/60 focus:outline-none"
          />
          <SaveStatusBadge />
          {/* Live ATS score widget — recomputes on every profile/document
              change and slides out a detailed breakdown when clicked.
              Visible from md (not lg): the mobile row is md:hidden, so
              lg-gating left 768–1023px tablets with NO ATS access at all.
              The desktop bar wraps (md:flex-wrap), so no overflow at 768px. */}
          <span className="hidden md:inline-flex"><AtsScoreBadge /></span>
          {/* ATS Mode toggle — visual blocks revert to plain text for strict
              ATS pipelines. */}
          <span className="hidden md:inline-flex"><AtsModeToggle /></span>
        </div>

        {/* Overflow menu */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setMenuOpen((v) => (v === 'd' ? null : 'd'))}
            className={iconBtn}
            aria-label={isAr ? 'خيارات' : 'More options'}
            aria-haspopup="menu"
            aria-expanded={menuOpen === 'd'}
          >
            <KebabIcon className="h-4 w-4" />
          </button>
          {menuOpen === 'd' && renderMenu('d')}
        </div>

        {/* Back to My CVs */}
        <Link
          href="/cv-v2/my-cvs"
          className="flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-sm font-semibold text-muted-foreground transition hover:bg-muted hover:text-foreground"
        >
          {isAr ? 'السير الذاتية' : 'My CVs'}
          <BackIcon className={`h-4 w-4 ${isAr ? '' : 'rotate-180'}`} />
        </Link>
      </div>

      {/* ═══ AI tools strip — ALWAYS mounted (the panels own their dialogs +
          listen for the mobile sheet's open events), but the trigger pills
          render md+ only, so on phones this row collapses to zero height. ═══ */}
      <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-none [&::-webkit-scrollbar]:hidden md:px-4 md:pb-2">
        <ErrorBoundary label="command-edit-panel"><CommandEditPanel /></ErrorBoundary>
        <ErrorBoundary label="enrich-panel"><EnrichPanel /></ErrorBoundary>
        <ErrorBoundary label="quality-check-panel"><QualityCheckPanel /></ErrorBoundary>
        <ErrorBoundary label="mena-warnings-panel"><MenaWarningsPanel /></ErrorBoundary>
        <ErrorBoundary label="audit-panel"><AuditPanel /></ErrorBoundary>
        <ErrorBoundary label="cover-letter-panel"><CoverLetterPanel /></ErrorBoundary>
        <ErrorBoundary label="ats-match-panel"><AtsMatchPanel /></ErrorBoundary>
        <ErrorBoundary label="import-pdf-panel"><ImportPdfPanel /></ErrorBoundary>
        <ErrorBoundary label="import-text-panel"><ImportTextPanel /></ErrorBoundary>
        <ErrorBoundary label="version-history-panel"><VersionHistoryPanel /></ErrorBoundary>
      </div>

      {/* Download gate modals — mounted at the end of the bar so they
          inherit dir naturally + don't get clipped by the bar's overflow.
          State for both is owned by the Toolbar (see handleDownload). */}

      {/* Mixed-language download modal — designed, themed, RTL-aware, with
          explicit choices (replaces an ambiguous OK/Cancel browser confirm). */}
      {langGuard && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          dir={isAr ? 'rtl' : 'ltr'}
          onClick={() => setLangGuard(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-border bg-card p-6 text-foreground shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="mb-2 text-lg font-bold">
              {isAr ? 'لغة السيرة مختلطة' : 'Mixed-language CV'}
            </h3>
            <p className="mb-5 text-sm text-muted-foreground">
              {isAr
                ? `سيرتك مكتوبة ${langGuard.dominant === 'ar' ? 'بالعربي' : 'بالإنجليزي'} في أغلبها. لو نزّلتها ${langGuard.chosen === 'ar' ? 'بالعربي' : 'بالإنجليزي'}، بعض الأقسام هتفضل باللغة التانية. تحب تنزّلها بأنهي لغة؟`
                : `Your CV is mostly ${langGuard.dominant === 'ar' ? 'Arabic' : 'English'}. Downloading in ${langGuard.chosen === 'ar' ? 'Arabic' : 'English'} will leave some sections in the other language. Which language do you want?`}
            </p>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => { const d = langGuard.dominant; setLangGuard(null); void performDownload(d); }}
                className="w-full rounded-lg bg-cvteal-600 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-cvteal-700"
              >
                {isAr
                  ? `نزّلها ${langGuard.dominant === 'ar' ? 'بالعربي' : 'بالإنجليزي'} (موصى به)`
                  : `Download in ${langGuard.dominant === 'ar' ? 'Arabic' : 'English'} (recommended)`}
              </button>
              <button
                type="button"
                onClick={() => { const c = langGuard.chosen; setLangGuard(null); void performDownload(c); }}
                className="w-full rounded-lg border border-border px-4 py-2.5 text-sm font-semibold transition hover:bg-muted"
              >
                {isAr
                  ? `استمر ${langGuard.chosen === 'ar' ? 'بالعربي' : 'بالإنجليزي'} كما هو`
                  : `Keep ${langGuard.chosen === 'ar' ? 'Arabic' : 'English'} as-is`}
              </button>
              <button
                type="button"
                onClick={() => setLangGuard(null)}
                className="w-full rounded-lg px-4 py-2.5 text-sm text-muted-foreground transition hover:bg-muted"
              >
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reset-editor confirmation — designed modal (was a browser confirm). */}
      {resetOpen && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          dir={isAr ? 'rtl' : 'ltr'}
          onClick={() => setResetOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-border bg-card p-6 text-foreground shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="mb-2 text-lg font-bold">{isAr ? 'إعادة ضبط المحرر؟' : 'Reset editor?'}</h3>
            <p className="mb-5 text-sm text-muted-foreground">
              {user?.uid && document.id
                ? isAr
                  ? 'هيرجع المحرر لقالب احترافي جديد. هنحفظ نسخة من شغلك الحالي في سجل النسخ تقدر ترجعلها.'
                  : 'This resets the editor to a fresh classic-professional preset. We’ll save a snapshot of your current work to Version History so you can restore it.'
                : isAr
                  ? 'هيرجع المحرر لقالب احترافي جديد، وتعديلاتك الحالية هتضيع. مش هتقدر تتراجع.'
                  : 'This resets the editor to a fresh classic-professional preset. Your current edits will be lost and this cannot be undone.'}
            </p>
            <div className="flex flex-col gap-2 sm:flex-row-reverse">
              <button
                type="button"
                onClick={handleReset}
                className="w-full rounded-lg bg-rose-600 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-rose-700"
              >
                {isAr ? 'إعادة الضبط' : 'Reset'}
              </button>
              <button
                type="button"
                onClick={() => setResetOpen(false)}
                className="w-full rounded-lg border border-border px-4 py-2.5 text-sm font-semibold transition hover:bg-muted"
              >
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
