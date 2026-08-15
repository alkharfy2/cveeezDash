'use client';

/**
 * SectionsForm — array editors for every Profile section.
 *
 * Each section is a collapsible card. Per item: Bilingual fields + remove button.
 * "Add" button at the bottom of each section adds an empty item.
 *
 * Edit pattern: every change calls setProfileField, which is one Zustand action
 * that replaces the whole array. Simpler than individual indices and works fine
 * for the size of arrays a CV actually has (rarely > 20 items per section).
 */

import React, { useState } from 'react';
import { useEditor } from '@/lib/cv-v2/editor/store';
import { cvV2EnhanceBullet, cvV2SuggestSkills } from '@/lib/cv-v2/ai/client';
import { trackAi } from '@/lib/cv-v2/analytics';
import { useEntitlement } from '@/lib/cv-v2/entitlements/use-entitlement';
import { classifyInlineAiError, type InlineAiError } from './inline-ai-error';
import type {
  ExperienceItem,
  EducationItem,
  SkillItem,
  LanguageItem,
  CertificationItem,
  ProjectItem,
  AwardItem,
  VolunteerItem,
  ReferenceItem,
  StrengthItem,
  PublicationItem,
  CourseItem,
  SocialLinkItem,
  BilingualText,
  SkillLevel,
} from '@/lib/cv-v2';
import {
  BilingualField,
  PlainField,
  SelectField,
  TagsInput,
  Section,
  ItemCard,
  genId,
  blankBT,
} from './FormFields';
import { MonthYearPicker } from '@/components/ui/date-picker';

type Lang = 'ar' | 'en';

/**
 * Month/year date field for the editor. Wraps MonthYearPicker (which emits the
 * canonical "YYYY-MM" the renderer expects) with the same label styling the
 * other form fields use — replacing the old free-text inputs that accepted any
 * string and rendered mangled in RTL.
 */
function MonthField({
  label,
  value,
  onChange,
  lang,
  disabled,
  placeholder,
  /**
   * Latest selectable year. Defaults to the current year (past-only dates:
   * work history, certifications, awards). Fields that legitimately hold a
   * FUTURE date — expected graduation, an in-press publication, a planned
   * project — pass a future cap so the picker doesn't block them (a regression
   * vs the old free-text input, which accepted any year).
   */
  maxYear,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  lang: Lang;
  disabled?: boolean;
  placeholder?: string;
  maxYear?: number;
}) {
  return (
    <div className="space-y-1">
      <label className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </label>
      <MonthYearPicker
        language={lang}
        value={value || undefined}
        onChange={onChange}
        disabled={disabled}
        maxYear={maxYear ?? new Date().getFullYear()}
        placeholder={placeholder ?? (lang === 'ar' ? 'اختر الشهر والسنة' : 'Select month & year')}
      />
    </div>
  );
}

/** Year cap for fields that can hold a future date (graduation, in-press, planned). */
const FUTURE_MAX_YEAR = new Date().getFullYear() + 10;

function labels(lang: Lang) {
  return lang === 'ar'
    ? {
        experience: 'الخبرات العملية',
        jobTitle: 'المسمى الوظيفي',
        company: 'الشركة',
        location: 'الموقع',
        startDate: 'تاريخ البدء',
        endDate: 'تاريخ الانتهاء',
        responsibility: 'مسؤولية',
        addExperience: 'إضافة خبرة',
        addResp: 'إضافة مسؤولية',
        education: 'التعليم',
        degree: 'الدرجة',
        institution: 'المؤسسة',
        field: 'التخصص',
        gpa: 'المعدل',
        description: 'الوصف',
        addEducation: 'إضافة دراسة',
        skills: 'المهارات',
        name: 'الاسم',
        level: 'المستوى',
        addSkill: 'إضافة مهارة',
        languages: 'اللغات',
        proficiency: 'مستوى الإتقان',
        addLanguage: 'إضافة لغة',
        certifications: 'الشهادات',
        issuer: 'الجهة المانحة',
        date: 'التاريخ',
        url: 'الرابط',
        addCert: 'إضافة شهادة',
        projects: 'المشاريع',
        techs: 'التقنيات',
        addProject: 'إضافة مشروع',
        awards: 'الجوائز',
        addAward: 'إضافة جائزة',
        volunteer: 'العمل التطوعي',
        role: 'الدور',
        organization: 'المنظمة',
        addVolunteer: 'إضافة تطوع',
        references: 'المراجع',
        title: 'المسمى',
        email: 'البريد',
        phone: 'الهاتف',
        addReference: 'إضافة مرجع',
        strengths: 'نقاط القوة',
        metric: 'القياس',
        addStrength: 'إضافة',
        interests: 'الاهتمامات',
        interest: 'اهتمام',
        addInterest: 'إضافة اهتمام',
      }
    : {
        experience: 'Experience',
        jobTitle: 'Job title',
        company: 'Company',
        location: 'Location',
        startDate: 'Start date',
        endDate: 'End date',
        responsibility: 'Responsibility',
        addExperience: 'Add experience',
        addResp: 'Add responsibility',
        education: 'Education',
        degree: 'Degree',
        institution: 'Institution',
        field: 'Field of study',
        gpa: 'GPA',
        description: 'Description',
        addEducation: 'Add education',
        skills: 'Skills',
        name: 'Name',
        level: 'Level',
        addSkill: 'Add skill',
        languages: 'Languages',
        proficiency: 'Proficiency',
        addLanguage: 'Add language',
        certifications: 'Certifications',
        issuer: 'Issuer',
        date: 'Date',
        url: 'URL',
        addCert: 'Add certification',
        projects: 'Projects',
        techs: 'Technologies',
        addProject: 'Add project',
        awards: 'Awards',
        addAward: 'Add award',
        volunteer: 'Volunteering',
        role: 'Role',
        organization: 'Organization',
        addVolunteer: 'Add volunteer entry',
        references: 'References',
        title: 'Title',
        email: 'Email',
        phone: 'Phone',
        addReference: 'Add reference',
        strengths: 'Top Strengths',
        metric: 'Metric',
        addStrength: 'Add strength',
        interests: 'Interests',
        interest: 'Interest',
        addInterest: 'Add interest',
      };
}

