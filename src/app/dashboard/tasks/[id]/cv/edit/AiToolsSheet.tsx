'use client';

/**
 * AiToolsSheet — mobile entry point for every AI/analysis tool in the editor.
 *
 * On phones the old UI crammed 9 pill triggers into a horizontal scroll strip;
 * users saw 1–2 of them and had no idea the rest existed. This sheet replaces
 * the strip with ONE prominent "✨ أدوات الذكاء" button that slides up a
 * labeled, described, grouped list — the pattern non-technical users know
 * from every messaging/share sheet on their phone.
 *
 * It does NOT re-implement any tool: each row dispatches OPEN_PANEL_EVENT and
 * the corresponding panel's own trigger (mounted, hidden, in the Toolbar)
 * runs its normal onClick — entitlement checks, paywall, dialogs all intact.
 */

import React, { useEffect, useState } from 'react';
import { useEditor } from '@/lib/cv-v2/editor/store';
import { useEntitlementStore } from '@/lib/cv-v2/entitlements/use-entitlement';
import { OPEN_PANEL_EVENT } from './PanelTriggerButton';
import { SparkleIcon, CloseIcon } from './icons';

type ToolDef = {
  id: string;
  ar: string;
  en: string;
  descAr: string;
  descEn: string;
  emoji: string;
  group: 'ai' | 'check' | 'more';
};

const TOOLS: ToolDef[] = [
  { id: 'command',      ar: 'عدّل بالمحادثة', en: 'Edit by chat',   emoji: '💬', group: 'ai',
    descAr: 'اكتب اللي عايز تعدّله والـ AI ينفّذه بعد مراجعتك', descEn: 'Tell the AI what to change — you review, then apply' },
  { id: 'enrich',       ar: 'تحسين شامل',    en: 'Enrich CV',      emoji: '✨', group: 'ai',
    descAr: 'تحسين الملخص والمهام والمهارات بضغطة واحدة', descEn: 'Upgrade summary, bullets & skills in one tap' },
  { id: 'jd-match',     ar: 'مطابقة الوظيفة', en: 'JD Match',       emoji: '🎯', group: 'ai',
    descAr: 'حط إعلان الوظيفة وشوف نسبة التطابق والكلمات الناقصة', descEn: 'Paste a job ad — see match % and missing keywords' },
  { id: 'cover-letter', ar: 'رسالة تقديم',    en: 'Cover letter',   emoji: '✉️', group: 'ai',
    descAr: 'رسالة تقديم جاهزة ومتفصّلة على سيرتك', descEn: 'A tailored cover letter written for you' },
  { id: 'audit',        ar: 'تقييم السيرة',   en: 'Audit CV',       emoji: '📊', group: 'ai',
    descAr: 'تقييم شامل بدرجة ونصايح للتحسين', descEn: 'Full review with a score + fixes' },
  { id: 'quality',      ar: 'فحص الكتابة',    en: 'Writing check',  emoji: '📝', group: 'check',
    descAr: 'يمسك الأخطاء والكلام الضعيف في سيرتك', descEn: 'Catches weak or broken writing' },
  { id: 'market',       ar: 'فحص السوق',      en: 'Market check',   emoji: '🌍', group: 'check',
    descAr: 'جاهزية سيرتك لسوق الخليج ومصر', descEn: 'Readiness for GCC & Egypt markets' },
  { id: 'import-pdf',   ar: 'استيراد PDF',    en: 'Import PDF',     emoji: '📄', group: 'more',
    descAr: 'ارفع سيرتك القديمة والمحرر يتملي تلقائيًا', descEn: 'Upload your old CV — the editor fills itself' },
  { id: 'import-text',  ar: 'اكتب عن نفسك',   en: 'Write about you', emoji: '💬', group: 'more',
    descAr: 'احكي عن شغلك بكلامك وهنحوّله لسيرة', descEn: 'Tell us about your work — we turn it into a CV' },
  { id: 'versions',     ar: 'الإصدارات',      en: 'Versions',       emoji: '🕘', group: 'more',
    descAr: 'ارجع لأي نسخة قديمة من سيرتك', descEn: 'Restore any earlier version' },
];

