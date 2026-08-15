'use client';

/**
 * PDF Import panel — drop or pick a PDF, AI extracts the fields, user
 * reviews the parsed result, then "Apply to editor" replaces matching
 * sections in the Profile.
 *
 * UX:
 *  - Toolbar button → modal
 *  - Drag/drop or file picker (PDF only, max 10MB)
 *  - On upload: POST /api/cv-v2/import-pdf, show parsed result with
 *    confidence badge + summary counts (X experiences, Y skills, etc.)
 *  - Apply button merges into Profile (overwrites the named sections;
 *    untouched sections keep their current Profile values).
 */

import React, { useEffect, useRef, useState } from 'react';
import { useEditor } from '@/lib/cv-v2/editor/store';
import type { Profile } from '@/lib/cv-v2';
import { trackAi } from '@/lib/cv-v2/analytics';
import { useEntitlement } from '@/lib/cv-v2/entitlements/use-entitlement';
import { auth } from '@/firebase/config';
import { uploadImportFile, ImportUploadError } from '@/lib/cv-v2/import/client-upload';
import { MAX_IMPORT_BYTES, IMPORT_ACCEPT, importExtensionFor } from '@/lib/cv-v2/import/storage-path';
import { PanelTriggerButton } from './PanelTriggerButton';
import { ImportPdfIcon } from './panel-icons';

const MAX_MB = Math.floor(MAX_IMPORT_BYTES / 1024 / 1024);

type ImportResponse = {
  profile: Partial<Profile>;
  confidence: number;
  unmappedSections: string[];
  extractor: string;
  detectedSource?: 'linkedin' | 'generic';
  /** True when the server could NOT read the page visually and fell back to
   *  raw text extraction — Arabic in particular may be mangled. */
  degraded?: boolean;
  degradedMessage?: string;
  degradedMessageAr?: string;
};

type ImportError = {
  code?: string;
  message?: string;
  messageAr?: string;
};

/**
 * Turn ANY failure response into a message a human can act on.
 *
 * The old code did `await res.json()` BEFORE checking `res.ok`. Every non-JSON
 * platform error — a 413 from the request-body limit, a 504 from a slow model, a
 * 502 HTML gateway page — therefore threw a SyntaxError, and the catch block
 * printed the raw `e.message`, so users saw
 * `Unexpected token 'A', "An error o"... is not valid JSON`.
 * We now check status first and parse defensively, falling back to a
 * status-derived bilingual message when the body isn't JSON at all.
 */
async function describeFailure(res: Response, isAr: boolean): Promise<string> {
  let payload: { error?: ImportError } | null = null;
  try {
    const text = await res.text();
    payload = text ? (JSON.parse(text) as { error?: ImportError }) : null;
  } catch {
    payload = null; // HTML / plain-text error page — fall through to status map.
  }

  const e = payload?.error;
  if (e && (e.messageAr || e.message)) {
    return isAr ? e.messageAr || e.message! : e.message || e.messageAr!;
  }

  switch (res.status) {
    case 401:
      return isAr ? 'انتهت الجلسة. سجّل الدخول وجرب تاني.' : 'Your session expired. Please sign in and try again.';
    case 402:
      return isAr
        ? 'خلصت حصتك من الذكاء الاصطناعي لهذا الشهر.'
        : 'You have used all your AI credits for this month.';
    case 403:
      return isAr ? 'الاستيراد متاح في الباقة المدفوعة.' : 'Import is available on a paid plan.';
    case 413:
      return isAr
        ? `الملف كبير جداً. ارفع ملف أقل من ${MAX_MB} ميغابايت.`
        : `That file is too large. Please upload a file under ${MAX_MB} MB.`;
    case 429:
      return isAr
        ? 'محاولات كتير في وقت قصير. استنى شوية وجرب تاني.'
        : 'Too many attempts. Please wait a moment and try again.';
    case 504:
      return isAr
        ? 'الملف أخد وقت أطول من اللازم في القراءة. جرب ملف أصغر أو أقل صفحات.'
        : 'Reading the file took too long. Try a smaller file or fewer pages.';
    default:
      if (res.status >= 500) {
        return isAr
          ? 'الخدمة مشغولة حالياً. جرب تاني بعد لحظة.'
          : 'The service is busy right now. Please try again in a moment.';
      }
      return isAr ? 'فشل الاستيراد. جرب تاني.' : 'Import failed. Please try again.';
  }
}

