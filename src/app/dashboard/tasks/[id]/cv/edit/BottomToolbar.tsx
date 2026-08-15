'use client';

/**
 * BottomToolbar — the Jobseeker-style formatting bar pinned to the bottom of
 * the editor. Replaces the cluttered top toolbar's theme controls.
 *
 * Right→left (RTL): Templates · layout hint · | · Font · Font size ·
 * Line spacing · Color · Fullscreen. Every menu opens *upward* so it never
 * collides with the bottom edge.
 *
 * All theme writes go through the existing editor store (setTheme); no schema
 * behaviour changes here beyond the additive `fontScale` field.
 */

import React, { useState } from 'react';
import { useEditor } from '@/lib/cv-v2/editor/store';
import {
  TYPOGRAPHY_IDS,
  DENSITY_IDS,
} from '@/lib/cv-v2';
import type { TypographyId, DensityId } from '@/lib/cv-v2';
import { ColorCustomizer } from './ColorCustomizer';
import { TemplatesPanel } from './TemplatesPanel';
import {
  FontIcon, TextSizeIcon, LineHeightIcon,
  FullscreenIcon, FullscreenExitIcon, ChevronUpIcon,
} from './icons';

/* ── friendly labels ─────────────────────────────────────────────────── */
const TYPO_LABEL: Record<TypographyId, { ar: string; en: string }> = {
  'modern-sans':        { ar: 'حديث (Sans)', en: 'Modern Sans' },
  'classic-serif':      { ar: 'كلاسيكي (Serif)', en: 'Classic Serif' },
  'tech-mono':          { ar: 'تقني (Mono)', en: 'Tech Mono' },
  'arabic-traditional': { ar: 'عربي تقليدي', en: 'Arabic Traditional' },
};

const DENSITY_LABEL: Record<DensityId, { ar: string; en: string }> = {
  compact:     { ar: 'مكثّف', en: 'Compact' },
  comfortable: { ar: 'مريح', en: 'Comfortable' },
  spacious:    { ar: 'واسع', en: 'Spacious' },
};

// XS→XL maps to a global font multiplier (resolveTheme clamps 0.8–1.3).
const FONT_SCALES: Array<{ id: string; mult: number; label: string }> = [
  { id: 'XS', mult: 0.85, label: 'XS' },
  { id: 'S',  mult: 0.92, label: 'S' },
  { id: 'M',  mult: 1.0,  label: 'M' },
  { id: 'L',  mult: 1.1,  label: 'L' },
  { id: 'XL', mult: 1.2,  label: 'XL' },
];

function scaleToId(scale: number | undefined): string {
  const s = scale ?? 1;
  let best = FONT_SCALES[2];
  let bestD = Infinity;
  for (const f of FONT_SCALES) {
    const d = Math.abs(f.mult - s);
    if (d < bestD) { bestD = d; best = f; }
  }
  return best.id;
}

/* ── generic popover menu (opens up on the desktop bottom-bar, down on the
      mobile top-bar) ───────────────────────────────────────────────────── */
function PopMenu({
  trigger, title, children, isAr, up = true,
}: {
  trigger: React.ReactNode;
  title: string;
  children: (close: () => void) => React.ReactNode;
  isAr: boolean;
  /** true → opens upward (desktop bottom bar); false → downward (mobile top bar). */
  up?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={title}
        className="flex items-center gap-1.5 rounded-lg px-3 md:px-2.5 h-11 md:h-8 text-sm font-medium text-foreground/80 transition hover:bg-muted"
      >
        {trigger}
        <ChevronUpIcon className={`h-3 w-3 transition ${(open === up) ? '' : 'rotate-180'}`} />
      </button>
      {open && (
        <>
          <button
            type="button"
            aria-label={isAr ? 'إغلاق' : 'Close'}
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-40 cursor-default bg-transparent"
          />
          <div
            className={`absolute end-0 z-50 min-w-[180px] animate-scale-in rounded-xl border border-border bg-card py-1.5 shadow-2xl ${
              up ? 'bottom-full mb-2' : 'top-full mt-2'
            }`}
            dir={isAr ? 'rtl' : 'ltr'}
          >
            <p className="px-3 pb-1.5 pt-1 text-center text-[11px] font-bold text-muted-foreground">{title}</p>
            {children(() => setOpen(false))}
          </div>
        </>
      )}
    </div>
  );
}

function MenuItem({
  active, onClick, children,
}: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      role="menuitemradio"
      aria-checked={active}
      className={`flex w-full items-center justify-center gap-2 px-4 py-3 md:py-1.5 min-h-[44px] md:min-h-0 text-center text-sm transition hover:bg-muted ${
        active ? 'font-bold text-cvteal-700 dark:text-cvteal-300' : 'text-foreground'
      }`}
    >
      {children}
      {active && <span className="text-cvteal-600 dark:text-cvteal-400">✓</span>}
    </button>
  );
}

