'use client';

/**
 * Shared form fields for the editor. Bilingual + plain inputs + buttons.
 *
 * Visual contract (Phase 41 redesign → 2026-05 UI pass):
 *   - Single primary input per field, in the editor's active language.
 *   - As soon as the user blurs (debounced), the AI translates to the other
 *     side automatically — they don't have to type each field twice.
 *   - The translated value renders below as a small preview line, click to
 *     edit if the auto-translation needs tweaking.
 *   - For sensitive fields (full name, contact handles) auto-translate is
 *     skipped — see `autoTranslate` prop.
 *
 * All surfaces use design tokens (card / border / foreground / muted /
 * cvteal) so the editor adapts to dark mode and matches the my-cvs UI.
 */

import React, { useEffect, useId, useRef, useState } from 'react';
import type { BilingualText } from '@/lib/cv-v2';
import { useEditor } from '@/lib/cv-v2/editor/store';
import { cvV2TranslateText, type TranslateInput } from '@/lib/cv-v2/ai/client';
import { trackAi } from '@/lib/cv-v2/analytics';
import { useEntitlementStore } from '@/lib/cv-v2/entitlements/use-entitlement';
import { hasAiQuota, isFeatureAllowed } from '@/lib/cv-v2/entitlements/schema';
import { SparkleIcon, RefreshIcon, CloseIcon, PlusIcon } from './icons';

/** Maps the editor field label to the AI translator's fieldKind enum. */
function inferFieldKind(label: string): TranslateInput['fieldKind'] {
  const l = label.toLowerCase();
  if (l.includes('title') || l.includes('مسمى')) return 'jobTitle';
  if (l.includes('company') || l.includes('شركة')) return 'company';
  if (l.includes('location') || l.includes('موقع')) return 'location';
  if (l.includes('summary') || l.includes('ملخص')) return 'summary';
  if (l.includes('responsibility') || l.includes('مسؤولية')) return 'responsibility';
  if (l.includes('skill') || l.includes('مهارة') || l.includes('مهارات')) return 'skill';
  if (l.includes('degree') || l.includes('درجة')) return 'degree';
  if (l.includes('institution') || l.includes('مؤسسة') || l.includes('field of study') || l.includes('تخصص'))
    return 'institution';
  if (l.includes('description') || l.includes('وصف')) return 'description';
  if (l.includes('name') || l.includes('اسم')) return 'name';
  return 'other';
}

// Jobseeker-style: label sits above, input is a soft filled field (no hard
// border) that lifts to a white surface + cvteal ring on focus.
const labelCls = 'block text-xs font-semibold text-foreground/85 dark:text-foreground/90';
const inputCls =
  'w-full rounded-lg border border-transparent bg-muted/70 px-3 py-2.5 text-sm text-foreground placeholder:text-muted-foreground/60 transition focus:border-cvteal-500 focus:bg-card focus:outline-none focus:ring-2 focus:ring-cvteal-500/20';

/** Small "AI" pill — one consistent affordance everywhere AI assists. */
export function AiBadge({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1 text-[9px] font-medium normal-case text-cvteal-600 dark:text-cvteal-300">
      <SparkleIcon className="h-2.5 w-2.5" />
      {children}
    </span>
  );
}

