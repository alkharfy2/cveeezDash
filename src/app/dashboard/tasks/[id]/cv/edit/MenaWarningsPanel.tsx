'use client';

/**
 * MenaWarningsPanel — pre-publish "did you forget anything regional?" check.
 *
 * UX:
 *   - Toolbar button with a count badge (e.g., 🌍 3) — colour matches the
 *     highest severity active. Click → modal with grouped warnings.
 *   - Target-market selector at the top (auto-detected via inferTargetMarket
 *     when the user hasn't picked one yet).
 *   - Warnings render in 3 sections (Critical → Important → Info). Each
 *     warning shows title + body + optional fix hint, bilingual.
 *
 * This is a CLIENT-SIDE static analysis — runs on every editor render via
 * useMemo, no AI call, no quota. It's "always-on quality coaching."
 */

import React, { useEffect, useMemo, useState } from 'react';
import { useEditor } from '@/lib/cv-v2/editor/store';
import {
  analyzeMenaCompliance,
  countBySeverity,
  inferTargetMarket,
  type MenaSeverity,
  type MenaWarning,
  type TargetMarket,
} from '@/lib/cv-v2/mena/rules';
import { PanelTriggerButton } from './PanelTriggerButton';
import { MenaWarningsIcon } from './panel-icons';

const MARKET_LABEL: Record<TargetMarket, { en: string; ar: string; flag: string }> = {
  egypt: { en: 'Egypt', ar: 'مصر', flag: '🇪🇬' },
  gulf: { en: 'Gulf (KSA/UAE/QA/KW/BH/OM)', ar: 'الخليج (السعودية/الإمارات...)', flag: '🇸🇦' },
  levant: { en: 'Levant (JO/LB/SY/PS)', ar: 'الشام (الأردن/لبنان...)', flag: '🇯🇴' },
  western: { en: 'Western (US/UK/CA/EU)', ar: 'سوق غربي (أمريكا/بريطانيا...)', flag: '🇺🇸' },
  global: { en: 'Global / Mixed', ar: 'عالمي / مختلط', flag: '🌍' },
};

const SEVERITY_STYLE: Record<
  MenaSeverity,
  { badge: string; icon: string; label: { en: string; ar: string } }
> = {
  critical: {
    badge: 'border-red-300 bg-red-50 text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300',
    icon: '🚨',
    label: { en: 'Critical', ar: 'حرج' },
  },
  important: {
    badge: 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300',
    icon: '⚠️',
    label: { en: 'Important', ar: 'مهم' },
  },
  info: {
    badge: 'border-sky-300 bg-sky-50 text-sky-800 dark:border-sky-900/60 dark:bg-sky-950/40 dark:text-sky-300',
    icon: '💡',
    label: { en: 'Suggestion', ar: 'اقتراح' },
  },
};

/** Stable per-editor session id so suppression doesn't leak across users. */
function suppressionKey(uid: string | null): string {
  return `cv-v2/mena-suppressed:${uid ?? 'anon'}`;
}

function loadSuppressed(uid: string | null): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = localStorage.getItem(suppressionKey(uid));
    if (!raw) return new Set();
    return new Set(JSON.parse(raw) as string[]);
  } catch {
    return new Set();
  }
}

function saveSuppressed(uid: string | null, ids: Set<string>) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(suppressionKey(uid), JSON.stringify(Array.from(ids)));
  } catch {
    /* localStorage full / disabled — silently degrade */
  }
}

