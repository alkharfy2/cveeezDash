'use client';

/**
 * jobseeker-style template switcher.
 *
 * A single "Templates" button in the toolbar opens a panel showing all 9
 * presets as real-looking mini CV mockups. Clicking one calls loadPreset()
 * → the live preview re-renders in that template immediately, and the
 * selected one is highlighted. Replaces the plain <select> dropdown.
 */

import { useEffect, useState } from 'react';
import { useEditor } from '@/lib/cv-v2/editor/store';
import type { PresetId } from '@/lib/cv-v2';
import { useTemplateCatalog } from '@/lib/cv-v2/use-template-catalog';
import type { TemplateMeta } from '@/lib/cv-v2/template-catalog';
import { useToast } from '@/hooks/use-toast';
import { LayoutIcon } from './icons';
import { LiveTemplateThumb } from '@/components/cv-v2/LiveTemplateThumb';

const META: Record<string, { ar: string; en: string; bg: string; ring: string; twoCol?: boolean }> = {
  'classic-professional': { ar: 'كلاسيكي احترافي', en: 'Classic Professional', bg: '#1e3a5f', ring: '#2196f3' },
  'modern-two-column':    { ar: 'حديث عمودين', en: 'Modern Two-column', bg: '#0f766e', ring: '#14b8a6', twoCol: true },
  'executive':            { ar: 'تنفيذي', en: 'Executive', bg: '#0d0d0d', ring: '#c9a227' },
  'saudi-formal':         { ar: 'سعودي رسمي', en: 'Saudi Formal', bg: '#006c35', ring: '#bf9b30' },
  'tech-startup':         { ar: 'تك ستارت أب', en: 'Tech Startup', bg: '#14532d', ring: '#22c55e', twoCol: true },
  'academic':             { ar: 'أكاديمي', en: 'Academic', bg: '#374151', ring: '#3b82f6' },
  'creative':             { ar: 'إبداعي', en: 'Creative', bg: '#6b21a8', ring: '#c084fc', twoCol: true },
  'minimal-pro':          { ar: 'بسيط احترافي', en: 'Minimal Pro', bg: '#4b5563', ring: '#9ca3af' },
  'eu-format':            { ar: 'صيغة أوروبية', en: 'EU Format', bg: '#1e3a5f', ring: '#60a5fa' },
};

function Thumb({
  meta,
  active,
  lang,
  uploadedUrl,
  paid,
}: {
  meta: TemplateMeta;
  active: boolean;
  lang: 'ar' | 'en';
  /** Admin-uploaded preview image (Firebase Storage) — wins over the
   *  live render when present. Same precedence as the my-cvs gallery
   *  card so the in-editor switcher and the dashboard stay consistent. */
  uploadedUrl?: string;
  /** Paid (Pro) template — renders the amber PRO badge on the thumb so
   *  free users see the gate BEFORE styling for 30 min and hitting the
   *  paywall at download (same convention as StartWizard / gallery). */
  paid?: boolean;
}) {
  const m = META[meta.id] ?? META['classic-professional'];
  const bar = (w: string) => <div className="h-0.5 rounded-full bg-gray-200" style={{ width: w }} />;
  // Lightweight CSS mock shown ONLY until the live render mounts (thumb scrolls
  // into view) — never the final state anymore.
  const skeleton = (
    <div className="absolute inset-0 flex items-center justify-center">
      <div className="h-24 w-[72px] -rotate-3 rounded-sm bg-white p-1 shadow-md ring-1 ring-black/10">
        <div className="-mx-1 -mt-1 mb-1 px-1 py-0.5" style={{ backgroundColor: m.bg }}>
          <div className="h-0.5 w-3/4 rounded-full bg-white/80" />
          <div className="mt-0.5 h-0.5 w-1/2 rounded-full bg-white/50" />
        </div>
        {m.twoCol ? (
          <div className="flex gap-0.5">
            <div className="w-1/3 space-y-0.5">
              <div className="h-0.5 w-full rounded-full" style={{ backgroundColor: m.ring }} />
              {bar('100%')}{bar('70%')}
            </div>
            <div className="flex-1 space-y-0.5">
              <div className="h-0.5 w-2/3 rounded-full" style={{ backgroundColor: m.ring }} />
              {bar('100%')}{bar('80%')}{bar('60%')}
            </div>
          </div>
        ) : (
          <div className="space-y-0.5">
            <div className="h-0.5 w-1/3 rounded-full" style={{ backgroundColor: m.ring }} />
            {bar('100%')}{bar('85%')}
            <div className="mt-0.5 h-0.5 w-2/5 rounded-full" style={{ backgroundColor: m.ring }} />
            {bar('70%')}{bar('90%')}
          </div>
        )}
      </div>
    </div>
  );
  return (
    <div
      className={`relative flex h-28 items-center justify-center overflow-hidden rounded-t-lg ring-2 transition group-hover:scale-[1.02] ${
        active ? 'ring-cvteal-500' : 'ring-transparent'
      }`}
      style={{ backgroundColor: uploadedUrl ? m.bg : '#fff' }}
    >
      {uploadedUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={uploadedUrl}
          alt=""
          loading="lazy"
          className="absolute inset-0 h-full w-full object-cover object-top transition group-hover:scale-105"
        />
      ) : (
        <LiveTemplateThumb meta={meta} lang={lang} placeholder={skeleton} />
      )}
      {paid && (
        <span className="absolute top-1 inset-e-1 z-10 rounded-full bg-gradient-to-r from-amber-400 to-amber-500 px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wide text-amber-950 shadow-sm">
          PRO
        </span>
      )}
    </div>
  );
}

