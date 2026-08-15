'use client';

/**
 * LiveTemplateThumb — an ACCURATE thumbnail for any cv-v2 template.
 *
 * Instead of a generic colored skeleton (which made every template that
 * lacked a baked screenshot look identical and "broken"), this renders the
 * REAL CvDocument tree — the same one the editor preview + PDF route use —
 * with SAMPLE_PROFILE content, scaled to fit the thumbnail width and clipped
 * to show the top of the page (like an `object-top` screenshot).
 *
 * Works for EVERY template with zero maintenance:
 *   • built-ins   → getPreset(basePreset)
 *   • admin customs with a full recipe → the recipe verbatim
 *   • admin customs without a recipe   → their basePreset
 * so admin-authored templates get a correct preview the instant they're
 * created — no `gen-cv-v2-previews` re-run, no stale JPGs.
 *
 * Perf: the live CvDocument only mounts once the thumb scrolls into view
 * (IntersectionObserver), so a 27-card grid opens cheaply and off-screen
 * cards never pay the render cost until the user scrolls to them.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { CvDocument, getPreset } from '@/lib/cv-v2';
import type { Document } from '@/lib/cv-v2/schema';
import { resolveTemplateRecipe, type TemplateMeta } from '@/lib/cv-v2/template-catalog';
import { SAMPLE_PROFILE } from '@/lib/cv-v2/fixtures/sample-profile';
import { cvFontFaceCss } from '@/lib/cv-v2/render/fonts';

// Page width in CSS px at 96dpi — size-aware (A3/A4). A Letter template
// (215.9mm) must scale against its own width or the thumbnail clips.
function pageWidthPx(size: 'a4' | 'letter' | undefined): number {
  return (size === 'letter' ? 215.9 : 210) * (96 / 25.4);
}

/**
 * Inject the CV @font-face block once per document (DOM-marker guarded so HMR
 * / multiple thumbs don't duplicate it). Mirrors LivePreview / EmbeddedRecipePreview.
 */
function useCvFontFace() {
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (document.head.querySelector('style[data-cv-fonts]')) return;
    const el = document.createElement('style');
    el.setAttribute('data-cv-fonts', '');
    el.textContent = cvFontFaceCss();
    document.head.appendChild(el);
  }, []);
}

interface Props {
  meta: TemplateMeta;
  lang: 'ar' | 'en';
  /** Shown before the thumb scrolls into view (cheap loading placeholder). */
  placeholder?: React.ReactNode;
}

export function LiveTemplateThumb({ meta, lang, placeholder }: Props) {
  useCvFontFace();
  const hostRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [width, setWidth] = useState(0);

  // Lazy-mount: render the real CvDocument only when the thumb is near the
  // viewport. Once shown it stays mounted (no thrash on scroll-back).
  useEffect(() => {
    const el = hostRef.current;
    if (!el || visible) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setVisible(true);
      },
      { rootMargin: '150px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [visible]);

  // Track the host width so we can fit the A4 page to it.
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const doc: Document | null = useMemo(() => {
    const base = getPreset(meta.basePreset) ?? getPreset('classic-professional');
    if (!base) return null;
    const recipe = resolveTemplateRecipe(meta, base);
    return {
      ...base,
      layout: recipe.layout,
      theme: recipe.theme,
      blocks: recipe.blocks,
      language: lang,
      preset: meta.basePreset,
    };
  }, [meta, lang]);

  const A4_PX = pageWidthPx(doc?.theme.page?.size);
  const scale = width > 0 ? width / A4_PX : 0;

  return (
    // dir=ltr: the CV internals self-direct (directedStyle); the wrapper is a
    // neutral white "paper" surface. Top-left origin shows the page header.
    <div ref={hostRef} dir="ltr" className="absolute inset-0 overflow-hidden bg-white">
      {visible && doc && scale > 0 ? (
        <div
          aria-hidden
          className="pointer-events-none select-none"
          style={{ width: A4_PX, transform: `scale(${scale})`, transformOrigin: 'top left' }}
        >
          <CvDocument
            profile={SAMPLE_PROFILE}
            document={doc}
            languageOverride={lang}
            showWatermark={false}
            atsMode={false}
          />
        </div>
      ) : (
        placeholder ?? null
      )}
    </div>
  );
}
