'use client';

/**
 * LivePreview — the right-hand side of the editor.
 *
 * Renders the CV as REAL DOM (same CvDocument tree the PDF route prints via
 * Chromium). This replaces the old @react-pdf <PDFViewer> which:
 *   • mangled Arabic ("محمد عبدالله" → "محمد عبححدالله") — bug B
 *   • reloaded a blob iframe on every keystroke pause (white flicker) — bug C
 *
 * Now the browser shapes Arabic perfectly and updates are plain React
 * re-renders: instant, no flicker, no debounce, no iframe.
 */

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, X } from 'lucide-react';
import { useEditor } from '@/lib/cv-v2/editor/store';
import { CvDocument } from '@/lib/cv-v2';
import { cvFontFaceCss } from '@/lib/cv-v2/render/fonts';
import { PAGE_DIMENSIONS } from '@/lib/cv-v2/tokens/spacing';
import { termPresent } from '@/lib/cv-v2/ats-score/rules';
import { PdfErrorBoundary } from '../playground/PdfErrorBoundary';
import { useEntitlement } from '@/lib/cv-v2/entitlements/use-entitlement';

// Page width in CSS px at 96dpi. Size-aware (A3/A4): Letter (215.9mm) is wider
// than A4 (210mm), so a Letter doc must scale against its own width or it
// overflows the wrapper and clips.
function pageWidthPx(size: 'a4' | 'letter' | undefined): number {
  return (size === 'letter' ? 215.9 : 210) * (96 / 25.4);
}

function useCvFontFace() {
  useEffect(() => {
    // Probe the DOM directly instead of a module-level flag: in dev hot
    // reload the module is re-evaluated (flag resets to false) but the
    // <style data-cv-fonts> tag from the previous instance is still in
    // <head>, so a flag-based check re-injects the same CSS each reload
    // until the page is fully refreshed.
    if (document.head.querySelector('style[data-cv-fonts]')) return;
    const el = document.createElement('style');
    el.setAttribute('data-cv-fonts', '');
    el.textContent = cvFontFaceCss();
    document.head.appendChild(el);
  }, []);
}

