'use client';

/**
 * ColorCustomizer — override individual palette colors at the Document level.
 *
 * Redesigned (2026-05) as a bottom-toolbar control: a compact swatch trigger
 * that opens a popover **upward** (Jobseeker pattern). The Document.theme
 * .customColors map (schema, optional) lets a user nudge any palette color
 * away from its preset default without forking the palette; resolveTheme()
 * merges it over the base palette before the renderer.
 *
 * Uses design tokens (card / border / foreground / muted / cvteal) so it
 * adapts to dark mode and matches the rest of the editor.
 */

import React, { useState, useEffect } from 'react';
import { useEditor } from '@/lib/cv-v2/editor/store';
import { COLOR_PALETTES, PALETTE_IDS, type ColorPalette, type PaletteId } from '@/lib/cv-v2';
import { PaintIcon } from './icons';

const COLOR_KEYS: Array<keyof Pick<ColorPalette, 'primary' | 'secondary' | 'accent' | 'text' | 'background'>> = [
  'primary',
  'secondary',
  'accent',
  'text',
  'background',
];

/** Bilingual name per curated palette — shown as the swatch tooltip. */
const PALETTE_LABELS: Record<PaletteId, { ar: string; en: string }> = {
  'classic-navy':    { ar: 'كحلي كلاسيكي', en: 'Classic Navy' },
  'modern-teal':     { ar: 'تركواز حديث', en: 'Modern Teal' },
  'executive-black': { ar: 'أسود تنفيذي', en: 'Executive Black' },
  'warm-burgundy':   { ar: 'عنّابي دافئ', en: 'Warm Burgundy' },
  'creative-purple': { ar: 'بنفسجي إبداعي', en: 'Creative Purple' },
  'tech-green':      { ar: 'أخضر تقني', en: 'Tech Green' },
  'formal-gray':     { ar: 'رمادي رسمي', en: 'Formal Gray' },
  'saudi-green':     { ar: 'أخضر سعودي', en: 'Saudi Green' },
};

