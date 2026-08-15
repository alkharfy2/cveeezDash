'use client';

/**
 * cveeez 2.0 — Editor (Phase 9 unified-cards layout + Phase 20 mobile).
 *
 * Desktop (≥md): two-column side-by-side (50% form / 50% live preview).
 * Mobile (<md):  stacked with a top tab toggle that flips between
 *                "Edit" and "Preview" — both columns can't fit side-by-side
 *                on a phone without truncating to uselessness.
 */

import React, { Suspense, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Toolbar } from './Toolbar';
import { BlocksForm } from './BlocksForm';
import { WizardForm } from './WizardForm';
import { LivePreview } from './LivePreview';
import { CompletenessMeter } from './CompletenessMeter';
import { ErrorBoundary } from './ErrorBoundary';
import { useEditor, useHydrateEditor } from '@/lib/cv-v2/editor/store';
import { useFirestoreSync, useSyncHydrationStore } from '@/lib/cv-v2/editor/sync';
import { useAutoSnapshot } from '@/lib/cv-v2/editor/auto-snapshot';
import { useHydrateEntitlement } from '@/lib/cv-v2/entitlements/use-entitlement';
import { KeyboardShortcutsModal } from './KeyboardShortcutsModal';
import { BottomToolbar } from './BottomToolbar';
import { AiToolsSheet } from './AiToolsSheet';
import { AtsModeToggle } from './AtsModeToggle';
import { TemplatesPanel } from './TemplatesPanel';
import { PenIcon, PreviewIcon } from './icons';
import { trackCustomEvent } from '@/lib/meta-pixel';
import { useIsMobile } from '@/hooks/use-media-query';
import type { PresetId } from '@/lib/cv-v2';

