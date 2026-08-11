'use client';

/**
 * PHASE 0 GATE — THROWAWAY. Delete once the CV feature ships for real.
 *
 * This page exists to answer three questions that cannot be answered by reading
 * code, and that would each cost weeks if discovered late:
 *
 *   1. Does the vendored engine render Arabic CORRECTLY inside this app —
 *      joined, in the right direction, with digits and Latin terms sitting in
 *      the right places inside Arabic sentences?
 *   2. Does the PDF that comes back have a real TEXT LAYER (selectable,
 *      copyable, extractable by an ATS) rather than being a picture of a CV?
 *   3. Does the live DOM preview work client-side under React 18 / Tailwind 3,
 *      which is the whole premise of doing the editor natively here?
 *
 * Everything on this page is deliberately unstyled-ish and unpolished. It is an
 * instrument, not a feature.
 */

import { useMemo, useState } from 'react';
import { CvDocument } from '@/lib/cv-v2/render/CvDocument';
import { cvFontFaceCss } from '@/lib/cv-v2/render/fonts';
import { SAMPLE_PROFILE } from '@/lib/cv-v2/fixtures/sample-profile';
import { PRESETS, AVAILABLE_PRESET_IDS } from '@/lib/cv-v2/presets';
import { DocumentSchema } from '@/lib/cv-v2/schema';
import type { Profile } from '@/lib/cv-v2/schema';
import { apiFetch } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Loader2, Download, AlertTriangle } from 'lucide-react';

/**
 * The hostile fixture.
 *
 * A CV that is "Arabic" is easy. What breaks naive bidi is a single line that
 * mixes: Arabic prose, a Latin brand name, Western digits, a percent sign, and
 * an Arabic-Indic numeral. If these render in the right visual order and the
 * Arabic letters are JOINED, the pipeline is sound. If any of them jumps to the
 * wrong end of the line, or the Arabic appears as isolated disconnected
 * letters, the pipeline is not sound and no amount of later work fixes it.
 */
const HOSTILE_BULLETS = [
  {
    ar: 'خفّضت زمن الاستجابة من 850ms إلى 120ms (بنسبة 86%) على منصة Amazon Web Services.',
    en: 'Cut p95 latency from 850ms to 120ms (86%) on Amazon Web Services.',
  },
  {
    ar: 'أدرت ميزانية قدرها 1,250,000 ج.م وفريقاً من ٧ مهندسين عبر 3 دول.',
    en: 'Managed a EGP 1,250,000 budget and a team of 7 engineers across 3 countries.',
  },
  {
    ar: 'نفّذت CI/CD باستخدام GitHub Actions وقلّلت زمن النشر ٤٥٪.',
    en: 'Implemented CI/CD with GitHub Actions, cutting deploy time by 45%.',
  },
];

export default function CvLabPage() {
  const [presetId, setPresetId] = useState<string>('classic-professional');
  const [language, setLanguage] = useState<'ar' | 'en'>('ar');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** SAMPLE_PROFILE with the hostile bullets pushed onto the first job. */
  const profile = useMemo<Profile>(() => {
    const p = structuredClone(SAMPLE_PROFILE) as Profile;
    if (p.experiences?.[0]) {
      p.experiences[0].responsibilities = [
        ...HOSTILE_BULLETS,
        ...(p.experiences[0].responsibilities || []),
      ];
    }
    return p;
  }, []);

  const document_ = useMemo(() => {
    const preset = PRESETS[presetId as keyof typeof PRESETS];
    // Parse through the SAME schema the render route validates with, so the
    // preview can never show something the server would reject.
    return DocumentSchema.parse({
      ...preset,
      id: 'cv-lab-doc',
      userId: 'cv-lab',
      profileId: profile.id,
      type: 'cv',
      title: 'CV Lab',
      language,
      preset: presetId,
      profile,
      isPublic: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }, [presetId, language, profile]);

  async function downloadPdf() {
    setBusy(true);
    setError(null);
    try {
      // ?debug=1 — the route answers a failure with its stack and the stage it
      // died in instead of one unlocatable sentence. Staff-only either way.
      const res = await apiFetch('/api/cv/render?debug=1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile, document: document_, language }),
      });
      if (!res.ok) {
        const text = await res.text();
        // Pretty-print the debug payload — a wall of escaped JSON on one line is
        // unreadable, and the stack is the whole point of asking for it.
        let pretty = text.slice(0, 3000);
        try {
          pretty = JSON.stringify(JSON.parse(text), null, 2);
        } catch {
          /* not JSON — show it raw */
        }
        throw new Error(`${res.status}\n${pretty}`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      // Open in a tab rather than force-downloading: the whole point of the
      // gate is to LOOK at it and try to select the text.
      window.open(url, '_blank');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4" dir="rtl">
      {/* Font faces for the CLIENT-side preview. The server render injects its
          own copy with an absolute origin — Chromium cannot resolve relative
          font URLs. */}
      <style dangerouslySetInnerHTML={{ __html: cvFontFaceCss() }} />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">مختبر السيرة الذاتية — بوابة المرحلة 0</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">
            العيّنة دي متعمّدة تكون صعبة: أرقام إنجليزية وعربية، نِسَب مئوية، وأسماء شركات
            لاتينية جوّه جُمل عربية. لو الحروف العربية متوصّلة والأرقام في مكانها الصح — المحرك سليم.
          </p>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={presetId}
              onChange={(e) => setPresetId(e.target.value)}
              className="h-9 rounded-md border bg-background px-2 text-sm"
            >
              {AVAILABLE_PRESET_IDS.map((id) => (
                <option key={id} value={id}>{id}</option>
              ))}
            </select>

            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value as 'ar' | 'en')}
              className="h-9 rounded-md border bg-background px-2 text-sm"
            >
              <option value="ar">عربي</option>
              <option value="en">English</option>
            </select>

            <Button onClick={downloadPdf} disabled={busy}>
              {busy ? <Loader2 className="ml-2 h-4 w-4 animate-spin" /> : <Download className="ml-2 h-4 w-4" />}
              افتح PDF
            </Button>

            <span className="text-xs text-muted-foreground">
              {AVAILABLE_PRESET_IDS.length} قالب متاح
            </span>
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
              <pre className="whitespace-pre-wrap break-all font-mono text-xs">{error}</pre>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">المعاينة الحية (DOM — نفس الشجرة اللي بتتطبع)</CardTitle>
        </CardHeader>
        <CardContent>
          {/* dir="ltr" is REQUIRED and is not a typo.
              The CV canvas is force-set LTR and mirrors itself manually for
              Arabic — flipping flex-direction, text-align and margins in the
              block styles, with unicode-bidi:plaintext on every text span so
              each paragraph still resolves its own direction. Rendering it
              inside a dir="rtl" ancestor applies that mirroring a SECOND time,
              which flips every two-column row back to LTR: job title on the
              left, date on the right. The server HTML shell does exactly this
              (cv-html.ts emits `<html dir="ltr">`), so the preview must match
              or it stops predicting the PDF. */}
          <div className="overflow-x-auto rounded-md border bg-neutral-100 p-4 dark:bg-neutral-900" dir="ltr">
            <div style={{ width: 794, margin: '0 auto', background: '#fff' }}>
              <CvDocument
                profile={profile}
                document={document_}
                languageOverride={language}
                showWatermark={false}
              />
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