const GROUP_LABEL: Record<ToolDef['group'], { ar: string; en: string }> = {
  ai:    { ar: 'اكتب أحسن بالذكاء الاصطناعي', en: 'Write better with AI' },
  check: { ar: 'فحوصات سريعة',               en: 'Quick checks' },
  more:  { ar: 'أدوات إضافية',               en: 'More tools' },
};

export function AiToolsSheet() {
  const language = useEditor((s) => s.language);
  const isAr = language === 'ar';
  const [open, setOpen] = useState(false);
  // AI quota visibility — "باقيلك N من M" so the spend is never a surprise.
  // Free has no AI quota (AI is Pro-only), so the line renders on paid tiers.
  const ent = useEntitlementStore((s) => s.current);
  const quotaLine =
    ent && ent.tier !== 'free'
      ? ent.aiQuota.limit < 0
        ? isAr
          ? 'استدعاءات AI بدون حدود'
          : 'Unlimited AI calls'
        : isAr
          ? `باقيلك ${Math.max(0, ent.aiQuota.limit - ent.aiQuota.used)} من ${ent.aiQuota.limit} استدعاء AI`
          : `${Math.max(0, ent.aiQuota.limit - ent.aiQuota.used)} of ${ent.aiQuota.limit} AI calls left`
      : null;

  // Lock body scroll while the sheet is open (iOS momentum bleed-through).
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, [open]);

  const launch = (id: string) => {
    setOpen(false);
    // Let the sheet's close paint first so the panel's dialog doesn't fight
    // the closing animation for the top layer.
    setTimeout(() => {
      window.dispatchEvent(new CustomEvent(OPEN_PANEL_EVENT, { detail: id }));
    }, 80);
  };

  const groups: ToolDef['group'][] = ['ai', 'check', 'more'];

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="flex h-11 shrink-0 items-center gap-1.5 rounded-xl bg-violet-600 px-3.5 text-sm font-bold text-white shadow-sm transition hover:bg-violet-700 active:scale-95"
      >
        <SparkleIcon className="h-4 w-4" />
        {isAr ? 'أدوات ذكية' : 'AI tools'}
      </button>

      {open && (
        <div
          className="fixed inset-0 z-[70] flex flex-col justify-end bg-black/50 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-label={isAr ? 'أدوات الذكاء الاصطناعي' : 'AI tools'}
          dir={isAr ? 'rtl' : 'ltr'}
          onClick={() => setOpen(false)}
        >
          <div
            className="max-h-[85dvh] animate-slide-up overflow-y-auto rounded-t-3xl bg-card pb-[max(env(safe-area-inset-bottom),1rem)] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Grab handle + header */}
            <div className="sticky top-0 z-10 rounded-t-3xl bg-card px-5 pt-3">
              <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-muted-foreground/30" aria-hidden />
              <div className="flex items-center justify-between pb-2">
                <div className="min-w-0">
                  <h2 className="text-base font-extrabold text-foreground">
                    {isAr ? '✨ أدوات الذكاء الاصطناعي' : '✨ AI tools'}
                  </h2>
                  {quotaLine && (
                    <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{quotaLine}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  aria-label={isAr ? 'إغلاق' : 'Close'}
                  className="flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground transition hover:bg-muted hover:text-foreground"
                >
                  <CloseIcon className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="space-y-4 px-4 pt-1">
              {groups.map((g) => (
                <section key={g} aria-label={isAr ? GROUP_LABEL[g].ar : GROUP_LABEL[g].en}>
                  <p className="mb-1.5 px-1 text-xs font-bold text-muted-foreground">
                    {isAr ? GROUP_LABEL[g].ar : GROUP_LABEL[g].en}
                  </p>
                  <div className="overflow-hidden rounded-2xl border border-border">
                    {TOOLS.filter((t) => t.group === g).map((t, i, arr) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => launch(t.id)}
                        className={`flex w-full items-center gap-3 bg-card px-4 py-3.5 text-start transition active:bg-muted hover:bg-muted/60 ${
                          i < arr.length - 1 ? 'border-b border-border' : ''
                        }`}
                      >
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-muted text-lg" aria-hidden>
                          {t.emoji}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-bold text-foreground">
                            {isAr ? t.ar : t.en}
                          </span>
                          <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                            {isAr ? t.descAr : t.descEn}
                          </span>
                        </span>
                        <span className="shrink-0 text-muted-foreground/60" aria-hidden>
                          {isAr ? '‹' : '›'}
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
