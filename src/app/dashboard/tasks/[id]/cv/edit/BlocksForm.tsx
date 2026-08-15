'use client';

/**
 * BlocksForm — the main editor surface, replacing the old separate
 * ProfileForm + SectionsForm + BlockList. Renders the document's blocks as
 * a single vertical list of cards. Each card is both the section's display
 * label AND its inline editor — what's in the card is what's in the PDF.
 *
 * Each section collapses to a single title row (Jobseeker pattern); expand
 * to edit. Drag to reorder, kebab menu to hide/remove. At the bottom: a row
 * of "+ section" chips for every optional section not yet added.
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

export function BlocksForm() {
  const language = useEditor((s) => s.language);
  const isAr = language === 'ar';
  const blocks = useEditor((s) => s.document.blocks);
  const reorderBlocks = useEditor((s) => s.reorderBlocks);
  const autoArrangeBlocks = useEditor((s) => s.autoArrangeBlocks);
  const addBlock = useEditor((s) => s.addBlock);
  // Transient "✓ arranged" confirmation after the auto-arrange button.
  const [arranged, setArranged] = useState(false);
  const handleAutoArrange = () => {
    autoArrangeBlocks();
    setArranged(true);
    window.setTimeout(() => setArranged(false), 1800);
  };

  // Phase 34 — separate Touch sensor with a long-press activation so a tap
  // on the drag handle on mobile still starts a drag, but accidental swipes
  // while scrolling the form don't hijack it.
  // useSensors returns a stable reference per-call but the underlying useSensor
  // entries are recreated each render with fresh option objects; memoising the
  // configs prevents @dnd-kit's `useEffect` deps inside DndContext from
  // thrashing on every editor keystroke.
  const pointerConfig = useMemo(() => ({ activationConstraint: { distance: 4 } }), []);
  const touchConfig = useMemo(() => ({ activationConstraint: { delay: 200, tolerance: 5 } }), []);
  const keyboardConfig = useMemo(() => ({ coordinateGetter: sortableKeyboardCoordinates }), []);
  const sensors = useSensors(
    useSensor(PointerSensor, pointerConfig),
    useSensor(TouchSensor, touchConfig),
    useSensor(KeyboardSensor, keyboardConfig),
  );

  // @dnd-kit's accessibility layer generates the drag-handle `aria-describedby`
  // ("DndDescribedBy-{n}") from an internal counter that advances differently
  // during the server render vs the client's (StrictMode) render, so every
  // handle hydrates with a mismatched attribute ("won't be patched up"). The
  // editor is an auth-gated client tool with zero SSR/SEO value, so the correct
  // fix is to not server-render the sortable tree at all: render a stable
  // skeleton on the server + first client paint, then the real DnD list once
  // mounted. SSR and first CSR are now byte-identical → no hydration mismatch.
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- mount guard
    setMounted(true);
  }, []);

  const orderedBlocks = [...blocks].sort((a, b) => a.order - b.order);
  const blockIds = orderedBlocks.map((b) => b.id);

  // Optional sections not yet in the document → offered as add-chips, exactly
  // like Jobseeker's "+ Career objective / + Courses / …" row. Repeatable
  // layout blocks (custom-text, spacer, divider) stay offered even once present,
  // so a user can add several custom sections each with its own title.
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
    const oldIndex = blockIds.indexOf(String(active.id));
    const newIndex = blockIds.indexOf(String(over.id));
    if (oldIndex === -1 || newIndex === -1) return;
    reorderBlocks(arrayMove(blockIds, oldIndex, newIndex));
  }

  if (!mounted) {
    // SSR + first client paint: stable, dnd-free skeleton (one row per block).
    return (
      <div className="space-y-3">
        {orderedBlocks.map((b) => (
          <div
            key={b.id}
            className="h-12 animate-pulse rounded-lg border border-border bg-muted/40"
          />
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Auto-arrange — reorders sections into a recruiter-sensible sequence
          that adapts to the CV's data (empty sections sink; the strongest of
          experience/education/projects leads). NOT an AI call — instant, free,
          and undoable. Shown once there are enough sections to bother. */}
      {orderedBlocks.length >= 3 && (
        <div className="flex items-center justify-end">
          <button
            type="button"
            onClick={handleAutoArrange}
            aria-live="polite"
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
              arranged
                ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-500/50 dark:bg-emerald-900/30 dark:text-emerald-300'
                : 'border-cvteal-300 bg-cvteal-50 text-cvteal-700 hover:bg-cvteal-100 dark:border-cvteal-500/50 dark:bg-cvteal-900/25 dark:text-cvteal-300 dark:hover:bg-cvteal-900/45'
            }`}
            title={isAr ? 'رتّب الأقسام حسب بيانات سيرتك' : 'Order sections by your CV data'}
          >
            {arranged ? (
              <>
                <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M20 6 9 17l-5-5" />
                </svg>
                {isAr ? 'تم الترتيب' : 'Arranged'}
              </>
            ) : (
              <>
                <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M3 6h11M3 12h8M3 18h5" />
                  <path d="m18 9 3 3-3 3" />
                  <path d="M21 12h-7" />
                </svg>
                {isAr ? 'رتّب الأقسام تلقائياً' : 'Auto-arrange sections'}
              </>
            )}
          </button>
        </div>
      )}
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext items={blockIds} strategy={verticalListSortingStrategy}>
          {orderedBlocks.map((b, i) => (
            <div key={b.id} className="animate-fade-in" style={{ animationDelay: `${Math.min(i, 10) * 30}ms` }}>
              <BlockCard block={b} />
            </div>
          ))}
        </SortableContext>
      </DndContext>

      {/* Add-section chips — every optional section not yet in the document */}
      {addableBlocks.length > 0 && (
        <div className="pt-3">
          <p className="mb-2 text-xs font-medium text-muted-foreground">
            {language === 'ar' ? 'إضافة أقسام أخرى' : 'Add more sections'}
          </p>
          <div className="flex flex-wrap gap-2">
            {addableBlocks.map((m) => (
              <button
                key={m.type}
                type="button"
                onClick={() => addBlock(m.type)}
                className="flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 text-xs font-semibold text-foreground/80 transition hover:border-cvteal-400 hover:bg-cvteal-50 hover:text-cvteal-700 dark:hover:bg-cvteal-900/20 dark:hover:text-cvteal-300"
              >
                <PlusIcon className="h-3.5 w-3.5" />
                {m.label[language]}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