export function BilingualField({
  label,
  value,
  onChange,
  multiline,
  /**
   * When true (default) auto-translates the primary input to the other
   * language on blur. For sensitive fields (names/handles) pass false.
   */
  autoTranslate = true,
}: {
  label: string;
  value: BilingualText;
  onChange: (next: BilingualText) => void;
  multiline?: boolean;
  autoTranslate?: boolean;
}) {
  const Tag = multiline ? 'textarea' : 'input';
  const editorLang = useEditor((s) => s.language);
  const isAr = editorLang === 'ar';
  const docLang = useEditor((s) => s.document.language);
  const isBilingual = docLang === 'bilingual';
  const fieldId = useId();

  const primary = isAr ? value.ar : value.en;
  const secondary = isAr ? value.en : value.ar;
  // Always-current snapshot of `primary` so an in-flight translate() can bail
  // if the user cleared/changed the field while the AI call was awaiting.
  const primaryRef = useRef(primary);
  primaryRef.current = primary;
  // Track the latest secondary + value so an in-flight translate can detect a
  // manual edit to the OTHER language side and avoid clobbering it with a stale
  // closure.
  const secondaryRef = useRef(secondary);
  secondaryRef.current = secondary;
  const valueRef = useRef(value);
  valueRef.current = value;
  const setPrimary = (text: string) =>
    onChange(isAr ? { ...value, ar: text } : { ...value, en: text });
  const setSecondary = (text: string) =>
    onChange(isAr ? { ...valueRef.current, en: text } : { ...valueRef.current, ar: text });

  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [showSecondary, setShowSecondary] = useState(false);
  const lastTranslatedRef = useRef<string>('');
  // Auto-translate must only fire after the USER edits the field — never
  // when the value is set programmatically (e.g. by a PDF import populating
  // dozens of fields at once, which produced a flood of "تعذر الترجمة" red
  // errors when the rate limit hit). Flipped to true on the first onChange
  // from this input; the effect ignores the very first primary change after
  // mount until then.
  const userTypedRef = useRef<boolean>(false);
  // When the user is out of AI quota every field's auto-translate would
  // throw "Monthly AI limit reached" and surface a red banner. Read the
  // entitlement once so we can skip the call entirely and keep the form
  // quiet.
  // Select the DERIVED boolean, not the whole entitlement object: a filled CV
  // mounts dozens of BilingualFields, and selecting s.current made every one of
  // them re-render on any entitlement change (quota decrement after any AI call).
  // Selecting hasAiQuota(...) lets zustand bail out when the boolean is unchanged,
  // so a field re-renders only when its own quota state actually flips.
  const quotaOk = useEntitlementStore((s) => hasAiQuota(s.current as never));
  // Auto-translate is an AI feature — Free tier has it locked (2026-06-27 "AI is
  // paid"). Reading the gate here lets a locked/anonymous user fall back to
  // MANUAL dual entry instead of every field flashing a red "Couldn't translate"
  // (the feature would 403 server-side). Same derived-boolean selector rule as
  // quotaOk so a filled CV's dozens of fields don't all re-render on churn.
  const aiTranslateAllowed = useEntitlementStore((s) => isFeatureAllowed(s.current as never, 'ai_translate'));

  // Auto-translate only makes sense when ALL of these hold:
  //   - the field opts in (autoTranslate; names/handles opt out),
  //   - the document actually renders BOTH languages (bilingual) — otherwise the
  //     translated side is never shown, so translating is wasted work and the
  //     source of the "why is it translating? I only picked English" complaint,
  //   - the user's tier allows ai_translate, and
  //   - they still have AI quota.
  // When it doesn't hold we show a plain (single or manual-dual) field with no
  // AI badge and never fire a translate call.
  const canAutoTranslate = autoTranslate && isBilingual && aiTranslateAllowed && quotaOk;

  const translate = async (force = false) => {
    if (!canAutoTranslate) return;
    const source = primary.trim();
    if (!source) return;
    // `force` (manual Re-translate / Retry) bypasses the "already translated" and
    // "other side already has text" guards — those are only meant to suppress the
    // automatic path, not an explicit user request.
    if (!force && source === lastTranslatedRef.current) return;
    if (!force && secondary.trim() && lastTranslatedRef.current === '') return;
    setBusy(true);
    setErr(null);
    const capturedSecondary = secondaryRef.current;
    try {
      const { text } = await cvV2TranslateText({
        text: source,
        from: isAr ? 'ar' : 'en',
        to: isAr ? 'en' : 'ar',
        fieldKind: inferFieldKind(label),
      });
      // Drop the result if the user cleared/changed the PRIMARY, or manually
      // edited the SECONDARY side, while the AI call was in flight — otherwise
      // we'd overwrite the user's fresh text with a stale translation.
      if (primaryRef.current.trim() !== source) return;
      if (secondaryRef.current !== capturedSecondary) return;
      setSecondary(text);
      lastTranslatedRef.current = source;
      trackAi('cv_v2_translate_used', { direction: isAr ? 'toEn' : 'toAr', fieldKind: inferFieldKind(label) });
    } catch (e) {
      // Known route errors already arrive as bilingual strings from messageFor();
      // the only string this suppresses is the raw network TypeError
      // ('Failed to fetch'). Log the real error, show friendly bilingual copy.
      console.error('cv-v2 translate failed', e);
      setErr(isAr ? 'تعذّر الترجمة، حاول مرة أخرى' : "Couldn't translate, try again");
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!canAutoTranslate) return;
    if (!primary.trim()) return;
    if (primary === lastTranslatedRef.current) return;
    // Don't translate values that were set programmatically (mass import,
    // store hydration, etc.). The flag flips on the first user keystroke;
    // until then a populated primary is treated as "already there", not
    // "newly typed and needs translation".
    if (!userTypedRef.current) {
      lastTranslatedRef.current = primary;
      return;
    }
    const t = setTimeout(() => {
      translate();
    }, 1000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [primary, canAutoTranslate]);

  const forceRetranslate = async () => {
    lastTranslatedRef.current = '';
    await translate(true);
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={fieldId} className={labelCls}>
          {label}
          {canAutoTranslate && (
            <span className="ms-2">
              <AiBadge>{isAr ? 'ترجمة تلقائية' : 'auto-translate'}</AiBadge>
            </span>
          )}
        </label>
        {busy && (
          <span className="text-[10px] font-medium text-cvteal-600">
            {isAr ? 'يترجم…' : 'translating…'}
          </span>
        )}
      </div>
      <Tag
        id={fieldId}
        dir={isAr ? 'rtl' : 'ltr'}
        value={primary}
        onChange={(e) => {
          userTypedRef.current = true;
          setPrimary(e.target.value);
        }}
        placeholder={isAr ? 'بالعربية' : 'In English'}
        className={inputCls}
        rows={multiline ? 3 : undefined}
      />
      {/* Secondary language preview — bilingual CVs with AI auto-translate. */}
      {isBilingual && canAutoTranslate && (
        <div className="flex items-start gap-2 text-[11px]">
          <button
            type="button"
            onClick={() => setShowSecondary((v) => !v)}
            className="shrink-0 rounded-md border border-border bg-muted px-1.5 py-0.5 font-mono text-[9px] font-bold text-foreground/70 transition hover:bg-card"
            title={isAr ? 'فتح/إغلاق الجانب الإنجليزي' : 'Toggle Arabic side'}
          >
            {isAr ? 'EN' : 'AR'}
          </button>
          {showSecondary ? (
            <Tag
              dir={isAr ? 'ltr' : 'rtl'}
              value={secondary}
              onChange={(e) => setSecondary(e.target.value)}
              aria-label={`${label} — ${isAr ? 'English' : 'Arabic'}`}
              placeholder={isAr ? 'In English (auto-filled)' : 'بالعربية (تُملأ تلقائياً)'}
              className="flex-1 rounded-md border border-border bg-muted px-2 py-1 text-[12px] text-foreground transition focus:border-cvteal-500 focus:bg-card focus:outline-none focus:ring-2 focus:ring-cvteal-500/20"
              rows={multiline ? 2 : undefined}
            />
          ) : (
            <span
              className="flex-1 cursor-text truncate text-muted-foreground transition hover:text-foreground"
              dir={isAr ? 'ltr' : 'rtl'}
              onClick={() => setShowSecondary(true)}
            >
              {secondary || (isAr ? '(سيُملأ تلقائياً)' : '(will auto-fill)')}
            </span>
          )}
          {primary.trim() && (
            <button
              type="button"
              onClick={forceRetranslate}
              disabled={busy}
              className="shrink-0 rounded p-0.5 text-muted-foreground transition hover:text-cvteal-700 disabled:opacity-40"
              title={isAr ? 'إعادة الترجمة' : 'Re-translate'}
            >
              <RefreshIcon className="h-3 w-3" />
            </button>
          )}
        </div>
      )}
      {/* Manual second-language input — shown for a bilingual CV whenever
          auto-translate ISN'T active: sensitive fields (names/handles), AND the
          no-AI case (Free tier / out of quota). The user fills the other side by
          hand, so a bilingual CV is always completable without a working (paid)
          translator — no more broken "Couldn't translate" on every field. */}
      {isBilingual && !canAutoTranslate && (
        <div className="space-y-1">
          <span className="block text-[10px] font-medium text-muted-foreground">
            {isAr ? 'بالإنجليزية' : 'بالعربية'}
          </span>
          <Tag
            dir={isAr ? 'ltr' : 'rtl'}
            value={secondary}
            onChange={(e) => setSecondary(e.target.value)}
            aria-label={`${label} — ${isAr ? 'English' : 'Arabic'}`}
            placeholder={isAr ? 'In English' : 'بالعربية'}
            className="w-full rounded-lg border border-border bg-muted px-3 py-2 text-sm text-foreground transition focus:border-cvteal-500 focus:bg-card focus:outline-none focus:ring-2 focus:ring-cvteal-500/20"
            rows={multiline ? 2 : undefined}
          />
        </div>
      )}
      {/* Only in auto-translate mode: if the feature/quota flips off mid-session
          we drop to manual dual entry, so a stale error + dead Retry must hide. */}
      {err && canAutoTranslate && (
        <p className="flex flex-wrap items-center gap-2 text-[11px] text-rose-600">
          <span>{err}</span>
          <button
            type="button"
            onClick={forceRetranslate}
            disabled={busy}
            className="rounded border border-rose-300 px-1.5 py-0.5 font-semibold text-rose-700 transition hover:bg-rose-50 disabled:opacity-50 dark:border-rose-500/50 dark:text-rose-300 dark:hover:bg-rose-950/40"
          >
            {isAr ? 'إعادة المحاولة' : 'Retry'}
          </button>
        </p>
      )}
    </div>
  );
}

export function PlainField({
  label,
  value,
  onChange,
  type,
  placeholder,
  dir,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  type?: string;
  placeholder?: string;
  /**
   * Force text direction. Email / phone / URL values are inherently LTR;
   * inside the RTL Arabic form they were rendering reversed
   * ("+966 50 123 4567" → "4567 123 50 966+"). Pass dir="ltr" for them.
   */
  dir?: 'ltr' | 'rtl';
}) {
  const fieldId = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={fieldId} className={labelCls}>{label}</label>
      <input
        id={fieldId}
        type={type ?? 'text'}
        value={value}
        placeholder={placeholder}
        dir={dir}
        onChange={(e) => onChange(e.target.value)}
        className={inputCls}
      />
    </div>
  );
}