// =========================================================================
// EXPERIENCE
// =========================================================================
export function ExperienceEditor({ lang }: { lang: Lang }) {
  const t = labels(lang);
  const items = useEditor((s) => s.profile.experiences);
  const setField = useEditor((s) => s.setProfileField);

  // Responsibilities are stored as plain BilingualText[] per experience (no id),
  // so — like InterestsEditor — we keep a PARALLEL stable-id list per experience
  // id and key each bullet by that id, never the array index. Index keys remount
  // the wrong row when a middle bullet is removed, which reroutes an in-flight AI
  // enhance / auto-translate onto a different bullet (data corruption).
  const respIdSeq = React.useRef(0);
  const respIdsRef = React.useRef<Record<string, string[]>>({});
  const respIdsFor = (expId: string, len: number): string[] => {
    let ids = respIdsRef.current[expId] ?? [];
    if (ids.length < len) {
      ids = [...ids];
      while (ids.length < len) ids.push(`resp-${respIdSeq.current++}`);
    } else if (ids.length > len) {
      ids = ids.slice(0, len);
    }
    respIdsRef.current[expId] = ids;
    return ids;
  };

  const update = (idx: number, patch: Partial<ExperienceItem>) => {
    setField('experiences', items.map((e, i) => (i === idx ? { ...e, ...patch } : e)));
  };
  const remove = (idx: number) => setField('experiences', items.filter((_, i) => i !== idx));
  const add = () =>
    setField('experiences', [
      ...items,
      {
        id: genId('exp'),
        jobTitle: blankBT(),
        company: blankBT(),
        location: blankBT(),
        startDate: '',
        endDate: '',
        isCurrent: false,
        responsibilities: [],
      },
    ]);

  return (
    <Section title={t.experience} count={items.length} onAdd={add} addLabel={t.addExperience}>
      {items.map((exp, idx) => {
        const respIds = respIdsFor(exp.id, exp.responsibilities.length);
        return (
        <ItemCard key={exp.id} title={`#${idx + 1}`} onRemove={() => remove(idx)}>
          <BilingualField label={t.jobTitle} value={exp.jobTitle} onChange={(v) => update(idx, { jobTitle: v })} />
          <BilingualField label={t.company} value={exp.company} onChange={(v) => update(idx, { company: v })} />
          <BilingualField label={t.location} value={exp.location} onChange={(v) => update(idx, { location: v })} />
          <div className="grid grid-cols-2 gap-2">
            <MonthField lang={lang} label={t.startDate} value={exp.startDate} onChange={(v) => update(idx, { startDate: v })} />
            <MonthField
              lang={lang}
              label={t.endDate}
              value={exp.endDate}
              onChange={(v) => update(idx, { endDate: v })}
              disabled={exp.isCurrent}
              placeholder={exp.isCurrent ? (lang === 'ar' ? 'حتى الآن' : 'Present') : undefined}
            />
          </div>
          {/* "Still working here" — drives the renderer's Present/حتى الآن label
              and disables the end-date control. */}
          <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-foreground/85">
            <input
              type="checkbox"
              checked={Boolean(exp.isCurrent)}
              onChange={(e) =>
                update(idx, e.target.checked ? { isCurrent: true, endDate: '' } : { isCurrent: false })
              }
              className="h-3.5 w-3.5 accent-cvteal-600"
            />
            {lang === 'ar' ? 'أعمل هنا حالياً' : 'I currently work here'}
          </label>
          {/* Responsibilities — bilingual array, with ✨ AI enhance per bullet */}
          <div className="space-y-1">
            <label className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              {t.responsibility}
            </label>
            {exp.responsibilities.map((r, ri) => (
              <ResponsibilityRow
                key={respIds[ri]}
                lang={lang}
                label={`${t.responsibility} ${ri + 1}`}
                value={r as BilingualText}
                jobTitle={exp.jobTitle}
                company={exp.company}
                onChange={(v) =>
                  update(idx, {
                    responsibilities: exp.responsibilities.map((rr, rri) => (rri === ri ? v : rr)),
                  })
                }
                onRemove={() => {
                  // Drop the matching id so the remaining rows keep their stable keys.
                  respIdsRef.current[exp.id] = respIds.filter((_, i) => i !== ri);
                  update(idx, { responsibilities: exp.responsibilities.filter((_, rri) => rri !== ri) });
                }}
              />
            ))}
            <button
              type="button"
              onClick={() => update(idx, { responsibilities: [...exp.responsibilities, blankBT()] })}
              className="w-full rounded-lg border border-dashed border-cvteal-400 px-3 py-2 text-xs font-semibold text-cvteal-700 transition hover:border-cvteal-500 hover:bg-cvteal-50/60 dark:border-cvteal-500/60 dark:text-cvteal-300 dark:hover:bg-cvteal-900/30"
            >
              + {t.addResp}
            </button>
          </div>
        </ItemCard>
        );
      })}
    </Section>
  );
}

/**
 * One responsibility row with its own ✨ Enhance button, busy state, and error.
 * Lives next to the bilingual field so the model can rewrite a bullet in
 * context (using parent jobTitle + company) without leaving the row.
 */
