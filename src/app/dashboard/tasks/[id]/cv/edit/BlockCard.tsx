'use client';

/**
 * BlockCard — the unified per-block card.
 *
 * Each block in the document gets one card. The card header shows the block
 * label, a drag handle, a visibility toggle, and a remove button (when the
 * block is optional). The body renders the form fields for THIS block's
 * underlying data — so editing the "Experience" card directly mutates
 * profile.experiences, and the preview updates within the auto-save debounce
 * window.
 *
 * Drives:
 *   profile.fullName/jobTitle/photoUrl/contact for the header block
 *   profile.summary for summary
 *   profile.<array> for each array block
 *   profile.gcc for gcc-info
 *   block.customContent for custom-text
 *   block.style.marginBottom for spacer
 *   (divider takes no input)
 */

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useEditor } from '@/lib/cv-v2/editor/store';
import { BLOCK_METADATA } from '@/lib/cv-v2/blocks/registry';
import type { Block } from '@/lib/cv-v2';
import { cvV2GenerateSummary } from '@/lib/cv-v2/ai/client';
import { trackAi } from '@/lib/cv-v2/analytics';
import { useEntitlement } from '@/lib/cv-v2/entitlements/use-entitlement';
import { classifyInlineAiError, type InlineAiError } from './inline-ai-error';
import {
  ExperienceEditor,
  EducationEditor,
  SkillsEditor,
  LanguagesEditor,
  CertificationsEditor,
  ProjectsEditor,
  AwardsEditor,
  VolunteerEditor,
  ReferencesEditor,
  StrengthsEditor,
  InterestsEditor,
  PublicationsEditor,
  CoursesEditor,
  SocialLinksEditor,
} from './SectionsForm';
import { BilingualField, PlainField, SelectField, AiBadge } from './FormFields';
import { PhotoUploadField } from './PhotoUploadField';
import { DragIcon, EyeIcon, EyeOffIcon, TrashIcon, SparkleIcon, PlusIcon, ChevronUpIcon, KebabIcon } from './icons';
import type { VisaStatus, MaritalStatus, SaudizationCategory } from '@/lib/cv-v2';

interface BlockCardProps {
  block: Block;
  /** Start expanded (used by the mobile wizard, which shows one step's
   *  fields immediately instead of the collapsed Jobseeker rows). */
  defaultExpanded?: boolean;
}