interface Props {
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  /** Menu open direction: 'up' for the desktop floating bottom bar (default),
   *  'down' for the mobile bar pinned under the Edit/Preview toggle. */
  openDirection?: 'up' | 'down';
  /** Hide the fullscreen toggle (mobile top bar — fullscreen belongs with the
   *  preview, and LivePreview already has its own "عرض كامل" affordance). */
  showFullscreen?: boolean;
}

export function BottomToolbar({
  fullscreen,
  onToggleFullscreen,
  openDirection = 'up',
  showFullscreen = true,
}: Props) {
  const lang = useEditor((s) => s.language);
  const isAr = lang === 'ar';
  const typography = useEditor((s) => s.document.theme.typography);
  const density = useEditor((s) => s.document.theme.density);
  const fontScale = useEditor((s) => s.document.theme.fontScale);
  const setTheme = useEditor((s) => s.setTheme);

  const sizeId = scaleToId(fontScale);
  const up = openDirection === 'up';

  return (
    // flex-wrap (NOT overflow-x-auto): a scroll container forces overflow-y to
    // auto too, which CLIPPED the upward/downward popovers (Templates / Font /
    // Size / Spacing / Color) so tapping a control "did nothing". Wrapping keeps
    // overflow visible so every popover shows; on desktop there's room for one
    // centered row so it never wraps.
    <div
      className="flex flex-wrap items-center justify-center gap-x-0.5 gap-y-1 rounded-2xl border border-border bg-card/95 px-2 py-1.5 shadow-xl backdrop-blur-sm"
      dir={isAr ? 'rtl' : 'ltr'}
    >
      {/* Templates (its own popover) */}
      <TemplatesPanel up={up} />

      <div className="mx-1 h-5 w-px shrink-0 bg-border" />

      {/* Font family */}
      <PopMenu
        isAr={isAr}
        up={up}
        title={isAr ? 'الخط' : 'Font'}
        trigger={<><FontIcon className="h-4 w-4 shrink-0" /><span className="whitespace-nowrap">{isAr ? 'الخط' : 'Font'}</span></>}
      >
        {(close) =>
          TYPOGRAPHY_IDS.map((id) => (
            <MenuItem
              key={id}
              active={id === typography}
              onClick={() => { setTheme({ typography: id }); close(); }}
            >
              {isAr ? TYPO_LABEL[id].ar : TYPO_LABEL[id].en}
            </MenuItem>
          ))
        }
      </PopMenu>

      {/* Font size */}
      <PopMenu
        isAr={isAr}
        up={up}
        title={isAr ? 'حجم الخط' : 'Font size'}
        trigger={<><TextSizeIcon className="h-4 w-4 shrink-0" /><span className="whitespace-nowrap">{isAr ? 'الحجم' : 'Size'}</span><span className="rounded bg-muted px-1 text-[10px] font-bold">{sizeId}</span></>}
      >
        {(close) =>
          FONT_SCALES.map((f) => (
            <MenuItem
              key={f.id}
              active={f.id === sizeId}
              onClick={() => { setTheme({ fontScale: f.mult }); close(); }}
            >
              {f.label}
            </MenuItem>
          ))
        }
      </PopMenu>

      {/* Line spacing / density */}
      <PopMenu
        isAr={isAr}
        up={up}
        title={isAr ? 'التباعد' : 'Spacing'}
        trigger={<><LineHeightIcon className="h-4 w-4 shrink-0" /><span className="whitespace-nowrap">{isAr ? 'التباعد' : 'Spacing'}</span></>}
      >
        {(close) =>
          DENSITY_IDS.map((id) => (
            <MenuItem
              key={id}
              active={id === density}
              onClick={() => { setTheme({ density: id }); close(); }}
            >
              {isAr ? DENSITY_LABEL[id].ar : DENSITY_LABEL[id].en}
            </MenuItem>
          ))
        }
      </PopMenu>

      <div className="mx-1 h-5 w-px shrink-0 bg-border" />

      {/* Color */}
      <ColorCustomizer up={up} />

      {showFullscreen && (
        <>
          <div className="flex-1" />

          {/* Fullscreen preview */}
          <button
            type="button"
            onClick={onToggleFullscreen}
            className="flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium text-foreground/80 transition hover:bg-muted"
            title={fullscreen ? (isAr ? 'إنهاء ملء الشاشة' : 'Exit fullscreen') : (isAr ? 'معاينة بملء الشاشة' : 'Fullscreen preview')}
            aria-label={fullscreen ? (isAr ? 'إنهاء ملء الشاشة' : 'Exit fullscreen') : (isAr ? 'معاينة بملء الشاشة' : 'Fullscreen preview')}
          >
            {fullscreen ? <FullscreenExitIcon className="h-4 w-4" /> : <FullscreenIcon className="h-4 w-4" />}
          </button>
        </>
      )}
    </div>
  );
}
