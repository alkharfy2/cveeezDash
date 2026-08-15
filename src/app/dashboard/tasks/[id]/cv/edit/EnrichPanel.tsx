'use client';

/**
 * EnrichPanel — one-click "improve everything" workflow.
 *
 * Composes the existing AI flows (summary + bullet enhance + skill suggest)
 * into a single user action: click → wait ~15-30s → review side-by-side diff
 * per section → Accept the parts you like.
 *
 * Three accept granularities:
 *   1. Summary           — accept or reject as one bilingual block
 *   2. Bullets per experience — accept the rewritten responsibilities for one
 *      experience at a time (per-bullet would be a click hell for a normal CV)
 *   3. Suggested skills  — checkbox list, individual accept (appends to skills)
 *
 * Drift handling: each rewrite carries its `before` snapshot. If the user
 * edited that field after we started but before they hit Accept, the
 * matching Accept button disables and a "(تم تعديله)" badge appears, so we
 * never silently clobber a fresher manual edit.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useEditor, type EnrichmentPatch } from '@/lib/cv-v2/editor/store';
import { cvV2EnrichCvStream, type EnrichInput, type EnrichResult } from '@/lib/cv-v2/ai/client';
import { trackAi } from '@/lib/cv-v2/analytics';
import { useEntitlement } from '@/lib/cv-v2/entitlements/use-entitlement';
import { useToast } from '@/hooks/use-toast';
import { PanelTriggerButton } from './PanelTriggerButton';
import { EnrichIcon } from './panel-icons';

export function EnrichPanel() {
  const profile = useEditor((s) => s.profile);
  const language = useEditor((s) => s.language);
  const applyEnrichment = useEditor((s) => s.applyEnrichment);
  const jdHighlight = useEditor((s) => s.jdHighlight);
  const { allowed, openPaywall } = useEntitlement('ai_enrich');
  const { toast } = useToast();

  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<EnrichResult | null>(null);
  /** Phase B — live progress while the stream is flowing. */
  const [progress, setProgress] = useState<{ total: number; done: number }>({ total: 0, done: 0 });
  /**
   * Phase C — pre-run scope selection. The modal opens in the configure
   * phase (scopeChosen=false) so the user picks WHAT to enrich before
   * spending any AI quota. Empty-content rows are disabled (no bullets →
   * can't tick the bullets checkbox).
   */
  const [scope, setScope] = useState({ summary: true, bullets: true, skills: true });
  const [scopeChosen, setScopeChosen] = useState(false);
  /**
   * JD targeting — when the user has run the JD-match flow and there are
   * missing keywords, the enrichment can weave them into the rewrite (only
   * where the experience credibly supports them). Free — no extra AI call.
   */
  const [useJdKeywords, setUseJdKeywords] = useState(true);
  const jdMissing = jdHighlight?.missing ?? [];
  /** The profile snapshot we sent to the API — used to detect drift on Accept. */
  const [sentSnapshot, setSentSnapshot] = useState<{
    summary: { en: string; ar: string };
    bullets: Map<string, { en: string; ar: string }>;
  } | null>(null);

  // Per-section accept state. Default everything to accepted; the user
  // unchecks what they don't want.
  const [acceptSummary, setAcceptSummary] = useState(true);
  const [acceptedExps, setAcceptedExps] = useState<Set<string>>(new Set());
  const [acceptedSkillIdx, setAcceptedSkillIdx] = useState<Set<number>>(new Set());

  const isAr = language === 'ar';

  // Whether the modal is visible right now — read from inside the async run
  // so a completion that lands while the modal is minimized can flag the
  // result as "unseen" (reopening then jumps straight to the results screen).
  const openRef = useRef(open);
  openRef.current = open;
  const resultSeenRef = useRef(true);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      // While a paid multi-call run is in flight, Escape must NOT dismiss the
      // modal — an accidental keypress would read as "lost my quota spend".
      // (The X button stays active as an explicit minimize.)
      if (e.key === 'Escape' && !busy) close(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, busy]);

  const buildInput = (): EnrichInput => {
    const experiences = profile.experiences.slice(0, 8).map((e) => ({
      id: e.id,
      jobTitleEn: e.jobTitle.en,
      jobTitleAr: e.jobTitle.ar,
      companyEn: e.company.en,
      companyAr: e.company.ar,
      // Synthesize bullet ids from index so the orchestrator can echo them
      // back and the UI can map results to the right responsibility.
      bullets: e.responsibilities.map((r, i) => ({
        id: `${e.id}::${i}`,
        en: r.en,
        ar: r.ar,
      })),
    }));
    // Approximate total professional years from the experience date span —
    // drives the prompt's seniority calibration (junior vs executive register).
    // Span (earliest start → latest end/now) rather than a per-role sum, so
    // overlapping jobs don't double-count.
    let earliest = Number.POSITIVE_INFINITY;
    let latest = 0;
    for (const e of profile.experiences) {
      const start = Date.parse(`${e.startDate}-01T00:00:00`);
      if (!Number.isNaN(start)) earliest = Math.min(earliest, start);
      const end = e.isCurrent
        ? Date.now()
        : Date.parse(`${e.endDate}-01T00:00:00`);
      if (!Number.isNaN(end)) latest = Math.max(latest, end);
    }
    const yearsOfExperience =
      Number.isFinite(earliest) && latest > earliest
        ? Math.round((latest - earliest) / (365.25 * 24 * 3600 * 1000))
        : 0;
    return {
      jobTitleEn: profile.jobTitle.en,
      jobTitleAr: profile.jobTitle.ar,
      fullNameEn: profile.fullName.en,
      fullNameAr: profile.fullName.ar,
      yearsOfExperience: yearsOfExperience > 0 ? yearsOfExperience : undefined,
      currentSummaryEn: profile.summary.en,
      currentSummaryAr: profile.summary.ar,
      experiences,
      // Cap at 50 to match EnrichInputSchema.max(50) — an uncapped list (easy to
      // hit after a PDF import) made EnrichInputSchema.parse throw a ZodError, so
      // the whole enrich flow failed for any CV with 51+ skills.
      existingSkills: profile.skills.slice(0, 50).map((s) => s.name.en || s.name.ar).filter(Boolean),
      // Missing JD keywords (capped to the schema's max 30 / 80 chars) — the
      // flow weaves them in only where the experience credibly supports them.
      targetKeywords:
        useJdKeywords && jdMissing.length > 0
          ? jdMissing.slice(0, 30).map((k) => k.slice(0, 80))
          : undefined,
      // Send the EFFECTIVE scope (user toggles ∧ can-* gates) — the raw
      // `scope` state could still have e.g. skills=true while the UI showed
      // it auto-disabled, silently billing calls the preview said were off.
      scope: effectiveScope,
    };
  };

  // Empty-row gating: a checkbox should be unchecked AND disabled when the
  // user has nothing to act on (no bullets to enhance, no existing skills
  // for the suggester to reason about). The summary box is always
  // enable-able because the suggester can write one from scratch.
  // NOTE: all counts come from the SAME sliced set buildInput sends (first 8
  // experiences) so the cost preview never over-states what the run covers.
  const includedExperiences = profile.experiences.slice(0, 8);
  const droppedExperiences = Math.max(0, profile.experiences.length - 8);
  const totalBulletsInRun = includedExperiences.reduce(
    (acc, e) => acc + e.responsibilities.length,
    0,
  );
  const canBullets = totalBulletsInRun > 0;
  const canSkills = includedExperiences.length > 0;
  // Effective scope honours both the user toggle AND the can-* gates.
  const effectiveScope = {
    summary: scope.summary,
    bullets: scope.bullets && canBullets,
    skills: scope.skills && canSkills,
  };
  // Cost preview shown in the configure phase — same arithmetic as
  // planEnrichmentCalls on the server (kept in sync intentionally).
  const estimatedCalls =
    (effectiveScope.summary ? 1 : 0) +
    (effectiveScope.skills ? 1 : 0) +
    (effectiveScope.bullets ? Math.min(totalBulletsInRun, 30) : 0);

  const openConfigure = () => {
    if (!allowed) {
      openPaywall();
      return;
    }
    setOpen(true);
    setErr(null);
    // A run is still in flight (the user minimized the modal) — reopen onto
    // the live progress screen, never the configure screen.
    if (busy) return;
    // The run finished while the modal was hidden — surface its results
    // immediately so the quota spend is never silently lost.
    if (result && !resultSeenRef.current) {
      resultSeenRef.current = true;
      setScopeChosen(true);
      return;
    }
    // Normal open: land on configure. A previous result (if any) is KEPT and
    // reachable via the "نتيجة آخر تشغيل" link instead of being wiped.
    setScopeChosen(false);
    setProgress({ total: 0, done: 0 });
  };

  const start = async () => {
    setScopeChosen(true);
    setBusy(true);
    setErr(null);
    setResult(null);
    setProgress({ total: 0, done: 0 });

    const input = buildInput();
    const snapshot = {
      summary: { en: input.currentSummaryEn, ar: input.currentSummaryAr },
      bullets: new Map(
        input.experiences.flatMap((e) =>
          e.bullets.map((b) => [`${e.id}::${b.id.split('::')[1]}`, { en: b.en, ar: b.ar }] as const),
        ),
      ),
    };
    setSentSnapshot(snapshot);

    const totalBullets = input.experiences.reduce((acc, e) => acc + e.bullets.length, 0);
    trackAi('cv_v2_enrich_started', {
      tier: 'unknown',
      bulletCount: totalBullets,
      experienceCount: input.experiences.length,
    });

    try {
      const out = await cvV2EnrichCvStream(input, (event) => {
        // Counter advances on every settled sub-flow (started just sets the
        // denominator). The final `done` event also resolves the promise
        // below — both are fine, last write wins.
        if (event.kind === 'started') {
          setProgress({ total: event.total, done: 0 });
        } else if (
          event.kind === 'summary-done' ||
          event.kind === 'skills-done' ||
          event.kind === 'bullet-done'
        ) {
          setProgress((p) => ({ ...p, done: Math.min(p.total, p.done + 1) }));
        }
      });
      setResult(out);
      // Default-accept everything except skills (user opts in).
      setAcceptSummary(out.summary != null && !out.summary.skipped);
      setAcceptedExps(
        new Set(
          Array.from(new Set(out.bullets.filter((b) => !b.failed).map((b) => b.experienceId))),
        ),
      );
      setAcceptedSkillIdx(new Set(out.suggestedSkills.map((_, i) => i)));
      // Completed while minimized → mark unseen so the next open jumps
      // straight to the results screen, and nudge via a toast.
      resultSeenRef.current = openRef.current;
      if (!openRef.current) {
        toast({
          title: isAr ? '✨ التحسين الشامل خلص' : '✨ Enrichment finished',
          description: isAr
            ? 'افتح «تحسين شامل» تاني لمراجعة النتيجة وتطبيقها.'
            : 'Open “Enrich CV” again to review and apply the result.',
        });
      }
      trackAi('cv_v2_enrich_completed', {
        ...out.stats,
        truncatedBullets: out.truncatedBullets,
      });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      if (!openRef.current) {
        toast({
          variant: 'destructive',
          title: isAr ? 'تعذّر التحسين الشامل' : 'Enrichment failed',
          description: e instanceof Error ? e.message : String(e),
        });
      }
    } finally {
      setBusy(false);
    }
  };

  // ── Drift detection: did the user edit the field after we started? ──
  const drift = useMemo(() => {
    if (!result || !sentSnapshot) return { summary: false, bullets: new Set<string>() };
    const summary =
      profile.summary.en !== sentSnapshot.summary.en ||
      profile.summary.ar !== sentSnapshot.summary.ar;
    const bullets = new Set<string>();
    // Current responsibility count per experience — used below to detect bullets
    // that were DELETED after enrich started (their positional index no longer
    // exists), so a rewrite targeting a now-missing index is flagged as drift
    // instead of being silently dropped (the UI showed it accepted, but the
    // index-keyed apply would skip it).
    const currentLen = new Map<string, number>();
    for (const exp of profile.experiences) {
      currentLen.set(exp.id, exp.responsibilities.length);
      exp.responsibilities.forEach((r, i) => {
        const key = `${exp.id}::${i}`;
        const sent = sentSnapshot.bullets.get(key);
        if (sent && (sent.en !== r.en || sent.ar !== r.ar)) {
          bullets.add(key);
        }
      });
    }
    // Flag any sent bullet whose index is now out of range (the bullet — or its
    // whole experience — was removed between generate and apply). Bullets carry
    // no stable id, so this positional check is how we catch deletions.
    for (const key of sentSnapshot.bullets.keys()) {
      const [expId, idxStr] = key.split('::');
      const idx = parseInt(idxStr, 10);
      const len = currentLen.get(expId);
      if (len === undefined || idx >= len) bullets.add(key);
    }
    return { summary, bullets };
  }, [profile, result, sentSnapshot]);

  // Which experiences have at least one non-failed, non-drifted bullet rewrite?
  const expGroups = useMemo(() => {
    if (!result) return [];
    const map = new Map<string, typeof result.bullets>();
    for (const b of result.bullets) {
      if (b.failed) continue;
      if (!map.has(b.experienceId)) map.set(b.experienceId, []);
      map.get(b.experienceId)!.push(b);
    }
    return Array.from(map.entries()).map(([expId, bullets]) => {
      const exp = profile.experiences.find((e) => e.id === expId);
      return { expId, exp, bullets };
    });
  }, [result, profile]);

  const apply = () => {
    if (!result) return;
    const patch: EnrichmentPatch = {};
    if (acceptSummary && result.summary && !result.summary.skipped && !drift.summary) {
      patch.summary = result.summary.after;
    }
    if (acceptedExps.size > 0) {
      patch.bullets = [];
      for (const b of result.bullets) {
        if (b.failed) continue;
        if (!acceptedExps.has(b.experienceId)) continue;
        if (drift.bullets.has(`${b.experienceId}::${b.bulletId.split('::')[1]}`)) continue;
        const idx = parseInt(b.bulletId.split('::')[1], 10);
        patch.bullets.push({
          experienceId: b.experienceId,
          index: idx,
          en: b.after.en,
          ar: b.after.ar,
        });
      }
    }
    if (acceptedSkillIdx.size > 0) {
      patch.appendSkills = Array.from(acceptedSkillIdx).map((i) => {
        const s = result.suggestedSkills[i];
        return { en: s.nameEn, ar: s.nameAr, level: s.level };
      });
    }
    applyEnrichment(patch);
    trackAi('cv_v2_enrich_accepted', {
      summary: Boolean(patch.summary),
      bullets: patch.bullets?.length ?? 0,
      skills: patch.appendSkills?.length ?? 0,
    });

    // Apply confirmation toast — without it, when a user accepts the
    // summary but has the summary accordion (and live-preview pane)
    // collapsed, they don't visually see anything change except the
    // skills list growing, which reads as "only skills got applied"
    // even though everything did. The toast spells out exactly what
    // landed so success is unambiguous.
    const parts: string[] = [];
    if (patch.summary) parts.push(isAr ? 'الملخص' : 'summary');
    if (patch.bullets && patch.bullets.length > 0) {
      parts.push(
        isAr
          ? `${patch.bullets.length} نقطة في الخبرة`
          : `${patch.bullets.length} bullet${patch.bullets.length === 1 ? '' : 's'}`,
      );
    }
    if (patch.appendSkills && patch.appendSkills.length > 0) {
      parts.push(
        isAr
          ? `${patch.appendSkills.length} مهارة`
          : `${patch.appendSkills.length} skill${patch.appendSkills.length === 1 ? '' : 's'}`,
      );
    }
    if (parts.length > 0) {
      // Join with Arabic vs English connector so the message reads naturally.
      const list = isAr ? parts.join(' و ') : parts.join(', ');
      // Preview the first 50 chars of the new summary so the user can
      // confirm it landed without expanding the accordion.
      const summaryPreview = patch.summary
        ? (isAr ? patch.summary.ar : patch.summary.en).trim().slice(0, 50) +
          ((isAr ? patch.summary.ar : patch.summary.en).length > 50 ? '…' : '')
        : null;
      toast({
        title: isAr ? `✨ تم تطبيق: ${list}` : `✨ Applied: ${list}`,
        description:
          summaryPreview &&
          (isAr
            ? `الملخص الجديد: "${summaryPreview}"`
            : `New summary: "${summaryPreview}"`),
      });
    } else {
      toast({
        title: isAr ? 'مفيش حاجة اتطبقت' : 'Nothing applied',
        description: isAr
          ? 'اختر قسم واحد على الأقل قبل ضغط تطبيق.'
          : 'Tick at least one section before clicking Apply.',
      });
    }

    // The run was consumed — clear it so the "last result" entry point
    // never offers already-applied operations again.
    setResult(null);
    setScopeChosen(false);
    setOpen(false);
  };

  const close = (rejected: boolean) => {
    // In-flight run → MINIMIZE, never destroy: the request keeps going in
    // the background and the result lands in state (see start()). Only the
    // explicit X reaches here while busy; Escape/backdrop are no-ops.
    if (busy) {
      setOpen(false);
      toast({
        title: isAr ? 'التحسين شغّال في الخلفية' : 'Enrichment still running',
        description: isAr
          ? 'هنبلغك أول ما يخلص — افتح «تحسين شامل» تاني في أي وقت.'
          : 'We’ll notify you when it finishes — reopen “Enrich CV” any time.',
      });
      return;
    }
    if (rejected && result && scopeChosen) {
      trackAi('cv_v2_enrich_rejected', { reason: 'closed' });
    }
    setOpen(false);
    // Land the next open on the configure screen — but KEEP the result:
    // reviewing it again costs nothing, wiping it burns the quota spend.
    setScopeChosen(false);
    setErr(null);
  };

  const toggleExp = (id: string) => {
    setAcceptedExps((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const toggleSkill = (i: number) => {
    setAcceptedSkillIdx((prev) => {
      const next = new Set(prev);
      next.has(i) ? next.delete(i) : next.add(i);
      return next;
    });
  };

  return (
    <>
      <PanelTriggerButton
        panelId="enrich"
        onClick={openConfigure}
        icon={<EnrichIcon />}
        label={isAr ? 'تحسين شامل' : 'Enrich CV'}
        description={
          allowed
            ? isAr
              ? 'تحسين كل العناصر بضغطة زر — ملخص + المسؤوليات + المهارات'
              : 'One-click enrichment — summary + bullets + skills'
            : isAr
              ? 'حسّن كل سيرتك بضغطة واحدة — متاحة في خطة Pro'
              : 'Improve your whole CV in one click — available on Pro'
        }
        allowed={allowed}
        isAr={isAr}
        tone="ai"
        busy={busy}
      />

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => {
            // Backdrop click during a paid run = almost always accidental —
            // ignore it entirely (the X still minimizes explicitly).
            if (!busy) close(true);
          }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="enrich-title"
        >
          <div
            className="h-full max-h-[100dvh] w-full overflow-y-auto bg-card shadow-xl sm:h-auto sm:max-h-[92dvh] sm:max-w-4xl sm:rounded-lg"
            onClick={(e) => e.stopPropagation()}
            dir={isAr ? 'rtl' : 'ltr'}
          >
            <div className="sticky top-0 z-10 flex items-center justify-between border-b bg-card px-5 py-3">
              <h2 id="enrich-title" className="text-lg font-bold text-foreground">
                {isAr ? '✨ تحسين شامل للسيرة' : '✨ Enrich CV'}
              </h2>
              <button
                type="button"
                onClick={() => close(true)}
                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                aria-label={
                  busy
                    ? isAr ? 'تصغير — التحسين يكمل في الخلفية' : 'Minimize — enrichment keeps running'
                    : isAr ? 'إغلاق' : 'Close'
                }
                title={
                  busy
                    ? isAr ? 'تصغير — التحسين يكمل في الخلفية' : 'Minimize — enrichment keeps running'
                    : undefined
                }
              >
                ✕
              </button>
            </div>

            <div className="px-5 py-4">
              {/* Phase C — configure step (pre-run scope selection). */}
              {!scopeChosen && !busy && (
                <div className="space-y-4">
                  <p className="text-sm text-foreground">
                    {isAr
                      ? 'اختار اللي عاوزه يتحسّن. الـ AI هيشتغل بالتوازي على كل واحد منهم.'
                      : 'Pick what you want improved. The AI will work on the selected sections in parallel.'}
                  </p>

                  {/* Previous run kept in memory — one click back to its
                      review screen instead of silently wiping the spend. */}
                  {result && (
                    <button
                      type="button"
                      onClick={() => setScopeChosen(true)}
                      className="flex w-full items-center justify-between rounded-lg border border-fuchsia-200 bg-fuchsia-50/60 px-4 py-2.5 text-sm font-semibold text-fuchsia-900 transition hover:bg-fuchsia-100 dark:border-fuchsia-500/30 dark:bg-fuchsia-950/25 dark:text-fuchsia-200 dark:hover:bg-fuchsia-950/40"
                    >
                      <span>🗂 {isAr ? 'نتيجة آخر تشغيل — راجعها وطبّقها' : 'Last run’s result — review & apply'}</span>
                      <span aria-hidden>{isAr ? '←' : '→'}</span>
                    </button>
                  )}

                  {droppedExperiences > 0 && (
                    <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900 dark:border-amber-500/40 dark:bg-amber-950/25 dark:text-amber-200">
                      {isAr
                        ? `أول ٨ خبرات فقط في التشغيلة دي — ${droppedExperiences} خبرة مش داخلة في الحساب.`
                        : `Only the first 8 experiences are included in this run — ${droppedExperiences} left out.`}
                    </p>
                  )}

                  <ul className="divide-y rounded-lg border border-border">
                    <ScopeRow
                      isAr={isAr}
                      icon="📝"
                      titleEn="Professional Summary"
                      titleAr="الملخص المهني"
                      descEn="Rewrite for stronger action verbs and clearer value."
                      descAr="إعادة صياغة بأفعال أقوى وقيمة أوضح."
                      checked={scope.summary}
                      disabled={false}
                      onChange={(v) => setScope((s) => ({ ...s, summary: v }))}
                      meta={isAr ? 'استدعاء AI واحد' : '1 AI call'}
                    />
                    <ScopeRow
                      isAr={isAr}
                      icon="💼"
                      titleEn={`Experience Bullets ${
                        canBullets ? `(${Math.min(totalBulletsInRun, 30)})` : ''
                      }`}
                      titleAr={`نقاط الخبرة ${
                        canBullets ? `(${Math.min(totalBulletsInRun, 30)})` : ''
                      }`}
                      descEn="Rewrite each responsibility — preserves your metrics, never invents new ones."
                      descAr="إعادة صياغة كل مسؤولية مع الحفاظ على الأرقام الموجودة."
                      checked={effectiveScope.bullets}
                      disabled={!canBullets}
                      onChange={(v) => setScope((s) => ({ ...s, bullets: v }))}
                      meta={
                        canBullets
                          ? isAr
                            ? `${Math.min(totalBulletsInRun, 30)} استدعاء${
                                totalBulletsInRun > 30 ? ' (الحد ٣٠)' : ''
                              }`
                            : `${Math.min(totalBulletsInRun, 30)} call${
                                totalBulletsInRun === 1 ? '' : 's'
                              }${totalBulletsInRun > 30 ? ' (cap 30)' : ''}`
                          : isAr
                            ? 'مفيش نقاط لتحسينها'
                            : 'No bullets to improve'
                      }
                    />
                    <ScopeRow
                      isAr={isAr}
                      icon="🎯"
                      titleEn="Suggest Skills"
                      titleAr="اقتراح مهارات"
                      descEn="Propose skills your experiences evidence but aren't on the CV."
                      descAr="اقتراح مهارات تثبتها خبراتك ومش موجودة في السيرة."
                      checked={effectiveScope.skills}
                      disabled={!canSkills}
                      onChange={(v) => setScope((s) => ({ ...s, skills: v }))}
                      meta={
                        canSkills
                          ? isAr
                            ? 'استدعاء AI واحد'
                            : '1 AI call'
                          : isAr
                            ? 'محتاج خبرة عمل واحدة على الأقل'
                            : 'Needs at least one experience'
                      }
                    />
                  </ul>

                  {/* JD targeting — only offered when the JD-match flow left
                      missing keywords behind. Costs nothing extra. */}
                  {jdMissing.length > 0 && (
                    <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-sky-200 bg-sky-50/60 px-4 py-3 dark:border-sky-900/60 dark:bg-sky-950/30">
                      <input
                        type="checkbox"
                        checked={useJdKeywords}
                        onChange={(e) => setUseJdKeywords(e.target.checked)}
                        className="mt-1 h-4 w-4"
                      />
                      <span className="flex-1">
                        <span className="block text-sm font-semibold text-foreground">
                          <span className="me-1.5">🎯</span>
                          {isAr ? 'استهداف الوظيفة' : 'Target the job'}
                        </span>
                        <span className="mt-0.5 block text-xs text-muted-foreground">
                          {isAr
                            ? `هندمج ${Math.min(jdMissing.length, 30)} كلمة ناقصة من مطابقة الوظيفة في الصياغة — بس في الأماكن اللي خبرتك تدعمها فعلاً.`
                            : `Weave ${Math.min(jdMissing.length, 30)} missing JD keywords into the rewrite — only where your experience genuinely supports them.`}
                        </span>
                        <span className="mt-1.5 flex flex-wrap gap-1" dir="ltr">
                          {jdMissing.slice(0, 8).map((k) => (
                            <span
                              key={k}
                              className="rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-semibold text-sky-800 dark:bg-sky-900/50 dark:text-sky-200"
                            >
                              {k}
                            </span>
                          ))}
                          {jdMissing.length > 8 && (
                            <span className="px-1 text-[10px] text-muted-foreground">
                              +{jdMissing.length - 8}
                            </span>
                          )}
                        </span>
                      </span>
                      <span className="whitespace-nowrap text-[11px] font-semibold text-muted-foreground">
                        {isAr ? 'بدون تكلفة إضافية' : 'No extra cost'}
                      </span>
                    </label>
                  )}

                  <div className="flex items-center justify-between rounded-lg border border-fuchsia-200 bg-fuchsia-50 px-4 py-2 text-sm dark:border-fuchsia-900/60 dark:bg-fuchsia-950/30">
                    <span className="font-semibold text-fuchsia-900 dark:text-fuchsia-200">
                      {isAr ? 'التكلفة المتوقعة' : 'Estimated cost'}
                    </span>
                    <span className="text-fuchsia-900 dark:text-fuchsia-200">
                      {isAr
                        ? `${estimatedCalls} استدعاء AI من رصيدك`
                        : `${estimatedCalls} AI call${estimatedCalls === 1 ? '' : 's'} from your quota`}
                    </span>
                  </div>

                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => close(false)}
                      className="rounded border border-input px-4 py-1.5 text-sm font-semibold text-foreground hover:bg-muted"
                    >
                      {isAr ? 'إلغاء' : 'Cancel'}
                    </button>
                    <button
                      type="button"
                      onClick={start}
                      disabled={estimatedCalls === 0}
                      className="rounded bg-fuchsia-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-fuchsia-700 disabled:cursor-not-allowed disabled:bg-gray-300"
                    >
                      {isAr ? '✨ ابدأ التحسين' : '✨ Start enrichment'}
                    </button>
                  </div>
                </div>
              )}

              {busy && (
                <div className="flex flex-col items-center justify-center py-12 text-center">
                  <div className="h-10 w-10 animate-spin rounded-full border-4 border-fuchsia-200 border-t-fuchsia-600" />
                  <p className="mt-4 text-sm font-semibold text-foreground">
                    {isAr
                      ? 'بنحسّن الملخص والمسؤوليات والمهارات...'
                      : 'Improving summary, bullets, and skills...'}
                  </p>
                  {progress.total > 0 ? (
                    <div className="mt-3 w-64">
                      <div className="mb-1 flex justify-between text-[11px] font-semibold text-foreground">
                        <span>
                          {isAr
                            ? `جاري التنفيذ ${progress.done}/${progress.total}`
                            : `${progress.done} / ${progress.total} done`}
                        </span>
                        <span>{Math.round((progress.done / progress.total) * 100)}%</span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-fuchsia-100 dark:bg-fuchsia-950/50">
                        <div
                          className="h-full bg-fuchsia-600 transition-all duration-300 ease-out"
                          style={{ width: `${(progress.done / progress.total) * 100}%` }}
                        />
                      </div>
                    </div>
                  ) : (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {isAr ? 'بنحضّر الطلبات...' : 'Preparing requests...'}
                    </p>
                  )}
                </div>
              )}

              {err && (
                <div className="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-500/40 dark:bg-red-950/40 dark:text-red-300">
                  {err}
                </div>
              )}

              {scopeChosen && result && !busy && (
                <div className="space-y-6">
                  {/* Stats banner */}
                  <div className="rounded-lg border border-border bg-muted px-4 py-3 text-xs text-foreground">
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                      <span>
                        ✅ {isAr ? 'نجح' : 'Succeeded'}:{' '}
                        <strong className="text-foreground">{result.stats.succeeded}</strong>
                      </span>
                      {result.stats.failed > 0 && (
                        <span className="text-amber-700 dark:text-amber-400">
                          ⚠ {isAr ? 'فشل' : 'Failed'}: <strong>{result.stats.failed}</strong>
                        </span>
                      )}
                      <span className="text-muted-foreground">
                        ⏱ {Math.round(result.stats.durationMs / 1000)}s
                      </span>
                      {result.truncatedBullets > 0 && (
                        <span className="text-amber-700 dark:text-amber-400">
                          {isAr
                            ? `تم تخطّي ${result.truncatedBullets} نقاط (الحد الأقصى ٣٠)`
                            : `Skipped ${result.truncatedBullets} bullets (cap is 30)`}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Summary diff */}
                  {result.summary && !result.summary.skipped && (
                    <section className="rounded-lg border border-border">
                      <header className="flex items-center justify-between border-b bg-muted px-4 py-2">
                        <h3 className="text-sm font-semibold text-foreground">
                          {isAr ? '📝 الملخص المهني' : '📝 Professional Summary'}
                        </h3>
                        <label className="flex items-center gap-2 text-xs text-foreground">
                          <input
                            type="checkbox"
                            checked={acceptSummary && !drift.summary}
                            disabled={drift.summary}
                            onChange={(e) => setAcceptSummary(e.target.checked)}
                            className="h-4 w-4"
                          />
                          {drift.summary
                            ? isAr
                              ? '(تم تعديله بعد البدء)'
                              : '(edited after start)'
                            : isAr
                              ? 'قبول'
                              : 'Accept'}
                        </label>
                      </header>
                      <div className="grid grid-cols-1 gap-3 px-4 py-3 md:grid-cols-2">
                        <DiffBlock
                          title={isAr ? 'قبل' : 'Before'}
                          tone="before"
                          en={result.summary.before.en}
                          ar={result.summary.before.ar}
                        />
                        <DiffBlock
                          title={isAr ? 'بعد' : 'After'}
                          tone="after"
                          en={result.summary.after.en}
                          ar={result.summary.after.ar}
                        />
                      </div>
                    </section>
                  )}

                  {/* Bullets per experience */}
                  {expGroups.length > 0 && (
                    <section className="rounded-lg border border-border">
                      <header className="border-b bg-muted px-4 py-2">
                        <h3 className="text-sm font-semibold text-foreground">
                          {isAr ? '💼 الخبرة العملية' : '💼 Work Experience'}
                        </h3>
                      </header>
                      <div className="divide-y">
                        {expGroups.map(({ expId, exp, bullets }) => (
                          <div key={expId} className="px-4 py-3">
                            <div className="mb-2 flex items-center justify-between">
                              <p className="text-sm font-semibold text-foreground">
                                {(isAr ? exp?.jobTitle.ar : exp?.jobTitle.en) || expId}
                                <span className="ms-2 text-xs font-normal text-muted-foreground">
                                  {(isAr ? exp?.company.ar : exp?.company.en) || ''}
                                </span>
                              </p>
                              <label className="flex items-center gap-2 text-xs text-foreground">
                                <input
                                  type="checkbox"
                                  checked={acceptedExps.has(expId)}
                                  onChange={() => toggleExp(expId)}
                                  className="h-4 w-4"
                                />
                                {isAr
                                  ? `قبول كل (${bullets.length})`
                                  : `Accept all (${bullets.length})`}
                              </label>
                            </div>
                            <ul className="space-y-2">
                              {bullets.map((b) => {
                                const key = `${b.experienceId}::${b.bulletId.split('::')[1]}`;
                                const drifted = drift.bullets.has(key);
                                return (
                                  <li
                                    key={b.bulletId}
                                    className={`grid grid-cols-1 gap-2 rounded border px-3 py-2 text-xs md:grid-cols-2 ${
                                      drifted
                                        ? 'border-amber-300 bg-amber-50 dark:border-amber-500/40 dark:bg-amber-950/25'
                                        : 'border-border'
                                    }`}
                                  >
                                    <div>
                                      <p className="mb-1 text-[10px] font-semibold uppercase text-muted-foreground">
                                        {isAr ? 'قبل' : 'Before'}
                                      </p>
                                      <p className="text-foreground">
                                        {(isAr ? b.before.ar : b.before.en) ||
                                          (isAr ? b.before.en : b.before.ar)}
                                      </p>
                                    </div>
                                    <div>
                                      <p className="mb-1 text-[10px] font-semibold uppercase text-emerald-700 dark:text-emerald-400">
                                        {isAr ? 'بعد' : 'After'}
                                      </p>
                                      <p className="text-foreground">
                                        {(isAr ? b.after.ar : b.after.en) ||
                                          (isAr ? b.after.en : b.after.ar)}
                                      </p>
                                      {drifted && (
                                        <p className="mt-1 text-[10px] font-semibold text-amber-700 dark:text-amber-400">
                                          {isAr
                                            ? 'تم تعديل النص الأصلي — لن يُطبَّق'
                                            : 'Original was edited — won\'t apply'}
                                        </p>
                                      )}
                                    </div>
                                  </li>
                                );
                              })}
                            </ul>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  {/* Suggested skills */}
                  {result.suggestedSkills.length > 0 && (
                    <section className="rounded-lg border border-border">
                      <header className="border-b bg-muted px-4 py-2">
                        <h3 className="text-sm font-semibold text-foreground">
                          {isAr
                            ? `🎯 مهارات مقترحة (${result.suggestedSkills.length})`
                            : `🎯 Suggested Skills (${result.suggestedSkills.length})`}
                        </h3>
                      </header>
                      <ul className="grid grid-cols-1 gap-2 px-4 py-3 md:grid-cols-2">
                        {result.suggestedSkills.map((s, i) => (
                          <li
                            key={`${s.nameEn}-${i}`}
                            className="flex items-start gap-2 rounded border border-border px-3 py-2 text-xs"
                          >
                            <input
                              type="checkbox"
                              checked={acceptedSkillIdx.has(i)}
                              onChange={() => toggleSkill(i)}
                              className="mt-0.5 h-4 w-4"
                            />
                            <div>
                              <p className="font-semibold text-foreground">
                                {isAr ? s.nameAr : s.nameEn}
                                <span className="ms-2 rounded bg-fuchsia-100 px-1.5 py-0.5 text-[10px] font-normal text-fuchsia-700 dark:bg-fuchsia-900/40 dark:text-fuchsia-300">
                                  {s.level}
                                </span>
                              </p>
                              <p className="mt-0.5 text-muted-foreground">{s.reason}</p>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}

                  {/* All-failed empty state */}
                  {result.stats.succeeded === 0 && (
                    <div className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-500/40 dark:bg-red-950/40 dark:text-red-300">
                      {isAr
                        ? 'كل المحاولات فشلت. حاول تاني خلال شوية.'
                        : 'All attempts failed. Try again in a moment.'}
                    </div>
                  )}
                </div>
              )}
            </div>

            {scopeChosen && result && !busy && result.stats.succeeded > 0 && (
              <div className="sticky bottom-0 flex items-center justify-end gap-2 border-t bg-card px-5 py-3">
                <button
                  type="button"
                  onClick={() => close(true)}
                  className="rounded border border-input px-4 py-1.5 text-sm font-semibold text-foreground hover:bg-muted"
                >
                  {isAr ? 'إغلاق' : 'Close'}
                </button>
                <button
                  type="button"
                  onClick={apply}
                  className="rounded bg-fuchsia-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-fuchsia-700"
                >
                  {isAr ? 'تطبيق المقبول' : 'Apply accepted'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}

function ScopeRow({
  isAr,
  icon,
  titleEn,
  titleAr,
  descEn,
  descAr,
  checked,
  disabled,
  onChange,
  meta,
}: {
  isAr: boolean;
  icon: string;
  titleEn: string;
  titleAr: string;
  descEn: string;
  descAr: string;
  checked: boolean;
  disabled: boolean;
  onChange: (v: boolean) => void;
  meta: string;
}) {
  return (
    <li
      className={`flex items-start gap-3 px-4 py-3 ${
        disabled ? 'opacity-50' : 'hover:bg-muted'
      }`}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-1 h-4 w-4"
      />
      <div className="flex-1">
        <p className="text-sm font-semibold text-foreground">
          <span className="me-1.5">{icon}</span>
          {isAr ? titleAr : titleEn}
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground">{isAr ? descAr : descEn}</p>
      </div>
      <span className="whitespace-nowrap text-[11px] font-semibold text-muted-foreground">
        {meta}
      </span>
    </li>
  );
}

function DiffBlock({
  title,
  tone,
  en,
  ar,
}: {
  title: string;
  tone: 'before' | 'after';
  en: string;
  ar: string;
}) {
  const cls =
    tone === 'after'
      ? 'border-emerald-200 bg-emerald-50/40 dark:border-emerald-500/30 dark:bg-emerald-950/20'
      : 'border-border bg-card';
  return (
    <div className={`rounded border ${cls} px-3 py-2 text-xs`}>
      <p
        className={`mb-1 text-[10px] font-semibold uppercase ${
          tone === 'after' ? 'text-emerald-700 dark:text-emerald-400' : 'text-muted-foreground'
        }`}
      >
        {title}
      </p>
      <p dir="ltr" className="mb-1 whitespace-pre-wrap text-foreground">
        {en || <span className="italic text-muted-foreground">(empty)</span>}
      </p>
      <p dir="rtl" className="whitespace-pre-wrap text-foreground">
        {ar || <span className="italic text-muted-foreground">(فاضي)</span>}
      </p>
    </div>
  );
}
