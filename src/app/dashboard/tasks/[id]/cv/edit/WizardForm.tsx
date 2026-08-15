'use client';

/**
 * WizardForm — the MOBILE step-by-step CV builder.
 *
 * Research (NN/g + multi-step-form studies) is clear: on a phone a guided
 * wizard converts far better than one long scroll form. This component does
 * NOT re-implement any fields — it reuses the exact same <BlockCard> the
 * desktop editor uses, just showing one logical step's blocks at a time with
 * a progress bar + a sticky thumb-zone Back/Next bar.
 *
 * Desktop keeps the full <BlocksForm> two-column layout (this is rendered only
 * inside `md:hidden`). Both edit the same Zustand store, so switching breakpoints
 * never loses data.
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { useEditor } from '@/lib/cv-v2/editor/store';
import { BlockCard } from './BlockCard';
import { PlusIcon } from './icons';
import { BLOCK_METADATA } from '@/lib/cv-v2/blocks/registry';
import type { BlockType } from '@/lib/cv-v2';

type StepDef = { id: string; ar: string; en: string; types: BlockType[] };

// Ordered logical steps. Types listed here are "claimed" by that step; any
// block whose type isn't claimed falls into the catch-all "extras" step.
const CORE_STEPS: StepDef[] = [
  { id: 'basics', ar: 'بياناتك الأساسية', en: 'Your details', types: ['header', 'gcc-info'] },
  { id: 'summary', ar: 'نبذة عنك', en: 'About you', types: ['summary'] },
  { id: 'experience', ar: 'الخبرات العملية', en: 'Work experience', types: ['experience'] },
  { id: 'education', ar: 'التعليم والشهادات', en: 'Education & certificates', types: ['education', 'courses', 'certifications'] },
  { id: 'skills', ar: 'المهارات واللغات', en: 'Skills & languages', types: ['skills', 'languages', 'strengths'] },
];

export function WizardForm({ onPreview }: { onPreview?: () => void }) {
  const language = useEditor((s) => s.language);
  const isAr = language === 'ar';
  const blocks = useEditor((s) => s.document.blocks);
  const reorderBlocks = useEditor((s) => s.reorderBlocks);
  const addBlock = useEditor((s) => s.addBlock);

  const ordered = useMemo(() => [...blocks].sort((a, b) => a.order - b.order), [blocks]);
  const claimed = useMemo(() => new Set(CORE_STEPS.flatMap((s) => s.types)), []);

  // Build the visible steps from whatever blocks the document actually has.
  const steps = useMemo(() => {
    const out: {
      id: string;
      titleAr: string;
      titleEn: string;
      blockIds: string[];
      kind: 'blocks' | 'extras' | 'review';
    }[] = [];
    for (const s of CORE_STEPS) {
      const ids = ordered.filter((b) => s.types.includes(b.type)).map((b) => b.id);
      if (ids.length) out.push({ id: s.id, titleAr: s.ar, titleEn: s.en, blockIds: ids, kind: 'blocks' });
    }
    const extraIds = ordered.filter((b) => !claimed.has(b.type)).map((b) => b.id);
    out.push({ id: 'extras', titleAr: 'أقسام إضافية', titleEn: 'More sections', blockIds: extraIds, kind: 'extras' });
    out.push({ id: 'review', titleAr: 'مراجعة وتحميل', titleEn: 'Review & download', blockIds: [], kind: 'review' });
    return out;
  }, [ordered, claimed]);

  const [stepIdx, setStepIdx] = useState(0);
  const clampedIdx = Math.min(stepIdx, steps.length - 1);
  const step = steps[clampedIdx];
  const isFirst = clampedIdx === 0;
  const isLast = clampedIdx === steps.length - 1;

  // After adding an optional section whose type is claimed by a CORE step
  // (courses/certifications → education, strengths → skills), the new card
  // renders on THAT step, not extras. Without navigating, the user stays on
  // extras, the chip vanishes, and nothing appears → looks broken. We record
  // the target step id and jump to it once `steps` recomputes with the block.
  const [pendingStepId, setPendingStepId] = useState<string | null>(null);
  useEffect(() => {
    if (!pendingStepId) return;
    const idx = steps.findIndex((s) => s.id === pendingStepId);
    if (idx !== -1) {
      setStepIdx(idx);
      setPendingStepId(null);
    }
  }, [pendingStepId, steps]);

  // Scroll the form back to the top whenever the step changes — otherwise a
  // long previous step leaves the next step scrolled halfway down.
  useEffect(() => {
    const el = document.getElementById('cv-wizard-top');
    el?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [clampedIdx]);

  // Same dnd sensor setup as BlocksForm so the drag handles inside BlockCard
  // keep working when there's more than one block in a step.
  const pointerConfig = useMemo(() => ({ activationConstraint: { distance: 4 } }), []);
  const touchConfig = useMemo(() => ({ activationConstraint: { delay: 200, tolerance: 5 } }), []);
  const keyboardConfig = useMemo(() => ({ coordinateGetter: sortableKeyboardCoordinates }), []);
  const sensors = useSensors(
    useSensor(PointerSensor, pointerConfig),
    useSensor(TouchSensor, touchConfig),
    useSensor(KeyboardSensor, keyboardConfig),
  );

  const stepBlocks = ordered.filter((b) => step.blockIds.includes(b.id));

  // Optional sections not yet in the document → add chips on the extras step.
  // Repeatable layout blocks (custom-text, spacer, divider) stay offered even
  // once present so several can be added.
  const existingTypes = new Set(blocks.map((b) => b.type));
  const addableBlocks = (Object.values(BLOCK_METADATA) as Array<{
    type: BlockType;
    optional: boolean;
    repeatable?: boolean;
    label: { ar: string; en: string };
  }>).filter((m) => m.optional && (m.repeatable || !existingTypes.has(m.type)));

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    // SortableContext only holds this step's ids, so a drag stays within the
    // step — but reorderBlocks takes the FULL ordered id list, so map back.
    const globalIds = ordered.map((b) => b.id);
    const from = globalIds.indexOf(String(active.id));
    const to = globalIds.indexOf(String(over.id));
    if (from === -1 || to === -1) return;
    reorderBlocks(arrayMove(globalIds, from, to));
  }

  const pct = Math.round(((clampedIdx + 1) / steps.length) * 100);

  return (
    <div className="flex min-h-full flex-col" dir={isAr ? 'rtl' : 'ltr'}>
      <span id="cv-wizard-top" className="sr-only" />

      {/* Progress header — pinned feel: step counter + descriptive title + bar.
          aria-live announces the step + title change to screen readers on nav. */}
      <div className="mb-3" aria-live="polite">
        <div className="mb-1.5 flex items-center justify-between text-xs font-semibold text-muted-foreground">
          <span>{isAr ? `خطوة ${clampedIdx + 1} من ${steps.length}` : `Step ${clampedIdx + 1} of ${steps.length}`}</span>
          <span>{pct}%</span>
        </div>
        <div
          className="h-2 w-full overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-valuenow={pct}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={isAr ? 'تقدّم بناء السيرة الذاتية' : 'CV build progress'}
        >
          <div
            className="h-full rounded-full bg-cvteal-600 transition-all duration-300 dark:bg-cvteal-500"
            style={{ width: `${pct}%` }}
          />
        </div>
        <h2 className="mt-3 text-lg font-extrabold text-foreground">
          {isAr ? step.titleAr : step.titleEn}
        </h2>
      </div>

      {/* Step body */}
      <div className="flex-1 space-y-3 pb-24">
        {step.kind === 'review' ? (
          <ReviewStep isAr={isAr} onPreview={onPreview} />
        ) : (
          <>
            {stepBlocks.length > 0 && (
              <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
                <SortableContext items={stepBlocks.map((b) => b.id)} strategy={verticalListSortingStrategy}>
                  {stepBlocks.map((b) => (
                    <BlockCard key={b.id} block={b} defaultExpanded />
                  ))}
                </SortableContext>
              </DndContext>
            )}

            {step.kind === 'extras' && (
              <div className="pt-1">
                {stepBlocks.length === 0 && (
                  <p className="mb-3 text-sm text-muted-foreground">
                    {isAr
                      ? 'دي أقسام اختيارية تقدر تضيفها لو محتاجها — مش إجبارية.'
                      : 'Optional sections you can add if you need them — not required.'}
                  </p>
                )}
                {addableBlocks.length > 0 && (
                  <>
                    <p className="mb-2 text-xs font-medium text-muted-foreground">
                      {isAr ? 'إضافة أقسام أخرى' : 'Add more sections'}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {addableBlocks.map((m) => (
                        <button
                          key={m.type}
                          type="button"
                          onClick={() => {
                            addBlock(m.type);
                            // Jump to the step that will own the new block: a core
                            // step if it claims this type, else stay on extras.
                            const owner = CORE_STEPS.find((s) => s.types.includes(m.type));
                            setPendingStepId(owner ? owner.id : 'extras');
                          }}
                          className="flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-2 text-xs font-semibold text-foreground/80 transition hover:border-cvteal-400 hover:bg-cvteal-50 hover:text-cvteal-700 dark:hover:bg-cvteal-900/20 dark:hover:text-cvteal-300"
                        >
                          <PlusIcon className="h-3.5 w-3.5" />
                          {m.label[language]}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Sticky thumb-zone nav — safe-area padding matters now that the
          global bottom nav (which used to buffer the home indicator) is
          hidden inside the editor. */}
      <div className="sticky bottom-0 -mx-4 mt-2 flex items-center gap-2 border-t border-border bg-card/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur-sm">
        <button
          type="button"
          onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
          disabled={isFirst}
          className="min-h-[48px] rounded-xl border border-border bg-card px-5 text-sm font-bold text-foreground transition hover:bg-muted disabled:opacity-40"
        >
          {isAr ? 'رجوع' : 'Back'}
        </button>
        {isLast ? (
          <button
            type="button"
            onClick={() => onPreview?.()}
            className="min-h-[48px] flex-1 rounded-xl bg-cvteal-600 px-5 text-sm font-bold text-white shadow-sm transition hover:bg-cvteal-700"
          >
            {isAr ? 'عاين سيرتك ←' : 'Preview your CV →'}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setStepIdx((i) => Math.min(steps.length - 1, i + 1))}
            className="min-h-[48px] flex-1 rounded-xl bg-cvteal-600 px-5 text-sm font-bold text-white shadow-sm transition hover:bg-cvteal-700"
          >
            {isAr ? 'تالي ←' : 'Next →'}
          </button>
        )}
      </div>
    </div>
  );
}

function ReviewStep({ isAr, onPreview }: { isAr: boolean; onPreview?: () => void }) {
  return (
    <div className="rounded-2xl border border-cvteal-200 bg-cvteal-50 p-5 text-center dark:border-cvteal-900/50 dark:bg-cvteal-950/20">
      <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-cvteal-600 text-2xl text-white">
        ✓
      </div>
      <h3 className="text-base font-extrabold text-foreground">
        {isAr ? 'سيرتك الذاتية جاهزة! 🎉' : 'Your CV is ready! 🎉'}
      </h3>
      <p className="mx-auto mt-1.5 max-w-sm text-sm leading-relaxed text-muted-foreground">
        {isAr
          ? 'عاين الشكل النهائي، وبعدها اضغط زر التحميل ⬇ في الشريط العلوي لتنزيل الـ PDF.'
          : 'Preview the final result, then tap the Download ⬇ button in the top bar to get your PDF.'}
      </p>
      <button
        type="button"
        onClick={() => onPreview?.()}
        className="mt-4 min-h-[48px] w-full rounded-xl bg-cvteal-600 px-5 text-sm font-bold text-white shadow-sm transition hover:bg-cvteal-700"
      >
        {isAr ? 'عاين سيرتك الآن' : 'Preview your CV now'}
      </button>
    </div>
  );
}