export function ImportPdfPanel() {
  const language = useEditor((s) => s.language);
  const setProfileField = useEditor((s) => s.setProfileField);
  const updateContact = useEditor((s) => s.updateContact);
  const document = useEditor((s) => s.document);
  const addBlock = useEditor((s) => s.addBlock);
  const isAr = language === 'ar';
  const { allowed, openPaywall } = useEntitlement('pdf_import');

  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // Two distinct waits with very different durations — uploading a 10 MB scan
  // and then waiting on a multimodal model. One undifferentiated spinner for
  // both reads as a hang; the phase + percentage keeps it legible.
  const [phase, setPhase] = useState<'idle' | 'uploading' | 'extracting'>('idle');
  const [progress, setProgress] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResponse | null>(null);
  const [filename, setFilename] = useState<string>('');
  // Free-text instructions sent ALONGSIDE the file (e.g. "extract this person's
  // data but rewrite the summary for a sales role + fix these 3 points").
  const [instructions, setInstructions] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  // Abort in-flight uploads on unmount so we never setState on a dead tree.
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);

  // Phase 24 a11y: global Escape closes modal (but not while busy).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy]);

  // Listen for `cv-v2-open-import-panel` window events so other components
  // (StartWizard onboarding flow, /cv-v2/my-cvs dashboard) can deep-link
  // into the LinkedIn / PDF import flow without prop-drilling. Dispatched
  // by editor/page.tsx when the URL carries ?start=linkedin or ?start=pdf.
  useEffect(() => {
    const handler = () => {
      if (allowed) setOpen(true);
      else openPaywall();
    };
    window.addEventListener('cv-v2-open-import-panel', handler);
    return () => window.removeEventListener('cv-v2-open-import-panel', handler);
  }, [allowed, openPaywall]);

  const upload = async (file: File) => {
    // Reject oversized / unsupported files BEFORE flipping busy, so a bad pick
    // doesn't briefly flash a spinner and the file name.
    if (file.size > MAX_IMPORT_BYTES) {
      setErr(
        isAr
          ? `الملف أكبر من ${MAX_MB} ميغابايت.`
          : `File is larger than ${MAX_MB} MB.`,
      );
      return;
    }
    if (!importExtensionFor(file)) {
      setErr(
        isAr
          ? 'نوع الملف غير مدعوم. ارفع PDF أو صورة (PNG/JPG/WebP).'
          : 'Unsupported file type. Upload a PDF or an image (PNG/JPG/WebP).',
      );
      return;
    }
    setBusy(true);
    setErr(null);
    setResult(null);
    setFilename(file.name);
    setProgress(0);
    setPhase('uploading');
    try {
      const user = auth.currentUser;
      if (!user) {
        setErr(isAr ? 'سجّل الدخول لاستيراد ملف PDF.' : 'Sign in to import a PDF.');
        return;
      }
      // Cancel any previous in-flight upload/request before starting a new one.
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      // ── Step 1: browser → Firebase Storage. ──
      // The file deliberately does NOT go through the API route: Vercel kills
      // any request body over 4.5 MB at the edge, before our function runs, and
      // the browser then reports it as the bare TypeError "Failed to fetch".
      const { storagePath } = await uploadImportFile(file, user.uid, {
        signal: ctrl.signal,
        onProgress: setProgress,
      });

      // ── Step 2: POST only the path. Tiny body, no platform limit in play. ──
      setPhase('extracting');
      const token = await user.getIdToken();
      const res = await fetch('/api/cv-v2/import-pdf', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          storagePath,
          language,
          ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
        }),
        signal: ctrl.signal,
      });

      // Status FIRST, parsing second — see describeFailure().
      if (!res.ok) {
        setErr(await describeFailure(res, isAr));
        return;
      }
      let json: ImportResponse;
      try {
        json = (await res.json()) as ImportResponse;
      } catch {
        setErr(
          isAr
            ? 'وصلنا رد غير مفهوم من الخادم. جرب تاني.'
            : 'We got an unreadable response from the server. Please try again.',
        );
        return;
      }
      setResult(json);
      trackAi('cv_v2_pdf_imported', {
        confidence: json.confidence,
        degraded: !!json.degraded,
        experiences: json.profile?.experiences?.length ?? 0,
        skills: json.profile?.skills?.length ?? 0,
      });
    } catch (e) {
      // Aborts are intentional (unmount or new upload) — don't surface them.
      if (e instanceof DOMException && e.name === 'AbortError') return;
      if (e instanceof ImportUploadError) {
        if (e.reason === 'cancelled') return;
        setErr(
          e.reason === 'too_large'
            ? isAr ? `الملف أكبر من ${MAX_MB} ميغابايت.` : `File is larger than ${MAX_MB} MB.`
            : e.reason === 'unsupported_type'
            ? isAr ? 'نوع الملف غير مدعوم.' : 'Unsupported file type.'
            : isAr
            ? 'فشل رفع الملف. اطمن إن النت شغال وجرب تاني.'
            : 'Upload failed. Check your connection and try again.',
        );
        return;
      }
      // A network-level fetch failure rejects with a bare TypeError whose
      // message is the untranslatable string "Failed to fetch" / "Load failed".
      // Never show that to a user.
      if (e instanceof TypeError) {
        setErr(
          isAr
            ? 'ما قدرناش نوصل للخادم. اطمن إن النت شغال وجرب تاني.'
            : "Couldn't reach the server. Check your connection and try again.",
        );
        return;
      }
      setErr(isAr ? 'فشل الاستيراد. جرب تاني.' : 'Import failed. Please try again.');
    } finally {
      setBusy(false);
      setPhase('idle');
    }
  };

  /**
   * Clearing `value` is what makes re-picking the SAME file work. A file input
   * only fires `change` when the value differs, so after "Try a different file"
   * the user re-selecting the file they just tried was a silent no-op — the
   * modal simply sat there and looked broken.
   */
  const resetPicker = () => {
    if (fileRef.current) fileRef.current.value = '';
  };
  const openPicker = () => {
    resetPicker();
    fileRef.current?.click();
  };

  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    // Reset immediately so the next pick of the same file still fires `change`.
    resetPicker();
    if (f) upload(f);
  };
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const f = e.dataTransfer.files?.[0];
    if (f) upload(f);
  };

  const apply = () => {
    if (!result) return;
    const p = result.profile;
    // Apply each parsed section to the live editor state.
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
    // Newer detailed sections — write the data AND make sure the corresponding
    // block exists in the document, otherwise the imported items are invisible
    // (the preset's block list defines what actually renders).
    if (p.awards) setProfileField('awards', p.awards);
    if (p.courses) setProfileField('courses', p.courses);
    if (p.volunteer) setProfileField('volunteer', p.volunteer);
    if (p.publications) setProfileField('publications', p.publications);
    if (p.references) setProfileField('references', p.references);
    if (p.interests) setProfileField('interests', p.interests);
    // Apply GCC personal info if the import captured it.
    //
    // MERGE, never replace. The imported `gcc` object always carries a full set
    // of defaults ('none' visa status, empty dates), so assigning it wholesale
    // wiped a visa status / Hijri DOB the user had already entered by hand —
    // fields a CV rarely states but a Gulf employer requires. We only overwrite
    // a field the import actually found something for.
    if (p.gcc) {
      const current = useEditor.getState().profile.gcc;
      const next = { ...current };
      const g = p.gcc;
      if (g.nationality?.ar || g.nationality?.en) next.nationality = g.nationality;
      if (g.visaStatus && g.visaStatus !== 'none') next.visaStatus = g.visaStatus;
      if (g.hijriDateOfBirth) next.hijriDateOfBirth = g.hijriDateOfBirth;
      if (g.gregorianDateOfBirth) next.gregorianDateOfBirth = g.gregorianDateOfBirth;
      if (g.maritalStatus && g.maritalStatus !== 'none') next.maritalStatus = g.maritalStatus;
      if (g.saudizationCategory && g.saudizationCategory !== 'none') {
        next.saudizationCategory = g.saudizationCategory;
      }
      setProfileField('gcc', next);
    }
    const have = new Set(document.blocks.map((b) => b.type));
    const ensureBlock = (type: 'experience' | 'education' | 'skills' | 'languages' | 'certifications' | 'projects' | 'awards' | 'courses' | 'volunteer' | 'publications' | 'references' | 'interests' | 'gcc-info', arr: unknown[] | undefined | null | boolean) => {
      const isPopulated = Array.isArray(arr) ? arr.length > 0 : Boolean(arr);
      if (isPopulated && !have.has(type)) addBlock(type);
    };
    // Core sections too — a preset whose block list omits e.g. 'projects' would
    // otherwise import the data into profile but never render/export it.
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
  };

  // Count summary for the review screen.
  const counts = result ? {
    experiences: result.profile.experiences?.length ?? 0,
    education: result.profile.education?.length ?? 0,
    skills: result.profile.skills?.length ?? 0,
    projects: result.profile.projects?.length ?? 0,
    certifications: result.profile.certifications?.length ?? 0,
    languages: result.profile.languages?.length ?? 0,
  } : null;

  const confidencePct = result ? Math.round(result.confidence * 100) : 0;

  return (
    <>
      <PanelTriggerButton
        panelId="import-pdf"
        onClick={() => (allowed ? setOpen(true) : openPaywall())}
        icon={<ImportPdfIcon />}
        label={isAr ? 'استيراد PDF' : 'Import PDF'}
        description={
          allowed
            ? isAr ? 'ارفع PDF موجود والـ AI يملا المحرر تلقائياً' : 'Upload a PDF, AI fills the editor automatically'
            : isAr ? 'حوّل أي PDF لسيرة قابلة للتعديل في ثواني — Pro' : 'Turn any PDF into an editable CV in seconds — Pro'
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
          aria-labelledby="import-title"
        >
          <div
            className="h-full max-h-[100dvh] w-full overflow-y-auto rounded-none bg-card shadow-xl sm:h-auto sm:max-h-[90dvh] sm:max-w-2xl sm:rounded-lg"
            onClick={(e) => e.stopPropagation()}
            dir={isAr ? 'rtl' : 'ltr'}
          >
            <div className="flex items-center justify-between border-b px-5 py-3">
              <h2 id="import-title" className="text-lg font-bold text-foreground">
                {isAr ? 'استيراد سيرة ذاتية' : 'Import CV from PDF'}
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
              {/* Single persistent file input — kept outside the conditional
                  branches below so the ref never points at an unmounted node.
                  Previously this was duplicated in two branches (drop zone +
                  error retry) and React's ref pointed at whichever rendered
                  last, leaving the picker button silently broken. */}
              <input
                ref={fileRef}
                type="file"
                accept={IMPORT_ACCEPT}
                className="hidden"
                onChange={onPick}
              />

              {!result && !busy && (
                <>
                <div className="space-y-1.5">
                  <label htmlFor="import-instructions" className="block text-sm font-semibold text-foreground">
                    {isAr ? 'تعليمات للذكاء الاصطناعي (اختياري)' : 'Instructions for the AI (optional)'}
                  </label>
                  <textarea
                    id="import-instructions"
                    value={instructions}
                    onChange={(e) => setInstructions(e.target.value)}
                    rows={3}
                    maxLength={4000}
                    dir="auto"
                    placeholder={isAr
                      ? 'مثال: استخرج بيانات صاحب الملف، بس اكتب الملخص بصيغة "مدير مبيعات"، أضف مهارة Power BI، واجعل نقاط الخبرة موجزة وموجّهة للنتائج.'
                      : 'e.g. Extract this person’s data, but write the summary for a "Sales Manager" role, add Power BI as a skill, and make the experience bullets concise & results-focused.'}
                    className="w-full resize-y rounded-lg border border-input bg-card p-2.5 text-sm text-foreground placeholder:text-muted-foreground/60 focus:border-cvteal-400 focus:outline-none focus:ring-1 focus:ring-cvteal-400"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    {isAr
                      ? 'هتتبعت مع الملف — الـ AI هيطبّقها على البيانات المستخرجة (تعديل، إضافة، توجيه لوظيفة، تغيير الأسلوب…).'
                      : 'Sent with the file — the AI applies them to the extracted data (edit, add, target a role, change tone…).'}
                  </p>
                </div>

                <div
                  onDrop={onDrop}
                  onDragOver={(e) => e.preventDefault()}
                  className="flex flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed border-cvteal-300 bg-cvteal-50/40 p-8 text-center"
                >
                  <div className="text-4xl">📄</div>
                  <p className="text-sm font-semibold text-foreground">
                    {isAr ? 'اسحب ملف PDF أو صورة هنا أو' : 'Drop a PDF or image here, or'}
                  </p>
                  <button
                    type="button"
                    onClick={openPicker}
                    className="rounded bg-cvteal-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-cvteal-700"
                  >
                    {isAr ? 'اختر ملفاً' : 'Pick a file'}
                  </button>
                  <p className="text-[11px] text-muted-foreground">
                    {isAr
                      ? `PDF أو صورة (PNG/JPG/WebP) — بما في ذلك السير الممسوحة والعربية. حد أقصى ${MAX_MB} ميغابايت.`
                      : `PDF or image (PNG/JPG/WebP) — scanned & Arabic CVs included. Max ${MAX_MB} MB.`}
                  </p>

                  {/* LinkedIn import workaround — direct LinkedIn API needs
                      Partner Program approval (blocked), so we guide the user
                      through LinkedIn's own "Save to PDF" export, then run the
                      same import with LinkedIn-tuned AI hints (auto-detected
                      server-side). Same upload, much better extraction. */}
                  <div className="mt-4 w-full rounded-lg border border-cvteal-200 bg-cvteal-50 p-3 text-start dark:border-cvteal-500/40 dark:bg-cvteal-900/20">
                    <p className="mb-1.5 text-xs font-bold text-cvteal-800 dark:text-cvteal-200">
                      {isAr ? '🔗 استورد من LinkedIn' : '🔗 Import from LinkedIn'}
                    </p>
                    <ol className="mb-2 list-decimal space-y-0.5 ps-4 text-[11px] leading-relaxed text-cvteal-900/80 dark:text-cvteal-300/80">
                      <li>{isAr ? 'افتح بروفايلك على LinkedIn' : 'Open your LinkedIn profile'}</li>
                      <li>{isAr ? 'اضغط "More" / "المزيد" تحت اسمك' : 'Click "More" under your name'}</li>
                      <li>{isAr ? 'اختر "Save to PDF" / "حفظ كـ PDF"' : 'Choose "Save to PDF"'}</li>
                      <li>{isAr ? 'ارفع الملف هنا — هنتعرّف عليه ونستخرجه تلقائياً' : 'Upload it here — we auto-detect & extract it'}</li>
                    </ol>
                    <button
                      type="button"
                      onClick={openPicker}
                      className="rounded bg-cvteal-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-cvteal-700"
                    >
                      {isAr ? 'ارفع ملف LinkedIn PDF' : 'Upload LinkedIn PDF'}
                    </button>
                  </div>
                </div>
                </>
              )}

              {busy && (
                <div className="flex flex-col items-center gap-3 py-12">
                  <div className="h-8 w-8 animate-spin rounded-full border-2 border-cvteal-300 border-t-cvteal-600" />
                  <p className="text-sm text-foreground">
                    {phase === 'uploading'
                      ? isAr ? `جارٍ رفع "${filename}"…` : `Uploading "${filename}"…`
                      : isAr ? `جارٍ استخراج البيانات من "${filename}"…` : `Extracting from "${filename}"…`}
                  </p>
                  {phase === 'uploading' && (
                    <div className="w-full max-w-xs">
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-cvteal-600 transition-[width] duration-200"
                          style={{ width: `${progress}%` }}
                        />
                      </div>
                      <p className="mt-1 text-center text-[11px] text-muted-foreground">{progress}%</p>
                    </div>
                  )}
                  <p className="text-[11px] text-muted-foreground">
                    {phase === 'uploading'
                      ? isAr ? 'الملفات الكبيرة والممسوحة بتاخد وقت أطول شوية.' : 'Large or scanned files take a little longer.'
                      : isAr ? 'قراءة الصفحة بالذكاء الاصطناعي بتاخد عادة 15-60 ثانية.' : 'Reading the page with AI usually takes 15-60 seconds.'}
                  </p>
                </div>
              )}

              {err && (
                <div className="space-y-2">
                  <p className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">{err}</p>
                  <button
                    type="button"
                    onClick={() => { setErr(null); openPicker(); }}
                    className="text-sm font-semibold text-cvteal-700 hover:underline"
                  >
                    {isAr ? 'حاول مع ملف آخر' : 'Try a different file'}
                  </button>
                </div>
              )}

              {result && counts && (
                <div className="space-y-4">
                  {result.detectedSource === 'linkedin' && (
                    <div className="rounded-lg border border-cvteal-300 bg-cvteal-50 px-3 py-2 text-xs font-semibold text-cvteal-800 dark:border-cvteal-500/60 dark:bg-cvteal-900/30 dark:text-cvteal-200">
                      ✓ {isAr
                        ? 'تم التعرّف على ملف LinkedIn — استخدمنا استخراج محسّن خاص بـ LinkedIn'
                        : 'LinkedIn export detected — used LinkedIn-tuned extraction'}
                    </div>
                  )}
                  {/* A degraded import must NOT wear a green confidence badge.
                      The server fell back to raw text extraction, which mangles
                      Arabic letters — the model's self-reported confidence is
                      about the text it was given, not about whether that text
                      matched the page. Showing "92%" over mangled Arabic is
                      presenting garbage as success. */}
                  {result.degraded ? (
                    <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 dark:border-amber-500/50 dark:bg-amber-950/30">
                      <p className="mb-1 text-sm font-bold text-amber-900 dark:text-amber-200">
                        {isAr ? '⚠ استخراج بجودة أقل — راجع قبل التطبيق' : '⚠ Reduced-quality extraction — review before applying'}
                      </p>
                      <p className="text-xs leading-relaxed text-amber-900/80 dark:text-amber-200/80">
                        {isAr
                          ? result.degradedMessageAr ||
                            'ما قدرناش نقرأ الصفحة بصرياً، فرجعنا لاستخراج النص الخام. النص العربي بالذات ممكن يطلع بحروف مكسورة — راجع كل حقل قبل ما تطبّق.'
                          : result.degradedMessage ||
                            'We could not read the page visually and fell back to the raw text layer. Arabic text in particular may come through with broken letters — please review every field before applying.'}
                      </p>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between rounded border bg-muted px-4 py-3">
                      <div>
                        <p className="text-xs uppercase tracking-wide text-muted-foreground">
                          {isAr ? 'الثقة في الاستخراج' : 'Extraction confidence'}
                        </p>
                        <p
                          className={`text-3xl font-bold ${
                            confidencePct >= 80
                              ? 'text-emerald-700 dark:text-emerald-300'
                              : confidencePct >= 60
                              ? 'text-yellow-700 dark:text-amber-300'
                              : 'text-red-700 dark:text-red-300'
                          }`}
                        >
                          {confidencePct}%
                        </p>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {isAr ? `من ${filename}` : `from ${filename}`}
                      </p>
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    <CountChip label={isAr ? 'الخبرات' : 'Experiences'} n={counts.experiences} />
                    <CountChip label={isAr ? 'التعليم' : 'Education'} n={counts.education} />
                    <CountChip label={isAr ? 'المهارات' : 'Skills'} n={counts.skills} />
                    <CountChip label={isAr ? 'المشاريع' : 'Projects'} n={counts.projects} />
                    <CountChip label={isAr ? 'الشهادات' : 'Certifications'} n={counts.certifications} />
                    <CountChip label={isAr ? 'اللغات' : 'Languages'} n={counts.languages} />
                  </div>

                  {result.unmappedSections.length > 0 && (
                    <p className="rounded border border-yellow-200 bg-yellow-50 p-2 text-xs text-yellow-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300">
                      {isAr ? 'أقسام لم يتم استيرادها: ' : 'Sections not imported: '}
                      {result.unmappedSections.join(', ')}
                    </p>
                  )}

                  <div className="rounded border border-cvteal-100 bg-cvteal-50/40 p-3 text-xs text-cvteal-900 dark:border-cvteal-500/30 dark:bg-cvteal-900/15 dark:text-cvteal-200">
                    {isAr
                      ? 'سيتم استبدال الأقسام الموجودة في المحرر بالبيانات المستوردة. تطبيق متعدد اللغات؟ استخدم زر AR↔EN بعد التطبيق لملء الجانب الفارغ.'
                      : 'The named sections in the editor will be replaced with the imported data. Need the other language? Use the AR↔EN buttons after applying to fill the empty side.'}
                  </div>

                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={apply}
                      className="flex-1 rounded bg-cvteal-600 px-4 py-2 text-sm font-semibold text-white hover:bg-cvteal-700"
                    >
                      {isAr ? '✓ تطبيق على المحرر' : '✓ Apply to editor'}
                    </button>
                    <button
                      type="button"
                      onClick={() => { setResult(null); setErr(null); resetPicker(); }}
                      className="rounded border border-input bg-card px-4 py-2 text-sm font-semibold text-foreground hover:bg-muted"
                    >
                      {isAr ? 'ملف آخر' : 'Different file'}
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
    <div className={`rounded border px-3 py-2 text-center ${n > 0 ? 'border-emerald-200 bg-emerald-50 dark:border-emerald-900/60 dark:bg-emerald-950/40' : 'border-border bg-muted'}`}>
      <p className={`text-xl font-bold ${n > 0 ? 'text-emerald-700 dark:text-emerald-300' : 'text-muted-foreground'}`}>{n}</p>
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</p>
    </div>
  );
}
