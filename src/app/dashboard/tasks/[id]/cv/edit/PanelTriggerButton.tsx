'use client';

/**
 * PanelTriggerButton — the unified trigger pill for every AI feature in the
 * editor toolbar (Enrich, Audit, ATS Match, Cover Letter, Import PDF, etc.).
 *
 * Replaces the prior pattern where each panel rendered its own ad-hoc
 * <button> with a single emoji + a label that was hidden on mobile. That
 * pattern produced a row of nine identical-looking 🔒 icons on phones —
 * users couldn't tell features apart, and the locks felt like punishment
 * instead of "here's what you can unlock."
 *
 * The new design:
 *   - branded SVG icon (currentColor, sized to the pill, never an emoji)
 *   - feature name ALWAYS visible (even on the 320px viewports)
 *   - "PRO" badge for locked features, not a generic 🔒
 *   - color hints: AI features get teal/purple gradient hint, Import gets
 *     blue, Audit-style get amber. All within the dark editor surface so
 *     the row reads as a cohesive premium toolkit.
 *
 * Each panel still owns its own dialog/sheet — this is the trigger only.
 */

import React, { useEffect } from 'react';
import { formatArNotices } from './arabic-plural';

export type PanelTone =
  | 'ai'          // Enrich, Audit, Cover Letter — value-add AI
  | 'analyze'    // ATS Match, Quality Check, MENA Warnings — diagnostics
  | 'import'      // PDF / text import
  | 'utility';    // Version history, etc.

/** CustomEvent name the AI-tools sheet fires to open a panel by id. */
export const OPEN_PANEL_EVENT = 'cvv2:open-panel';

interface PanelTriggerButtonProps {
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  /** Short helper text for the tooltip / future preview card. */
  description?: string;
  /** True when the user's tier unlocks this feature. */
  allowed: boolean;
  isAr?: boolean;
  /** Visual tone — see PanelTone above. */
  tone?: PanelTone;
  /** Loading indicator (used by Enrich + ATS Match for in-flight runs). */
  busy?: boolean;
  /** Optional notification count (Quality + MENA warnings). Renders a
   * red pill on the end side of the button. 0 hides the badge. */
  count?: number;
  /** Color hint for the count badge: 'warn' (amber), 'danger' (red),
   * 'info' (teal). Defaults to 'info'. */
  countTone?: 'info' | 'warn' | 'danger';
  /** Stable id — when the AI-tools sheet dispatches OPEN_PANEL_EVENT with
   * this id, the trigger fires its own onClick (same path as a real tap,
   * so entitlement/paywall logic in the panel keeps working). */
  panelId?: string;
}

// Tones are token/theme aware — the toolbar surface is bg-card in both
// modes now (the old classes assumed a permanently dark bar).
const TONE_CLASSES: Record<PanelTone, { allowed: string; locked: string }> = {
  ai: {
    allowed:
      'border-violet-200 bg-violet-50 text-violet-800 hover:bg-violet-100 dark:border-violet-500/30 dark:bg-violet-500/10 dark:text-violet-200 dark:hover:bg-violet-500/20',
    locked:
      'border-violet-200/70 bg-violet-50/60 text-violet-700/90 hover:bg-violet-100 dark:border-violet-500/20 dark:bg-violet-500/5 dark:text-violet-200/80 dark:hover:bg-violet-500/15',
  },
  analyze: {
    allowed:
      'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200 dark:hover:bg-emerald-500/20',
    locked:
      'border-emerald-200/70 bg-emerald-50/60 text-emerald-700/90 hover:bg-emerald-100 dark:border-emerald-500/20 dark:bg-emerald-500/5 dark:text-emerald-200/80 dark:hover:bg-emerald-500/15',
  },
  import: {
    allowed:
      'border-sky-200 bg-sky-50 text-sky-800 hover:bg-sky-100 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-200 dark:hover:bg-sky-500/20',
    locked:
      'border-sky-200/70 bg-sky-50/60 text-sky-700/90 hover:bg-sky-100 dark:border-sky-500/20 dark:bg-sky-500/5 dark:text-sky-200/80 dark:hover:bg-sky-500/15',
  },
  utility: {
    allowed:
      'border-border bg-muted/60 text-foreground/80 hover:bg-muted',
    locked:
      'border-border bg-muted/40 text-foreground/70 hover:bg-muted',
  },
};

const COUNT_TONE_CLASSES: Record<'info' | 'warn' | 'danger', string> = {
  info: 'bg-cvteal-500 text-white',
  warn: 'bg-amber-500 text-amber-950',
  danger: 'bg-red-500 text-white',
};

export function PanelTriggerButton({
  onClick,
  icon,
  label,
  description,
  allowed,
  isAr,
  tone = 'ai',
  busy = false,
  count,
  countTone = 'info',
  panelId,
}: PanelTriggerButtonProps) {
  const t = TONE_CLASSES[tone];

  // Programmatic open (AI-tools bottom sheet on mobile). Routed through the
  // SAME onClick as a physical tap so paywall/entitlement checks still run.
  useEffect(() => {
    if (!panelId) return;
    const handler = (e: Event) => {
      if ((e as CustomEvent).detail === panelId) onClick();
    };
    window.addEventListener(OPEN_PANEL_EVENT, handler);
    return () => window.removeEventListener(OPEN_PANEL_EVENT, handler);
  }, [panelId, onClick]);

  return (
    <button
      type="button"
      onClick={onClick}
      title={
        description
          ? description
          : allowed
            ? label
            : isAr
              ? `${label} — متاحة في خطة Pro`
              : `${label} — available on Pro`
      }
      aria-label={
        allowed
          ? (count && count > 0
              ? (isAr
                  ? `${label} — ${formatArNotices(count)}`
                  : `${label} — ${count} notice${count === 1 ? '' : 's'}`)
              : label)
          : isAr
            ? `${label} (مميزة)`
            : `${label} (Pro)`
      }
      className={`group/trigger relative hidden h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-bold transition-all active:scale-95 disabled:opacity-60 md:inline-flex ${
        allowed ? t.allowed : t.locked
      }`}
    >
      <span className="flex h-4 w-4 items-center justify-center">{busy ? <Spinner /> : icon}</span>
      <span className="whitespace-nowrap">{label}</span>
      {!allowed && <ProBadge isAr={isAr} />}
      {!!count && count > 0 && (
        <span
          aria-hidden="true"
          className={`ms-0.5 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full px-1 text-[9px] font-black leading-none ${COUNT_TONE_CLASSES[countTone]}`}
        >
          {count > 99 ? '99+' : count}
        </span>
      )}
    </button>
  );
}

function Spinner() {
  return (
    <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4 animate-spin" aria-hidden>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

function ProBadge({ isAr }: { isAr?: boolean }) {
  return (
    <span
      className="ms-0.5 rounded-md bg-gradient-to-r from-amber-400 to-amber-500 px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wide text-amber-950 shadow-sm"
      aria-label={isAr ? 'مميزة Pro' : 'Pro feature'}
    >
      PRO
    </span>
  );
}
