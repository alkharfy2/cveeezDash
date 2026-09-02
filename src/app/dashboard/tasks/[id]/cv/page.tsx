'use client';

/**
 * «أنشئ الخدمة» — the CV for a task, rendered live inside the dashboard.
 *
 * Phase 2 is deliberately READ-ONLY. It answers "what will this client get?"
 * before any editing exists, because that is the question a moderator can
 * already act on: pick a template, see the ATS score, spot what is missing, go
 * back and harvest more. Editing lands in phase 3 on top of the same document.
 *
 * Everything here is LOCAL. The preview is the same React tree the PDF renderer
 * prints, so switching templates is instant, costs no network round trip, no
 * Gemini call and no Firestore read — and what is on screen cannot disagree
 * with the printed file, because there is only one renderer.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { CvDocument } from '@/lib/cv-v2/render/CvDocument';
import { cvFontFaceCss } from '@/lib/cv-v2/render/fonts';
import { computeAtsScore } from '@/lib/cv-v2/ats-score';
import { DocumentSchema, type Document as CvDoc, type Profile } from '@/lib/cv-v2/schema';
import { dominantBilingualLang } from '@/lib/cv-v2/schema/bilingual';
import { PRESETS, AVAILABLE_PRESET_IDS } from '@/lib/cv-v2/presets';
import { apiFetch } from '@/lib/api-client';
import { WriteReviewDialog } from '@/components/cv/WriteReviewDialog';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  AlertTriangle, ArrowRight, Check, Download, FileText, Loader2, Pencil, RefreshCw, Sparkles,
} from 'lucide-react';

/** Arabic names for the presets, so the picker is not a list of slugs. */
const PRESET_LABEL: Record<string, string> = {
  'classic-professional': 'كلاسيكي احترافي',
  'modern-two-column': 'حديث — عمودين',
  'executive': 'تنفيذي',
  'executive-bars': 'تنفيذي بأشرطة',
  'creative': 'إبداعي',
  'creative-modern': 'إبداعي حديث',
  'minimal-pro': 'بسيط احترافي',
  'saudi-formal': 'خليجي رسمي',
  'eu-format': 'Europass أوروبي',
  'academic': 'أكاديمي',
  'tech-startup': 'تقني / ستارت أب',
  'canadian-clean': 'كندي نظيف',
  'bilingual-diplomat': 'ثنائي اللغة',
  'editorial-gazette': 'إيديتوريال',
  'monaco-elite': 'موناكو',
  'night-onyx': 'أونكس داكن',
  'portfolio-grid': 'بورتفوليو',
  'rose-soft': 'وردي هادئ',
  'side-stripe-blue': 'شريط جانبي أزرق',
  'split-magazine': 'مجلة مقسّمة',
  'trio-corporate': 'كوربوريت',
};