function labels(lang: 'ar' | 'en') {
  return lang === 'ar'
    ? { title: 'الألوان', reset: 'إعادة', resetAll: 'إعادة الكل', schemes: 'أنظمة الألوان', custom: 'تخصيص يدوي',
        primary: 'الرئيسي', secondary: 'الثانوي', accent: 'تمييز', text: 'النص', background: 'الخلفية', link: 'الروابط' }
    : { title: 'Colors', reset: 'Reset', resetAll: 'Reset all', schemes: 'Color schemes', custom: 'Fine-tune',
        primary: 'Primary', secondary: 'Secondary', accent: 'Accent', text: 'Text', background: 'Background', link: 'Links' };
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

/**
 * One editable color row. The text field holds a LOCAL draft and only commits to
 * the document when the draft is a complete valid #rrggbb — so a half-typed or
 * invalid hex no longer corrupts the live CV color or snaps the native picker to
 * black. The native <input type=color> always emits a valid hex, so it commits
 * directly. On blur an invalid draft reverts to the effective color.
 */
function ColorRow({
  label, value, onChange, overridden, onReset, resetTitle,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  overridden: boolean;
  onReset: () => void;
  resetTitle: string;
}) {
  const [draft, setDraft] = useState(value);
  // Re-sync when the effective color changes from outside (preset switch, reset).
  useEffect(() => { setDraft(value); }, [value]);
  const safe = HEX_RE.test(draft) ? draft : value;
  return (
    <div className="flex items-center gap-2">
      <label className="block w-16 shrink-0 text-xs text-muted-foreground">{label}</label>
      <input
        type="color"
        value={safe}
        onChange={(e) => { setDraft(e.target.value); onChange(e.target.value); }}
        className="h-7 w-9 cursor-pointer rounded border border-border bg-card p-0.5"
        aria-label={label}
      />
      <input
        type="text"
        value={draft}
        onChange={(e) => { setDraft(e.target.value); if (HEX_RE.test(e.target.value)) onChange(e.target.value); }}
        onBlur={() => { if (!HEX_RE.test(draft)) setDraft(value); }}
        className="flex-1 rounded-lg border border-transparent bg-muted/70 px-2 py-1 font-mono text-xs text-foreground transition focus:border-cvteal-500 focus:bg-card focus:outline-none focus:ring-2 focus:ring-cvteal-500/20"
        dir="ltr"
      />
      {overridden ? (
        <button
          type="button"
          onClick={onReset}
          className="text-muted-foreground transition hover:text-rose-600"
          title={resetTitle}
          aria-label={resetTitle}
        >
          ↺
        </button>
      ) : (
        <span className="w-4" />
      )}
    </div>
  );
}

export function ColorCustomizer({ up = true }: { up?: boolean } = {}) {
  const lang = useEditor((s) => s.language);
  const palette = useEditor((s) => s.document.theme.palette);
  const customColors = useEditor((s) => s.document.theme.customColors);
  const setTheme = useEditor((s) => s.setTheme);
  const [open, setOpen] = useState(false);
  const t = labels(lang);
  const isAr = lang === 'ar';

  const base = COLOR_PALETTES[palette];
  const effective = (k: typeof COLOR_KEYS[number]): string => customColors?.[k] ?? base[k];
  const isOverridden = (k: typeof COLOR_KEYS[number]): boolean => Boolean(customColors?.[k]);

  const setColor = (k: typeof COLOR_KEYS[number], value: string) => {
    setTheme({ customColors: { ...(customColors ?? {}), [k]: value } });
  };
  const clearColor = (k: typeof COLOR_KEYS[number]) => {
    if (!customColors) return;
    const next = { ...customColors };
    delete next[k];
    setTheme({ customColors: Object.keys(next).length > 0 ? next : undefined });
  };
  // ── Hyperlink color (email / LinkedIn / URLs) ──
  // Not a base-palette channel: `link` lives only in customColors and defaults
  // to the palette accent. Its own handlers so the ColorRow reads the accent
  // fallback and a reset drops just the `link` key.
  // Mirror the renderer's precedence (tokens/index.ts): link falls back to the
  // EFFECTIVE accent (a customColors.accent override, else the palette accent) —
  // not the raw palette accent — so the swatch matches the real link color.
  const effectiveLink = customColors?.link ?? customColors?.accent ?? base.accent;
  const isLinkOverridden = Boolean(customColors?.link);
  const setLink = (value: string) => {
    setTheme({ customColors: { ...(customColors ?? {}), link: value } });
  };
  const clearLink = () => {
    if (!customColors) return;
    const next = { ...customColors };
    delete next.link;
    setTheme({ customColors: Object.keys(next).length > 0 ? next : undefined });
  };
  const clearAll = () => setTheme({ customColors: undefined });
  // One-tap scheme switch: apply a curated palette and drop any per-channel
  // overrides so the new scheme shows cleanly (the manual rows below still let
  // the user fine-tune afterwards).
  const applyPalette = (id: PaletteId) => setTheme({ palette: id, customColors: undefined });
  const hasOverrides = Boolean(customColors && Object.keys(customColors).length > 0);

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t.title}
        className="flex min-h-[44px] items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium text-foreground/80 transition hover:bg-muted md:min-h-0"
        title={t.title}
      >
        <PaintIcon className="h-4 w-4" />
        <span className="whitespace-nowrap">{t.title}</span>
        <span
          className="h-4 w-4 shrink-0 rounded-full ring-1 ring-border"
          style={{ backgroundColor: effective('primary') }}
        />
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
            className={`absolute inset-e-0 z-50 max-h-[70vh] w-72 animate-scale-in overflow-y-auto rounded-xl border border-border bg-card p-3 shadow-2xl ${
              up ? 'bottom-full mb-2' : 'top-full mt-2'
            }`}
            dir={isAr ? 'rtl' : 'ltr'}
          >
            <div className="mb-2 flex items-center justify-between">
              <span className="text-sm font-bold text-foreground">{t.title}</span>
              {hasOverrides ? (
                <button
                  type="button"
                  onClick={clearAll}
                  className="text-[11px] font-semibold text-cvteal-700 dark:text-cvteal-300 hover:underline"
                >
                  {t.resetAll}
                </button>
              ) : null}
            </div>

            {/* One-tap color schemes — a curated palette per row-swatch. Picking
                one recolors the whole CV instantly (and clears manual tweaks). */}
            <p className="mb-1.5 text-[11px] font-bold text-muted-foreground">{t.schemes}</p>
            <div className="mb-3 grid grid-cols-4 gap-1.5">
              {PALETTE_IDS.map((id) => {
                const p = COLOR_PALETTES[id];
                const activeScheme = id === palette && !hasOverrides;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => applyPalette(id)}
                    title={isAr ? PALETTE_LABELS[id].ar : PALETTE_LABELS[id].en}
                    aria-label={isAr ? PALETTE_LABELS[id].ar : PALETTE_LABELS[id].en}
                    aria-pressed={activeScheme}
                    className={`group relative flex h-9 items-center justify-center overflow-hidden rounded-lg border-2 transition ${
                      activeScheme ? 'border-cvteal-500 ring-2 ring-cvteal-500/30' : 'border-border hover:border-cvteal-300'
                    }`}
                    style={{ backgroundColor: p.background }}
                  >
                    <span className="flex gap-0.5">
                      <span className="h-4 w-2.5 rounded-sm" style={{ backgroundColor: p.primary }} />
                      <span className="h-4 w-2.5 rounded-sm" style={{ backgroundColor: p.accent }} />
                    </span>
                    {activeScheme && (
                      <span className="absolute bottom-0 end-0 rounded-tl bg-cvteal-600 px-0.5 text-[8px] font-bold leading-tight text-white">✓</span>
                    )}
                  </button>
                );
              })}
            </div>

            <p className="mb-1.5 text-[11px] font-bold text-muted-foreground">{t.custom}</p>
            <div className="space-y-2">
              {COLOR_KEYS.map((k) => (
                <ColorRow
                  key={k}
                  label={t[k]}
                  value={effective(k)}
                  onChange={(v) => setColor(k, v)}
                  overridden={isOverridden(k)}
                  onReset={() => clearColor(k)}
                  resetTitle={t.reset}
                />
              ))}
              {/* Hyperlink color — email / LinkedIn / portfolio / social links.
                  Defaults to the accent; override recolors every link at once. */}
              <ColorRow
                label={t.link}
                value={effectiveLink}
                onChange={setLink}
                overridden={isLinkOverridden}
                onReset={clearLink}
                resetTitle={t.reset}
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
