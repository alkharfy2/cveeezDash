'use client';

/**
 * CommandEditPanel — the conversational CV editor ("اكتب اللي عايزه").
 *
 * The user types a plain-language instruction ("احذف خبرة نون وأضيف خبرة جديدة
 * في شركة كذا"، "خلي الملخص أقصر"، "add Python to my skills"). One guarded AI
 * call turns it into a list of TARGETED operations; the panel shows each one in
 * plain language with an accept/reject toggle (deletes flagged in red), and
 * applying runs them through the store as ONE undoable step.
 *
 * Nothing changes without an explicit "apply" — the model never rewrites the
 * CV, and every mutation is reviewable first.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useEditor } from '@/lib/cv-v2/editor/store';
import { cvV2CommandEdit } from '@/lib/cv-v2/ai/client';
import {
  attachResponsibilitySnapshots,
  describeOp,
  dropDriftedResponsibilityOps,
  isDestructiveOp,
  type CommandOp,
  type CommandEditOutput,
} from '@/lib/cv-v2/ai/command-ops';
import { classifyInlineAiError } from './inline-ai-error';
import { trackAi } from '@/lib/cv-v2/analytics';
import { useEntitlement } from '@/lib/cv-v2/entitlements/use-entitlement';
import { useToast } from '@/hooks/use-toast';
import { PanelTriggerButton } from './PanelTriggerButton';
import { CommandEditIcon } from './panel-icons';

const EXAMPLES_AR = [
  'احذف آخر خبرة وأضيف خبرة جديدة كـ«مدير مشروع» في شركة نون',
  'خلّي الملخص المهني أقصر وأقوى',
  'أضف مهارة Python و SQL',
  'غيّر مسمّاي الوظيفي إلى «مهندس برمجيات أول»',
  'غيّر رقم تليفوني إلى 0501234567 وحدّث مدينتي إلى الرياض',
];
const EXAMPLES_EN = [
  'Delete my last experience and add a new one as “Project Manager” at Noon',
  'Make my professional summary shorter and stronger',
  'Add Python and SQL to my skills',
  'Change my job title to “Senior Software Engineer”',
  'Change my phone to 0501234567 and my city to Riyadh',
];

export function CommandEditPanel() {
  const profile = useEditor((s) => s.profile);
  const language = useEditor((s) => s.language);
  const applyCommandEdits = useEditor((s) => s.applyCommandEdits);
  const { allowed, openPaywall } = useEntitlement('ai_command_edit');
  const { toast } = useToast();

  const isAr = language === 'ar';
  const [open, setOpen] = useState(false);
  const [instruction, setInstruction] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<CommandEditOutput | null>(null);
  // Per-op accept flags — keyed by index into result.operations.
  const [accepted, setAccepted] = useState<boolean[]>([]);
  // Full conversation transcript (oldest first) — sent back to the AI as
  // context so a follow-up reply continues the same thread coherently.
  const [turns, setTurns] = useState<{ role: 'user' | 'assistant'; text: string }[]>([]);

  // Auto-scroll sentinel (bottom of the transcript) + textarea autofocus.
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // Guard async setState after the editor page unmounts mid-request.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // Escape hides the panel. Closing while a call is in flight is ALLOWED —
  // close is hide-only (state survives), so the response still lands and
  // reopening shows it.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // New replies / ops render below the fold — keep the latest turn in view.
  useEffect(() => {
    if (!open) return;
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [open, turns, result, busy]);

  // Focus the message box when the panel opens and again after each reply
  // (busy → false) so the user can answer the AI's follow-up immediately.
  useEffect(() => {
    if (open && !busy) textareaRef.current?.focus();
  }, [open, busy]);

  const openPanel = () => {
    if (!allowed) { openPaywall(); return; }
    setOpen(true);
  };

  // HIDE-only close: one stray backdrop click must never destroy a
  // multi-turn conversation + reviewed ops. State is reset ONLY via the
  // explicit "محادثة جديدة" button (reset) — reopening restores everything,
  // including a reply that arrived while the panel was hidden.
  const close = () => {
    setOpen(false);
  };

  // "New chat" — clear the conversation and start fresh (keeps the panel open).
  const reset = () => {
    setResult(null);
    setErr(null);
    setAccepted([]);
    setTurns([]);
    setInstruction('');
  };

  // Send the current message. Works for both the first instruction and every
  // follow-up reply — the prior `turns` go along as context, and the new
  // user+assistant pair is appended so the thread keeps growing.
  const send = async () => {
    const text = instruction.trim();
    if (!text || busy) return;
    if (!allowed) { openPaywall(); return; }
    const history = turns;
    setBusy(true);
    setErr(null);
    try {
      const out = await cvV2CommandEdit({
        uiLanguage: language,
        instruction: text,
        history,
        fullNameEn: profile.fullName.en,
        fullNameAr: profile.fullName.ar,
        jobTitleEn: profile.jobTitle.en,
        jobTitleAr: profile.jobTitle.ar,
        summaryEn: profile.summary.en,
        summaryAr: profile.summary.ar,
        contactEmail: profile.contact.email,
        contactPhone: profile.contact.phone,
        contactLinkedin: profile.contact.linkedin,
        contactWebsite: profile.contact.website,
        contactLocationEn: profile.contact.location.en,
        contactLocationAr: profile.contact.location.ar,
        experiences: profile.experiences.map((e) => ({
          id: e.id,
          jobTitleEn: e.jobTitle.en,
          jobTitleAr: e.jobTitle.ar,
          companyEn: e.company.en,
          companyAr: e.company.ar,
          startDate: e.startDate,
          endDate: e.endDate,
          isCurrent: e.isCurrent,
          responsibilities: e.responsibilities.map((r) => ({ en: r.en, ar: r.ar })),
        })),
        skills: profile.skills.map((s) => ({ id: s.id, nameEn: s.name.en, nameAr: s.name.ar })),
        education: profile.education.map((ed) => ({
          id: ed.id,
          degreeEn: ed.degree.en,
          degreeAr: ed.degree.ar,
          institutionEn: ed.institution.en,
          institutionAr: ed.institution.ar,
          fieldOfStudyEn: ed.fieldOfStudy?.en,
          fieldOfStudyAr: ed.fieldOfStudy?.ar,
          startDate: ed.startDate,
          endDate: ed.endDate,
          gpa: ed.gpa,
        })),
        languages: profile.languages.map((l) => ({ id: l.id, nameEn: l.name.en, nameAr: l.name.ar })),
        // Extended sections — sent so remove-by-id / set_interests ops can
        // target real items (the flow renders them into the model snapshot).
        certifications: profile.certifications.map((c) => ({ id: c.id, nameEn: c.name.en, nameAr: c.name.ar })),
        projects: profile.projects.map((p) => ({ id: p.id, nameEn: p.name.en, nameAr: p.name.ar })),
        courses: profile.courses.map((c) => ({ id: c.id, nameEn: c.name.en, nameAr: c.name.ar })),
        awards: profile.awards.map((a) => ({ id: a.id, nameEn: a.name.en, nameAr: a.name.ar })),
        volunteer: profile.volunteer.map((v) => ({ id: v.id, roleEn: v.role.en, roleAr: v.role.ar })),
        interests: profile.interests.map((i) => ({ en: i.en, ar: i.ar })),
      });
      // The panel may have been closed (hidden) — or the whole editor
      // unmounted — while the request was in flight. Hidden is fine (state
      // survives and reopening shows the reply); unmounted must bail out.
      if (!mountedRef.current) return;
      const replyStr = isAr ? (out.reply.ar || out.reply.en) : (out.reply.en || out.reply.ar);
      setTurns([...history, { role: 'user', text }, { role: 'assistant', text: replyStr }]);
      // Snapshot the bullets targeted by index-ops NOW (review time) so apply
      // can detect drift if the user edits/reorders bullets before applying.
      const snapshotProfile = useEditor.getState().profile;
      setResult({
        ...out,
        operations: attachResponsibilitySnapshots(snapshotProfile, out.operations),
      });
      // Default every op to accepted so the common "yes, do it" path is one tap.
      setAccepted(out.operations.map(() => true));
      setInstruction('');
      trackAi('cv_v2_command_run', { ops: out.operations.length, turn: history.length / 2 + 1 });
    } catch (e) {
      if (!mountedRef.current) return;
      const info = classifyInlineAiError(e);
      if (info.kind === 'quota') { openPaywall(); setOpen(false); return; }
      setErr(info.message[isAr ? 'ar' : 'en']);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const acceptedOps: CommandOp[] = useMemo(
    () => (result ? result.operations.filter((_, i) => accepted[i]) : []),
    [result, accepted],
  );

  const apply = () => {
    if (acceptedOps.length === 0) return;
    // Drift guard: a bullet edited/reordered since the ops were reviewed makes
    // its index-op target the WRONG text — skip those instead of misfiring.
    const { ops: safeOps, dropped } = dropDriftedResponsibilityOps(
      useEditor.getState().profile,
      acceptedOps,
    );
    if (dropped > 0) {
      toast({
        variant: 'destructive',
        title: isAr ? 'تعديلات اتخطّت' : 'Some edits skipped',
        description: isAr
          ? `${dropped} تعديل اتخطّى لأن النص اتغيّر بعد التحليل — اطلب التعديل تاني لو لسه محتاجه`
          : `${dropped} edit(s) skipped because the text changed after analysis — ask again if still needed`,
      });
    }
    if (safeOps.length === 0) return;
    applyCommandEdits(safeOps);
    trackAi('cv_v2_command_applied', { applied: safeOps.length, total: result?.operations.length ?? 0 });
    toast({
      title: isAr ? '✓ تم تطبيق التعديلات' : '✓ Changes applied',
      description: isAr
        ? `${safeOps.length} تعديل — تقدر تتراجع بزر التراجع`
        : `${safeOps.length} change(s) — use Undo to revert`,
    });
    setInstruction('');
    // The ops were consumed — clear the review list so reopening can't
    // double-apply them, but KEEP the conversation so the user can continue.
    setResult(null);
    setAccepted([]);
    close();
  };

  return (
    <>
      <PanelTriggerButton
        panelId="command"
        onClick={openPanel}
        icon={<CommandEditIcon />}
        label={isAr ? 'عدّل بالمحادثة' : 'Edit by chat'}
        description={
          allowed
            ? isAr ? 'اكتب اللي عايز تعدّله والـ AI ينفّذه' : 'Tell the AI what to change'
            : isAr ? 'عدّل سيرتك بالمحادثة — متاحة في خطة Pro' : 'Edit your CV by chat — available on Pro'
        }
        allowed={allowed}
        isAr={isAr}
        tone="ai"
        busy={busy}
      />

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={close}
          role="dialog"
          aria-modal="true"
          aria-labelledby="command-title"
        >
          <div
            className="flex h-full max-h-[100dvh] w-full flex-col overflow-hidden rounded-none bg-card shadow-xl sm:h-auto sm:max-h-[90dvh] sm:max-w-xl sm:rounded-2xl"
            onClick={(e) => e.stopPropagation()}
            dir={isAr ? 'rtl' : 'ltr'}
          >
            <div className="flex items-center justify-between border-b border-border px-5 py-3">
              <h2 id="command-title" className="flex items-center gap-2 text-lg font-bold text-foreground">
                <span className="text-violet-600 dark:text-violet-400"><CommandEditIcon className="h-5 w-5" /></span>
                {isAr ? 'عدّل سيرتك بالمحادثة' : 'Edit your CV by chat'}
              </h2>
              <button
                type="button"
                onClick={close}
                aria-label={isAr ? 'إغلاق' : 'Close'}
                title={busy ? (isAr ? 'الطلب يكمل في الخلفية' : 'The request keeps running in the background') : undefined}
                className="rounded-lg p-1 text-muted-foreground transition hover:bg-muted hover:text-foreground"
              >
                ✕
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-5">
              {turns.length === 0 ? (
                <div>
                  <label htmlFor="command-input" className="mb-1.5 block text-sm font-semibold text-foreground">
                    {isAr ? 'اكتب اللي عايز تعمله في سيرتك:' : 'Tell us what to change:'}
                  </label>
                  <p className="mb-2 text-xs text-muted-foreground">
                    {isAr
                      ? 'لو الطلب محتاج توضيح، الـ AI هيسألك — وتقدر تردّ عليه وتكمّل النقاش من المربّع اللي تحت.'
                      : 'If your request needs clarifying, the AI will ask — reply and keep the conversation going from the box below.'}
                  </p>
                  {/* Example chips — tap to prefill. */}
                  <div className="flex flex-wrap gap-1.5">
                    {(isAr ? EXAMPLES_AR : EXAMPLES_EN).map((ex) => (
                      <button
                        key={ex}
                        type="button"
                        disabled={busy}
                        onClick={() => setInstruction(ex)}
                        className="rounded-full border border-border bg-card px-2.5 py-1 text-[11px] text-muted-foreground transition hover:border-violet-400 hover:text-violet-700 disabled:opacity-50 dark:hover:text-violet-300"
                      >
                        {ex}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <>
                  {/* Chat transcript */}
                  <div className="space-y-2">
                    {turns.map((t, i) => (
                      <div key={i} className={`flex ${t.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                        <div
                          className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-3.5 py-2 text-sm ${
                            t.role === 'user'
                              ? 'bg-violet-600 text-white'
                              : 'border border-violet-200 bg-violet-50 text-violet-900 dark:border-violet-500/30 dark:bg-violet-950/30 dark:text-violet-100'
                          }`}
                        >
                          {t.text}
                        </div>
                      </div>
                    ))}
                    {busy && (
                      <div className="flex justify-start">
                        <div className="flex items-center gap-2 rounded-2xl border border-border bg-muted/40 px-3.5 py-2 text-sm text-muted-foreground">
                          <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-violet-400/40 border-t-violet-500" />
                          {isAr ? 'جارٍ التفكير…' : 'Thinking…'}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Ops review for the latest AI turn */}
                  {result && result.operations.length > 0 && (
                    <div className="space-y-2 rounded-xl border border-border bg-muted/20 p-3">
                      <p className="text-xs font-bold text-muted-foreground">
                        {isAr ? 'راجع التعديلات قبل التطبيق:' : 'Review before applying:'}
                      </p>
                      <ul className="space-y-1.5">
                        {result.operations.map((op, i) => {
                          const destructive = isDestructiveOp(op);
                          return (
                            <li key={i}>
                              <label
                                className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 transition ${
                                  accepted[i]
                                    ? destructive
                                      ? 'border-rose-300 bg-rose-50 dark:border-rose-500/40 dark:bg-rose-950/25'
                                      : 'border-violet-300 bg-violet-50/60 dark:border-violet-500/40 dark:bg-violet-950/20'
                                    : 'border-border bg-card opacity-60'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={accepted[i] ?? false}
                                  onChange={(e) =>
                                    setAccepted((prev) => {
                                      const next = [...prev];
                                      next[i] = e.target.checked;
                                      return next;
                                    })
                                  }
                                  className={`mt-0.5 h-4 w-4 shrink-0 ${destructive ? 'accent-rose-600' : 'accent-violet-600'}`}
                                />
                                <span className="min-w-0 flex-1">
                                  <span className="block text-sm text-foreground">
                                    {describeOp(op, profile, language)}
                                  </span>
                                  {destructive && (
                                    <span className="mt-0.5 inline-block text-[11px] font-bold text-rose-600 dark:text-rose-400">
                                      {isAr ? '⚠ حذف' : '⚠ Deletes data'}
                                    </span>
                                  )}
                                </span>
                              </label>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}
                </>
              )}

              {err && (
                <p className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
                  {err}
                </p>
              )}
              {/* Auto-scroll anchor — keeps the newest reply/ops in view. */}
              <div ref={bottomRef} aria-hidden />
            </div>

            {/* Sticky bottom — message box (always) + apply row (when ops exist) */}
            <div className="space-y-2 border-t border-border bg-card px-4 py-3">
              <div className="flex items-end gap-2">
                <textarea
                  id="command-input"
                  ref={textareaRef}
                  value={instruction}
                  onChange={(e) => setInstruction(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); send(); }
                  }}
                  rows={turns.length === 0 ? 3 : 2}
                  disabled={busy}
                  placeholder={turns.length === 0
                    ? (isAr ? 'مثال: احذف خبرة شركة X وأضيف خبرة جديدة…' : 'e.g. delete my role at X and add a new one…')
                    : (isAr ? 'ردّك أو كمّل الكلام مع الـ AI…' : 'Reply or continue the conversation…')}
                  className="min-h-[44px] flex-1 resize-none rounded-xl border border-border bg-muted/40 p-3 text-sm text-foreground transition focus:border-violet-500 focus:bg-card focus:outline-none focus:ring-2 focus:ring-violet-500/20 disabled:opacity-60"
                />
                <button
                  type="button"
                  onClick={send}
                  disabled={busy || !instruction.trim()}
                  title={isAr ? 'إرسال (Ctrl+Enter)' : 'Send (Ctrl+Enter)'}
                  className="flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-violet-600 px-4 text-sm font-bold text-white transition hover:bg-violet-700 disabled:opacity-50"
                >
                  {busy ? (
                    <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
                  ) : turns.length === 0 ? (
                    isAr ? '✨ حلّل' : '✨ Analyze'
                  ) : (
                    isAr ? 'إرسال' : 'Send'
                  )}
                </button>
              </div>

              {result && result.operations.length > 0 && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={reset}
                    disabled={busy}
                    className="rounded-xl border border-border px-4 py-2 text-sm font-semibold text-foreground transition hover:bg-muted disabled:opacity-50"
                  >
                    {isAr ? 'محادثة جديدة' : 'New chat'}
                  </button>
                  <button
                    type="button"
                    onClick={apply}
                    disabled={acceptedOps.length === 0}
                    className="flex-1 rounded-xl bg-violet-600 py-2 text-sm font-bold text-white transition hover:bg-violet-700 disabled:opacity-50"
                  >
                    {acceptedOps.length > 0
                      ? (isAr ? `تطبيق (${acceptedOps.length})` : `Apply (${acceptedOps.length})`)
                      : (isAr ? 'اختر تعديلاً' : 'Select a change')}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