export function LivePreview() {
  const profile = useEditor((s) => s.profile);
  const documentState = useEditor((s) => s.document);
  const language = useEditor((s) => s.language);
  const atsMode = useEditor((s) => s.atsMode);
  const jdHighlight = useEditor((s) => s.jdHighlight);
  const setJdHighlight = useEditor((s) => s.setJdHighlight);

  // Fail closed: watermark ON unless the entitlement EXPLICITLY grants
  // no-watermark (Pro/Business). The actual PDF watermark is applied
  // server-side; here we only show the advisory banner.
  const { granted: noWatermarkGranted } = useEntitlement('pdf_no_watermark');
  const showWatermark = !noWatermarkGranted;

  useCvFontFace();

  const A4_PX = pageWidthPx(documentState.theme.page?.size);

  const viewportRef = useRef<HTMLDivElement>(null);
  const pageWrapRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [wrapHeight, setWrapHeight] = useState<number | undefined>(undefined);
  // Fullscreen modal for mobile users — at 375px the auto-fit scale lands
  // around 0.37 which makes dense templates (executive, modern-two-column)
  // hard to read. The modal renders the page at scale 1 with native scroll.
  const [fullscreen, setFullscreen] = useState(false);
  // Advisory: in multi-column layouts the sidebar is absolutely positioned
  // and lives on page 1 ONLY — if its content is taller than one usable page
  // it gets silently cut from the printed PDF. We measure it here (DOM only,
  // no reflow) and surface a banner telling the user to move blocks to the
  // main column. Advisory only — we never reflow or change the render.
  const [sidebarOverflows, setSidebarOverflows] = useState(false);

  // Fit the A4 page to the available width and reserve the scaled height so
  // the scroll area is correct (transform doesn't shrink layout box).
  useEffect(() => {
    const viewport = viewportRef.current;
    const pageWrap = pageWrapRef.current;
    if (!viewport || !pageWrap) return;

    const recompute = () => {
      // Leave a little breathing room so the page never sits exactly on the
      // edge (sub-pixel overflow would spawn a horizontal scrollbar).
      const avail = viewport.clientWidth - 48;
      // Floor raised from 0.2 to 0.4 so even the narrowest mobile viewport
      // still shows readable text. Below that, users should open fullscreen.
      const next = Math.min(1, Math.max(0.4, avail / A4_PX));
      setScale(next);
      // pageWrap is the un-scaled element; its scrollHeight is the true height.
      setWrapHeight(pageWrap.scrollHeight * next);
    };

    recompute();
    const ro = new ResizeObserver(recompute);
    ro.observe(viewport);
    ro.observe(pageWrap);
    return () => ro.disconnect();
    // Re-run when the page WIDTH changes (A4 ↔ Letter) so the fit-to-width scale
    // is recomputed against the new page size; the observer otherwise catches
    // content-driven height changes without re-subscribing per keystroke.
  }, [A4_PX]);

  // ── Sidebar-overflow advisory measurement ────────────────────────
  // ONLY for the three layouts that absolutely-position the sidebar on
  // page 1 (sidebar-left / sidebar-right / two-column-equal). Single-
  // column, three-column and bilingual flow their columns in normal
  // block flow and paginate fine, so we skip them. We compare the
  // sidebar's scrollHeight against the page's usable height (the A4
  // page element's clientHeight minus its top/bottom padding). When the
  // sidebar is taller it would be cut from the PDF — set the flag so the
  // advisory banner renders. Measurement only; never reflows.
  const sidebarLayouts = ['sidebar-left', 'sidebar-right', 'two-column-equal'];
  const isSidebarLayout = sidebarLayouts.includes(documentState.layout);
  const pageSizeKey = documentState.theme.page?.size === 'letter' ? 'letter' : 'a4';
  useLayoutEffect(() => {
    const pageWrap = pageWrapRef.current;
    if (!pageWrap || !isSidebarLayout) {
      setSidebarOverflows(false);
      return;
    }

    const measure = () => {
      const pageEl = pageWrap.querySelector<HTMLElement>('[data-cv-page]');
      const sidebarEl = pageWrap.querySelector<HTMLElement>('[data-cv-sidebar]');
      if (!pageEl || !sidebarEl) {
        setSidebarOverflows(false);
        return;
      }
      const cs = getComputedStyle(pageEl);
      const padTop = parseFloat(cs.paddingTop) || 0;
      const padBottom = parseFloat(cs.paddingBottom) || 0;
      // Usable height of ONE page from the page-size constant — NOT
      // pageEl.clientHeight: for multi-page docs the rendered element grows
      // to the full document height, so the old check could never fire
      // exactly when sidebar clipping actually happens (page 2+ exists).
      const onePagePx = PAGE_DIMENSIONS[pageSizeKey].heightMm * (96 / 25.4);
      const usable = onePagePx - padTop - padBottom;
      // Small tolerance so a sidebar that's ~equal to the page doesn't
      // trip the banner on sub-pixel rounding.
      setSidebarOverflows(usable > 0 && sidebarEl.scrollHeight > usable + 2);
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(pageWrap);
    return () => ro.disconnect();
    // Stable: re-run only when the layout kind / page size flips; the observer
    // catches content-driven size changes without re-subscribing per keystroke.
  }, [isSidebarLayout, pageSizeKey]);

  // Esc closes the fullscreen preview; Shift+F toggles it from anywhere in
  // the editor so desktop users (where the floating button is hidden because
  // the auto-fit scale is already ≥0.75) can still trigger fullscreen.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (fullscreen && e.key === 'Escape') {
        setFullscreen(false);
        return;
      }
      // Don't hijack the shortcut while the user is typing in a field.
      const t = e.target as HTMLElement | null;
      const inEditable =
        t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
      if (!inEditable && e.shiftKey && (e.key === 'F' || e.key === 'f')) {
        e.preventDefault();
        setFullscreen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullscreen]);

  // ── Bilingual completeness check ─────────────────────────────────
  // When the user picks the bilingual side-by-side layout, both AR and
  // EN sides need to be filled or one column will look empty. Spot-
  // check 3 high-signal fields (name, jobTitle, summary); if any of
  // them is missing in either language, surface a warning banner so
  // the user knows what to fill BEFORE downloading.
  const isBilingualLayout = documentState.layout === 'bilingual-side-by-side';
  const bilingualGap = isBilingualLayout
    ? [
        !profile.fullName.ar?.trim() && 'fullName.ar',
        !profile.fullName.en?.trim() && 'fullName.en',
        !profile.jobTitle.ar?.trim() && 'jobTitle.ar',
        !profile.jobTitle.en?.trim() && 'jobTitle.en',
        !profile.summary.ar?.trim() && 'summary.ar',
        !profile.summary.en?.trim() && 'summary.en',
      ].filter(Boolean).length
    : 0;

  // ── Live JD-match recount ────────────────────────────────────────
  // The chip's matched/missing numbers were FROZEN at analysis time while
  // the ATS keyword rule re-tests live — the two disagreed the moment the
  // user added a missing keyword. Rebuild both counts from the stored term
  // lists against the CURRENT document text using the same boundary-aware
  // presence test the ATS rule uses (simplified corpus: summary + titles +
  // bullets + skills, both languages, lowercased).
  const liveJd = useMemo(() => {
    if (!jdHighlight) return null;
    const terms = Array.from(
      new Set(
        [...(jdHighlight.matched ?? []), ...(jdHighlight.missing ?? [])]
          .map((t) => t.trim())
          .filter(Boolean),
      ),
    );
    const parts: Array<string | undefined> = [
      profile.summary?.en, profile.summary?.ar,
      profile.jobTitle?.en, profile.jobTitle?.ar,
    ];
    for (const e of profile.experiences) {
      parts.push(e.jobTitle?.en, e.jobTitle?.ar);
      for (const r of e.responsibilities ?? []) parts.push(r.en, r.ar);
    }
    for (const s of profile.skills) parts.push(s.name?.en, s.name?.ar);
    const corpus = parts.filter(Boolean).join(' \n ').toLowerCase();
    let matched = 0;
    let missing = 0;
    for (const t of terms) {
      if (termPresent(t, corpus)) matched += 1;
      else missing += 1;
    }
    return { matched, missing };
  }, [jdHighlight, profile]);

  // ── Empty-preview ghost hint ─────────────────────────────────────
  // A brand-new doc renders as a bare white page (looks broken). When there
  // is essentially no content, overlay a subtle non-interactive hint that
  // disappears the moment anything is typed.
  const isDocEmpty =
    !profile.fullName.ar?.trim() &&
    !profile.fullName.en?.trim() &&
    !profile.summary.ar?.trim() &&
    !profile.summary.en?.trim() &&
    profile.experiences.length === 0 &&
    profile.skills.length === 0;

  return (
    <div className="relative h-full w-full">
      {bilingualGap > 0 && (
        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex justify-center px-3">
          <div className="mt-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-[11px] font-semibold text-amber-900 shadow-sm dark:border-amber-500/40 dark:bg-amber-950/60 dark:text-amber-200">
            ⚠ {language === 'ar'
              ? `التخطيط ثنائي اللغة — في ${bilingualGap} حقول ناقصة بإحدى اللغتين هتسيب جزء فاضي`
              : `Bilingual layout — ${bilingualGap} field${bilingualGap === 1 ? '' : 's'} missing in one language; that side will look empty`}
          </div>
        </div>
      )}
      {/* Sidebar-overflow advisory — the absolutely-positioned sidebar in
          the multi-column layouts lives on page 1 only; when its content is
          taller than one page the overflow is silently dropped from the PDF.
          Advisory only (no reflow): we just nudge the user to rebalance the
          columns. Only fires for sidebar-left/right + two-column-equal. */}
      {sidebarOverflows && (
        <div className={`pointer-events-none absolute inset-x-0 ${bilingualGap > 0 ? 'top-10' : 'top-0'} z-10 flex justify-center px-3`}>
          <div className="mt-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-[11px] font-semibold text-amber-900 shadow-sm dark:border-amber-500/40 dark:bg-amber-950/60 dark:text-amber-200">
            ⚠ {language === 'ar'
              ? 'محتوى العمود الجانبي أطول من صفحة — انقل بعض البلوكات (مهارات/شهادات) للعمود الرئيسي عشان ميتقصش في الـ PDF'
              : 'Sidebar content exceeds one page — move some blocks (skills/certs) to the main column so they aren’t cut from the PDF'}
          </div>
        </div>
      )}
      {showWatermark && bilingualGap === 0 && !jdHighlight && !sidebarOverflows && (
        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex justify-center">
          <div className="mt-2 rounded-full bg-amber-100/95 px-3 py-1 text-[11px] font-semibold text-amber-800 shadow-sm dark:bg-amber-950/80 dark:text-amber-200">
            ⓘ {language === 'ar'
              ? 'الـ PDF هيتحمّل مع watermark صغير — رقّ للـ Pro للنسخة النظيفة'
              : 'Downloaded PDF will include a small watermark — upgrade to Pro to remove it'}
          </div>
        </div>
      )}
      {/* JD match summary — when a user has just analyzed a job
          description in the AtsMatchPanel, the matched/missing keyword
          counts surface here so they can see the result without
          reopening the panel. The actual list lives in the panel; this
          is the at-a-glance scorecard. */}
      {jdHighlight && liveJd && (
        // pointer-events-none on the STRIP so the full-width container never
        // eats touches meant for the CV preview underneath — only the chip
        // itself (which holds the dismiss button) stays interactive.
        <div className={`pointer-events-none absolute inset-x-0 ${bilingualGap > 0 && sidebarOverflows ? 'top-20' : (bilingualGap > 0 || sidebarOverflows) ? 'top-10' : 'top-0'} z-10 flex justify-center px-3`}>
          <div className="pointer-events-auto mt-2 flex items-center gap-3 rounded-xl border border-cvteal-300 bg-card/95 px-3 py-1.5 text-[11px] font-semibold shadow-sm backdrop-blur-sm dark:border-cvteal-900/60">
            <span className="text-cvteal-700 dark:text-cvteal-300">🎯 JD Match</span>
            <span className="text-emerald-700 dark:text-emerald-400">
              ✓ {liveJd.matched} {language === 'ar' ? 'مطابقة' : 'matched'}
            </span>
            <span className="text-rose-700 dark:text-rose-400">
              ⚠ {liveJd.missing} {language === 'ar' ? 'ناقصة' : 'missing'}
            </span>
            <button
              type="button"
              onClick={() => setJdHighlight(null)}
              className="ms-1 rounded p-0.5 text-muted-foreground transition hover:bg-muted hover:text-foreground"
              aria-label={language === 'ar' ? 'إخفاء نتيجة المطابقة' : 'Dismiss JD match summary'}
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        </div>
      )}
      {/* Mobile-friendly expand button — shows only when the auto-fit scale
          is small enough that text is hard to read (<0.75). Hidden on
          large viewports where the page already renders close to full size. */}
      {scale < 0.75 && (
        <button
          type="button"
          onClick={() => setFullscreen(true)}
          className="absolute top-2 end-2 z-10 inline-flex items-center gap-1 rounded-full bg-foreground/90 px-2.5 py-1 text-[11px] font-semibold text-background shadow-md backdrop-blur-sm hover:bg-foreground"
          aria-label={language === 'ar' ? 'فتح المعاينة بحجم كامل' : 'Open fullscreen preview'}
        >
          <Maximize2 className="h-3 w-3" />
          <span>{language === 'ar' ? 'عرض كامل' : 'Fullscreen'}</span>
        </button>
      )}
      <div
        ref={viewportRef}
        dir="ltr"
        className="cv-v2-preview-viewport h-full w-full overflow-auto px-4 py-6"
      >
        <div
          className="mx-auto"
          style={{ width: A4_PX * scale, height: wrapHeight }}
        >
          <div
            ref={pageWrapRef}
            className="relative"
            style={{
              width: A4_PX,
              transform: `scale(${scale})`,
              transformOrigin: 'top left',
              boxShadow: '0 1px 12px rgba(0,0,0,0.12)',
              background: '#fff',
            }}
          >
            <PdfErrorBoundary>
              <CvDocument
                profile={profile}
                document={documentState}
                languageOverride={language}
                showWatermark={false}
                atsMode={atsMode}
              />
            </PdfErrorBoundary>
            {/* Empty-doc ghost hint — a bare white page reads as "broken".
                Non-interactive, subtle, and gone the moment content exists.
                The page surface is always white (in both app themes), so the
                fixed grays stay readable in light AND dark mode. */}
            {isDocEmpty && (
              <div
                aria-hidden
                className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-12"
              >
                <div className="w-full max-w-md rounded-2xl border-2 border-dashed border-gray-300 px-6 py-10 text-center">
                  <p className="text-3xl" aria-hidden>✍️</p>
                  <p className="mt-3 text-base font-semibold text-gray-400" dir="rtl">
                    سيرتك هتظهر هنا مباشرةً — ابدأ بالاسم الكامل من اليمين
                  </p>
                  <p className="mt-1.5 text-sm text-gray-400" dir="ltr">
                    Your CV appears here live — start with your full name
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Fullscreen modal — renders the page at scale 1 with native pan-zoom.
          touch-action:pan-x pan-y pinch-zoom lets mobile users pinch to zoom
          on the page without the browser dispatching it to the editor below. */}
      {fullscreen && (
        <div
          className="fixed inset-0 z-50 flex flex-col bg-background"
          role="dialog"
          aria-label={language === 'ar' ? 'معاينة كاملة الشاشة' : 'Fullscreen preview'}
        >
          <div className="flex items-center justify-between border-b px-4 py-2">
            <span className="text-sm font-semibold">
              {language === 'ar' ? 'معاينة السيرة' : 'CV Preview'}
            </span>
            <button
              type="button"
              onClick={() => setFullscreen(false)}
              className="rounded-full p-1.5 hover:bg-muted"
              aria-label={language === 'ar' ? 'إغلاق' : 'Close'}
            >
              <X className="h-5 w-5" />
            </button>
          </div>
          <div
            dir="ltr"
            className="cv-v2-preview-viewport flex-1 overflow-auto px-2 py-3"
            style={{ touchAction: 'pan-x pan-y pinch-zoom' }}
          >
            <div
              className="mx-auto"
              style={{
                width: A4_PX,
                boxShadow: '0 1px 12px rgba(0,0,0,0.12)',
                background: '#fff',
              }}
            >
              <PdfErrorBoundary>
                <CvDocument
                  profile={profile}
                  document={documentState}
                  languageOverride={language}
                  atsMode={atsMode}
                  showWatermark={false}
                />
              </PdfErrorBoundary>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
