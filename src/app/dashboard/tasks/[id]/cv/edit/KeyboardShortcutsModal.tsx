'use client';

/**
 * Keyboard shortcuts cheat-sheet.
 *
 * Trigger: press `?` anywhere outside a text input. The shortcut is
 * intentionally not modifier-based — discoverable, doesn't conflict
 * with text editing, and matches what most pro editors do (VSCode,
 * Figma, Linear).
 *
 * The list mirrors what's actually wired in the editor — adding a
 * new shortcut means adding both a global handler AND a row here.
 */

import React, { useEffect, useState } from 'react';
import { useEditor } from '@/lib/cv-v2/editor/store';

const SHORTCUTS: Array<{
  keys: string[];
  ar: string;
  en: string;
}> = [
  { keys: ['Ctrl/⌘', 'Z'], ar: 'تراجع', en: 'Undo' },
  { keys: ['Ctrl/⌘', 'Shift', 'Z'], ar: 'إعادة', en: 'Redo' },
  { keys: ['Ctrl/⌘', 'S'], ar: 'حفظ يدوي (يتجاوز الـ debounce)', en: 'Manual save (flushes debounce)' },
  { keys: ['?'], ar: 'عرض هذه القائمة', en: 'Show this list' },
  { keys: ['Esc'], ar: 'إغلاق أي modal', en: 'Close any open modal' },
];

export function KeyboardShortcutsModal() {
  const language = useEditor((s) => s.language);
  const [open, setOpen] = useState(false);
  const isAr = language === 'ar';

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inTextField = tag === 'INPUT' || tag === 'TEXTAREA' || (e.target as HTMLElement | null)?.isContentEditable;
      if (inTextField) return;
      // Open on '?' (Shift+/ on most keyboards) — including the Arabic
      // question mark '؟' produced by Arabic keyboard layouts. Close on Escape.
      if (e.key === '?' || e.key === '؟' || (e.shiftKey && e.key === '/')) {
        e.preventDefault();
        setOpen((v) => !v);
      } else if (e.key === 'Escape' && open) {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={() => setOpen(false)}
      role="dialog"
      aria-modal="true"
      aria-labelledby="shortcuts-title"
    >
      <div
        className="h-full max-h-[100dvh] w-full overflow-y-auto rounded-none bg-card text-foreground shadow-xl sm:h-auto sm:max-h-[90dvh] sm:max-w-md sm:rounded-lg"
        onClick={(e) => e.stopPropagation()}
        dir={isAr ? 'rtl' : 'ltr'}
      >
        <div className="flex items-center justify-between border-b border-border px-5 py-3">
          <h2 id="shortcuts-title" className="text-lg font-bold text-foreground">
            {isAr ? '⌨ اختصارات لوحة المفاتيح' : '⌨ Keyboard Shortcuts'}
          </h2>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label={isAr ? 'إغلاق' : 'Close'}
          >
            ✕
          </button>
        </div>

        <div className="p-5">
          <ul className="space-y-2">
            {SHORTCUTS.map((s) => (
              <li
                key={s.en}
                className="flex items-center justify-between rounded border border-gray-100 bg-gray-50 px-3 py-2 dark:border-white/10 dark:bg-white/5"
              >
                <span className="text-sm text-gray-700 dark:text-gray-300">{isAr ? s.ar : s.en}</span>
                <span className="flex items-center gap-1">
                  {s.keys.map((k, i) => (
                    <React.Fragment key={k}>
                      <kbd className="rounded border border-gray-300 bg-white px-1.5 py-0.5 font-mono text-[11px] font-semibold text-gray-800 shadow-sm dark:border-white/10 dark:bg-gray-800 dark:text-gray-200">
                        {k}
                      </kbd>
                      {i < s.keys.length - 1 && (
                        <span className="text-[10px] text-gray-400 dark:text-gray-500">+</span>
                      )}
                    </React.Fragment>
                  ))}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-[11px] text-gray-500 dark:text-gray-500">
            {isAr ? 'اضغط ? في أي وقت لإعادة فتح هذه القائمة.' : 'Press ? any time to re-open this list.'}
          </p>
        </div>
      </div>
    </div>
  );
}