export function BlockCard({ block, defaultExpanded = false }: BlockCardProps) {
  const meta = BLOCK_METADATA[block.type];
  const language = useEditor((s) => s.language);
  const isAr = language === 'ar';
  // A titled custom-text block shows its OWN title in the section list, so
  // several custom sections are distinguishable instead of all reading
  // "Custom Text". Falls back to the generic label until a title is typed.
  const ct = block.type === 'custom-text' ? block.style.customTitle : undefined;
  const displayLabel =
    (ct && (ct[language]?.trim() || ct[language === 'ar' ? 'en' : 'ar']?.trim())) ||
    meta.label[language];
  const toggleVisibility = useEditor((s) => s.toggleBlockVisibility);
  const removeBlock = useEditor((s) => s.removeBlock);
  const [confirmRemove, setConfirmRemove] = useState(false);
  // Jobseeker pattern: every section starts collapsed to a single title row;
  // the user expands the one they're editing. The wizard opts into expanded.
  const [collapsed, setCollapsed] = useState(!defaultExpanded);
  const [menuOpen, setMenuOpen] = useState(false);
  // Portal target is only safe after mount (no document during SSR, and
  // body may not be attached during the very first client paint).
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: block.id,
  });

  const isCore = !meta.optional;

  // ── Collapsed: a single thin row (title + expand "+"), no card chrome ──
  if (collapsed) {
    return (
      <div
        ref={setNodeRef}
        style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.6 : 1 }}
        className="group flex items-center gap-2 border-b border-border py-3"
      >
        <button
          {...attributes}
          {...listeners}
          className="flex h-7 w-5 cursor-grab items-center justify-center rounded text-muted-foreground/40 opacity-0 transition hover:text-foreground group-hover:opacity-100 active:cursor-grabbing"
          aria-label={isAr ? 'اسحب لإعادة الترتيب' : 'Drag to reorder'}
          title={isAr ? 'اسحب لإعادة الترتيب' : 'Drag to reorder'}
        >
          <DragIcon className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          aria-expanded={false}
          className="flex flex-1 items-center gap-2 text-start text-base font-semibold text-muted-foreground transition hover:text-foreground"
        >
          {displayLabel}
          {!block.visible && (
            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground/80">
              {isAr ? 'مخفي' : 'hidden'}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          aria-expanded={false}
          className="flex h-11 w-11 md:h-9 md:w-9 items-center justify-center rounded-lg border border-border text-muted-foreground transition hover:border-cvteal-400 hover:text-cvteal-600"
          aria-label={isAr ? 'فتح القسم' : 'Open section'}
          title={isAr ? 'فتح القسم' : 'Open section'}
        >
          <PlusIcon className="h-4 w-4" />
        </button>
      </div>
    );
  }

  // ── Expanded: bordered card with collapse + kebab menu ──
  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.6 : 1,
      }}
      className={`rounded-xl border bg-card shadow-sm transition ${
        isDragging ? 'ring-2 ring-cvteal-500/40' : ''
      } border-border`}
    >
      {/* Card header */}
      <div className="flex items-center gap-1.5 px-3.5 py-3">
        <button
          {...attributes}
          {...listeners}
          className="flex h-7 w-5 cursor-grab items-center justify-center rounded text-muted-foreground/40 transition hover:text-foreground active:cursor-grabbing"
          aria-label={isAr ? 'اسحب لإعادة الترتيب' : 'Drag to reorder'}
          title={isAr ? 'اسحب لإعادة الترتيب' : 'Drag to reorder'}
        >
          <DragIcon className="h-4 w-4" />
        </button>
        <span className="flex flex-1 items-center gap-2 text-base font-bold text-foreground">
          {displayLabel}
          {!block.visible && (
            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
              {isAr ? 'مخفي من السيرة' : 'hidden'}
            </span>
          )}
        </span>
        <button
          type="button"
          onClick={() => setCollapsed(true)}
          aria-expanded={true}
          className="flex h-11 w-11 md:h-8 md:w-8 items-center justify-center rounded-lg border border-border text-muted-foreground transition hover:bg-muted hover:text-foreground"
          aria-label={isAr ? 'طي القسم' : 'Collapse'}
          title={isAr ? 'طي القسم' : 'Collapse'}
        >
          <ChevronUpIcon className="h-4 w-4" />
        </button>
        <div className="relative">
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            className="flex h-11 w-11 md:h-8 md:w-8 items-center justify-center rounded-lg border border-border text-muted-foreground transition hover:bg-muted hover:text-foreground"
            aria-label={isAr ? 'خيارات القسم' : 'Section options'}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
          >
            <KebabIcon className="h-4 w-4" />
          </button>
          {menuOpen && (
            <>
              <button
                type="button"
                className="fixed inset-0 z-10 cursor-default"
                aria-hidden
                tabIndex={-1}
                onClick={() => setMenuOpen(false)}
              />
              <div
                className="absolute inset-e-0 top-9 z-20 w-44 animate-scale-in overflow-hidden rounded-xl border border-border bg-card py-1 shadow-xl"
                role="menu"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { toggleVisibility(block.id); setMenuOpen(false); }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-start text-sm text-foreground transition hover:bg-muted"
                >
                  {block.visible
                    ? <><EyeOffIcon className="h-4 w-4" />{isAr ? 'إخفاء من السيرة' : 'Hide from CV'}</>
                    : <><EyeIcon className="h-4 w-4" />{isAr ? 'إظهار في السيرة' : 'Show in CV'}</>}
                </button>
                {!isCore && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { setMenuOpen(false); setConfirmRemove(true); }}
                    className="flex w-full items-center gap-2 px-3 py-2 text-start text-sm text-rose-600 transition hover:bg-rose-50 dark:hover:bg-rose-950/40"
                  >
                    <TrashIcon className="h-4 w-4" />
                    {isAr ? 'حذف القسم' : 'Remove section'}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Card body — form fields for this block's data */}
      <div className="space-y-3.5 border-t border-border p-3.5">
        <BlockBody block={block} />
      </div>

      {/* Styled remove-confirm modal (replaces window.confirm).
          Portaled to <body> — the card sets a dnd-kit transform + has
          overflow-hidden, which would otherwise clip a fixed child. */}
      {confirmRemove && mounted && createPortal(
        <div
          className="fixed inset-0 z-60 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
          onClick={() => setConfirmRemove(false)}
        >
          <div
            className="w-full max-w-sm animate-scale-in rounded-2xl border border-border bg-card p-6 text-center shadow-2xl"
            onClick={(e) => e.stopPropagation()}
            dir={isAr ? 'rtl' : 'ltr'}
          >
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-rose-100 text-rose-600 dark:bg-rose-950/40">
              <TrashIcon className="h-6 w-6" />
            </div>
            <h3 className="text-base font-bold text-foreground">
              {isAr ? 'حذف القسم' : 'Remove section'}
            </h3>
            <p className="mt-1.5 text-sm text-muted-foreground">
              {isAr
                ? <>هتحذف قسم «{meta.label.ar}». تقدر تضيفه تاني من «إضافة قسم».</>
                : <>Remove the “{meta.label.en}” section? You can re-add it later.</>}
            </p>
            <div className="mt-5 flex gap-2">
              <button
                type="button"
                onClick={() => setConfirmRemove(false)}
                className="flex-1 rounded-xl border border-border px-4 py-2.5 text-sm font-semibold text-foreground transition hover:bg-muted"
              >
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="button"
                onClick={() => { removeBlock(block.id); setConfirmRemove(false); }}
                className="flex-1 rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-rose-700"
              >
                {isAr ? 'حذف' : 'Remove'}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

// ──────────────────────────────────────────────────────────
// Per-block-type field renderers
// ──────────────────────────────────────────────────────────
function BlockBody({ block }: { block: Block }) {
  const language = useEditor((s) => s.language);

  switch (block.type) {
    case 'header':
      return <HeaderFields lang={language} />;
    case 'summary':
      return <SummaryFields lang={language} />;
    case 'experience':
      return <ExperienceEditor lang={language} />;
    case 'education':
      return <EducationEditor lang={language} />;
    case 'skills':
      return <SkillsEditor lang={language} />;
    case 'languages':
      return <LanguagesEditor lang={language} />;
    case 'certifications':
      return <CertificationsEditor lang={language} />;
    case 'projects':
      return <ProjectsEditor lang={language} />;
    case 'awards':
      return <AwardsEditor lang={language} />;
    case 'volunteer':
      return <VolunteerEditor lang={language} />;
    case 'references':
      return <ReferencesEditor lang={language} />;
    case 'strengths':
      return <StrengthsEditor lang={language} />;
    case 'interests':
      return <InterestsEditor lang={language} />;
    case 'publications':
      return <PublicationsEditor lang={language} />;
    case 'courses':
      return <CoursesEditor lang={language} />;
    case 'social-links':
      return <SocialLinksEditor lang={language} />;
    case 'gcc-info':
      return <GCCFields lang={language} />;
    case 'portfolio-link':
      return <PortfolioLinkFields lang={language} />;
    case 'custom-text':
      return <CustomTextFields block={block} lang={language} />;
    case 'spacer':
      return <SpacerFields block={block} lang={language} />;
    case 'qr-code':
      return <QrCodeFields block={block} lang={language} />;
    case 'divider':
      return (
        <p className="text-xs text-muted-foreground">
          {language === 'ar' ? 'خط فاصل أفقي — لا توجد إعدادات.' : 'Horizontal divider — no settings.'}
        </p>
      );
    default:
      return null;
  }
}

// ──────────────────────────────────────────────────────────
// Header block fields
// ──────────────────────────────────────────────────────────

// Contact-field sanity checks — NON-blocking amber hints only. Users pasted
// LinkedIn URLs into البريد and the public page rendered mailto:www.linkedin…
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const URLISH_RE = /^(https?:\/\/|www\.)|linkedin\.com|github\.com/i;

function ContactHint({ text }: { text: string }) {
  return (
    <p
      role="status"
      className="mt-1 flex items-start gap-1 text-[11px] font-medium leading-snug text-amber-700 dark:text-amber-400"
    >
      <span aria-hidden>⚠</span>
      <span>{text}</span>
    </p>
  );
}

/** Hint under the email field: flags URLs and malformed addresses. */
function emailHint(value: string, isAr: boolean): string | null {
  const v = value.trim();
  if (!v) return null;
  if (URLISH_RE.test(v)) {
    return isAr
      ? 'ده شكله لينك — حطه في خانة LinkedIn أو الموقع الإلكتروني.'
      : 'This looks like a link — put it in the LinkedIn/Website field.';
  }
  if (!EMAIL_RE.test(v)) {
    return isAr ? 'ده مش شكل بريد صحيح.' : 'This doesn’t look like a valid email.';
  }
  return null;
}

/** Hint under the link fields (LinkedIn/GitHub/Website): flags emails. */
function linkHint(value: string, isAr: boolean): string | null {
  const v = value.trim();
  if (!v) return null;
  if (EMAIL_RE.test(v)) {
    return isAr
      ? 'ده شكله بريد إلكتروني — مكانه خانة البريد.'
      : 'This looks like an email — it belongs in the Email field.';
  }
  return null;
}

function HeaderFields({ lang }: { lang: 'ar' | 'en' }) {
  const profile = useEditor((s) => s.profile);
  const setProfileField = useEditor((s) => s.setProfileField);
  const updateContact = useEditor((s) => s.updateContact);
  const t =
    lang === 'ar'
      ? { photo: 'الصورة الشخصية', name: 'الاسم الكامل', jobTitle: 'المسمى الوظيفي',
          email: 'البريد', phone: 'الهاتف', location: 'الموقع', linkedin: 'LinkedIn',
          website: 'الموقع الإلكتروني', github: 'GitHub' }
      : { photo: 'Profile photo', name: 'Full name', jobTitle: 'Job title',
          email: 'Email', phone: 'Phone', location: 'Location', linkedin: 'LinkedIn',
          website: 'Website', github: 'GitHub' };
  return (
    <>
      <PhotoUploadField label={t.photo} />
      {/* Full name is sensitive — transliteration ≠ translation. Skip auto-translate. */}
      <BilingualField label={t.name} value={profile.fullName} onChange={(v) => setProfileField('fullName', v)} autoTranslate={false} />
      <BilingualField label={t.jobTitle} value={profile.jobTitle} onChange={(v) => setProfileField('jobTitle', v)} />
      {/* Compact contact fields share rows to keep the form short. */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <PlainField label={t.email} value={profile.contact.email} onChange={(v) => updateContact({ email: v })} type="email" placeholder="name@example.com" dir="ltr" />
          {(() => {
            const hint = emailHint(profile.contact.email || '', lang === 'ar');
            return hint ? <ContactHint text={hint} /> : null;
          })()}
        </div>
        <PlainField label={t.phone} value={profile.contact.phone} onChange={(v) => updateContact({ phone: v })} placeholder="+966 5x xxx xxxx" dir="ltr" />
      </div>
      <BilingualField label={t.location} value={profile.contact.location} onChange={(v) => updateContact({ location: v })} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <PlainField label={t.linkedin} value={profile.contact.linkedin} onChange={(v) => updateContact({ linkedin: v })} placeholder="linkedin.com/in/…" dir="ltr" />
          {(() => {
            const hint = linkHint(profile.contact.linkedin || '', lang === 'ar');
            return hint ? <ContactHint text={hint} /> : null;
          })()}
        </div>
        <div>
          <PlainField label={t.github} value={profile.contact.github} onChange={(v) => updateContact({ github: v })} placeholder="github.com/…" dir="ltr" />
          {(() => {
            const hint = linkHint(profile.contact.github || '', lang === 'ar');
            return hint ? <ContactHint text={hint} /> : null;
          })()}
        </div>
      </div>
      <div>
        <PlainField label={t.website} value={profile.contact.website} onChange={(v) => updateContact({ website: v })} placeholder="https://…" dir="ltr" />
        {(() => {
          const hint = linkHint(profile.contact.website || '', lang === 'ar');
          return hint ? <ContactHint text={hint} /> : null;
        })()}
      </div>
    </>
  );
}

// ──────────────────────────────────────────────────────────
// Summary block fields — with ✨ AI generator
// ──────────────────────────────────────────────────────────
function SummaryFields({ lang }: { lang: 'ar' | 'en' }) {
  const profile = useEditor((s) => s.profile);
  const setProfileField = useEditor((s) => s.setProfileField);
  const jdHighlight = useEditor((s) => s.jdHighlight);
  const { openPaywall } = useEntitlement('ai_summary');
  const isAr = lang === 'ar';
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<InlineAiError | null>(null);

  // Rough years-of-experience estimate: sum of (endYear - startYear) over
  // experiences. Doesn't have to be perfect — the model just uses it for tone
  // calibration ("senior" vs. "junior" framing).
  const yearsOfExperience = (() => {
    let total = 0;
    for (const e of profile.experiences) {
      const startY = parseInt((e.startDate || '').slice(0, 4), 10);
      const endY = e.isCurrent
        ? new Date().getFullYear()
        : parseInt((e.endDate || '').slice(0, 4), 10);
      if (!isNaN(startY) && !isNaN(endY) && endY >= startY) total += endY - startY;
    }
    return total > 0 ? total : undefined;
  })();

  const generate = async () => {
    setBusy(true);
    setErr(null);
    try {
      const result = await cvV2GenerateSummary({
        fullNameEn: profile.fullName.en,
        fullNameAr: profile.fullName.ar,
        jobTitleEn: profile.jobTitle.en,
        jobTitleAr: profile.jobTitle.ar,
        yearsOfExperience,
        experiences: profile.experiences.slice(0, 5).map((e) => ({
          jobTitle: e.jobTitle.en || e.jobTitle.ar,
          company: e.company.en || e.company.ar,
          topAccomplishments: e.responsibilities
            .slice(0, 3)
            .map((r) => r.en || r.ar)
            .filter(Boolean),
        })),
        topSkills: profile.skills
          .slice(0, 10)
          .map((s) => s.name.en || s.name.ar)
          .filter(Boolean),
        // If the user ran JD-match, feed the missing keywords in so the
        // summary targets the job (the flow only uses credible ones).
        targetKeywords:
          jdHighlight && jdHighlight.missing.length > 0
            ? jdHighlight.missing.slice(0, 30).map((k) => k.slice(0, 80))
            : undefined,
      });
      setProfileField('summary', { ar: result.summaryAr, en: result.summaryEn });
      trackAi('cv_v2_summary_generated', { years: yearsOfExperience });
    } catch (e) {
      const classified = classifyInlineAiError(e);
      // Quota → route to the existing paywall instead of a dead-end error line.
      if (classified.kind === 'quota') {
        openPaywall();
        setErr(null);
      } else {
        setErr(classified);
      }
    } finally {
      setBusy(false);
    }
  };

  const canGenerate = Boolean(profile.jobTitle.en || profile.jobTitle.ar);

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          <AiBadge>{lang === 'ar' ? 'مساعد الذكاء الاصطناعي' : 'AI assist'}</AiBadge>
        </span>
        <button
          type="button"
          onClick={generate}
          disabled={busy || !canGenerate}
          title={
            canGenerate
              ? lang === 'ar' ? 'توليد ملخص احترافي بلغتين' : 'Generate a bilingual professional summary'
              : lang === 'ar' ? 'أدخل المسمى الوظيفي أولاً' : 'Enter a job title first'
          }
          className="flex items-center gap-1.5 rounded-lg border border-cvteal-300 bg-cvteal-50 px-2.5 py-1.5 text-xs font-semibold text-cvteal-700 transition hover:bg-cvteal-100 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-cvteal-900/30 dark:text-cvteal-300"
        >
          <SparkleIcon className="h-3.5 w-3.5" />
          {busy
            ? (lang === 'ar' ? 'جارٍ التوليد…' : 'Generating…')
            : (lang === 'ar' ? 'توليد ملخص' : 'Generate summary')}
        </button>
      </div>
      {err ? (
        <p className="flex flex-wrap items-center gap-2 text-[11px] text-rose-600">
          <span>{isAr ? err.message.ar : err.message.en}</span>
          <button
            type="button"
            onClick={generate}
            disabled={busy}
            className="rounded border border-rose-300 px-1.5 py-0.5 font-semibold text-rose-700 transition hover:bg-rose-50 disabled:opacity-50 dark:border-rose-500/50 dark:text-rose-300 dark:hover:bg-rose-950/40"
          >
            {isAr ? 'إعادة المحاولة' : 'Retry'}
          </button>
        </p>
      ) : null}
      <BilingualField
        label={lang === 'ar' ? 'الملخص' : 'Summary'}
        value={profile.summary}
        onChange={(v) => setProfileField('summary', v)}
        multiline
      />
    </>
  );
}

// ──────────────────────────────────────────────────────────
// GCC block fields
// ──────────────────────────────────────────────────────────
function GCCFields({ lang }: { lang: 'ar' | 'en' }) {
  const profile = useEditor((s) => s.profile);
  const updateGcc = useEditor((s) => s.updateGcc);
  const t =
    lang === 'ar'
      ? { nationality: 'الجنسية', visa: 'حالة الإقامة', hijri: 'تاريخ الميلاد (هجري)',
          greg: 'تاريخ الميلاد (ميلادي)', marital: 'الحالة الاجتماعية', saud: 'التصنيف' }
      : { nationality: 'Nationality', visa: 'Visa status', hijri: 'DOB (Hijri)',
          greg: 'DOB (Gregorian)', marital: 'Marital', saud: 'Category' };

  return (
    <>
      <BilingualField label={t.nationality} value={profile.gcc.nationality} onChange={(v) => updateGcc({ nationality: v })} />
      <SelectField<VisaStatus>
        label={t.visa}
        value={profile.gcc.visaStatus}
        options={[
          { value: 'none', label: '—' },
          { value: 'citizen', label: lang === 'ar' ? 'مواطن' : 'Citizen' },
          { value: 'resident', label: lang === 'ar' ? 'مقيم' : 'Resident' },
          { value: 'visit', label: lang === 'ar' ? 'زيارة' : 'Visit' },
          { value: 'work-visa', label: lang === 'ar' ? 'تأشيرة عمل' : 'Work Visa' },
        ]}
        onChange={(v) => updateGcc({ visaStatus: v })}
      />
      <PlainField label={t.hijri} value={profile.gcc.hijriDateOfBirth} onChange={(v) => updateGcc({ hijriDateOfBirth: v })} />
      <PlainField label={t.greg} value={profile.gcc.gregorianDateOfBirth} onChange={(v) => updateGcc({ gregorianDateOfBirth: v })} />
      <SelectField<MaritalStatus>
        label={t.marital}
        value={profile.gcc.maritalStatus}
        options={[
          { value: 'none', label: '—' },
          { value: 'single', label: lang === 'ar' ? 'أعزب' : 'Single' },
          { value: 'married', label: lang === 'ar' ? 'متزوج' : 'Married' },
        ]}
        onChange={(v) => updateGcc({ maritalStatus: v })}
      />
      <SelectField<SaudizationCategory>
        label={t.saud}
        value={profile.gcc.saudizationCategory}
        options={[
          { value: 'none', label: '—' },
          { value: 'saudi', label: lang === 'ar' ? 'سعودي' : 'Saudi' },
          { value: 'gulf', label: lang === 'ar' ? 'خليجي' : 'Gulf National' },
          { value: 'expat', label: lang === 'ar' ? 'أجنبي' : 'Expat' },
        ]}
        onChange={(v) => updateGcc({ saudizationCategory: v })}
      />
    </>
  );
}

// ──────────────────────────────────────────────────────────
// Portfolio link block — has its own dedicated URL field; falls back to the
// Header's website/github only when left empty.
// ──────────────────────────────────────────────────────────
function PortfolioLinkFields({ lang }: { lang: 'ar' | 'en' }) {
  const portfolio = useEditor((s) => s.profile.contact.portfolio);
  const updateContact = useEditor((s) => s.updateContact);
  return (
    <div className="space-y-2">
      <PlainField
        label={lang === 'ar' ? 'رابط البورتفوليو' : 'Portfolio link'}
        value={portfolio ?? ''}
        onChange={(v) => updateContact({ portfolio: v })}
        placeholder="https://yourname.cveeez.net"
        dir="ltr"
      />
      <p className="text-[11px] text-muted-foreground">
        {lang === 'ar'
          ? 'إن تركته فارغاً، سيُستخدم رابط الموقع أو GitHub من قسم الهيدر.'
          : 'If left empty, your Website or GitHub link from the Header is used.'}
      </p>
    </div>
  );
}

// ──────────────────────────────────────────────────────────
// QR code block — encode a URL / vCard / text, choose size
// ──────────────────────────────────────────────────────────
function QrCodeFields({ block, lang }: { block: Block; lang: 'ar' | 'en' }) {
  const updateBlock = useEditor((s) => s.updateBlock);
  const cfg = block.qrConfig ?? { encode: 'url' as const, value: '', size: 'md' as const };
  const updateCfg = (patch: Partial<typeof cfg>) => {
    updateBlock(block.id, { qrConfig: { ...cfg, ...patch } });
  };
  const encodeOptions =
    lang === 'ar'
      ? [
          { value: 'url' as const, label: 'رابط' },
          { value: 'vcard' as const, label: 'بطاقة تواصل (vCard)' },
          { value: 'text' as const, label: 'نص' },
        ]
      : [
          { value: 'url' as const, label: 'URL' },
          { value: 'vcard' as const, label: 'Contact card (vCard)' },
          { value: 'text' as const, label: 'Text' },
        ];
  const sizeOptions =
    lang === 'ar'
      ? [
          { value: 'sm' as const, label: 'صغير' },
          { value: 'md' as const, label: 'متوسط' },
          { value: 'lg' as const, label: 'كبير' },
        ]
      : [
          { value: 'sm' as const, label: 'Small' },
          { value: 'md' as const, label: 'Medium' },
          { value: 'lg' as const, label: 'Large' },
        ];
  return (
    <div className="space-y-2">
      <SelectField
        label={lang === 'ar' ? 'يُشفّر' : 'Encodes'}
        value={cfg.encode}
        options={encodeOptions}
        onChange={(v) => updateCfg({ encode: v })}
      />
      {cfg.encode === 'vcard' ? (
        <p className="text-[11px] text-muted-foreground">
          {lang === 'ar'
            ? 'تُبنى بطاقة التواصل تلقائياً من بيانات الهيدر (الاسم، البريد، الهاتف…).'
            : 'A contact card is built automatically from your Header details (name, email, phone…).'}
        </p>
      ) : (
        <PlainField
          label={cfg.encode === 'url' ? (lang === 'ar' ? 'الرابط' : 'URL') : lang === 'ar' ? 'النص' : 'Text'}
          value={cfg.value}
          onChange={(v) => updateCfg({ value: v })}
          placeholder={cfg.encode === 'url' ? 'https://…' : ''}
          dir="ltr"
        />
      )}
      <SelectField
        label={lang === 'ar' ? 'الحجم' : 'Size'}
        value={cfg.size}
        options={sizeOptions}
        onChange={(v) => updateCfg({ size: v })}
      />
    </div>
  );
}

// ──────────────────────────────────────────────────────────
// Custom-text block — per-block content
// ──────────────────────────────────────────────────────────
function CustomTextFields({ block, lang }: { block: Block; lang: 'ar' | 'en' }) {
  const updateBlock = useEditor((s) => s.updateBlock);
  const updateBlockStyle = useEditor((s) => s.updateBlockStyle);
  const updateBlockContent = (next: { ar: string; en: string }) => {
    updateBlock(block.id, { customContent: next });
  };
  // The title lives on block.style.customTitle — the SAME field every other
  // section uses to override its heading — so a titled custom-text block renders
  // as a real section (heading + divider) in the preview, PDF, and Word.
  const updateTitle = (next: { ar: string; en: string }) => {
    updateBlockStyle(block.id, { customTitle: next });
  };
  const current = block.customContent ?? { ar: '', en: '' };
  const currentTitle = block.style.customTitle ?? { ar: '', en: '' };
  return (
    <div className="space-y-3">
      <div>
        <BilingualField
          label={lang === 'ar' ? 'عنوان القسم (اختياري)' : 'Section title (optional)'}
          value={currentTitle}
          onChange={updateTitle}
        />
        <p className="mt-1 text-[11px] text-muted-foreground">
          {lang === 'ar'
            ? 'اكتب عنواناً (مثل "الاهتمامات") ليظهر النص كقسم بعنوان — سيبه فاضي لنص حر بدون عنوان.'
            : 'Give it a title (e.g. "Interests") to render as a titled section — leave empty for a bare paragraph.'}
        </p>
      </div>
      <BilingualField
        label={lang === 'ar' ? 'النص المخصص' : 'Custom text'}
        value={current}
        onChange={updateBlockContent}
        multiline
      />
    </div>
  );
}

// ──────────────────────────────────────────────────────────
// Spacer block — controls marginBottom
// ──────────────────────────────────────────────────────────
function SpacerFields({ block, lang }: { block: Block; lang: 'ar' | 'en' }) {
  const updateBlockStyle = useEditor((s) => s.updateBlockStyle);
  const current = block.style.marginBottom ?? 0;
  const updateMargin = (next: number) => {
    updateBlockStyle(block.id, { marginBottom: next });
  };
  return (
    <PlainField
      label={lang === 'ar' ? 'المسافة (نقاط)' : 'Height (points)'}
      value={String(current || '')}
      onChange={(v) => updateMargin(Number(v) || 0)}
      type="number"
    />
  );
}