/**
 * TagsInput — comma- or Enter-separated input that renders each entry as a
 * removable chip. Used for project technologies and other small string-array
 * fields where comma-juggling is friction.
 */
export function TagsInput({
  label,
  values,
  onChange,
  placeholder,
}: {
  label: string;
  values: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
}) {
  const fieldId = useId();
  const editorLang = useEditor((s) => s.language);
  const isAr = editorLang === 'ar';
  const [draft, setDraft] = useState('');

  const commit = (raw: string) => {
    const next = raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (next.length === 0) return;
    const merged = [...values];
    for (const v of next) if (!merged.includes(v)) merged.push(v);
    onChange(merged);
    setDraft('');
  };

  const removeAt = (idx: number) => {
    onChange(values.filter((_, i) => i !== idx));
  };

  return (
    <div className="space-y-1.5">
      <label htmlFor={fieldId} className={labelCls}>
        {label}
      </label>
      <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-transparent bg-muted/70 px-2 py-1.5 transition focus-within:border-cvteal-500 focus-within:bg-card focus-within:ring-2 focus-within:ring-cvteal-500/20">
        {values.map((v, i) => (
          <span
            key={`${v}-${i}`}
            className="inline-flex items-center gap-1 rounded-full bg-cvteal-100 px-2 py-0.5 text-xs font-medium text-cvteal-800 dark:bg-cvteal-900/50 dark:text-cvteal-200"
          >
            {v}
            <button
              type="button"
              onClick={() => removeAt(i)}
              className="text-cvteal-700 hover:text-rose-600 dark:text-cvteal-300"
              aria-label={isAr ? `حذف ${v}` : `Remove ${v}`}
            >
              ×
            </button>
          </span>
        ))}
        <input
          id={fieldId}
          value={draft}
          placeholder={placeholder ?? (isAr ? 'اكتب واضغط Enter' : 'Type and press Enter')}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',') {
              e.preventDefault();
              commit(draft);
            } else if (e.key === 'Backspace' && draft === '' && values.length > 0) {
              removeAt(values.length - 1);
            }
          }}
          onBlur={() => {
            if (draft.trim()) commit(draft);
          }}
          className="flex-1 min-w-[8ch] bg-transparent px-1 py-1 text-sm text-foreground placeholder:text-muted-foreground/60 focus:outline-none"
        />
      </div>
    </div>
  );
}

