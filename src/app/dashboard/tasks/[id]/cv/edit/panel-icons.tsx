'use client';

/**
 * Branded SVG icons for the AI feature panel triggers.
 *
 * One icon per panel — replaces the per-panel emoji glyphs (✨ 🔒 📊 etc.)
 * that were impossible to tell apart at the 16px row height on phones.
 * Every icon takes a className for sizing (defaults to h-4 w-4) and uses
 * stroke=currentColor so it inherits the trigger's tone color.
 *
 * Style: same stroked, rounded-cap aesthetic as the editor's other icons.
 */

import React from 'react';

type P = { className?: string };
const base = (c?: string) => c ?? 'h-4 w-4';

/** EnrichPanel — wand + sparkles = "auto-improve the whole CV." */
export const EnrichIcon = ({ className }: P) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={base(className)} aria-hidden>
    <path d="M4 20 14 10" strokeLinecap="round" />
    <path d="M16 4l2 2-2 2-2-2 2-2zM18 14l1 1-1 1-1-1 1-1zM6 4l1 1-1 1-1-1 1-1z" fill="currentColor" stroke="none" />
    <path d="M20 8h.01M12 4h.01M4 14h.01" strokeLinecap="round" />
  </svg>
);

/** AuditPanel — checklist clipboard = "scored, line-by-line review." */
export const AuditIcon = ({ className }: P) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={base(className)} aria-hidden>
    <rect x="6" y="3" width="12" height="18" rx="2" />
    <path d="M9 3v2h6V3" />
    <path d="M9 10l1.5 1.5L13 9M9 15l1.5 1.5L13 14" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** AtsMatchPanel — target ring = "match this CV to a job description." */
export const AtsMatchIcon = ({ className }: P) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={base(className)} aria-hidden>
    <circle cx="12" cy="12" r="9" />
    <circle cx="12" cy="12" r="5" />
    <circle cx="12" cy="12" r="1.5" fill="currentColor" />
  </svg>
);

/** CoverLetterPanel — letter with stylus accent = "AI writes your cover letter." */
export const CoverLetterIcon = ({ className }: P) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={base(className)} aria-hidden>
    <rect x="3" y="5" width="18" height="14" rx="2" />
    <path d="M3 7l9 6 9-6" />
  </svg>
);

/** QualityCheckPanel — magnifier over checkmark = "lint your writing." */
export const QualityCheckIcon = ({ className }: P) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={base(className)} aria-hidden>
    <circle cx="11" cy="11" r="6" />
    <path d="M21 21l-4.5-4.5" strokeLinecap="round" />
    <path d="M8.5 11l2 2 3-4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** MenaWarningsPanel — globe = "MENA-specific gotchas (RTL, dates, photo)." */
export const MenaWarningsIcon = ({ className }: P) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={base(className)} aria-hidden>
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
  </svg>
);

/** ImportPdfPanel — file with downward arrow = "pull a PDF into the editor." */
export const ImportPdfIcon = ({ className }: P) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={base(className)} aria-hidden>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
    <path d="M14 3v5h5" />
    <path d="M12 11v6M9 15l3 3 3-3" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** ImportTextPanel — pen on lines = "describe yourself and AI builds it." */
export const ImportTextIcon = ({ className }: P) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={base(className)} aria-hidden>
    <path d="M3 18h12M3 14h18M3 10h18M3 6h18" strokeLinecap="round" />
    <path d="M16 16l4 4 2-2-4-4-2 2z" fill="currentColor" stroke="none" />
  </svg>
);

/** CommandEditPanel — chat bubble with a spark = "tell the AI what to change." */
export const CommandEditIcon = ({ className }: P) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={base(className)} aria-hidden>
    <path d="M21 11.5a8.38 8.38 0 0 1-8.5 8.5 9 9 0 0 1-3.9-.9L3 21l1.9-5.6a8.5 8.5 0 0 1-.9-3.9 8.38 8.38 0 0 1 8.5-8.5 8.38 8.38 0 0 1 8.5 8.5z" strokeLinejoin="round" />
    <path d="M12 8l.8 2.2L15 11l-2.2.8L12 14l-.8-2.2L9 11l2.2-.8L12 8z" fill="currentColor" stroke="none" />
  </svg>
);

/** VersionHistoryPanel — clock with rotating arrow = "time-travel through edits." */
export const VersionHistoryIcon = ({ className }: P) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={base(className)} aria-hidden>
    <path d="M3 12a9 9 0 1 0 3-6.7L3 8" strokeLinecap="round" />
    <path d="M3 3v5h5" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M12 7v5l3 2" strokeLinecap="round" />
  </svg>
);