export default function TaskCvPage() {
  const params = useParams();
  const router = useRouter();
  const { toast } = useToast();
  const taskId = String(params?.id || '');

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [docId, setDocId] = useState<string | null>(null);
  const [document_, setDocument] = useState<CvDoc | null>(null);
  const [language, setLanguage] = useState<'ar' | 'en'>('ar');

  /** Set while the CV is being written, so the page can say so. */
  const [writing, setWriting] = useState(false);

  /**
   * Write the freshly-created CV, and apply it when nothing was flagged.
   *
   * The document harvest produces is the client's own CV re-typeset: the
   * bullets are their words, copied. That is a reformat, and they are paying
   * for a rewrite — which was sitting one manual, easily-missed click away.
   *
   * The fabrication check still decides. /api/cv/write returns a PROPOSAL plus
   * `violations` from a verifier that catches invented employers, roles and
   * numbers. Clean proposals are applied straight to the DRAFT — a document the
   * moderator still opens, edits and approves before anything reaches a client,
   * behind a delivery gate that is separately payment-locked. Anything flagged
   * is left alone for «اكتب السيرة بالذكاء» to show, because a violation is
   * exactly the case a human must look at.
   */
  const autoWrite = useCallback(async (docLanguage: 'ar' | 'en') => {
    setWriting(true);
    try {
      /**
       * One retry, and only for 503.
       *
       * 503 from this route means the model pool had no capacity at that
       * instant — measured live: the same task returned 503 and then 200 a
       * minute later. Giving up on the first one hands the client a
       * transcription because of a few seconds of contention. Anything else
       * (422 "not enough data", 403) is a real answer and retrying it would
       * just spend another paid call to be told the same thing.
       */
      let res = await apiFetch('/api/cv/write', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId }),
      });
      if (res.status === 503) {
        await new Promise((r) => setTimeout(r, 20_000));
        res = await apiFetch('/api/cv/write', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ taskId }),
        });
      }
      if (!res.ok) return; // The manual button stays; no need to alarm anyone.
      const json = await res.json();
      if (!json?.written) return;

      /**
       * Block on FABRICATION. Do not block on editing.
       *
       * The checker reports six kinds. Five of them — metric, entity, title,
       * date, count — mean the writer put something on the page that is not in
       * the source, and no draft carrying one of those should be applied
       * without a human looking.
       *
       * `bulletLoss` is different: it fires when a role comes back with fewer
       * bullets than it started with. That is what a CV writer DOES — six weak
       * duties become three strong achievements, and a recruiter skims three.
       * Measured on a real task, every single violation was bulletLoss (6→3,
       * 3→2, 4→3, 4→3, 2→1), so gating on "any violation" meant the rewrite
       * could never reach a CV, ever, and the client always got the
       * transcription. The function is called verifyNoFabrication; counting
       * bullets is not what it is for.
       *
       * Everything still shows in the review dialog either way.
       */
      const fabrications = (json.violations ?? []).filter(
        (v: { kind?: string }) => v?.kind !== 'bulletLoss',
      );
      /**
       * REFUSING IS RIGHT. REFUSING IN SILENCE IS NOT.
       *
       * Every exit in this function used to be a bare `return`, and each one
       * leaves the raw transcription on screen looking finished — same fonts,
       * same template, complete. Nothing distinguishes "the writer improved
       * this" from "the writer was rejected and you are looking at the client's
       * own old CV reformatted", which is not what they paid for.
       *
       * Measured consequence: five live English orders shipped as raw Arabic
       * transcriptions, every one of them with the writer never applied.
       */
      if (fabrications.length > 0) {
        toast({
          variant: 'destructive',
          title: 'الكتابة اتّرفضت — الذكاء كتب حاجة مش في المصدر',
          description: `${fabrications.length} مخالفة. السيرة اللي قدامك هي نسخة العميل القديمة مش إعادة كتابة — افتح «اكتب السيرة بالذكاء» وراجع.`,
          duration: 20_000,
        });
        return;
      }

      const applied = await apiFetch('/api/cv/write/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // `language` is passed explicitly. The apply route defaults it, and a
        // default that disagrees with the document would rewrite an English CV
        // in Arabic. It comes in as an argument rather than from `language`
        // state, which has not necessarily flushed by the time this runs.
        body: JSON.stringify({
          taskId,
          language: docLanguage,
          written: json.written,
          structured: json.structured,
        }),
      });
      if (!applied.ok) {
        toast({
          variant: 'destructive',
          title: 'الكتابة نجحت بس الحفظ فشل',
          description: `الحفظ رجع ${applied.status}. اللي قدامك النسخة القديمة — جرّب «اكتب السيرة بالذكاء» تاني.`,
          duration: 15_000,
        });
        return;
      }
      const out = await applied.json();
      if (out?.document) setDocument(out.document as CvDoc);

      /**
       * SURFACE the writer's questions, which auto-applying otherwise buries.
       *
       * The writer returns `needsInput` — short Egyptian-Arabic questions for
       * whatever was too thin to write well. The review dialog shows them, and
       * skipping that dialog is exactly what auto-apply does, so they vanished.
       *
       * They matter more than they look: the largest single ATS gain on a
       * measured CV was "add a number to 12 bullets" (+10), and the writer is
       * correctly forbidden from inventing one. That gap can only be closed by
       * asking the client — which is what these questions are for.
       */
      const asks: { question?: string }[] = json.written?.needsInput ?? [];
      if (asks.length) {
        toast({
          title: 'اتكتبت — بس فيه حاجات تسأل العميل عنها',
          description: asks.slice(0, 4).map((q, i) => `${i + 1}. ${q.question}`).join('\n'),
          duration: 15_000,
        });
      }

      /**
       * An English order that came out in Arabic — say so.
       *
       * The bilingual mirror fills an empty English side from the Arabic one,
       * so an English CV built from Arabic source data renders complete and
       * looks finished. It reached clients that way. Nothing detected it, so
       * the only reader who ever noticed was the client.
       */
      const mism = out?.languageMismatch as { arabicValues: number; totalValues: number } | null;
      if (mism) {
        toast({
          variant: 'destructive',
          title: 'الطلب إنجليزي بس السيرة طلعت عربي',
          description: `${mism.arabicValues} من ${mism.totalValues} قيمة اتكتبت بالعربي. البيانات المجمّعة عربية ومفيش خطوة ترجمة — راجعها قبل التسليم.`,
          duration: 20_000,
        });
      }
    } catch (e) {
      // Best-effort, and SAID OUT LOUD. Leaving the transcription in place is
      // the safe behaviour; leaving it in place without a word is how it ships.
      toast({
        variant: 'destructive',
        title: 'الكتابة بالذكاء ماتمّتش',
        description: `${e instanceof Error ? e.message.slice(0, 70) : 'خطأ'} — اللي قدامك نسخة العميل القديمة، مش إعادة كتابة.`,
        duration: 15_000,
      });
    } finally {
      setWriting(false);
    }
  }, [taskId, toast]);

  const create = useCallback(async (opts?: { force?: boolean; preset?: string }) => {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch('/api/cv/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId, force: opts?.force, preset: opts?.preset }),
      });
      if (!res.ok) {
        const raw = await res.text().catch(() => '');
        let msg = '';
        try { msg = JSON.parse(raw).error || ''; } catch { /* html error page */ }
        throw new Error(
          res.status === 403 ? 'مش مسموح لك تشتغل على المهمة دي' : msg || `فشل الإنشاء (${res.status})`,
        );
      }
      const json = await res.json();
      setDocId(json.docId);
      setDocument(json.document);
      const doc = json.document as CvDoc;
      setLanguage(doc.language === 'en' ? 'en' : 'ar');

      // Raw harvest output can already be in the wrong language before the
      // writer ever runs — that is the shape every measured case had. Surfaced
      // at creation as well as after writing, because a document that is never
      // written would otherwise never be checked.
      const newMism = json.languageMismatch as { arabicValues: number; totalValues: number } | null;
      if (newMism) {
        toast({
          variant: 'destructive',
          title: 'الطلب إنجليزي بس البيانات عربي',
          description: `${newMism.arabicValues} من ${newMism.totalValues} قيمة عربية. «اكتب السيرة بالذكاء» هي اللي هتترجمها — متسلّمش قبلها.`,
          duration: 20_000,
        });
      }

      // A BRAND-NEW document is a transcription of the client's old CV, and a
      // transcription is not what they paid for. Write it immediately, without
      // waiting for someone to know that «اكتب السيرة بالذكاء» is the button
      // that turns a reformat into a rewrite.
      if (json.reused === false) void autoWrite(doc.language === 'en' ? 'en' : 'ar');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setLoading(false);
    }
  }, [taskId, autoWrite]);

  useEffect(() => { void create(); }, [create]);

  /**
   * Switching template is a LOCAL reparse, not a server call.
   *
   * A preset is a complete Document, so swapping one in means taking its
   * layout/theme/blocks and keeping this document's identity and profile. Doing
   * it through the API would cost a round trip per click and turn "compare 21
   * templates" into a minute of waiting.
   */
  const applyPreset = useCallback((presetId: string) => {
    if (!document_) return;
    const preset = PRESETS[presetId as keyof typeof PRESETS];
    if (!preset) return;
    const next = DocumentSchema.safeParse({
      ...preset,
      id: document_.id,
      userId: document_.userId,
      profileId: document_.profileId,
      type: 'cv',
      title: document_.title,
      language: document_.language,
      preset: presetId,
      profile: document_.profile,
      isPublic: false,
      createdAt: document_.createdAt,
      updatedAt: new Date().toISOString(),
    });
    if (next.success) setDocument(next.data);
    else toast({ variant: 'destructive', title: 'القالب ده مش شغال', description: presetId });
  }, [document_, toast]);

  const profile = document_?.profile as Profile | undefined;

  const ats = useMemo(() => {
    if (!profile || !document_) return null;
    try {
      return computeAtsScore(profile, document_);
    } catch {
      // A scoring crash must never take the preview down — the CV is the
      // product, the score is advice.
      return null;
    }
  }, [profile, document_]);

  /**
   * The language button changes the CV's language — it does not just relabel
   * the preview.
   *
   * It used to do only the second thing: flip `languageOverride` on the
   * renderer. Two consequences, both of which read as "the language switch is
   * broken", because they are:
   *
   *   1. NOTHING WAS SAVED. `document.language` still said the old one, so the
   *      editor, the .docx export and a later re-open all disagreed with what
   *      the moderator had just chosen and watched change on screen.
   *   2. NOTHING WAS TRANSLATED, silently. Every field is bilingual and
   *      `pickBilingual` falls back to the other side when the requested one is
   *      empty — so switching to English on an Arabic-only profile renders
   *      English HEADINGS over Arabic content and looks finished. That is the
   *      mixed CV in the screenshots.
   *
   * The write is what fixes (1). For (2) the honest thing is to SAY SO: this
   * page is a read-only preview and cannot translate a CV — the per-field
   * translate buttons in «افتح المحرر» can, and «اكتب السيرة بالذكاء» writes in
   * the document's language. Silence here is what let a half-Arabic "English"
   * CV reach a client.
   */
  const switchLanguage = useCallback(async () => {
    if (!document_ || !profile) return;
    const next: 'ar' | 'en' = language === 'ar' ? 'en' : 'ar';
    setLanguage(next);

    const side = dominantBilingualLang(profile);
    if (side !== 'mixed' && side !== next) {
      toast({
        variant: 'destructive',
        title: next === 'en' ? 'المعاينة إنجليزي بس المحتوى عربي' : 'المعاينة عربي بس المحتوى إنجليزي',
        description:
          'الأزرار دي بتغيّر لغة السيرة مش بتترجمها. العناوين هتتغيّر والكلام هيفضل زي ما هو — '
          + 'استخدم «اكتب السيرة بالذكاء» أو أزرار الترجمة جوه المحرر قبل التسليم.',
        duration: 15_000,
      });
    }

    // Persist, so the editor / DOCX / next open agree with what is on screen.
    if (!docId) return;
    try {
      const res = await apiFetch('/api/cv/document', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ docId, document: { ...document_, language: next } }),
      });
      if (!res.ok) throw new Error(String(res.status));
      setDocument({ ...document_, language: next });
    } catch (e) {
      toast({
        variant: 'destructive',
        title: 'اللغة اتغيّرت في المعاينة بس ماتحفظتش',
        description: `${e instanceof Error ? e.message.slice(0, 60) : 'خطأ'} — المحرر لسه هيفتح باللغة القديمة.`,
      });
    }
  }, [document_, profile, language, docId, toast]);

  const downloadPdf = useCallback(async () => {
    if (!document_ || !profile) return;
    setBusy(true);
    try {
      const res = await apiFetch('/api/cv/render?debug=1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile, document: document_, language }),
      });
      if (!res.ok) {
        const raw = await res.text().catch(() => '');
        throw new Error(raw.slice(0, 400));
      }
      const url = URL.createObjectURL(await res.blob());
      window.open(url, '_blank');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      toast({ variant: 'destructive', title: 'فشل توليد الـPDF', description: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }, [document_, profile, language, toast]);

  return (
    <div className="space-y-4" dir="rtl">
      <style dangerouslySetInnerHTML={{ __html: cvFontFaceCss() }} />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-teal-100 dark:bg-teal-900">
            <Sparkles className="h-5 w-5 text-teal-600 dark:text-teal-400" />
          </div>
          <div>
            <h1 className="text-xl font-bold">السيرة الذاتية</h1>
            <p className="text-sm text-muted-foreground">
              {/* Say what is happening. The auto-write takes the better part of
                  a minute, and a preview that silently rewrites itself
                  afterwards looks like a glitch rather than the work. */}
              {writing ? (
                <span className="inline-flex items-center gap-2 text-primary">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  بنعيد صياغة السيرة بالذكاء… (المسودة دي منقولة من سيرته القديمة)
                </span>
              ) : (
                document_?.title || 'جاري التحضير…'
              )}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="ghost" onClick={() => router.push(`/dashboard/tasks/${taskId}`)}>
            <ArrowRight className="ml-2 h-4 w-4" />
            رجوع للمهمة
          </Button>
          <Button variant="outline" onClick={() => void switchLanguage()} disabled={!document_}>
            {language === 'ar' ? 'English' : 'عربي'}
          </Button>
          <WriteReviewDialog taskId={taskId} language={language} onApplied={() => void create()} />
          {/* The real cveeez editor, ported. Everything on this page is a
              read-only preview; that is where the CV is actually edited. */}
          <Button
            onClick={() => router.push(`/dashboard/tasks/${taskId}/cv/edit?id=${docId}`)}
            disabled={!docId}
            className="border-0 bg-gradient-to-r from-teal-600 to-emerald-600 text-white hover:from-teal-700 hover:to-emerald-700"
          >
            <Pencil className="ml-2 h-4 w-4" />
            افتح المحرر
          </Button>
          <Button variant="outline" onClick={() => void create({ force: true })} disabled={busy}>
            <RefreshCw className="ml-2 h-4 w-4" />
            أعِد الإنشاء
          </Button>
          <Button onClick={downloadPdf} disabled={busy || !document_}>
            {busy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Download className="ml-2 h-4 w-4" />}
            PDF
          </Button>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
          <span>{error}</span>
        </div>
      )}

      {loading && (
        <div className="flex flex-col items-center gap-3 py-16">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
          <p className="text-sm text-muted-foreground">بنجهّز السيرة من بيانات المهمة…</p>
        </div>
      )}

      {document_ && !loading && (
        <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
          {/* ── Side panel: templates + ATS ── */}
          <div className="space-y-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">القوالب ({AVAILABLE_PRESET_IDS.length})</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="grid max-h-[300px] grid-cols-2 gap-2 overflow-y-auto pl-1">
                  {AVAILABLE_PRESET_IDS.map((id) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => applyPreset(id)}
                      className={`rounded-md border p-2 text-right text-xs transition hover:border-primary ${
                        document_.preset === id ? 'border-primary bg-primary/5 ring-1 ring-primary' : ''
                      }`}
                    >
                      <span className="flex items-center justify-between gap-1">
                        <span className="truncate">{PRESET_LABEL[id] || id}</span>
                        {document_.preset === id && <Check className="h-3 w-3 shrink-0 text-primary" />}
                      </span>
                    </button>
                  ))}
                </div>
              </CardContent>
            </Card>

            {ats && (
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="flex items-center justify-between text-base">
                    <span>تقييم ATS</span>
                    <Badge
                      className={
                        ats.tier === 'green'
                          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300'
                          : ats.tier === 'amber'
                            ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
                            : 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300'
                      }
                    >
                      {ats.total}/100
                    </Badge>
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  {ats.fixes.length === 0 ? (
                    <p className="text-xs text-muted-foreground">مفيش ملاحظات — السيرة متوافقة.</p>
                  ) : (
                    <div className="space-y-2">
                      <p className="text-xs font-medium">أهم التحسينات</p>
                      {/* Ranked by the points each fix is worth, which is what
                          makes the list actionable: a moderator with five
                          minutes should spend them on the +9, not the +1. */}
                      {ats.fixes.slice(0, 6).map((f) => (
                        <div key={f.ruleId} className="flex items-start justify-between gap-2 rounded-md border bg-muted/40 p-2 text-xs">
                          <span className="font-medium">{f.labelAr || f.labelEn}</span>
                          <Badge
                            variant="outline"
                            className={`shrink-0 ${
                              f.severity === 'high'
                                ? 'border-red-400/60 text-red-700 dark:text-red-300'
                                : f.severity === 'med'
                                  ? 'border-amber-400/60 text-amber-700 dark:text-amber-300'
                                  : 'border-border text-muted-foreground'
                            }`}
                          >
                            +{f.points}
                          </Badge>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            )}

            {docId && (
              <p className="text-center text-[11px] text-muted-foreground">
                <FileText className="ml-1 inline h-3 w-3" />
                مستند رقم {docId.slice(0, 8)}
              </p>
            )}
          </div>

          {/* ── The CV itself ──
              dir="ltr" is REQUIRED: the CV canvas mirrors itself manually for
              Arabic, so an rtl ancestor applies the mirroring twice and flips
              every two-column row back. Same reason the printed HTML shell is
              <html dir="ltr">. */}
          <Card>
            <CardContent className="overflow-x-auto p-4" dir="ltr">
              <div style={{ width: 794, margin: '0 auto', background: '#fff' }}>
                <CvDocument
                  profile={profile!}
                  document={document_}
                  languageOverride={language}
                  showWatermark={false}
                />
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
