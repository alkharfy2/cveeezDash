'use client';

/**
 * AtsModeToggle — small toolbar pill that flips the editor store's
 * `atsMode` flag. When ON, visual-only renderings (skill bars/dots/
 * donuts, future QR codes) revert to their ATS-safe text equivalents
 * so applicant tracking systems can parse the underlying data.
 *
 * Toggle state is per-session — not persisted. The next time the
 * editor mounts it opens in visual mode (the prettier default). This
 * is deliberate: users want to SEE their CV designed by default and
 * opt INTO the strict-parser variant only at submission time.
 */

import React from 'react';
import { useEditor } from '@/lib/cv-v2/editor/store';

export function AtsModeToggle() {
  const atsMode = useEditor((s) => s.atsMode);
  const setAtsMode = useEditor((s) => s.setAtsMode);
  const language = useEditor((s) => s.language);
  const isAr = language === 'ar';

  return (
    <button
      type="button"
      onClick={() => setAtsMode(!atsMode)}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-bold transition ${
        atsMode
          ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/50 dark:bg-emerald-500/15 dark:text-emerald-300'
          : 'border-border bg-muted/60 text-muted-foreground hover:bg-muted'
      }`}
      title={
        isAr
          ? atsMode
            ? 'وضع ATS مفعّل — الرسومات بتظهر كنص عادي للمسح الآلي'
            : 'وضع ATS موقّف — الرسومات (شريط مهارات، donut) ظاهرة. فعّل قبل التقديم لشركة بنظام توظيف صارم'
          : atsMode
            ? 'ATS Mode ON — visuals revert to plain text for parsers'
            : 'ATS Mode OFF — visuals (bars/donut) render. Turn ON before submitting to strict ATS pipelines'
      }
    >
      <span aria-hidden>{atsMode ? '🟢' : '⚪'}</span>
      <span>{isAr ? 'وضع ATS' : 'ATS Mode'}</span>
      <span className="text-[10px] opacity-80">{atsMode ? (isAr ? 'مُفعّل' : 'ON') : (isAr ? 'موقّف' : 'OFF')}</span>
    </button>
  );
}
