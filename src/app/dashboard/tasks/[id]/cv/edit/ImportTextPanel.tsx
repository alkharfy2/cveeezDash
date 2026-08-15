'use client';

/**
 * Free-text import panel — sibling of ImportPdfPanel. The user pastes a
 * paragraph (or three) describing themselves, hits "Parse", and the AI
 * structures it into the same Partial<Profile> we use for PDF import.
 *
 * UX rationale: a lot of users don't have a PDF resume to upload, but they
 * CAN describe themselves freely. The text input shortcut lets them skip
 * the wizard altogether — paste a bio, get a populated CV.
 *
 * Implementation note: this intentionally mirrors ImportPdfPanel's modal
 * shell, review screen, and apply()-merge so both flows look and behave
 * identically to a user comparing them. Only the input control changes.
 */

import React, { useEffect, useState } from 'react';
import { useEditor } from '@/lib/cv-v2/editor/store';
import type { Profile } from '@/lib/cv-v2';
import { trackAi } from '@/lib/cv-v2/analytics';
import { useEntitlement } from '@/lib/cv-v2/entitlements/use-entitlement';
import { auth } from '@/firebase/config';
import { PanelTriggerButton } from './PanelTriggerButton';
import { ImportTextIcon } from './panel-icons';

const MIN_CHARS = 40;
const MAX_CHARS = 20_000;

type ImportResponse = {
  profile: Partial<Profile>;
  confidence: number;
  unmappedSections: string[];
};

type ImportError = {
  code?: string;
  message?: string;
  messageAr?: string;
};