/**
 * @param up        Anchor the dropdown above (true) or below the trigger.
 * @param headless  Render NO trigger pill; instead listen for the
 *                  `cvv2:open-templates` event and show a FIXED, centered modal.
 *                  Mounted once at the always-visible editor root so a
 *                  programmatic open (StartOptionsBanner / paywall "pick a free
 *                  template") works on every tab — the anchored-dropdown pill
 *                  instances live inside the tab-gated preview pane and are
 *                  `display:none` (and thus their dropdown is invisible) when the
 *                  mobile Edit tab is active. Only the headless host listens for
 *                  the event, so there's never a double-open.
 */
export function TemplatesPanel({ up = true, headless = false }: { up?: boolean; headless?: boolean } = {}) {
  const presetId = useEditor((s) => s.document.preset);
  const loadPreset = useEditor((s) => s.loadPreset);
  const language = useEditor((s) => s.language);
  const isAr = language === 'ar';
  const [open, setOpen] = useState(false);
  // "Free only" filter — defaults ON when the picker was opened from the
  // TemplateLockedModal (a Free user just hit the paid-template gate at
  // download and asked for a free template), OFF for a normal open.
  const [freeOnly, setFreeOnly] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);
  const catalog = useTemplateCatalog();
  const { toast } = useToast();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  // Only the HEADLESS host responds to the programmatic-open event (so the
  // event opens the always-visible fixed modal, never a dropdown trapped in a
  // hidden pane, and never two pickers at once).
  useEffect(() => {
    if (!headless) return;
    const openPanel = (e: Event) => {
      // The TemplateLockedModal opens the picker with { freeOnly: true } so a
      // Free user lands on the templates they can actually export; a generic
      // open (StartOptionsBanner) leaves the filter off.
      setFreeOnly(Boolean((e as CustomEvent).detail?.freeOnly));
      setOpen(true);
    };
    window.addEventListener('cvv2:open-templates', openPanel);
    return () => window.removeEventListener('cvv2:open-templates', openPanel);
  }, [headless]);

  // Switch template. loadPreset resolves false / rejects when a custom
  // template's definition fails to fetch — keep the picker open and tell the
  // user instead of silently closing on a template that never applied.
  const pick = async (id: string) => {
    setSwitching(id);
    try {
      const ok = (await loadPreset(id as PresetId)) as unknown;
      if (ok === false) {
        toast({
          variant: 'destructive',
          title: isAr ? 'النموذج مش متاح دلوقتي' : 'Template unavailable',
          description: isAr ? 'جرب تاني بعد شوية.' : 'Please try again in a moment.',
        });
        return;
      }
      setOpen(false);
    } catch {
      toast({
        variant: 'destructive',
        title: isAr ? 'النموذج مش متاح دلوقتي' : 'Template unavailable',
        description: isAr ? 'جرب تاني بعد شوية.' : 'Please try again in a moment.',
      });
    } finally {
      setSwitching(null);
    }
  };

  // Grid source — the "free only" filter never hides the user's CURRENTLY
  // selected template (even if paid) so the active state stays visible.
  const visibleCatalog = freeOnly
    ? catalog.filter((t) => !t.paid || t.id === presetId)
    : catalog;

  const pickerBody = (
    <>
      <div className="mb-3 flex items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-bold text-foreground">
            {isAr ? `اختار قالب (${visibleCatalog.length})` : `Choose a template (${visibleCatalog.length})`}
          </h2>
          <p className="text-[11px] text-muted-foreground">
            {isAr ? 'بياناتك تفضل زي ما هي — التصميم بس بيتغير.' : 'Your content stays — only the design changes.'}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setFreeOnly((v) => !v)}
            aria-pressed={freeOnly}
            className={`rounded-full border px-2.5 py-1 text-[11px] font-bold transition ${
              freeOnly
                ? 'border-cvteal-500 bg-cvteal-50 text-cvteal-700 dark:bg-cvteal-950/40 dark:text-cvteal-300'
                : 'border-border text-muted-foreground hover:bg-muted hover:text-foreground'
            }`}
          >
            {isAr ? 'المجانية فقط' : 'Free only'}
          </button>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded p-1 text-muted-foreground transition hover:bg-muted"
            aria-label={isAr ? 'إغلاق' : 'Close'}
          >
            ✕
          </button>
        </div>
      </div>

      {/* Grid layout (wrapping) instead of a horizontal flex strip.
          The strip only showed 4 cards at a time and admins didn't
          discover the horizontal scroll — leaving the 17+ catalog
          feeling like the original 4-only list. A 4-column grid
          lays out every template at once and falls to vertical
          scroll past ~12 cards on a typical viewport. */}
      <div className="grid grid-cols-3 gap-3 sm:grid-cols-4">
        {visibleCatalog.map((t) => {
          const id = t.id;
          const fallbackMeta = META[id] ?? META['classic-professional'];
          // Catalog wins for the name — admin-authored customs use
          // their own bilingual label; built-ins fall back to the
          // hardcoded META if the catalog didn't override the name.
          const labelAr = t.nameAr || fallbackMeta.ar;
          const labelEn = t.nameEn || fallbackMeta.en;
          const active = id === presetId;
          return (
            <button
              key={id}
              type="button"
              disabled={switching !== null}
              onClick={() => void pick(id)}
              className={`group flex flex-col overflow-hidden rounded-xl border-2 text-start transition hover:shadow-lg disabled:opacity-60 ${
                active ? 'border-cvteal-500' : 'border-border hover:border-cvteal-300'
              }`}
            >
              <Thumb
                meta={t}
                active={active}
                lang={language}
                uploadedUrl={language === 'ar' ? t.imageArUrl : t.imageEnUrl}
                paid={t.paid}
              />
              <div className="flex items-center justify-between gap-1 p-2">
                <span className="truncate text-[11px] font-bold text-foreground">
                  {switching === id ? (isAr ? '…جارٍ التحميل' : 'Loading…') : isAr ? labelAr : labelEn}
                </span>
                {active && (
                  <span className="rounded-full bg-cvteal-100 px-1.5 py-0.5 text-[9px] font-bold text-cvteal-700 dark:bg-cvteal-900/40 dark:text-cvteal-300">
                    ✓
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </div>
    </>
  );

  // Headless host: a fixed, centered modal opened only via the event. Not
  // trapped in any tab-gated / display:none pane, so it works on every tab.
  if (headless) {
    if (!open) return null;
    return (
      <div
        className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4"
        onClick={() => setOpen(false)}
        role="dialog"
        aria-modal="true"
      >
        <div
          className="max-h-[85vh] w-[min(94vw,680px)] overflow-y-auto rounded-2xl border border-border bg-card p-4 shadow-2xl"
          onClick={(e) => e.stopPropagation()}
          dir={isAr ? 'rtl' : 'ltr'}
        >
          {pickerBody}
        </div>
      </div>
    );
  }

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="flex min-h-[44px] items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium text-foreground/80 transition hover:bg-muted md:min-h-0"
        title={isAr ? 'تغيير القالب' : 'Change template'}
      >
        <LayoutIcon className="h-4 w-4" />
        {isAr ? 'النماذج' : 'Templates'}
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
            className={`absolute inset-s-0 z-50 max-h-[70vh] w-[min(92vw,640px)] overflow-y-auto rounded-xl border border-border bg-card p-4 shadow-2xl ${
              up ? 'bottom-full mb-2' : 'top-full mt-2'
            }`}
            dir={isAr ? 'rtl' : 'ltr'}
          >
            {pickerBody}
          </div>
        </>
      )}
    </div>
  );
}