export function MenaWarningsPanel() {
  const profile = useEditor((s) => s.profile);
  const language = useEditor((s) => s.language);
  const ownerUid = useEditor((s) => s.ownerUid);

  const isAr = language === 'ar';

  const [open, setOpen] = useState(false);
  const [market, setMarket] = useState<TargetMarket>(() => inferTargetMarket(profile) ?? 'global');
  const [suppressed, setSuppressed] = useState<Set<string>>(() => loadSuppressed(ownerUid));

  // Refresh suppression set if the owner changes (different account opened).
  useEffect(() => {
    setSuppressed(loadSuppressed(ownerUid));
  }, [ownerUid]);

  // Re-infer market when the profile becomes known enough.
  useEffect(() => {
    const inferred = inferTargetMarket(profile);
    if (inferred && market === 'global') setMarket(inferred);
  // We deliberately don't depend on `market` — first inference wins, then
  // the user can override via the selector and we don't bounce it back.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const warnings = useMemo(
    () => analyzeMenaCompliance(profile, market).filter((w) => !suppressed.has(w.id)),
    [profile, market, suppressed],
  );
  const counts = useMemo(() => countBySeverity(warnings), [warnings]);
  const total = counts.critical + counts.important + counts.info;
  const highest: MenaSeverity | null =
    counts.critical > 0 ? 'critical' : counts.important > 0 ? 'important' : counts.info > 0 ? 'info' : null;

  const toggleSuppress = (id: string) => {
    setSuppressed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      saveSuppressed(ownerUid, next);
      return next;
    });
  };

  const groupedBySeverity = useMemo(() => {
    const g: Record<MenaSeverity, MenaWarning[]> = { critical: [], important: [], info: [] };
    for (const w of warnings) g[w.severity].push(w);
    return g;
  }, [warnings]);

  // Button color is now driven by PanelTriggerButton's tone="analyze" plus
  // a count-derived countTone ('danger' for critical, 'warn' for important,
  // 'info' otherwise). The old btnColour ladder was removed when triggers
  // were unified across all panels.

  return (
    <>
      <PanelTriggerButton
        panelId="market"
        onClick={() => setOpen(true)}
        icon={<MenaWarningsIcon />}
        label={isAr ? 'فحص السوق' : 'Market check'}
        description={
          isAr
            ? `فحص جاهزية السوق (${total} ملاحظة)`
            : `Market readiness check (${total} note${total === 1 ? '' : 's'})`
        }
        allowed={true}
        isAr={isAr}
        tone="analyze"
        count={total}
        countTone={highest === 'critical' ? 'danger' : highest === 'important' ? 'warn' : 'info'}
      />

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="mena-title"
        >
          <div
            className="h-full max-h-[100dvh] w-full overflow-y-auto bg-card shadow-xl sm:h-auto sm:max-h-[92dvh] sm:max-w-3xl sm:rounded-lg"
            onClick={(e) => e.stopPropagation()}
            dir={isAr ? 'rtl' : 'ltr'}
          >
            <div className="sticky top-0 z-10 flex items-center justify-between border-b bg-card px-5 py-3">
              <h2 id="mena-title" className="text-lg font-bold text-foreground">
                🌍 {isAr ? 'فحص جاهزية السوق' : 'Market Readiness'}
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

            <div className="px-5 py-4">
              {/* Target-market selector */}
              <div className="mb-4 flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-foreground">
                  {isAr ? 'السوق المستهدف:' : 'Target market:'}
                </span>
                <select
                  value={market}
                  onChange={(e) => setMarket(e.target.value as TargetMarket)}
                  className="rounded border border-input bg-card px-2 py-1 text-sm focus:border-fuchsia-500 focus:outline-none"
                >
                  {(Object.keys(MARKET_LABEL) as TargetMarket[]).map((m) => (
                    <option key={m} value={m}>
                      {MARKET_LABEL[m].flag} {isAr ? MARKET_LABEL[m].ar : MARKET_LABEL[m].en}
                    </option>
                  ))}
                </select>
              </div>

              {/* Counts banner */}
              <div className="mb-4 flex flex-wrap gap-2 text-xs">
                {(['critical', 'important', 'info'] as MenaSeverity[]).map((sev) => (
                  <span
                    key={sev}
                    className={`rounded-full border px-2.5 py-0.5 font-semibold ${SEVERITY_STYLE[sev].badge}`}
                  >
                    {SEVERITY_STYLE[sev].icon}{' '}
                    {isAr ? SEVERITY_STYLE[sev].label.ar : SEVERITY_STYLE[sev].label.en}: {counts[sev]}
                  </span>
                ))}
              </div>

              {total === 0 && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-6 text-center dark:border-emerald-900/60 dark:bg-emerald-950/40">
                  <p className="text-2xl">✅</p>
                  <p className="mt-2 text-sm font-semibold text-emerald-900 dark:text-emerald-200">
                    {isAr
                      ? 'كل حاجة تمام للسوق ده.'
                      : 'All clear for this market.'}
                  </p>
                  <p className="mt-1 text-xs text-emerald-800 dark:text-emerald-300">
                    {isAr
                      ? 'الـ profile جاهز يتنشر. بدّل السوق المستهدف فوق لو حابب تتأكد لأسواق تانية.'
                      : 'Your profile is ready to publish. Switch the target market above to check against other regions.'}
                  </p>
                </div>
              )}

              {/* Sections */}
              {(['critical', 'important', 'info'] as MenaSeverity[]).map((sev) => {
                const list = groupedBySeverity[sev];
                if (list.length === 0) return null;
                return (
                  <section key={sev} className="mb-4">
                    <h3 className="mb-2 text-sm font-semibold text-foreground">
                      {SEVERITY_STYLE[sev].icon}{' '}
                      {isAr ? SEVERITY_STYLE[sev].label.ar : SEVERITY_STYLE[sev].label.en}{' '}
                      <span className="text-muted-foreground">({list.length})</span>
                    </h3>
                    <ul className="space-y-2">
                      {list.map((w) => (
                        <li
                          key={w.id}
                          className={`rounded-lg border px-4 py-3 ${SEVERITY_STYLE[sev].badge}`}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <p className="text-sm font-semibold">
                              {isAr ? w.titleAr : w.titleEn}
                            </p>
                            <button
                              type="button"
                              onClick={() => toggleSuppress(w.id)}
                              className="shrink-0 rounded border border-current bg-card/60 px-2 py-0.5 text-[10px] font-semibold hover:bg-card"
                              title={isAr ? 'تجاهل هذه الملاحظة' : 'Dismiss this note'}
                            >
                              {isAr ? 'تجاهل' : 'Dismiss'}
                            </button>
                          </div>
                          <p className="mt-1 text-xs leading-relaxed">
                            {isAr ? w.bodyAr : w.bodyEn}
                          </p>
                          {(isAr ? w.fixHintAr : w.fixHintEn) && (
                            <p className="mt-2 rounded bg-card/70 px-2 py-1 text-[11px] font-semibold">
                              💡 {isAr ? w.fixHintAr : w.fixHintEn}
                            </p>
                          )}
                        </li>
                      ))}
                    </ul>
                  </section>
                );
              })}

              {/* Dismissed-warnings reset link */}
              {suppressed.size > 0 && (
                <div className="mt-2 text-end">
                  <button
                    type="button"
                    onClick={() => {
                      setSuppressed(new Set());
                      saveSuppressed(ownerUid, new Set());
                    }}
                    className="text-xs text-muted-foreground underline hover:text-foreground"
                  >
                    {isAr
                      ? `استرجاع ${suppressed.size} ملاحظة متجاهلة`
                      : `Restore ${suppressed.size} dismissed note${suppressed.size === 1 ? '' : 's'}`}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