export function ImportTextPanel() {
  const language = useEditor((s) => s.language);
  const setProfileField = useEditor((s) => s.setProfileField);
  const updateContact = useEditor((s) => s.updateContact);
  const document = useEditor((s) => s.document);
  const addBlock = useEditor((s) => s.addBlock);
  const isAr = language === 'ar';
  const { allowed, openPaywall } = useEntitlement('pdf_import');

  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResponse | null>(null);
  const [text, setText] = useState('');

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy]);

  const submit = async () => {
    const trimmed = text.trim();
    if (trimmed.length < MIN_CHARS) {
      setErr(isAr ? `النص قصير — اكتب على الأقل ${MIN_CHARS} حرف.` : `Text is too short — write at least ${MIN_CHARS} characters.`);
      return;
    }
    if (trimmed.length > MAX_CHARS) {
      setErr(isAr ? `النص طويل جداً — الحد الأقصى ${MAX_CHARS} حرف.` : `Text is too long — max ${MAX_CHARS} characters.`);
      return;
    }
    setBusy(true);
    setErr(null);
    setResult(null);
    try {
      const user = auth.currentUser;
      if (!user) {
        setErr(isAr ? 'سجّل الدخول لاستخدام هذه الخاصية.' : 'Sign in to use this feature.');
        return;
      }
      const token = await user.getIdToken();
      const res = await fetch('/api/cv-v2/import-text', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ text: trimmed, language }),
      });
      const json = await res.json();
      if (!res.ok) {
        const e = json.error as ImportError;
        setErr(isAr ? e?.messageAr || e?.message || 'فشل التحليل.' : e?.message || 'Parsing failed.');
        return;
      }
      setResult(json as ImportResponse);
      trackAi('cv_v2_pdf_imported', {
        confidence: json.confidence,
        experiences: json.profile?.experiences?.length ?? 0,
        skills: json.profile?.skills?.length ?? 0,
        source: 'text',
      });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const apply = () => {
    if (!result) return;
    const p = result.profile;
    if (p.fullName) setProfileField('fullName', p.fullName);
    if (p.jobTitle) setProfileField('jobTitle', p.jobTitle);
    if (p.summary) setProfileField('summary', p.summary);
    if (p.contact) updateContact(p.contact);
    if (p.experiences) setProfileField('experiences', p.experiences);
    if (p.education) setProfileField('education', p.education);
    if (p.skills) setProfileField('skills', p.skills);
    if (p.languages) setProfileField('languages', p.languages);
    if (p.certifications) setProfileField('certifications', p.certifications);
    if (p.projects) setProfileField('projects', p.projects);
    if (p.awards) setProfileField('awards', p.awards);
    if (p.courses) setProfileField('courses', p.courses);
    if (p.volunteer) setProfileField('volunteer', p.volunteer);
    if (p.publications) setProfileField('publications', p.publications);
    if (p.references) setProfileField('references', p.references);
    if (p.interests) setProfileField('interests', p.interests);
    if (p.gcc) setProfileField('gcc', p.gcc);
    const have = new Set(document.blocks.map((b) => b.type));
    const ensureBlock = (type: 'experience' | 'education' | 'skills' | 'languages' | 'certifications' | 'projects' | 'awards' | 'courses' | 'volunteer' | 'publications' | 'references' | 'interests' | 'gcc-info', arr: unknown[] | undefined | null | boolean) => {
      const isPopulated = Array.isArray(arr) ? arr.length > 0 : Boolean(arr);
      if (isPopulated && !have.has(type)) addBlock(type);
    };
    // Core sections too — a preset lacking e.g. a 'projects' block would otherwise
    // import the data into profile but never render/export it.
    ensureBlock('experience', p.experiences);
    ensureBlock('education', p.education);
    ensureBlock('skills', p.skills);
    ensureBlock('languages', p.languages);
    ensureBlock('certifications', p.certifications);
    ensureBlock('projects', p.projects);
    ensureBlock('awards', p.awards);
    ensureBlock('courses', p.courses);
    ensureBlock('volunteer', p.volunteer);
    ensureBlock('publications', p.publications);
    ensureBlock('references', p.references);
    ensureBlock('interests', p.interests);
    ensureBlock('gcc-info', !!p.gcc);
    setOpen(false);
    setResult(null);
    setText('');
  };

  const counts = result ? {
    experiences: result.profile.experiences?.length ?? 0,
    education: result.profile.education?.length ?? 0,
    skills: result.profile.skills?.length ?? 0,
    projects: result.profile.projects?.length ?? 0,
    certifications: result.profile.certifications?.length ?? 0,
    languages: result.profile.languages?.length ?? 0,
  } : null;

  const confidencePct = result ? Math.round(result.confidence * 100) : 0;
  const charCount = text.trim().length;

  const placeholderAr = `مثال:\n\nاسمي خالد بن عبدالله الراشد، مهندس برمجيات أول عند شركة علم في الرياض منذ مارس 2022. قبلها اشتغلت في كريم بدبي من يونيو 2019 لفبراير 2022 كمهندس برمجيات. درست بكالوريوس علوم حاسب في جامعة الملك سعود وتخرجت 2018 بمعدل 4.5/5.\n\nمهاراتي: TypeScript و Node.js و React و PostgreSQL و AWS وهندسة الأنظمة. لغاتي: العربية لغة أم والإنجليزية إجادة تامة.\n\nايميلي khalid.alrashed@example.com وموبايلي +966 50 123 4567.`;
  const placeholderEn = `Example:\n\nMy name is Khalid bin Abdullah Al-Rashed. I'm a Senior Software Engineer at Elm Company in Riyadh since March 2022. Before that I worked at Careem in Dubai as a Software Engineer from June 2019 to February 2022.\n\nI hold a BSc in Computer Science from King Saud University (graduated 2018, GPA 4.5/5).\n\nMy skills include TypeScript, Node.js, React, PostgreSQL, AWS, and System Design. Languages: Arabic native, English fluent.\n\nEmail: khalid.alrashed@example.com, Phone: +966 50 123 4567.`;

  return (
    <>
      <PanelTriggerButton
        panelId="import-text"
        onClick={() => (allowed ? setOpen(true) : openPaywall())}
        icon={<ImportTextIcon />}
        label={isAr ? 'اكتب عن نفسك' : 'Write about you'}
        description={
          allowed
            ? isAr ? 'اكتب نبذة عن نفسك وحوّلها لسيرة' : 'Write about yourself, get a CV'
            : isAr ? 'سوّى سيرتك من نص — جرب Pro' : 'Generate a CV from your own words — Pro'
        }
        allowed={allowed}
        isAr={isAr}
        tone="import"
      />

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => !busy && setOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="import-text-title"
        >
          <div
            className="h-full max-h-[100dvh] w-full overflow-y-auto rounded-none bg-card shadow-xl sm:h-auto sm:max-h-[90dvh] sm:max-w-2xl sm:rounded-lg"
            onClick={(e) => e.stopPropagation()}
            dir={isAr ? 'rtl' : 'ltr'}
          >
            <div className="flex items-center justify-between border-b px-5 py-3">
              <h2 id="import-text-title" className="text-lg font-bold text-foreground">
                {isAr ? 'اكتب نبذة عن نفسك' : 'Write about yourself'}
              </h2>
              <button
                type="button"
                onClick={() => !busy && setOpen(false)}
                disabled={busy}
                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
              >
                ✕
              </button>
            </div>

            <div className="space-y-4 p-5">
              {!result && (
                <>
                  <p className="text-sm text-foreground">
                    {isAr
                      ? 'اكتب كل اللي يخطر في بالك عن نفسك، خبراتك، تعليمك، مهاراتك — بأي ترتيب. الذكاء الاصطناعي هيرتبها لك في سيرة ذاتية كاملة.'
                      : 'Write whatever comes to mind about yourself, your experience, education, skills — in any order. The AI will arrange it into a complete CV.'}
                  </p>

                  <textarea
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    placeholder={isAr ? placeholderAr : placeholderEn}
                    disabled={busy}
                    rows={14}
                    dir="auto"
                    className="w-full resize-y rounded-lg border border-input bg-card p-3 text-sm leading-relaxed text-foreground placeholder:text-muted-foreground focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-200 disabled:opacity-50"
                  />

                  <div className="flex items-center justify-between text-xs">
                    <span className={charCount > MAX_CHARS ? 'text-red-600 font-semibold' : 'text-muted-foreground'}>
                      {charCount.toLocaleString(isAr ? 'ar' : 'en')} / {MAX_CHARS.toLocaleString(isAr ? 'ar' : 'en')}
                    </span>
                    <span className="text-muted-foreground">
                      {isAr ? `الحد الأدنى ${MIN_CHARS} حرف` : `Min ${MIN_CHARS} characters`}
                    </span>
                  </div>

                  {err && (
                    <p className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-500/40 dark:bg-red-950/40 dark:text-red-300">{err}</p>
                  )}

                  {busy && (
                    <div className="flex items-center justify-center gap-3 py-4">
                      <div className="h-6 w-6 animate-spin rounded-full border-2 border-indigo-300 border-t-indigo-600" />
                      <p className="text-sm text-foreground">
                        {isAr ? 'جارٍ التحليل…' : 'Parsing…'}
                      </p>
                    </div>
                  )}

                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={submit}
                      disabled={busy || charCount < MIN_CHARS}
                      className="flex-1 rounded bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:bg-gray-300 disabled:cursor-not-allowed"
                    >
                      {isAr ? '✓ تم — حلّل وملّى السيرة' : '✓ Done — parse & fill the CV'}
                    </button>
                    <button
                      type="button"
                      onClick={() => !busy && setOpen(false)}
                      disabled={busy}
                      className="rounded border border-input bg-card px-4 py-2 text-sm font-semibold text-foreground hover:bg-muted disabled:opacity-50"
                    >
                      {isAr ? 'إلغاء' : 'Cancel'}
                    </button>
                  </div>
                </>
              )}

              {result && counts && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between rounded border bg-muted px-4 py-3">
                    <div>
                      <p className="text-xs uppercase tracking-wide text-muted-foreground">
                        {isAr ? 'الثقة في الاستخراج' : 'Extraction confidence'}
                      </p>
                      <p
                        className={`text-3xl font-bold ${
                          confidencePct >= 80
                            ? 'text-emerald-700'
                            : confidencePct >= 60
                            ? 'text-yellow-700'
                            : 'text-red-700'
                        }`}
                      >
                        {confidencePct}%
                      </p>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {isAr ? 'من النص اللي كتبته' : 'from your text'}
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    <CountChip label={isAr ? 'الخبرات' : 'Experiences'} n={counts.experiences} />
                    <CountChip label={isAr ? 'التعليم' : 'Education'} n={counts.education} />
                    <CountChip label={isAr ? 'المهارات' : 'Skills'} n={counts.skills} />
                    <CountChip label={isAr ? 'المشاريع' : 'Projects'} n={counts.projects} />
                    <CountChip label={isAr ? 'الشهادات' : 'Certifications'} n={counts.certifications} />
                    <CountChip label={isAr ? 'اللغات' : 'Languages'} n={counts.languages} />
                  </div>

                  {result.unmappedSections.length > 0 && (
                    <p className="rounded border border-yellow-200 bg-yellow-50 p-2 text-xs text-yellow-800">
                      {isAr ? 'محتوى لم يتم استخدامه: ' : 'Unused content: '}
                      {result.unmappedSections.join(', ')}
                    </p>
                  )}

                  <div className="rounded border border-indigo-100 bg-indigo-50/40 p-3 text-xs text-indigo-900">
                    {isAr
                      ? 'سيتم استبدال الأقسام الموجودة في المحرر بالبيانات المستخرجة. تطبيق ثنائي اللغة؟ استخدم زر AR↔EN بعد التطبيق.'
                      : 'The named sections in the editor will be replaced with the extracted data. Bilingual? Use AR↔EN after applying.'}
                  </div>

                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={apply}
                      className="flex-1 rounded bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
                    >
                      {isAr ? '✓ تطبيق على المحرر' : '✓ Apply to editor'}
                    </button>
                    <button
                      type="button"
                      onClick={() => { setResult(null); setErr(null); }}
                      className="rounded border border-input bg-card px-4 py-2 text-sm font-semibold text-foreground hover:bg-muted"
                    >
                      {isAr ? 'عدّل النص' : 'Edit text'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function CountChip({ label, n }: { label: string; n: number }) {
  return (
    <div className={`rounded border px-3 py-2 text-center ${n > 0 ? 'border-emerald-200 bg-emerald-50' : 'border-border bg-muted'}`}>
      <p className={`text-xl font-bold ${n > 0 ? 'text-emerald-700' : 'text-muted-foreground'}`}>{n}</p>
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</p>
    </div>
  );
}