function ResponsibilityRow({
  lang,
  label,
  value,
  jobTitle,
  company,
  onChange,
  onRemove,
}: {
  lang: Lang;
  label: string;
  value: BilingualText;
  jobTitle: BilingualText;
  company: BilingualText;
  onChange: (next: BilingualText) => void;
  onRemove: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<InlineAiError | null>(null);
  /**
   * Metric elicitation — when the enhanced bullet still has no number, the
   * flow returns ONE targeted question ("How many people were on the team?").
   * We surface it inline with a small input; the answer goes back through a
   * follow-up enhance call with `userMetric` so the real number is woven in.
   * Quantified bullets are the strongest CV signal — this closes the gap
   * without ever fabricating figures.
   */
  const [metricQ, setMetricQ] = useState<{ ar: string; en: string } | null>(null);
  const [metricVal, setMetricVal] = useState('');
  const { openPaywall } = useEntitlement('ai_bullet_enhance');
  const isAr = lang === 'ar';

  const canEnhance = Boolean((value.en || value.ar) && (jobTitle.en || jobTitle.ar));

  const enhance = async (userMetric?: string) => {
    setBusy(true);
    setErr(null);
    try {
      const result = await cvV2EnhanceBullet({
        bulletEn: value.en,
        bulletAr: value.ar,
        jobTitleEn: jobTitle.en,
        jobTitleAr: jobTitle.ar,
        companyEn: company.en,
        companyAr: company.ar,
        userMetric,
      });
      onChange({ ar: result.bulletAr, en: result.bulletEn });
      if (userMetric) {
        // The candidate just supplied the number — question answered.
        setMetricQ(null);
        setMetricVal('');
        trackAi('cv_v2_bullet_metric_added');
      } else {
        // Deterministic guard: only ever prompt for a metric when the enhanced
        // bullet genuinely has NO digit (ASCII or Arabic-Indic). This never
        // shows the box on an already-quantified bullet even if the model
        // returned a stray question, and — paired with the generic fallback
        // below — still shows it when the model omitted the question on a
        // number-less bullet (Gemini occasionally does). Belt and suspenders
        // around an unreliable model field.
        const hasNumber = /[\d٠-٩۰-۹]/.test(`${result.bulletEn} ${result.bulletAr}`);
        const qEn = result.metricQuestionEn || result.metricQuestionAr || '';
        const qAr = result.metricQuestionAr || result.metricQuestionEn || '';
        if (hasNumber) {
          setMetricQ(null);
        } else if (qEn || qAr) {
          setMetricQ({ en: qEn, ar: qAr });
        } else {
          // No number and the model gave no question — fall back to a generic
          // but still-useful ask so the strongest-CV nudge never disappears.
          setMetricQ({
            en: 'Add a number to make this stronger — what did it change? (e.g. %, count, amount)',
            ar: 'أضف رقمًا يقوّي النقطة — إيه اللي اتغيّر؟ (نسبة، عدد، مبلغ)',
          });
        }
        setMetricVal('');
        trackAi('cv_v2_bullet_enhanced', { metricAsked: !hasNumber });
      }
    } catch (e) {
      const classified = classifyInlineAiError(e);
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

  return (
    <div className="grid grid-cols-[1fr_auto_auto] items-end gap-1">
      <BilingualField label={label} value={value} onChange={onChange} />
      <button
        type="button"
        onClick={() => enhance()}
        disabled={busy || !canEnhance}
        title={
          canEnhance
            ? (lang === 'ar' ? 'تحسين بالذكاء الاصطناعي' : 'Enhance with AI')
            : (lang === 'ar' ? 'املأ النص والمسمى الوظيفي أولاً' : 'Fill in text and job title first')
        }
        className="self-end rounded border border-cvteal-300 bg-cvteal-50 px-1.5 py-1 text-xs font-semibold text-cvteal-700 hover:bg-cvteal-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-cvteal-500/60 dark:bg-cvteal-900/30 dark:text-cvteal-200 dark:hover:bg-cvteal-900/50"
      >
        {busy ? '…' : '✨'}
      </button>
      <button
        type="button"
        onClick={onRemove}
        className="self-end text-xs text-red-500 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300"
        title={lang === 'ar' ? 'حذف' : 'Remove'}
      >
        ✕
      </button>
      {err ? (
        <p className="col-span-3 flex flex-wrap items-center gap-2 text-[11px] text-red-600">
          <span>{isAr ? err.message.ar : err.message.en}</span>
          <button
            type="button"
            onClick={() => enhance()}
            disabled={busy}
            className="rounded border border-red-300 px-1.5 py-0.5 font-semibold text-red-700 transition hover:bg-red-50 disabled:opacity-50 dark:border-red-500/50 dark:text-red-300 dark:hover:bg-red-950/40"
          >
            {isAr ? 'إعادة المحاولة' : 'Retry'}
          </button>
        </p>
      ) : null}
      {metricQ && !err ? (
        <div className="col-span-3 space-y-1.5 rounded-lg border border-amber-300 bg-amber-50 p-2 dark:border-amber-500/40 dark:bg-amber-950/30">
          <div className="flex items-start justify-between gap-2">
            <p className="text-[11px] font-semibold text-amber-900 dark:text-amber-200">
              💡 {isAr ? metricQ.ar : metricQ.en}
            </p>
            <button
              type="button"
              onClick={() => setMetricQ(null)}
              className="text-xs text-amber-700 hover:text-amber-900 dark:text-amber-300 dark:hover:text-amber-100"
              aria-label={isAr ? 'تجاهل' : 'Dismiss'}
            >
              ✕
            </button>
          </div>
          <div className="flex gap-1.5">
            <input
              type="text"
              value={metricVal}
              onChange={(e) => setMetricVal(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && metricVal.trim() && !busy) {
                  e.preventDefault();
                  enhance(metricVal.trim());
                }
              }}
              placeholder={isAr ? 'مثال: 30% أو 5 أشخاص' : 'e.g. 30% or 5 people'}
              className="min-w-0 flex-1 rounded border border-amber-300 bg-white px-2 py-1 text-xs text-foreground placeholder:text-muted-foreground dark:border-amber-500/40 dark:bg-card"
            />
            <button
              type="button"
              onClick={() => enhance(metricVal.trim())}
              disabled={busy || !metricVal.trim()}
              className="whitespace-nowrap rounded bg-amber-600 px-2 py-1 text-xs font-semibold text-white transition hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? '…' : isAr ? '✨ أضف الرقم' : '✨ Add metric'}
            </button>
          </div>
          <p className="text-[10px] text-amber-700/80 dark:text-amber-300/70">
            {isAr
              ? 'النقاط اللي فيها أرقام حقيقية أقوى إشارة للريكروتر — بيستخدم استدعاء AI إضافي واحد.'
              : 'Quantified bullets are the strongest recruiter signal — uses 1 more AI call.'}
          </p>
        </div>
      ) : null}
    </div>
  );
}

// =========================================================================
// EDUCATION
// =========================================================================
export function EducationEditor({ lang }: { lang: Lang }) {
  const t = labels(lang);
  const items = useEditor((s) => s.profile.education);
  const setField = useEditor((s) => s.setProfileField);
  const update = (idx: number, patch: Partial<EducationItem>) => {
    setField('education', items.map((e, i) => (i === idx ? { ...e, ...patch } : e)));
  };
  const remove = (idx: number) => setField('education', items.filter((_, i) => i !== idx));
  const add = () =>
    setField('education', [
      ...items,
      {
        id: genId('edu'),
        degree: blankBT(),
        institution: blankBT(),
        fieldOfStudy: blankBT(),
        startDate: '',
        endDate: '',
        gpa: '',
        description: blankBT(),
      },
    ]);
  return (
    <Section title={t.education} count={items.length} onAdd={add} addLabel={t.addEducation}>
      {items.map((edu, idx) => (
        <ItemCard key={edu.id} title={`#${idx + 1}`} onRemove={() => remove(idx)}>
          <BilingualField label={t.degree} value={edu.degree} onChange={(v) => update(idx, { degree: v })} />
          <BilingualField label={t.institution} value={edu.institution} onChange={(v) => update(idx, { institution: v })} />
          <BilingualField label={t.field} value={edu.fieldOfStudy} onChange={(v) => update(idx, { fieldOfStudy: v })} />
          <div className="grid grid-cols-2 gap-2">
            <MonthField lang={lang} label={t.startDate} value={edu.startDate} onChange={(v) => update(idx, { startDate: v })} />
            {/* End date can be a FUTURE expected-graduation month → future cap. */}
            <MonthField lang={lang} label={t.endDate} value={edu.endDate} onChange={(v) => update(idx, { endDate: v })} maxYear={FUTURE_MAX_YEAR} />
          </div>
          <PlainField label={t.gpa} value={edu.gpa} onChange={(v) => update(idx, { gpa: v })} />
          <BilingualField label={t.description} value={edu.description} onChange={(v) => update(idx, { description: v })} multiline />
        </ItemCard>
      ))}
    </Section>
  );
}

// =========================================================================
// SKILLS
// =========================================================================
export function SkillsEditor({ lang }: { lang: Lang }) {
  const t = labels(lang);
  const items = useEditor((s) => s.profile.skills);
  const setField = useEditor((s) => s.setProfileField);
  const profile = useEditor((s) => s.profile);
  const document = useEditor((s) => s.document);
  const updateBlockStyle = useEditor((s) => s.updateBlockStyle);

  // Skill-level visibility is driven by the Skills block's `skillRenderMode`.
  // 'text' hides the level (pills only); anything else (dots/bars/donut)
  // surfaces it. Default falls back to 'dots' to match SkillsBlock.tsx.
  const skillsBlock = document.blocks.find((b) => b.type === 'skills');
  const renderMode = (skillsBlock?.style?.skillRenderMode as 'text' | 'bars' | 'dots' | 'donut' | undefined) || 'dots';
  const showLevel = renderMode !== 'text';
  const setRenderMode = (mode: 'text' | 'bars' | 'dots' | 'donut') => {
    if (!skillsBlock) return;
    updateBlockStyle(skillsBlock.id, { skillRenderMode: mode });
  };

  const update = (idx: number, patch: Partial<SkillItem>) => {
    setField('skills', items.map((e, i) => (i === idx ? { ...e, ...patch } : e)));
  };
  const remove = (idx: number) => setField('skills', items.filter((_, i) => i !== idx));
  const add = () => setField('skills', [...items, { id: genId('skill'), name: blankBT(), level: 'none' }]);

  const levelOptions: Array<{ value: SkillLevel; label: string }> =
    lang === 'ar'
      ? [
          { value: 'none', label: '—' },
          { value: 'beginner', label: 'مبتدئ' },
          { value: 'intermediate', label: 'متوسط' },
          { value: 'advanced', label: 'متقدم' },
          { value: 'expert', label: 'خبير' },
        ]
      : [
          { value: 'none', label: '—' },
          { value: 'beginner', label: 'Beginner' },
          { value: 'intermediate', label: 'Intermediate' },
          { value: 'advanced', label: 'Advanced' },
          { value: 'expert', label: 'Expert' },
        ];

  // ── AI suggester state ─────────────────────────────────────────
  const [busy, setBusy] = React.useState(false);
  const [suggestErr, setSuggestErr] = React.useState<string | null>(null);
  const [suggestions, setSuggestions] = React.useState<Array<{
    nameEn: string;
    nameAr: string;
    level: SkillLevel;
    reason: string;
  }> | null>(null);

  const suggest = async () => {
    setBusy(true);
    setSuggestErr(null);
    try {
      const out = await cvV2SuggestSkills({
        jobTitleEn: profile.jobTitle.en,
        jobTitleAr: profile.jobTitle.ar,
        experiences: profile.experiences.slice(0, 8).map((e) => ({
          jobTitle: e.jobTitle.en || e.jobTitle.ar,
          company: e.company.en || e.company.ar,
          responsibilities: e.responsibilities.map((r) => r.en || r.ar).filter(Boolean),
        })),
        existingSkills: items
          .map((s) => [s.name.en, s.name.ar].filter(Boolean).join(' / '))
          .filter(Boolean),
      });
      setSuggestions(out.suggestions);
      trackAi('cv_v2_skills_suggested', { count: out.suggestions.length });
    } catch (e) {
      setSuggestErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const addSuggestion = (s: { nameEn: string; nameAr: string; level: SkillLevel }) => {
    setField('skills', [
      ...items,
      { id: genId('skill'), name: { ar: s.nameAr, en: s.nameEn }, level: s.level },
    ]);
    // Pop this one out of the pending list.
    setSuggestions((prev) => prev?.filter((p) => p.nameEn !== s.nameEn && p.nameAr !== s.nameAr) ?? null);
  };
  const addAllSuggestions = () => {
    if (!suggestions) return;
    const newSkills: SkillItem[] = suggestions.map((s) => ({
      id: genId('skill'),
      name: { ar: s.nameAr, en: s.nameEn },
      level: s.level,
    }));
    setField('skills', [...items, ...newSkills]);
    setSuggestions(null);
  };

  const canSuggest = profile.experiences.length > 0 || Boolean(profile.jobTitle.en || profile.jobTitle.ar);

  return (
    <Section title={t.skills} count={items.length} onAdd={add} addLabel={t.addSkill}>
      {/* Level visibility toggle — drives Skills block's skillRenderMode */}
      {skillsBlock && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-2.5 py-2">
          <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-foreground/85">
            <input
              type="checkbox"
              checked={showLevel}
              onChange={(e) => setRenderMode(e.target.checked ? 'dots' : 'text')}
              className="h-3.5 w-3.5 accent-cvteal-600"
            />
            {lang === 'ar' ? 'إظهار مستوى المهارة في السيرة' : 'Show skill level on CV'}
          </label>
          {showLevel && (
            <select
              value={renderMode}
              onChange={(e) => setRenderMode(e.target.value as 'bars' | 'dots' | 'donut')}
              className="rounded-md border border-border bg-card px-2 py-1 text-xs font-semibold text-foreground"
              aria-label={lang === 'ar' ? 'شكل المستوى' : 'Level display style'}
            >
              <option value="dots">{lang === 'ar' ? 'نقاط ●●●○○' : 'Dots ●●●○○'}</option>
              <option value="bars">{lang === 'ar' ? 'أعمدة' : 'Bars'}</option>
              <option value="donut">{lang === 'ar' ? 'دوائر' : 'Donuts'}</option>
            </select>
          )}
        </div>
      )}
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          {lang === 'ar' ? 'اقتراحات الذكاء الاصطناعي' : 'AI suggester'}
        </span>
        <button
          type="button"
          onClick={suggest}
          disabled={busy || !canSuggest}
          title={
            canSuggest
              ? (lang === 'ar' ? 'اقترح مهارات بناءً على خبرتك' : 'Suggest skills based on your experience')
              : (lang === 'ar' ? 'أضف خبرة أو مسمى وظيفي أولاً' : 'Add experience or job title first')
          }
          className="rounded border border-cvteal-300 bg-cvteal-50 px-2 py-1 text-xs font-semibold text-cvteal-700 hover:bg-cvteal-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-cvteal-500/60 dark:bg-cvteal-900/30 dark:text-cvteal-200"
        >
          {busy ? (lang === 'ar' ? 'جارٍ الاقتراح…' : 'Suggesting…') : (lang === 'ar' ? '✨ اقترح مهارات' : '✨ Suggest skills')}
        </button>
      </div>

      {suggestErr && (
        <p className="rounded border border-red-200 bg-red-50 p-2 text-[11px] text-red-700 dark:border-red-500/40 dark:bg-red-950/40 dark:text-red-300">{suggestErr}</p>
      )}

      {suggestions && suggestions.length > 0 && (
        <div className="space-y-2 rounded border border-cvteal-100 bg-cvteal-50/40 p-3 dark:border-cvteal-500/30 dark:bg-cvteal-900/15">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-cvteal-800 dark:text-cvteal-200">
              {lang === 'ar' ? `${suggestions.length} اقتراحات` : `${suggestions.length} suggestions`}
            </span>
            <div className="flex gap-1">
              <button
                type="button"
                onClick={addAllSuggestions}
                className="rounded bg-cvteal-600 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-cvteal-700"
              >
                {lang === 'ar' ? '+ أضف الكل' : '+ Add all'}
              </button>
              <button
                type="button"
                onClick={() => setSuggestions(null)}
                className="rounded border border-gray-300 bg-white px-2 py-0.5 text-[11px] text-gray-700 hover:bg-gray-50 dark:border-border dark:bg-card dark:text-foreground dark:hover:bg-muted"
              >
                {lang === 'ar' ? 'تجاهل' : 'Dismiss'}
              </button>
            </div>
          </div>
          <ul className="space-y-1">
            {suggestions.map((s, i) => (
              <li key={i} className="flex items-center gap-2 rounded border border-cvteal-100 bg-white px-2 py-1.5 dark:border-cvteal-500/30 dark:bg-card">
                <button
                  type="button"
                  onClick={() => addSuggestion(s)}
                  className="rounded bg-emerald-500 px-1.5 py-0.5 text-[10px] font-bold text-white hover:bg-emerald-600"
                  title={lang === 'ar' ? 'أضف' : 'Add'}
                >
                  +
                </button>
                <span className="text-xs font-semibold text-gray-800 dark:text-foreground">
                  {lang === 'ar' ? s.nameAr : s.nameEn}
                </span>
                <span className="rounded-full bg-gray-100 px-1.5 py-0 text-[9px] font-semibold uppercase text-gray-600 dark:bg-white/10 dark:text-muted-foreground">
                  {((lang === 'ar'
                    ? { beginner: 'مبتدئ', intermediate: 'متوسط', advanced: 'متقدم', expert: 'خبير' }
                    : { beginner: 'Beginner', intermediate: 'Intermediate', advanced: 'Advanced', expert: 'Expert' }) as Record<string, string>)[s.level] ?? s.level}
                </span>
                <span className="ms-auto truncate text-[10px] italic text-gray-500 dark:text-muted-foreground" title={s.reason}>
                  {s.reason}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {items.map((s, idx) => (
        <ItemCard key={s.id} onRemove={() => remove(idx)}>
          <BilingualField label={t.name} value={s.name} onChange={(v) => update(idx, { name: v })} />
          {/* Only offer a per-skill level when levels are actually shown on the
              CV. When the user has turned levels off (renderMode 'text'),
              showing a "Level" dropdown is contradictory. Set a skill to "—"
              (none) to drop just that one skill's gauge while keeping others. */}
          {showLevel && (
            <SelectField label={t.level} value={s.level} options={levelOptions} onChange={(v) => update(idx, { level: v })} />
          )}
        </ItemCard>
      ))}
    </Section>
  );
}

// =========================================================================
// LANGUAGES
// =========================================================================

/**
 * Canonical language-proficiency levels, each carrying BOTH languages plus a
 * few common aliases so an imported / hand-typed value ("Mother Tongue", "C1",
 * "طليق") still snaps to the right level. Picking a level fills ar AND en at
 * once — which is exactly what a bilingual CV needs (no auto-translate round-
 * trip, and the level renders correctly on either language side).
 */
const PROFICIENCY_LEVELS: Array<{ en: string; ar: string; aliases: string[] }> = [
  { en: 'Native', ar: 'لغة أم', aliases: ['native', 'mother tongue', 'mother-tongue', 'native speaker', 'اللغة الأم', 'لغة الأم', 'لغة ام', 'اللغة الام'] },
  { en: 'Fluent', ar: 'إجادة تامة', aliases: ['fluent', 'proficient', 'full professional', 'bilingual', 'بطلاقة', 'طليق', 'اجادة تامة', 'إجادة تامة'] },
  { en: 'Advanced', ar: 'متقدم', aliases: ['advanced', 'c1', 'c2', 'upper', 'متقدّم', 'ممتاز'] },
  { en: 'Intermediate', ar: 'متوسط', aliases: ['intermediate', 'b1', 'b2', 'conversational', 'متوسّط', 'جيد'] },
  { en: 'Basic', ar: 'أساسي', aliases: ['basic', 'beginner', 'elementary', 'a1', 'a2', 'مبتدئ', 'أساسيات', 'ضعيف'] },
];

function proficiencyMatchIndex(value: BilingualText): number {
  const norm = (s: string | undefined) => (s ?? '').trim().toLowerCase();
  const en = norm(value.en);
  const ar = norm(value.ar);
  if (!en && !ar) return -1;
  return PROFICIENCY_LEVELS.findIndex((l) => {
    const set = [l.en, l.ar, ...l.aliases].map((x) => x.toLowerCase());
    return (en && set.includes(en)) || (ar && set.includes(ar));
  });
}

/**
 * Proficiency dropdown — replaces the old free-text bilingual field (the owner
 * asked for a dropdown; it's faster and keeps the labels consistent across
 * CVs). Preserves a non-matching existing/imported value as a selectable
 * "current" option so switching to the dropdown never silently drops data.
 */
function ProficiencySelect({
  label,
  value,
  onChange,
  lang,
}: {
  label: string;
  value: BilingualText;
  onChange: (v: BilingualText) => void;
  lang: Lang;
}) {
  const matchIdx = proficiencyMatchIndex(value);
  const hasCustom = matchIdx === -1 && Boolean(value.en?.trim() || value.ar?.trim());
  const selValue = matchIdx >= 0 ? String(matchIdx) : hasCustom ? 'custom' : '';
  const options: Array<{ value: string; label: string }> = [
    { value: '', label: lang === 'ar' ? '— اختر المستوى —' : '— Select level —' },
    ...(hasCustom
      ? [{ value: 'custom', label: (lang === 'ar' ? value.ar : value.en) || value.en || value.ar }]
      : []),
    ...PROFICIENCY_LEVELS.map((l, i) => ({ value: String(i), label: lang === 'ar' ? l.ar : l.en })),
  ];
  return (
    <SelectField
      label={label}
      value={selValue}
      options={options}
      onChange={(v) => {
        if (v === '') return onChange(blankBT());
        if (v === 'custom') return; // keep the preserved custom value untouched
        const lvl = PROFICIENCY_LEVELS[Number(v)];
        onChange({ ar: lvl.ar, en: lvl.en });
      }}
    />
  );
}

export function LanguagesEditor({ lang }: { lang: Lang }) {
  const t = labels(lang);
  const items = useEditor((s) => s.profile.languages);
  const setField = useEditor((s) => s.setProfileField);
  const update = (idx: number, patch: Partial<LanguageItem>) =>
    setField('languages', items.map((e, i) => (i === idx ? { ...e, ...patch } : e)));
  const remove = (idx: number) => setField('languages', items.filter((_, i) => i !== idx));
  const add = () =>
    setField('languages', [...items, { id: genId('lang'), name: blankBT(), proficiency: blankBT() }]);
  return (
    <Section title={t.languages} count={items.length} onAdd={add} addLabel={t.addLanguage}>
      {items.map((l, idx) => (
        <ItemCard key={l.id} onRemove={() => remove(idx)}>
          <BilingualField label={t.name} value={l.name} onChange={(v) => update(idx, { name: v })} />
          <ProficiencySelect label={t.proficiency} value={l.proficiency} onChange={(v) => update(idx, { proficiency: v })} lang={lang} />
        </ItemCard>
      ))}
    </Section>
  );
}

// =========================================================================
// CERTIFICATIONS
// =========================================================================
export function CertificationsEditor({ lang }: { lang: Lang }) {
  const t = labels(lang);
  const items = useEditor((s) => s.profile.certifications);
  const setField = useEditor((s) => s.setProfileField);
  const update = (idx: number, patch: Partial<CertificationItem>) =>
    setField('certifications', items.map((e, i) => (i === idx ? { ...e, ...patch } : e)));
  const remove = (idx: number) => setField('certifications', items.filter((_, i) => i !== idx));
  const add = () =>
    setField('certifications', [
      ...items,
      { id: genId('cert'), name: blankBT(), issuer: blankBT(), date: '', url: '' },
    ]);
  return (
    <Section title={t.certifications} count={items.length} onAdd={add} addLabel={t.addCert}>
      {items.map((c, idx) => (
        <ItemCard key={c.id} onRemove={() => remove(idx)}>
          <BilingualField label={t.name} value={c.name} onChange={(v) => update(idx, { name: v })} />
          <BilingualField label={t.issuer} value={c.issuer} onChange={(v) => update(idx, { issuer: v })} />
          <div className="grid grid-cols-2 gap-2">
            <MonthField lang={lang} label={t.date} value={c.date} onChange={(v) => update(idx, { date: v })} />
            <PlainField label={t.url} value={c.url} onChange={(v) => update(idx, { url: v })} dir="ltr" />
          </div>
        </ItemCard>
      ))}
    </Section>
  );
}

// =========================================================================
// PROJECTS
// =========================================================================
export function ProjectsEditor({ lang }: { lang: Lang }) {
  const t = labels(lang);
  const items = useEditor((s) => s.profile.projects);
  const setField = useEditor((s) => s.setProfileField);
  const update = (idx: number, patch: Partial<ProjectItem>) =>
    setField('projects', items.map((e, i) => (i === idx ? { ...e, ...patch } : e)));
  const remove = (idx: number) => setField('projects', items.filter((_, i) => i !== idx));
  const add = () =>
    setField('projects', [
      ...items,
      { id: genId('proj'), name: blankBT(), description: blankBT(), technologies: [], url: '', date: '' },
    ]);
  return (
    <Section title={t.projects} count={items.length} onAdd={add} addLabel={t.addProject}>
      {items.map((p, idx) => (
        <ItemCard key={p.id} onRemove={() => remove(idx)}>
          <BilingualField label={t.name} value={p.name} onChange={(v) => update(idx, { name: v })} />
          <BilingualField label={t.description} value={p.description} onChange={(v) => update(idx, { description: v })} multiline />
          <TagsInput
            label={t.techs}
            values={p.technologies}
            onChange={(next) => update(idx, { technologies: next })}
          />
          <div className="grid grid-cols-2 gap-2">
            {/* Projects can be planned/ongoing → allow a future date. */}
            <MonthField lang={lang} label={t.date} value={p.date} onChange={(v) => update(idx, { date: v })} maxYear={FUTURE_MAX_YEAR} />
            <PlainField label={t.url} value={p.url} onChange={(v) => update(idx, { url: v })} dir="ltr" />
          </div>
        </ItemCard>
      ))}
    </Section>
  );
}

// =========================================================================
// AWARDS
// =========================================================================
export function AwardsEditor({ lang }: { lang: Lang }) {
  const t = labels(lang);
  const items = useEditor((s) => s.profile.awards);
  const setField = useEditor((s) => s.setProfileField);
  const update = (idx: number, patch: Partial<AwardItem>) =>
    setField('awards', items.map((e, i) => (i === idx ? { ...e, ...patch } : e)));
  const remove = (idx: number) => setField('awards', items.filter((_, i) => i !== idx));
  const add = () =>
    setField('awards', [
      ...items,
      { id: genId('award'), name: blankBT(), issuer: blankBT(), date: '', description: blankBT() },
    ]);
  return (
    <Section title={t.awards} count={items.length} onAdd={add} addLabel={t.addAward}>
      {items.map((a, idx) => (
        <ItemCard key={a.id} onRemove={() => remove(idx)}>
          <BilingualField label={t.name} value={a.name} onChange={(v) => update(idx, { name: v })} />
          <BilingualField label={t.issuer} value={a.issuer} onChange={(v) => update(idx, { issuer: v })} />
          <MonthField lang={lang} label={t.date} value={a.date} onChange={(v) => update(idx, { date: v })} />
        </ItemCard>
      ))}
    </Section>
  );
}

// =========================================================================
// VOLUNTEER
// =========================================================================
export function VolunteerEditor({ lang }: { lang: Lang }) {
  const t = labels(lang);
  const items = useEditor((s) => s.profile.volunteer);
  const setField = useEditor((s) => s.setProfileField);
  const update = (idx: number, patch: Partial<VolunteerItem>) =>
    setField('volunteer', items.map((e, i) => (i === idx ? { ...e, ...patch } : e)));
  const remove = (idx: number) => setField('volunteer', items.filter((_, i) => i !== idx));
  const add = () =>
    setField('volunteer', [
      ...items,
      { id: genId('vol'), role: blankBT(), organization: blankBT(), startDate: '', endDate: '', description: blankBT() },
    ]);
  return (
    <Section title={t.volunteer} count={items.length} onAdd={add} addLabel={t.addVolunteer}>
      {items.map((v, idx) => (
        <ItemCard key={v.id} onRemove={() => remove(idx)}>
          <BilingualField label={t.role} value={v.role} onChange={(val) => update(idx, { role: val })} />
          <BilingualField label={t.organization} value={v.organization} onChange={(val) => update(idx, { organization: val })} />
          <div className="grid grid-cols-2 gap-2">
            <MonthField lang={lang} label={t.startDate} value={v.startDate} onChange={(val) => update(idx, { startDate: val })} />
            <MonthField lang={lang} label={t.endDate} value={v.endDate} onChange={(val) => update(idx, { endDate: val })} />
          </div>
          <BilingualField label={t.description} value={v.description} onChange={(val) => update(idx, { description: val })} multiline />
        </ItemCard>
      ))}
    </Section>
  );
}

// =========================================================================
// REFERENCES
// =========================================================================
export function ReferencesEditor({ lang }: { lang: Lang }) {
  const t = labels(lang);
  const items = useEditor((s) => s.profile.references);
  const setField = useEditor((s) => s.setProfileField);
  const update = (idx: number, patch: Partial<ReferenceItem>) =>
    setField('references', items.map((e, i) => (i === idx ? { ...e, ...patch } : e)));
  const remove = (idx: number) => setField('references', items.filter((_, i) => i !== idx));
  const add = () =>
    setField('references', [
      ...items,
      { id: genId('ref'), name: blankBT(), title: blankBT(), company: blankBT(), email: '', phone: '' },
    ]);
  return (
    <Section title={t.references} count={items.length} onAdd={add} addLabel={t.addReference}>
      {items.map((r, idx) => (
        <ItemCard key={r.id} onRemove={() => remove(idx)}>
          <BilingualField label={t.name} value={r.name} onChange={(v) => update(idx, { name: v })} />
          <BilingualField label={t.title} value={r.title} onChange={(v) => update(idx, { title: v })} />
          <BilingualField label={t.organization} value={r.company} onChange={(v) => update(idx, { company: v })} />
          <PlainField label={t.email} value={r.email} onChange={(v) => update(idx, { email: v })} type="email" dir="ltr" />
          <PlainField label={t.phone} value={r.phone} onChange={(v) => update(idx, { phone: v })} dir="ltr" />
        </ItemCard>
      ))}
    </Section>
  );
}

// =========================================================================
// STRENGTHS
// =========================================================================
export function StrengthsEditor({ lang }: { lang: Lang }) {
  const t = labels(lang);
  const items = useEditor((s) => s.profile.strengths);
  const setField = useEditor((s) => s.setProfileField);
  const update = (idx: number, patch: Partial<StrengthItem>) =>
    setField('strengths', items.map((e, i) => (i === idx ? { ...e, ...patch } : e)));
  const remove = (idx: number) => setField('strengths', items.filter((_, i) => i !== idx));
  const add = () =>
    setField('strengths', [
      ...items,
      { id: genId('str'), title: blankBT(), description: blankBT(), metric: '' },
    ]);
  return (
    <Section title={t.strengths} count={items.length} onAdd={add} addLabel={t.addStrength}>
      {items.map((s, idx) => (
        <ItemCard key={s.id} onRemove={() => remove(idx)}>
          <BilingualField label={t.title} value={s.title} onChange={(v) => update(idx, { title: v })} />
          <BilingualField label={t.description} value={s.description} onChange={(v) => update(idx, { description: v })} />
          <PlainField label={t.metric} value={s.metric} onChange={(v) => update(idx, { metric: v })} placeholder="e.g. -40%" />
        </ItemCard>
      ))}
    </Section>
  );
}

// =========================================================================
// PUBLICATIONS  (Phase 21)
// =========================================================================
export function PublicationsEditor({ lang }: { lang: Lang }) {
  const items = useEditor((s) => s.profile.publications);
  const setField = useEditor((s) => s.setProfileField);
  const update = (idx: number, patch: Partial<PublicationItem>) =>
    setField('publications', items.map((e, i) => (i === idx ? { ...e, ...patch } : e)));
  const remove = (idx: number) => setField('publications', items.filter((_, i) => i !== idx));
  const add = () =>
    setField('publications', [
      ...items,
      { id: genId('pub'), title: blankBT(), venue: blankBT(), date: '', url: '', coAuthors: '' },
    ]);
  const t = lang === 'ar'
    ? { title: 'المنشورات', titleLabel: 'العنوان', venue: 'الجهة الناشرة', date: 'التاريخ', url: 'الرابط', coAuthors: 'المؤلفون المشاركون', add: 'إضافة منشور' }
    : { title: 'Publications', titleLabel: 'Title', venue: 'Venue / Journal', date: 'Date', url: 'URL', coAuthors: 'Co-authors', add: 'Add publication' };
  return (
    <Section title={t.title} count={items.length} onAdd={add} addLabel={t.add}>
      {items.map((p, idx) => (
        <ItemCard key={p.id} onRemove={() => remove(idx)}>
          <BilingualField label={t.titleLabel} value={p.title} onChange={(v) => update(idx, { title: v })} />
          <BilingualField label={t.venue} value={p.venue} onChange={(v) => update(idx, { venue: v })} />
          <div className="grid grid-cols-2 gap-2">
            {/* Publications can be forthcoming / in-press → allow a future date. */}
            <MonthField lang={lang} label={t.date} value={p.date} onChange={(v) => update(idx, { date: v })} maxYear={FUTURE_MAX_YEAR} />
            <PlainField label={t.url} value={p.url} onChange={(v) => update(idx, { url: v })} dir="ltr" />
          </div>
          <PlainField label={t.coAuthors} value={p.coAuthors} onChange={(v) => update(idx, { coAuthors: v })} placeholder="A. Smith, B. Lee" />
        </ItemCard>
      ))}
    </Section>
  );
}

// =========================================================================
// COURSES  (Phase 21)
// =========================================================================
export function CoursesEditor({ lang }: { lang: Lang }) {
  const items = useEditor((s) => s.profile.courses);
  const setField = useEditor((s) => s.setProfileField);
  const update = (idx: number, patch: Partial<CourseItem>) =>
    setField('courses', items.map((e, i) => (i === idx ? { ...e, ...patch } : e)));
  const remove = (idx: number) => setField('courses', items.filter((_, i) => i !== idx));
  const add = () =>
    setField('courses', [
      ...items,
      { id: genId('course'), name: blankBT(), provider: blankBT(), date: '', url: '' },
    ]);
  const t = lang === 'ar'
    ? { title: 'الدورات', name: 'اسم الدورة', provider: 'الجهة المقدمة', date: 'التاريخ', url: 'الرابط', add: 'إضافة دورة' }
    : { title: 'Courses', name: 'Course name', provider: 'Provider', date: 'Date', url: 'URL', add: 'Add course' };
  return (
    <Section title={t.title} count={items.length} onAdd={add} addLabel={t.add}>
      {items.map((c, idx) => (
        <ItemCard key={c.id} onRemove={() => remove(idx)}>
          <BilingualField label={t.name} value={c.name} onChange={(v) => update(idx, { name: v })} />
          <BilingualField label={t.provider} value={c.provider} onChange={(v) => update(idx, { provider: v })} />
          <div className="grid grid-cols-2 gap-2">
            <MonthField lang={lang} label={t.date} value={c.date} onChange={(v) => update(idx, { date: v })} />
            <PlainField label={t.url} value={c.url} onChange={(v) => update(idx, { url: v })} dir="ltr" />
          </div>
        </ItemCard>
      ))}
    </Section>
  );
}

// =========================================================================
// SOCIAL LINKS  (Phase 21)
// =========================================================================
export function SocialLinksEditor({ lang }: { lang: Lang }) {
  const items = useEditor((s) => s.profile.socialLinks);
  const setField = useEditor((s) => s.setProfileField);
  const update = (idx: number, patch: Partial<SocialLinkItem>) =>
    setField('socialLinks', items.map((e, i) => (i === idx ? { ...e, ...patch } : e)));
  const remove = (idx: number) => setField('socialLinks', items.filter((_, i) => i !== idx));
  const add = () =>
    setField('socialLinks', [
      ...items,
      { id: genId('soc'), label: blankBT(), url: '', handle: '' },
    ]);
  const t = lang === 'ar'
    ? { title: 'حسابات التواصل', label: 'المنصة', url: 'الرابط', handle: 'الاسم/المعرف', add: 'إضافة حساب' }
    : { title: 'Social Profiles', label: 'Platform', url: 'URL', handle: 'Handle', add: 'Add social profile' };
  return (
    <Section title={t.title} count={items.length} onAdd={add} addLabel={t.add}>
      {items.map((s, idx) => (
        <ItemCard key={s.id} onRemove={() => remove(idx)}>
          <BilingualField label={t.label} value={s.label} onChange={(v) => update(idx, { label: v })} />
          <PlainField label={t.url} value={s.url} onChange={(v) => update(idx, { url: v })} placeholder="https://…" dir="ltr" />
          <PlainField label={t.handle} value={s.handle} onChange={(v) => update(idx, { handle: v })} placeholder="@username" />
        </ItemCard>
      ))}
    </Section>
  );
}

// =========================================================================
// INTERESTS
// =========================================================================
export function InterestsEditor({ lang }: { lang: Lang }) {
  const t = labels(lang);
  const items = useEditor((s) => s.profile.interests);
  const setField = useEditor((s) => s.setProfileField);

  // Interests are stored as plain BilingualText (no id field), so we maintain a
  // PARALLEL, stable-id list (index-aligned) and key each row by that id rather
  // than the array index. Index keys remount the wrong inputs when a middle item
  // is removed — causing focus loss and in-flight auto-translate misrouting.
  // A content-based key was rejected because it remounts on every keystroke.
  const idSeq = React.useRef(0);
  const idsRef = React.useRef<string[]>([]);
  const nextId = () => `interest-${idSeq.current++}`;
  // Reconcile the id list against the current array length. Handles add/remove
  // through this editor AND external length changes (AI import, undo/redo, CV
  // switch): grow with fresh ids, shrink from the end. Keeps ids index-aligned
  // so the key= stays stable for untouched rows.
  if (idsRef.current.length < items.length) {
    while (idsRef.current.length < items.length) idsRef.current.push(nextId());
  } else if (idsRef.current.length > items.length) {
    idsRef.current = idsRef.current.slice(0, items.length);
  }

  const update = (idx: number, value: BilingualText) =>
    setField('interests', items.map((e, i) => (i === idx ? value : e)));
  const remove = (idx: number) => {
    // Drop the matching id so the remaining rows keep their stable keys.
    idsRef.current = idsRef.current.filter((_, i) => i !== idx);
    setField('interests', items.filter((_, i) => i !== idx));
  };
  const add = () => {
    idsRef.current = [...idsRef.current, nextId()];
    setField('interests', [...items, blankBT()]);
  };
  return (
    <Section title={t.interests} count={items.length} onAdd={add} addLabel={t.addInterest}>
      {items.map((interest, idx) => (
        <ItemCard key={idsRef.current[idx]} onRemove={() => remove(idx)}>
          <BilingualField label={t.interest} value={interest} onChange={(v) => update(idx, v)} />
        </ItemCard>
      ))}
    </Section>
  );
}