export function SelectField<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (next: T) => void;
}) {
  const fieldId = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={fieldId} className={labelCls}>{label}</label>
      <select
        id={fieldId}
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
        className="w-full rounded-lg border border-transparent bg-muted/70 px-3 py-2.5 text-sm text-foreground transition focus:border-cvteal-500 focus:bg-card focus:outline-none focus:ring-2 focus:ring-cvteal-500/20"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

export function Section({
  title,
  count,
  defaultOpen,
  onAdd,
  addLabel,
  children,
}: {
  title: string;
  count?: number;
  defaultOpen?: boolean;
  onAdd?: () => void;
  addLabel?: string;
  children: React.ReactNode;
}) {
  // Default OPEN: every <Section> is hosted inside a BlockCard body (which already
  // provides its own collapse affordance), so a second collapsed accordion just
  // forced an extra click before the Add/edit controls — and hid the fields in the
  // mobile step wizard. Open-by-default removes that redundant gate.
  const [open, setOpen] = useState(defaultOpen ?? true);
  return (
    <section className="rounded-xl border border-border bg-card">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full items-center justify-between px-3 py-2.5 text-start"
      >
        <span className="text-sm font-bold text-foreground">
          {title}
          {typeof count === 'number' && (
            <span className="ms-1.5 text-xs font-normal text-muted-foreground">({count})</span>
          )}
        </span>
        <span className="text-xs text-muted-foreground">{open ? '−' : '+'}</span>
      </button>
      {open && (
        <div className="space-y-3 border-t border-border p-3">
          {children}
          {onAdd && (
            <button
              type="button"
              onClick={onAdd}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-cvteal-400 px-3 py-2 text-xs font-semibold text-cvteal-700 transition hover:border-cvteal-500 hover:bg-cvteal-50/60 dark:border-cvteal-500/60 dark:text-cvteal-300 dark:hover:bg-cvteal-900/30"
            >
              <PlusIcon className="h-3.5 w-3.5" />
              {addLabel ?? 'Add'}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export function ItemCard({
  title,
  onRemove,
  children,
}: {
  title?: string;
  onRemove: () => void;
  children: React.ReactNode;
}) {
  const editorLang = useEditor((s) => s.language);
  const isAr = editorLang === 'ar';
  const removeLabel = isAr ? 'حذف' : 'Remove';
  return (
    <div className="group relative space-y-2 rounded-lg border border-border bg-muted/50 p-3 transition hover:border-cvteal-300">
      <div className="flex items-center justify-between">
        {title ? (
          <span className="text-xs font-semibold text-foreground/70">{title}</span>
        ) : (
          <span />
        )}
        {/* Visible by default (touch devices have no hover), fades to a
            hover-reveal only on fine-pointer desktops (md:). */}
        <button
          type="button"
          onClick={onRemove}
          className="rounded p-0.5 text-muted-foreground opacity-100 transition hover:bg-rose-50 hover:text-rose-600 md:opacity-0 md:group-hover:opacity-100 dark:hover:bg-rose-950/40"
          title={removeLabel}
          aria-label={removeLabel}
        >
          <CloseIcon className="h-3.5 w-3.5" />
        </button>
      </div>
      {children}
    </div>
  );
}

/** New-item ID generator (short, time-based, collision-resistant enough). */
export function genId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

export function blankBT(): BilingualText {
  return { ar: '', en: '' };
}