function EditorInner() {
  // ?id=docId in the URL means "load this CV from Firestore and auto-save to it".
  // Absent = anonymous draft mode (localStorage only).
  const searchParams = useSearchParams();
  const docId = searchParams.get('id');

  useHydrateEditor();         // localStorage fallback (works without auth)
  useFirestoreSync(docId);    // Firestore sync when authenticated; debounced auto-save
  useAutoSnapshot();          // Phase 36 — periodic version snapshots every 5min of active editing
  useHydrateEntitlement();    // Phase 37 — subscribe to user's tier + per-feature gates

  // Phase 1 — apply onboarding wizard selections from /cv-v2/start (?lang/?preset
  // /?start). Gated on the sync HYDRATION signal instead of a fixed timer: the
  // old 60ms setTimeout raced the async Firestore load, so a signed-in user's
  // (or a custom template's) late hydration could overwrite the template they
  // just chose — "I pick a form + language but the editor opens on a different
  // one". Applying strictly AFTER hydration guarantees the chosen preset wins,
  // and never clobbers a real saved CV (we only apply a preset when there is no
  // ?id, i.e. a fresh onboarding doc). Runs exactly once via appliedOnboardingRef.
  const loadPreset = useEditor((s) => s.loadPreset);
  const setLanguage = useEditor((s) => s.setLanguage);
  const isAr = useEditor((s) => s.language) === 'ar';
  const hydrated = useSyncHydrationStore((s) => s.hydrated);
  const appliedOnboardingRef = useRef(false);
  useEffect(() => {
    if (!hydrated || appliedOnboardingRef.current) return;
    const qLang = searchParams.get('lang');
    const qPreset = searchParams.get('preset');
    const qStart = searchParams.get('start');
    appliedOnboardingRef.current = true; // one-shot, even if there's nothing to do
    if (!qLang && !qPreset && !qStart) return;

    if (qLang === 'ar' || qLang === 'en') setLanguage(qLang);
    // 'bilingual' isn't a side-by-side render mode (that's Phase 3). It's a
    // workflow: write one language, let AI translate the other. We open in
    // Arabic (GCC default) and force the onboarding banner to re-show so the
    // user is told about the ⇋ translate button instead of silently falling
    // back with no explanation.
    if (qLang === 'bilingual') {
      setLanguage('ar');
      try {
        localStorage.removeItem('cv-v2/onboarding-dismissed');
      } catch {
        /* ignore */
      }
      // The banner's one-shot mount effect already ran (it mounts before this
      // hydration-gated effect), so clearing the LS key alone never re-shows
      // it in-session. The event tells the mounted banner to show itself NOW.
      window.dispatchEvent(new CustomEvent('cvv2:show-onboarding'));
    }
    // Only apply the onboarding preset to a FRESH doc (no specific CV requested)
    // so we never overwrite the design of a saved CV opened via ?id.
    if (qPreset && !docId) loadPreset(qPreset as PresetId);
    // Auto-open the Import panel when the wizard sent the user here via
    // "Upload PDF" / "Import from LinkedIn". The panel honors the pdf_import
    // entitlement (Free users hit the paywall immediately, which is fine).
    if (qStart === 'pdf' || qStart === 'linkedin') {
      window.dispatchEvent(new CustomEvent('cv-v2-open-import-panel'));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated]);

  // Funnel: fire a one-shot "started editing" signal so we can see, per ad,
  // how many people who picked a template actually reached the builder.
  useEffect(() => {
    trackCustomEvent('CVEdited', { from: 'editor' });
  }, []);

  // Mobile gets the step-by-step wizard, desktop the two-column blocks list.
  // We render only ONE (not both behind CSS) to avoid double-mounting every
  // BlockCard + a second DndContext. Guarded by `mounted` so SSR + first client
  // paint always render BlocksForm (its own dnd hydration guard handles it),
  // then we swap to the wizard on phones after mount — no hydration mismatch.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const isMobileForm = useIsMobile();
  const useWizard = mounted && isMobileForm;

  // Mobile tab toggle — only used below the md breakpoint via the
  // `md:hidden` / `md:flex` class pair. Desktop ignores this state entirely.
  const [mobileTab, setMobileTab] = useState<'edit' | 'preview'>('edit');
  // Fullscreen preview — hides the edit panel and gives the PDF the full
  // width (driven by the BottomToolbar fullscreen button).
  const [previewFullscreen, setPreviewFullscreen] = useState(false);

  // The global MobileBottomNav hides itself inside the editor (focused
  // editing mode), so the editor owns the full dynamic viewport height.
  return (
    <div data-fullbleed-page className="flex h-dvh flex-col bg-muted">
      <Toolbar />

      {/* Mobile control row: Edit/Preview segmented + AI tools sheet +
          language toggle — ONE row of chrome instead of the old three. */}
      <div className={`flex flex-wrap items-center gap-1.5 border-b border-border bg-card px-2 py-1.5 md:hidden ${previewFullscreen ? 'hidden' : ''}`} dir={isAr ? 'rtl' : 'ltr'}>
        {/* On narrow phones the toggle takes its own full-width row and the AI
            + language controls wrap below it — so nothing overlaps at ≤384px.
            From sm+ (roomy phones) all three share one row. */}
        <div className="flex min-w-0 grow basis-full gap-1 rounded-xl bg-muted p-1 sm:basis-0" role="group" aria-label={isAr ? 'تبديل التعديل/المعاينة' : 'Edit / Preview toggle'}>
          <button
            type="button"
            onClick={() => setMobileTab('edit')}
            aria-pressed={mobileTab === 'edit'}
            className={`flex min-h-[36px] flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 text-sm font-bold transition ${
              mobileTab === 'edit'
                ? 'bg-card text-cvteal-700 shadow-sm dark:text-cvteal-300'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <PenIcon className="h-4 w-4" />
            {isAr ? 'تعديل' : 'Edit'}
          </button>
          <button
            type="button"
            onClick={() => setMobileTab('preview')}
            aria-pressed={mobileTab === 'preview'}
            className={`flex min-h-[36px] flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 text-sm font-bold transition ${
              mobileTab === 'preview'
                ? 'bg-card text-cvteal-700 shadow-sm dark:text-cvteal-300'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <PreviewIcon className="h-4 w-4" />
            {isAr ? 'معاينة' : 'Preview'}
          </button>
        </div>

        {/* Every AI tool, named + described, in one bottom sheet. */}
        <AiToolsSheet />

        {/* ATS Mode toggle — was desktop-only (unreachable below lg), so a
            mobile user could never produce an ATS-safe export. */}
        <AtsModeToggle />

        {/* Compact CV-language toggle */}
        <div className="flex shrink-0 rounded-xl bg-muted p-1" role="group" aria-label={isAr ? 'لغة السيرة' : 'CV language'}>
          <button
            type="button"
            aria-pressed={isAr}
            aria-label="العربية"
            className={`min-h-[36px] rounded-lg px-2.5 text-sm font-bold transition ${
              isAr ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground'
            }`}
            onClick={() => setLanguage('ar')}
          >
            ع
          </button>
          <button
            type="button"
            aria-pressed={!isAr}
            aria-label="English"
            className={`min-h-[36px] rounded-lg px-2.5 text-sm font-bold transition ${
              !isAr ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground'
            }`}
            onClick={() => setLanguage('en')}
          >
            EN
          </button>
        </div>
      </div>

      <div className="flex flex-1 flex-col overflow-hidden md:flex-row">
        {/* LEFT — per-block cards. Hidden when previewing fullscreen.
            BUG FIX 2026-05-26 (real device): the section needs `flex-1` on
            mobile so it expands to fill the remaining height after the
            Toolbar + tab-toggle stripe. Without it the section was sized to
            its content (the inner flex-1 overflow-y-auto then had zero
            available height to scroll within), so the form felt frozen on
            phones — you could see the first ~3 sections and nothing scrolled.
            On md+ we revert to `flex-none` + the explicit `w-1/2` so the
            side-by-side desktop layout is unchanged. */}
        <section
          className={`flex-col border-border bg-muted md:border-e md:min-w-0 ${
            previewFullscreen ? 'hidden' : `md:w-1/2 md:flex md:flex-none ${mobileTab === 'edit' ? 'flex flex-1 min-h-0' : 'hidden'}`
          }`}
        >
          <div className="flex-1 overflow-y-auto p-4">
            {/* PremiumShowcase was removed here: the ✨ AI-tools sheet now
                lists every tool with a name + description + PRO badge, so a
                second full-screen promo card before the form was pure noise
                on a phone. */}
            {/* The mobile wizard shows its own step progress + next-field guidance,
                so the completeness ring here would be a confusing second progress
                indicator (13% ring next to the 14% step bar). Show it only in the
                desktop blocks view. */}
            {!useWizard && <CompletenessMeter />}
            {/* Mobile = guided step-by-step wizard (converts far better on a
                phone). Desktop = the full two-column blocks list. Only one
                renders at a time (see `useWizard` above). */}
            {useWizard ? (
              <ErrorBoundary label="wizard-form">
                <WizardForm onPreview={() => setMobileTab('preview')} />
              </ErrorBoundary>
            ) : (
              <ErrorBoundary label="blocks-form">
                <BlocksForm />
              </ErrorBoundary>
            )}
          </div>
        </section>

        {/* RIGHT — live preview + floating formatting bar over it only.
            Same flex-1 + min-h-0 treatment as the edit section so the
            preview pane gets the full mobile viewport height when active. */}
        <section
          className={`relative flex-col bg-card md:min-w-0 ${
            previewFullscreen
              ? 'flex flex-1 min-h-0 w-full'
              : `md:w-1/2 md:flex md:flex-none ${mobileTab === 'preview' ? 'flex flex-1 min-h-0' : 'hidden'}`
          }`}
        >
          {/* Mobile design bar — lives WITH the preview so users restyle the
              CV while looking at it (template / font / size / spacing /
              colors, all labeled). Desktop keeps the floating bar below. */}
          {!previewFullscreen && (
            // relative z-30: the LivePreview scales the CV sheet with a CSS
            // transform, which creates its own stacking context. Without a
            // higher z here the design-bar popovers (Templates / Font / Size /
            // Spacing / Color) open DOWNWARD but render BEHIND the CV sheet.
            // z-30 lifts the whole bar (and its popovers) above the preview.
            <div className="relative z-30 border-b border-border bg-card px-2 py-1.5 md:hidden" dir={isAr ? 'rtl' : 'ltr'}>
              <BottomToolbar
                fullscreen={previewFullscreen}
                onToggleFullscreen={() => setPreviewFullscreen((v) => !v)}
                openDirection="down"
                showFullscreen={false}
              />
            </div>
          )}
          <ErrorBoundary label="live-preview">
            <LivePreview />
          </ErrorBoundary>

          {/* Jobseeker-style: a floating pill bar hovering over the preview
              pane only (not spanning the form panel). Desktop only — on mobile
              the design controls live in the top design bar under the tab
              toggle (reachable from both Edit and Preview). */}
          <div className="pointer-events-none absolute inset-x-0 bottom-3 z-30 hidden justify-center px-3 md:flex">
            <div className="pointer-events-auto w-full max-w-2xl">
              <BottomToolbar
                fullscreen={previewFullscreen}
                onToggleFullscreen={() => setPreviewFullscreen((v) => !v)}
              />
            </div>
          </div>
        </section>
      </div>

      {/* Headless templates host — always mounted at the editor root (outside
          the tab-gated panes) so a programmatic "pick a template" (from the
          start-options banner or the Pro-template paywall) opens a centered
          modal that's reachable on BOTH the Edit and Preview mobile tabs. The
          dropdown pill instances in the toolbars still handle direct clicks. */}
      <TemplatesPanel headless />

      {/* Paywall modal — rendered once at the editor level so any gated
          feature anywhere in the editor can trigger it. */}

      {/* Keyboard shortcut cheat-sheet — triggered globally via '?'. */}
      <KeyboardShortcutsModal />
    </div>
  );
}

export default function EditorPage() {
  return (
    <Suspense
      // Neutral spinner — no text, so the pre-hydration fallback is never
      // English-only for an Arabic-first audience.
      fallback={
        <div className="flex h-dvh items-center justify-center bg-muted" role="status">
          <div
            className="h-8 w-8 animate-spin rounded-full border-4 border-cvteal-200 border-t-cvteal-600 dark:border-cvteal-900 dark:border-t-cvteal-400"
            aria-hidden
          />
        </div>
      }
    >
      <EditorInner />
    </Suspense>
  );
}
