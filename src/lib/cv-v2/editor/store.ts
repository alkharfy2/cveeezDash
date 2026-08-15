/**
 * Editor Zustand store — single source of truth for the cveeez 2.0 editor.
 *
 * State:
 *   profile        Profile JSON (the user's data)
 *   document       Document JSON (preset + theme + blocks for the current CV)
 *   language       Active render language (ar | en)
 *
 * Actions:
 *   - loadPreset(presetId): replaces document with a starter preset
 *   - addBlock, removeBlock, toggleBlockVisibility, moveBlock
 *   - updateProfile / patchProfile partial updates
 *   - updateDocumentTheme, setLanguage
 *
 * Persistence:
 *   - Editor state is mirrored to localStorage under key 'cv-v2/editor-state'
 *   - Restored on next mount (so unsaved drafts survive reloads)
 *
 * This is Phase 4 v1. Phase 5 will replace localStorage with Firestore sync.
 */

'use client';

import { create } from 'zustand';
import { temporal } from 'zundo';
import type { Profile, Document, Block, BlockType, Theme } from '../schema';
import { applyExtendedOps, type CommandOp } from '../ai/command-ops';
import { emptyProfile } from '../fixtures/empty-profile';
import { normalizeProfileArrays } from '../document-content';
import { computeArrangedOrder } from './auto-arrange';
import { getPreset } from '../presets';
import type { PresetId } from '../schema';
import { isBuiltinPreset } from '../schema/document';
import { resolveTemplateRecipe, type TemplateMeta } from '../template-catalog';

// Per-owner localStorage keys. The legacy GLOBAL key leaked one account's
// unsaved draft into ANY other account opened in the same browser (privacy
// bug A2). Anonymous drafts live under ':anon'; a signed-in user's local
// backup lives under ':<uid>' and is never read by a different uid.
const LS_PREFIX = 'cv-v2/editor-state';
const LEGACY_LS_KEY = 'cv-v2/editor-state';
function lsKeyFor(ownerUid: string | null): string {
  return `${LS_PREFIX}:${ownerUid ?? 'anon'}`;
}

/**
 * Stable, deterministic empty profile for the bootstrap initial state.
 * emptyProfile() stamps `new Date()` which differs between the SSR render
 * and the first client render → React hydration mismatch. Freezing the
 * timestamps keeps SSR and client byte-identical.
 */
const STABLE_TS = '1970-01-01T00:00:00.000Z';
function stableEmptyProfile(): Profile {
  return { ...emptyProfile('local'), createdAt: STABLE_TS, updatedAt: STABLE_TS };
}

interface EditorState {
  profile: Profile;
  document: Document;
  language: 'ar' | 'en';
  /** The account this draft belongs to (null = anonymous). Drives the
   *  localStorage key so drafts never cross accounts. Not user content. */
  ownerUid: string | null;
  /**
   * ATS Mode flag — per-session UI state, not persisted to Firestore.
   * When true, the live preview + PDF export revert visual-only
   * renderings (skill bars, donut charts, QR codes) to their plain-text
   * equivalents so applicant tracking systems can parse the data.
   * Toggled from the editor toolbar.
   */
  atsMode: boolean;
  /**
   * Latest JD-match output — the matched + missing keywords for the job
   * description the user pasted. When set, the LivePreview shows an at-a-glance
   * matched/missing scorecard, the AtsMatchPanel lists the terms, and the ATS
   * keyword-coverage rule scores real coverage against this JD (re-tested live
   * against the current CV text). Cleared when the user dismisses the scorecard
   * or runs a fresh analysis. (Per-bullet inline highlighting of matched terms
   * in the rendered CV is not implemented — the scorecard + ATS fix cover it.)
   */
  jdHighlight: {
    matched: string[];
    missing: string[];
  } | null;
}

interface EditorActions {
  /** Swap the document's design to a preset/custom template, preserving the
   *  doc's identity + language + slug. Resolves `true` when applied, `false`
   *  when the custom-template fetch failed or the resolution went stale
   *  (superseded pick / document switched) — so the picker can react instead
   *  of silently closing. Built-ins resolve true synchronously-ish. */
  loadPreset: (id: PresetId) => Promise<boolean>;
  setLanguage: (lang: 'ar' | 'en') => void;
  setAtsMode: (on: boolean) => void;
  setJdHighlight: (h: { matched: string[]; missing: string[] } | null) => void;
  updateProfile: (patch: Partial<Profile>) => void;
  updateContact: (patch: Partial<Profile['contact']>) => void;
  updateGcc: (patch: Partial<Profile['gcc']>) => void;
  setProfileField: <K extends keyof Profile>(field: K, value: Profile[K]) => void;
  setTheme: (theme: Partial<Theme>) => void;
  setDocumentField: <K extends keyof Document>(field: K, value: Document[K]) => void;
  addBlock: (type: BlockType) => void;
  removeBlock: (blockId: string) => void;
  toggleBlockVisibility: (blockId: string) => void;
  /** Functional, per-block patch — reads the LATEST blocks from store state
   *  (not a captured selector) so rapid edits to QR/custom-text/etc. can't lose
   *  one another. Shallow-merges `patch` onto the matched block. */
  updateBlock: (blockId: string, patch: Partial<Block>) => void;
  /** Functional, per-block STYLE patch — shallow-merges onto block.style. */
  updateBlockStyle: (blockId: string, stylePatch: Partial<Block['style']>) => void;
  reorderBlocks: (orderedIds: string[]) => void;
  /** Reorder blocks into a recruiter-sensible, data-adaptive sequence (empty
   *  sections sink, the richest lead section leads). One undoable step. */
  autoArrangeBlocks: () => void;
  setOwnerUid: (uid: string | null) => void;
  reset: () => void;
  applyEnrichment: (patch: EnrichmentPatch) => void;
  /** Apply an accepted batch of conversational-editor operations to the
   *  profile as ONE undoable step. Ops targeting a now-missing id are skipped
   *  (never mutate the wrong item). See lib/cv-v2/ai/command-ops.ts. */
  applyCommandEdits: (ops: CommandOp[]) => void;
}

/**
 * Partial patch produced by EnrichPanel after the user accepted some sections
 * of an `EnrichOutput`. Each field is optional — undefined means "user
 * rejected this section". The bullet rewrites use `experienceId + index` to
 * locate the responsibility (responsibilities are bilingual strings without
 * their own id in our schema). Skills get appended, not replaced.
 */
export interface EnrichmentPatch {
  summary?: { en: string; ar: string };
  bullets?: Array<{ experienceId: string; index: number; en: string; ar: string }>;
  appendSkills?: Array<{ en: string; ar: string; level: 'beginner' | 'intermediate' | 'advanced' | 'expert' | 'none' }>;
}

type EditorStore = EditorState & EditorActions;

/**
 * Force the throttled zundo history wrapper to commit its pending snapshot
 * NOW instead of waiting out the 250ms debounce. Set by the temporal
 * handleSet wrapper below; called by STRUCTURAL actions (addBlock,
 * removeBlock, moveBlock, …) so two fast structural edits each land as their
 * own undo step instead of collapsing into one. Null until the wrapper runs
 * once. No-op when there's nothing pending. */
let flushHistory: (() => void) | null = null;

/**
 * Cancel the throttled zundo wrapper's PENDING snapshot (timer + queued
 * state) without committing it. Set by the temporal handleSet wrapper below;
 * called by clearUndoHistory() so an authoritative load (Firestore hydration,
 * version restore, reset, anon-draft restore) can't leak the PRE-load state
 * into pastStates ~250ms later — undo right after load would otherwise
 * restore (and re-persist) the pre-hydration skeleton over real data. */
let cancelPendingHistory: (() => void) | null = null;

/** Monotonic token sequencing loadPreset's async custom-template path — a
 *  slow catalog response must never restyle a LATER pick (last call wins). */
let loadPresetSeq = 0;

function newBlockId(type: BlockType): string {
  return `${type}-${Date.now().toString(36)}`;
}

function newId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

/**
 * Merge a bilingual patch onto an existing value — an empty incoming side
 * keeps the existing text, so a patch that filled only one language never
 * wipes the user's other-language text. Shared by applyEnrichment and
 * applyCommandEdits (same semantics for every AI-produced update).
 */
function mergeBilingual(
  cur: { en: string; ar: string },
  next: { en: string; ar: string } | undefined,
): { en: string; ar: string } {
  return next ? { en: next.en || cur.en, ar: next.ar || cur.ar } : cur;
}

/**
 * Mint a fresh, unique Firestore document id for a NEW CV. Presets ship a
 * STATIC id ('preset-<name>') — persisting that verbatim made every new CV
 * save to the same Firestore doc and silently overwrite each other. Mirrors
 * the `cv-...` scheme used by duplicateDocument().
 */
function newDocId(): string {
  return `cv-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** Drop the editor's undo/redo (zundo) history. Call after any AUTHORITATIVE
 *  state load (Firestore hydration, reset, version restore) so undo can't
 *  resurrect a different CV's (or account's) data and re-persist it. */
export function clearUndoHistory() {
  try {
    // Drop the debounced wrapper's queued snapshot FIRST — clear() alone can't
    // stop the 250ms timer from pushing the pre-load state afterwards.
    cancelPendingHistory?.();
    useEditor.temporal.getState().clear();
  } catch {
    /* temporal not ready — ignore */
  }
}

/**
 * Backfill possibly-missing array collections on a Profile (older schema).
 * Moved to the pure `document-content` module so the SERVER render/export
 * routes can share it; re-exported here for the store's existing callers.
 */
export { normalizeProfileArrays };

/**
 * Initial state is always "fresh" (a clean preset) so SSR + the first client
 * paint produce identical HTML. The real saved state is then loaded by
 * useHydrateEditor() in a useEffect after mount — no hydration mismatch.
 */
function loadInitialState(): EditorState {
  return makeFreshState();
}

/** Load saved state from localStorage for a specific owner. Returns null if
 *  nothing saved/parseable. */
function loadFromStorage(ownerUid: string | null): EditorState | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(lsKeyFor(ownerUid));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as EditorState;
    if (!parsed.profile || !parsed.document || !parsed.language) return null;
    // Validate SHAPE, not just key presence. A draft written by an older schema
    // can carry undefined arrays that crash the renderers/section editors on
    // mount (CvDocument.blocks.filter, BlocksForm.blocks.map, and the profile
    // section editors all iterate with no Array.isArray guard). document.blocks
    // can't be safely reconstructed → drop the bad draft so it can't crash on
    // every load; profile array collections we default to [] (mirrors the
    // Firestore hydration path's normProfile in sync.ts).
    if (!Array.isArray(parsed.document.blocks)) {
      try { window.localStorage.removeItem(lsKeyFor(ownerUid)); } catch { /* ignore */ }
      return null;
    }
    parsed.profile = normalizeProfileArrays(parsed.profile);
    return parsed;
  } catch {
    // Parse error — fall through to null.
  }
  return null;
}

/**
 * A "fresh" CV starts EMPTY — never SAMPLE_PROFILE. Seeding the sample
 * (Khalid Al-Rashed) into every new CV was bug A1: it persisted to
 * localStorage + Firestore so every saved CV became the demo persona.
 */
function makeFreshState(): EditorState {
  const base = getPreset('classic-professional');
  if (!base) throw new Error('classic-professional preset missing');
  return {
    profile: stableEmptyProfile(),
    // Every new editing session gets its OWN document id. Keep `preset` (the
    // design key) but never persist the preset's static id (data-loss bug #4).
    // Force document.language to match the editor's default render language so
    // the two never start desynced (some presets ship document.language:'en').
    document: { ...base, id: newDocId(), language: 'ar' },
    language: 'ar',
    ownerUid: null,
    // ATS Mode defaults off — visual modes render so users see the
    // designed preview first. Users opt in via the toolbar toggle when
    // they're about to submit to a system that needs strict parsing.
    atsMode: false,
    // JD highlight cleared until the user pastes a JD into AtsMatchPanel.
    jdHighlight: null,
  };
}

/** Fresh Document (new minted id, default preset) for a brand-new editing
 *  target. Used by useFirestoreSync so a signed-in no-?id visit NEVER adopts
 *  a stale anonymous draft's document (which would converge every visit onto
 *  the same Firestore doc and overwrite it forever).
 *
 *  Stamps createdAt/updatedAt NOW: makeFreshState spreads a PRESET constant,
 *  whose frozen createdAt would otherwise be inherited verbatim — so every CV
 *  created through the editor claimed the preset's authoring date and sorted
 *  wrongly under "Newest" in My CVs. Safe to stamp here (unlike in
 *  makeFreshState, which must stay deterministic for SSR hydration). */
export function makeFreshDocument(): Document {
  const now = new Date().toISOString();
  return { ...makeFreshState().document, createdAt: now, updatedAt: now };
}

/** Remove the anonymous guest draft (`:anon` key). Called after a signed-in
 *  hydration completes so a leftover guest draft can't keep re-seeding every
 *  future no-?id visit. Best-effort; never throws. */
export function clearAnonLocalDraft() {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(lsKeyFor(null));
  } catch {
    /* ignore */
  }
}

// ── Crash-recovery mirror (signed-in) ───────────────────────────────────────
// The localStorage snapshot doubles as a crash/offline recovery buffer: if a
// signed-in user edits and the Firestore save fails (network drop / tab crash)
// before reload, the unsaved edits would otherwise be lost (Firestore is
// authoritative on hydration). We persist two extra flags so a reload can tell a
// genuinely-unsaved local draft (recover) from a stale one (discard):
//   - dirty: there are local edits not yet confirmed saved to Firestore.
//   - baseUpdatedAt: the SERVER document.updatedAt the local edits descend from.
// On reload we only prefer the local draft when it is the SAME doc, dirty, AND
// descends from the exact server version we just loaded — so a newer version
// saved on another device can never be clobbered.
let localDirty = false;
let localBaseUpdatedAt: string | null = null;
// SECURITY (2026-06-30): the PROFILE is a SEPARATE Firestore doc, shared across
// all of the user's CVs, with its OWN updatedAt. Tracking only the document
// base let a stale local profile pass the recovery check and clobber a newer
// profile saved on another device. This independent profile base guards it.
let localBaseProfileUpdatedAt: string | null = null;

interface PersistedSnapshot {
  profile: Profile;
  document: Document;
  language: 'ar' | 'en';
  ownerUid: string | null;
  meta?: { dirty?: boolean; baseUpdatedAt?: string | null; baseProfileUpdatedAt?: string | null };
}

function writeSnapshot(
  state: EditorState,
  dirty: boolean,
  base: string | null,
  profileBase: string | null,
) {
  if (typeof window === 'undefined') return;
  // Never cache a pristine preset skeleton as if it were a user CV — its
  // static 'preset-*' id would later collide on save (bug #6). makeFreshState
  // now mints a real id, so this is defensive.
  if (state.document.id.startsWith('preset-')) return;
  try {
    window.localStorage.setItem(
      lsKeyFor(state.ownerUid),
      JSON.stringify({
        profile: state.profile,
        document: state.document,
        language: state.language,
        ownerUid: state.ownerUid,
        meta: { dirty, baseUpdatedAt: base, baseProfileUpdatedAt: profileBase },
      })
    );
  } catch {
    // Quota or serialization error — silent.
  }
}

function persist(state: EditorState) {
  // Reached only from user-edit actions (hydration uses setState directly), so
  // any persist() means there are now unsynced local edits.
  localDirty = true;
  writeSnapshot(state, true, localBaseUpdatedAt, localBaseProfileUpdatedAt);
}

/** Read the raw persisted snapshot (including the recovery `meta`). */
function loadSnapshotRaw(ownerUid: string | null): PersistedSnapshot | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(lsKeyFor(ownerUid));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedSnapshot;
    if (parsed.profile && parsed.document && parsed.language) return parsed;
  } catch {
    /* ignore */
  }
  return null;
}

/**
 * Called by useFirestoreSync after an AUTHORITATIVE hydration setState.
 * `recovered` = we kept a dirty local draft (it still has unsaved edits) rather
 * than the Firestore copy (clean). `baseUpdatedAt` is always the SERVER version
 * the current state descends from.
 */
export function noteHydrated(
  baseUpdatedAt: string | null,
  recovered: boolean,
  baseProfileUpdatedAt: string | null = null,
): void {
  localBaseUpdatedAt = baseUpdatedAt ?? null;
  localBaseProfileUpdatedAt = baseProfileUpdatedAt ?? null;
  localDirty = recovered;
  writeSnapshot(useEditor.getState(), localDirty, localBaseUpdatedAt, localBaseProfileUpdatedAt);
}

/**
 * Called by useFirestoreSync after a SUCCESSFUL Firestore save. A document save
 * passes the new server document updatedAt (advances the document base); a
 * profile save passes the new server profile updatedAt as the SECOND arg
 * (advances the profile base). Each arg is independent — pass `undefined` to
 * leave that base unchanged (so a document-only save doesn't touch the profile
 * base and vice-versa).
 */
export function markLocalSynced(
  newBaseUpdatedAt?: string | null,
  newProfileBaseUpdatedAt?: string | null,
): void {
  if (newBaseUpdatedAt !== undefined) localBaseUpdatedAt = newBaseUpdatedAt;
  if (newProfileBaseUpdatedAt !== undefined) localBaseProfileUpdatedAt = newProfileBaseUpdatedAt;
  localDirty = false;
  writeSnapshot(useEditor.getState(), false, localBaseUpdatedAt, localBaseProfileUpdatedAt);
}

/**
 * Decide whether to restore the local draft over the just-loaded Firestore doc.
 * Returns the local profile+document ONLY when it's the same doc, has unsaved
 * edits, and descends from this exact server version (never clobbers a newer
 * version saved on another device).
 */
export function recoverLocalDraft(
  ownerUid: string | null,
  loadedDoc: Document,
  loadedProfile: Profile | null,
): { profile: Profile; document: Document } | null {
  const saved = loadSnapshotRaw(ownerUid);
  if (!saved?.meta?.dirty) return null;
  if (saved.document?.id !== loadedDoc.id) return null;
  // Shape guard (F21): the recovery path reads the RAW snapshot (loadSnapshotRaw),
  // which — unlike loadFromStorage — never validated the blocks array. A draft
  // written by an older schema can carry a non-array `blocks` that crashes the
  // renderers on mount (CvDocument.blocks.filter / BlocksForm.blocks.map). Reject
  // a malformed recovered document so hydration falls back to the server copy.
  if (!Array.isArray(saved.document.blocks)) return null;
  // Default any missing profile array collections to [] (mirrors loadFromStorage)
  // so a recovered profile can't throw on a `.length`/`.map`.
  saved.profile = normalizeProfileArrays(saved.profile);
  // DOCUMENT guard: only recover when the local edits descend from the EXACT
  // server document version we just loaded — never clobber a newer document
  // saved on another device.
  if ((saved.meta.baseUpdatedAt ?? null) !== (loadedDoc.updatedAt ?? null)) return null;

  // Documents that own their content (post-2026-07-20) are saved atomically:
  // content and design share ONE version. The document guard above therefore
  // already covers the profile slice, and applying the legacy master-profile
  // guard on top would compare against an unrelated doc's version and wrongly
  // discard the user's recovered text.
  if (loadedDoc.profile) return { profile: saved.profile, document: saved.document };

  // LEGACY documents (no own content) still resolve through the SEPARATE,
  // shared master profile doc, which has its own version: only restore the
  // LOCAL profile when it descends from the exact server profile version we
  // just loaded. If the server profile moved ahead (another device/tab saved
  // it), keep the local DOCUMENT edits but take the SERVER profile — so a stale
  // local profile can never clobber a newer one.
  const profBase = saved.meta.baseProfileUpdatedAt;
  const serverProfileVer = (loadedProfile?.updatedAt as string | undefined) ?? null;
  const profileBaseMatches =
    // Legacy snapshot written before this guard existed (key absent): preserve
    // the prior behavior (trust the local profile) so a single-device user's
    // unsaved edit isn't dropped in the one-time post-deploy window.
    profBase === undefined ? true : profBase === serverProfileVer;
  const profile = profileBaseMatches ? saved.profile : (loadedProfile ?? saved.profile);
  return { profile, document: saved.document };
}

/**
 * Drop the cached localStorage draft for a given account IF it holds the
 * just-deleted document — so a deleted CV doesn't linger and re-surface (or
 * get re-saved) the next time the editor mounts. Called from the My CVs
 * delete path. No-op when the cached draft is a different (still-valid) CV.
 */
export function clearLocalDraftForDoc(ownerUid: string | null, docId: string) {
  if (typeof window === 'undefined') return;
  try {
    const saved = loadFromStorage(ownerUid);
    if (saved?.document?.id === docId) {
      window.localStorage.removeItem(lsKeyFor(ownerUid));
    }
  } catch {
    /* ignore */
  }
}

/**
 * Migrate an anonymous guest draft (`:anon` key) into a freshly signed-up
 * user's per-account slot (`:<uid>` key), and remove the anon copy.
 *
 * Called once at signup completion by useFirestoreSync, BEFORE it falls
 * back to emptyProfile() for a brand-new account. Returns the parsed
 * draft if one was found + migrated; null otherwise.
 *
 * Why this exists: without it, a guest who spends 30 minutes building a
 * CV and then signs up has their work overwritten by the editor's
 * default empty profile during the Firestore-sync hydration step. The
 * GuestBanner promises "your work moves with you" — this is what makes
 * that promise true.
 *
 * Safe to call when the user already has a Firestore profile: the
 * caller decides whether to honor the migrated draft. We never call
 * this when the user-key already has a real saved draft (the
 * `replaceExisting=false` check below). Best-effort; never throws.
 */
export function migrateAnonDraftToUser(uid: string, opts: { replaceExisting?: boolean } = {}): EditorState | null {
  if (typeof window === 'undefined') return null;
  if (!uid) return null;
  try {
    const anonRaw = window.localStorage.getItem(lsKeyFor(null));
    if (!anonRaw) return null;
    const userRaw = window.localStorage.getItem(lsKeyFor(uid));
    if (userRaw && !opts.replaceExisting) {
      // The new account already has its own draft in this browser (e.g.
      // they signed out and back in). Leave both keys alone — calling
      // code can still read the anon draft if it explicitly opts in.
      return null;
    }
    const parsed = JSON.parse(anonRaw) as EditorState;
    if (!parsed.profile || !parsed.document || !parsed.language) {
      // Malformed anon entry — nuke it so it doesn't keep haunting.
      window.localStorage.removeItem(lsKeyFor(null));
      return null;
    }
    // Heuristic: if the profile + document are byte-identical to a
    // freshly-bootstrapped editor (empty profile + classic-professional
    // preset), the user opened the page but never typed anything. No
    // need to migrate empty state.
    const fresh = makeFreshState();
    // Compare CONTENT only — makeFreshState() now mints a random document id,
    // so the id must be excluded or an untouched draft never matches.
    const stripId = (d: Document) => ({ ...d, id: '' });
    const freshKey = JSON.stringify({
      profile: fresh.profile,
      document: stripId(fresh.document),
    });
    const draftKey = JSON.stringify({
      profile: parsed.profile,
      document: stripId(parsed.document),
    });
    if (freshKey === draftKey) {
      window.localStorage.removeItem(lsKeyFor(null));
      return null;
    }
    // Re-stamp the ownerUid so subsequent persists go to the user key.
    const migrated: EditorState = { ...parsed, ownerUid: uid };
    window.localStorage.setItem(lsKeyFor(uid), JSON.stringify({
      profile: migrated.profile,
      document: migrated.document,
      language: migrated.language,
      ownerUid: uid,
    }));
    window.localStorage.removeItem(lsKeyFor(null));
    return migrated;
  } catch {
    // Parse / quota / private-browsing — never block signup over a draft.
    return null;
  }
}

/**
 * Wipe every cv-v2 editor draft from localStorage (all owners + the legacy
 * global key). Called on logout so the next session — anonymous or a
 * different account — never inherits the previous user's unsaved draft.
 */
export function clearAllLocalDrafts() {
  if (typeof window === 'undefined') return;
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && (k === LEGACY_LS_KEY || k.startsWith(`${LS_PREFIX}:`))) {
        toRemove.push(k);
      }
    }
    toRemove.forEach((k) => window.localStorage.removeItem(k));
  } catch {
    // Best-effort — silent.
  }
}

export const useEditor = create<EditorStore>()(
  temporal(
    (set, get) => ({
  ...loadInitialState(),

  loadPreset: async (id) => {
    // Switching template must PRESERVE the document's identity (id/userId/
    // title/createdAt/isPublic) and only swap the design (layout/theme/blocks/
    // preset). Replacing the whole document object reset its id to the preset's
    // static id, which silently forked/overwrote the saved CV (bug #5).
    // Also preserved: `language` (a template switch must not flip an Arabic CV
    // to the preset's shipped 'en') and `slug` (a claimed vanity slug would
    // otherwise be dropped by the next merge:false save). Exception: a
    // bilingual side-by-side target adopts 'bilingual', and a doc already
    // 'bilingual' stays 'bilingual'.
    const keepIdentity = (cur: Document, presetLang: Document['language']) => ({
      id: cur.id,
      userId: cur.userId,
      profileId: cur.profileId,
      type: cur.type,
      title: cur.title,
      isPublic: cur.isPublic,
      createdAt: cur.createdAt,
      // A template switch changes the DESIGN, never the content. Presets carry
      // no `profile`, so without this the spread would drop the document's own
      // content from the in-memory object.
      ...(cur.profile !== undefined ? { profile: cur.profile } : {}),
      language:
        presetLang === 'bilingual' || cur.language === 'bilingual'
          ? ('bilingual' as const)
          : cur.language,
      ...(cur.slug !== undefined ? { slug: cur.slug } : {}),
    });
    // Fast path — one of the built-ins shipped in code.
    if (isBuiltinPreset(id)) {
      const preset = getPreset(id);
      if (!preset) return false;
      set((s) => ({
        document: { ...preset, ...keepIdentity(s.document, preset.language), preset: id },
      }));
      persist(get());
      flushHistory?.(); // structural edit → own undo step
      return true;
    }
    // Custom template id — fetch the meta from the public catalog and seed
    // a Document from its recipe (falls back to basePreset if absent).
    // Sequenced via a request token: a slow response must never restyle a
    // LATER pick or a different document (client-side ?id switch).
    const token = ++loadPresetSeq;
    const docIdAtCall = get().document.id;
    try {
      const res = await fetch('/api/cv-v2/template-meta', { cache: 'no-store' });
      const data = await res.json();
      const catalog: TemplateMeta[] = Array.isArray(data?.catalog) ? data.catalog : [];
      const meta = catalog.find((t) => t.id === id);
      const baseDoc = getPreset(meta?.basePreset || 'classic-professional');
      if (!baseDoc) return false;
      // Stale resolution — a newer loadPreset started, or the editor switched
      // documents while this fetch was in flight. Ignore silently.
      if (token !== loadPresetSeq || get().document.id !== docIdAtCall) return false;
      const recipe = resolveTemplateRecipe(meta, baseDoc);
      const presetLang: Document['language'] =
        recipe.layout === 'bilingual-side-by-side' ? 'bilingual' : baseDoc.language;
      set((s) => ({
        document: {
          ...baseDoc,
          ...keepIdentity(s.document, presetLang),
          layout: recipe.layout,
          theme: recipe.theme,
          blocks: recipe.blocks,
          preset: id,
        },
      }));
      persist(get());
      flushHistory?.(); // structural edit → own undo step
      return true;
    } catch {
      // Network/Firestore down → keep current document. The editor stays
      // usable; the caller (templates picker) surfaces the failure.
      return false;
    }
  },

  setLanguage: (lang) => {
    // Also write document.language so the choice is PERSISTED (the Firestore
    // save + My-CVs list/thumbnail + bulk-export PDF all read document.language)
    // and restored on reload. Previously only the transient top-level state was
    // set, so a signed-in user's language toggle was silently lost and the CV was
    // listed/exported in the stale preset default language.
    //
    // BUT: a 'bilingual' document (bilingual-diplomat preset / side-by-side
    // layout) MUST keep document.language === 'bilingual'. The ع/EN toggle here
    // only changes which language leads the *edit form*; collapsing the doc to a
    // single language would silently kill the dual-entry surface (FormFields'
    // isBilingual gate) and the ATS bilingual credit. Preserve the designation.
    set((s) => ({
      language: lang,
      document: {
        ...s.document,
        language: s.document.language === 'bilingual' ? 'bilingual' : lang,
      },
    }));
    persist(get());
  },

  setAtsMode: (on) => {
    // atsMode is per-session UI state; we DON'T persist it so the next
    // editor mount opens with visual mode (the prettier default). If we
    // persisted it, a user who toggled ATS mode last week to test their
    // export would see a flat black-and-white preview on every return.
    set({ atsMode: on });
  },

  setJdHighlight: (h) => {
    // Per-session UI state — not persisted. Cleared when the user
    // closes the JD match panel or starts a fresh analysis.
    set({ jdHighlight: h });
  },

  updateProfile: (patch) => {
    set((s) => ({ profile: { ...s.profile, ...patch } }));
    persist(get());
  },

  updateContact: (patch) => {
    set((s) => ({ profile: { ...s.profile, contact: { ...s.profile.contact, ...patch } } }));
    persist(get());
  },

  updateGcc: (patch) => {
    set((s) => ({ profile: { ...s.profile, gcc: { ...s.profile.gcc, ...patch } } }));
    persist(get());
  },

  setProfileField: (field, value) => {
    set((s) => ({ profile: { ...s.profile, [field]: value } }));
    persist(get());
  },

  setTheme: (themePatch) => {
    set((s) => ({ document: { ...s.document, theme: { ...s.document.theme, ...themePatch } } }));
    persist(get());
  },

  setDocumentField: (field, value) => {
    set((s) => ({ document: { ...s.document, [field]: value } }));
    persist(get());
  },

  addBlock: (type) => {
    const newBlock: Block = {
      id: newBlockId(type),
      type,
      order: get().document.blocks.length,
      column: 'main',
      visible: true,
      style: {},
    };
    // A QR block renders nothing until it has a qrConfig — seed a sensible
    // default (encode a URL, prefilled from the user's portfolio/website/etc.
    // if available) so the block is functional the moment it's added rather
    // than silently invisible.
    if (type === 'qr-code') {
      const c = get().profile.contact;
      const seedUrl = c.portfolio || c.website || c.github || c.linkedin || '';
      newBlock.qrConfig = { encode: 'url', value: seedUrl, size: 'md' };
    }
    set((s) => ({ document: { ...s.document, blocks: [...s.document.blocks, newBlock] } }));
    persist(get());
    flushHistory?.(); // structural edit → own undo step
  },

  removeBlock: (blockId) => {
    set((s) => ({
      document: {
        ...s.document,
        blocks: s.document.blocks
          .filter((b) => b.id !== blockId)
          .map((b, i) => ({ ...b, order: i })),
      },
    }));
    persist(get());
    flushHistory?.(); // structural edit → own undo step
  },

  toggleBlockVisibility: (blockId) => {
    set((s) => ({
      document: {
        ...s.document,
        blocks: s.document.blocks.map((b) =>
          b.id === blockId ? { ...b, visible: !b.visible } : b
        ),
      },
    }));
    persist(get());
  },

  updateBlock: (blockId, patch) => {
    set((s) => ({
      document: {
        ...s.document,
        blocks: s.document.blocks.map((b) =>
          b.id === blockId ? { ...b, ...patch } : b
        ),
      },
    }));
    persist(get());
  },

  updateBlockStyle: (blockId, stylePatch) => {
    set((s) => ({
      document: {
        ...s.document,
        blocks: s.document.blocks.map((b) =>
          b.id === blockId ? { ...b, style: { ...b.style, ...stylePatch } } : b
        ),
      },
    }));
    persist(get());
  },

  reorderBlocks: (orderedIds) => {
    set((s) => {
      const byId = new Map(s.document.blocks.map((b) => [b.id, b]));
      const reordered = orderedIds
        .map((id) => byId.get(id))
        .filter((b): b is Block => Boolean(b))
        .map((b, i) => ({ ...b, order: i }));
      return { document: { ...s.document, blocks: reordered } };
    });
    persist(get());
    flushHistory?.(); // structural edit → own undo step
  },

  autoArrangeBlocks: () => {
    set((s) => {
      const orderedIds = computeArrangedOrder(s.document.blocks, s.profile);
      const byId = new Map(s.document.blocks.map((b) => [b.id, b]));
      const reordered = orderedIds
        .map((id) => byId.get(id))
        .filter((b): b is Block => Boolean(b))
        .map((b, i) => ({ ...b, order: i }));
      return { document: { ...s.document, blocks: reordered } };
    });
    persist(get());
    flushHistory?.(); // one undoable step
  },

  setOwnerUid: (uid) => {
    if (get().ownerUid === uid) return;
    // Record the owner so all subsequent persists are written under the
    // per-account key. We do NOT auto-copy another key's content here —
    // Firestore sync is the authoritative loader for signed-in users.
    set({ ownerUid: uid });
  },

  reset: () => {
    // "Reset editor" blanks the CURRENT CV in place (per the confirm copy:
    // "your current edits will be lost"). Keep the current owner AND the
    // current document identity so Firestore keeps saving to the SAME doc
    // (resetting a ?id= CV must not detach future saves from it — bug #17).
    //
    // PER-DOCUMENT (2026-07-20): this blanks THIS CV only. It used to blank the
    // one global profile every CV read from, so "Reset editor" wiped the user's
    // entire library at once. The reset document deliberately carries NO
    // `profile` key (base.document has none) — the blank content is written
    // into this document alone on the next save.
    const cur = get().document;
    const ownerUid = get().ownerUid;
    const base = makeFreshState();
    const fresh: EditorState = {
      ...base,
      ownerUid,
      document: {
        ...base.document,
        id: cur.id,
        userId: cur.userId,
        profileId: cur.profileId,
        type: cur.type,
        title: cur.title,
        createdAt: cur.createdAt,
        isPublic: cur.isPublic,
        // Keep the claimed vanity slug — stamping the preset skeleton over it
        // would drop it from the next merge:false save.
        ...(cur.slug !== undefined ? { slug: cur.slug } : {}),
      },
    };
    set(fresh);
    clearUndoHistory(); // undo must not bring the cleared content back (bug #16)
    persist(fresh);
  },

  applyEnrichment: (patch) => {
    set((s) => {
      let profile = s.profile;

      if (patch.summary) {
        // Merge, don't overwrite — an empty AI side must never wipe the
        // user's other-language text (same semantics as applyCommandEdits).
        profile = { ...profile, summary: mergeBilingual(profile.summary, patch.summary) };
      }

      if (patch.bullets && patch.bullets.length > 0) {
        // Group accepted bullet rewrites by experience to do a single map
        // per experience (rather than N nested loops). Each entry keys an
        // index → replacement bilingual text.
        const perExp = new Map<string, Map<number, { ar: string; en: string }>>();
        for (const b of patch.bullets) {
          if (!perExp.has(b.experienceId)) perExp.set(b.experienceId, new Map());
          perExp.get(b.experienceId)!.set(b.index, { ar: b.ar, en: b.en });
        }
        profile = {
          ...profile,
          experiences: profile.experiences.map((exp) => {
            const overrides = perExp.get(exp.id);
            if (!overrides) return exp;
            return {
              ...exp,
              responsibilities: exp.responsibilities.map((r, i) => {
                const o = overrides.get(i);
                return o ? mergeBilingual(r, o) : r;
              }),
            };
          }),
        };
      }

      if (patch.appendSkills && patch.appendSkills.length > 0) {
        // Dedupe against existing skills (case-insensitive on EN). New skill
        // ids are minted via newId() so React keys are stable.
        const existing = new Set(
          profile.skills.map((s2) => (s2.name?.en || s2.name?.ar || '').trim().toLowerCase()),
        );
        const additions = patch.appendSkills
          .filter((s2) => !existing.has(s2.en.trim().toLowerCase()))
          .map((s2) => ({
            id: newId(),
            name: { ar: s2.ar, en: s2.en },
            level: s2.level,
          }));
        if (additions.length > 0) {
          profile = { ...profile, skills: [...profile.skills, ...additions] };
        }
      }

      return { profile };
    });
    persist(get());
    flushHistory?.(); // structural edit → own undo step
  },

  applyCommandEdits: (ops) => {
    if (!Array.isArray(ops) || ops.length === 0) return;
    set((s) => {
      let profile = s.profile;
      const blank = { en: '', ar: '' };
      // Shared merge semantics — an empty side keeps the existing text (so a
      // model that filled only one language never wipes the other on UPDATE).
      const merge = mergeBilingual;

      // ── Responsibility index-op pre-pass (correctness) ──────────────────
      // remove_responsibility / replace_responsibility carry the bullet's
      // ORIGINAL index from the snapshot the model saw. Applying them one-by-one
      // in the loop below would let an earlier remove shift the array so a later
      // op hits the wrong bullet (batch of 2+ resp ops = wrong deletes/edits).
      // Resolve them TOGETHER, against each experience's ORIGINAL array, in one
      // pass: apply all replaces by original index, then drop all removed
      // indices. The loop then skips these two op kinds (already applied).
      const respPlan = new Map<
        string,
        { replaces: Map<number, { en: string; ar: string }>; removes: Set<number> }
      >();
      for (const op of ops) {
        if (op.op !== 'replace_responsibility' && op.op !== 'remove_responsibility') continue;
        const plan =
          respPlan.get(op.experienceId) ?? { replaces: new Map(), removes: new Set<number>() };
        if (op.op === 'replace_responsibility') plan.replaces.set(op.index, op.text);
        else plan.removes.add(op.index);
        respPlan.set(op.experienceId, plan);
      }
      if (respPlan.size > 0) {
        profile = {
          ...profile,
          experiences: profile.experiences.map((e) => {
            const plan = respPlan.get(e.id);
            if (!plan) return e;
            const responsibilities = e.responsibilities
              .map((r, i) => (plan.replaces.has(i) ? merge(r, plan.replaces.get(i)) : r))
              .filter((_, i) => !plan.removes.has(i));
            return { ...e, responsibilities };
          }),
        };
      }

      for (const op of ops) {
        switch (op.op) {
          case 'update_summary':
            profile = { ...profile, summary: merge(profile.summary, op.text) };
            break;
          case 'update_job_title':
            profile = { ...profile, jobTitle: merge(profile.jobTitle, op.text) };
            break;
          case 'update_full_name':
            profile = { ...profile, fullName: merge(profile.fullName, op.text) };
            break;
          case 'update_contact':
            // Patch only the provided fields; absent = keep. Values are used
            // verbatim (trimmed) — the model is instructed to echo the user's
            // exact input, never to reformat contact data.
            profile = {
              ...profile,
              contact: {
                ...profile.contact,
                ...(op.email !== undefined ? { email: op.email.trim() } : {}),
                ...(op.phone !== undefined ? { phone: op.phone.trim() } : {}),
                ...(op.linkedin !== undefined ? { linkedin: op.linkedin.trim() } : {}),
                ...(op.website !== undefined ? { website: op.website.trim() } : {}),
                ...(op.location
                  ? { location: merge(profile.contact.location ?? { ...blank }, op.location) }
                  : {}),
              },
            };
            break;
          case 'add_experience':
            profile = {
              ...profile,
              experiences: [
                ...profile.experiences,
                {
                  id: newId(),
                  jobTitle: { en: op.jobTitle.en, ar: op.jobTitle.ar },
                  company: op.company ? { en: op.company.en, ar: op.company.ar } : { ...blank },
                  location: { ...blank },
                  startDate: op.startDate || '',
                  endDate: op.endDate || '',
                  isCurrent: op.isCurrent ?? false,
                  responsibilities: (op.responsibilities ?? []).map((r) => ({ en: r.en, ar: r.ar })),
                },
              ],
            };
            break;
          case 'remove_experience':
            profile = { ...profile, experiences: profile.experiences.filter((e) => e.id !== op.targetId) };
            break;
          case 'update_experience':
            profile = {
              ...profile,
              experiences: profile.experiences.map((e) =>
                e.id === op.targetId
                  ? {
                      ...e,
                      jobTitle: merge(e.jobTitle, op.jobTitle),
                      company: merge(e.company, op.company),
                      startDate: op.startDate ?? e.startDate,
                      endDate: op.endDate ?? e.endDate,
                      isCurrent: op.isCurrent ?? e.isCurrent,
                    }
                  : e,
              ),
            };
            break;
          case 'add_responsibility':
            profile = {
              ...profile,
              experiences: profile.experiences.map((e) =>
                e.id === op.experienceId
                  ? { ...e, responsibilities: [...e.responsibilities, { en: op.text.en, ar: op.text.ar }] }
                  : e,
              ),
            };
            break;
          // remove_responsibility + replace_responsibility are resolved in the
          // index-op pre-pass above (against the original array) so multi-op
          // batches can't shift each other's indices. No-op here.
          case 'remove_responsibility':
          case 'replace_responsibility':
            break;
          case 'add_skill': {
            const key = (op.name.en || op.name.ar).trim().toLowerCase();
            const exists = profile.skills.some(
              (sk) => (sk.name.en || sk.name.ar).trim().toLowerCase() === key,
            );
            if (key && !exists) {
              profile = {
                ...profile,
                skills: [
                  ...profile.skills,
                  { id: newId(), name: { en: op.name.en, ar: op.name.ar }, level: op.level ?? 'none' },
                ],
              };
            }
            break;
          }
          case 'remove_skill':
            profile = { ...profile, skills: profile.skills.filter((sk) => sk.id !== op.targetId) };
            break;
          case 'update_skill':
            profile = {
              ...profile,
              skills: profile.skills.map((sk) =>
                sk.id === op.targetId
                  ? {
                      ...sk,
                      name: merge(sk.name, op.name),
                      level: op.level ?? sk.level,
                    }
                  : sk,
              ),
            };
            break;
          case 'add_education':
            profile = {
              ...profile,
              education: [
                ...profile.education,
                {
                  id: newId(),
                  degree: { en: op.degree.en, ar: op.degree.ar },
                  institution: op.institution ? { en: op.institution.en, ar: op.institution.ar } : { ...blank },
                  fieldOfStudy: { ...blank },
                  startDate: op.startDate || '',
                  endDate: op.endDate || '',
                  gpa: op.gpa || '',
                  description: { ...blank },
                },
              ],
            };
            break;
          case 'remove_education':
            profile = { ...profile, education: profile.education.filter((ed) => ed.id !== op.targetId) };
            break;
          case 'update_education':
            profile = {
              ...profile,
              education: profile.education.map((ed) =>
                ed.id === op.targetId
                  ? {
                      ...ed,
                      degree: merge(ed.degree, op.degree),
                      institution: merge(ed.institution ?? { ...blank }, op.institution),
                      fieldOfStudy: merge(ed.fieldOfStudy ?? { ...blank }, op.fieldOfStudy),
                      startDate: op.startDate ?? ed.startDate,
                      endDate: op.endDate ?? ed.endDate,
                      gpa: op.gpa ?? ed.gpa,
                    }
                  : ed,
              ),
            };
            break;
          case 'add_language':
            profile = {
              ...profile,
              languages: [
                ...profile.languages,
                {
                  id: newId(),
                  name: { en: op.name.en, ar: op.name.ar },
                  proficiency: op.proficiency ? { en: op.proficiency.en, ar: op.proficiency.ar } : { ...blank },
                },
              ],
            };
            break;
          case 'remove_language':
            profile = { ...profile, languages: profile.languages.filter((l) => l.id !== op.targetId) };
            break;
          case 'update_language':
            profile = {
              ...profile,
              languages: profile.languages.map((l) =>
                l.id === op.targetId
                  ? {
                      ...l,
                      name: merge(l.name, op.name),
                      proficiency: merge(l.proficiency ?? { ...blank }, op.proficiency),
                    }
                  : l,
              ),
            };
            break;
        }
      }
      // Extended-section ops (certifications/projects/courses/awards/volunteer/
      // interests) are handled by the pure helper — it ignores the op kinds the
      // switch above already applied.
      profile = applyExtendedOps(profile, ops).profile;
      return { profile };
    });
    persist(get());
    flushHistory?.(); // whole command = one undo step
  },
    }),
    {
      // Track only the user-visible content; ignore transient UI like selection.
      partialize: (state) => ({
        profile: state.profile,
        document: state.document,
        language: state.language,
      }),
      // Keep the last 50 history entries — plenty for a CV editing session,
      // and bounded so memory stays modest.
      limit: 50,
      // Don't snapshot during a typing burst — wait until the user pauses.
      // We rely on Zustand's set merging, so this just throttles snapshots.
      // STRUCTURAL edits (add/remove/move/reorder/loadPreset/applyEnrichment)
      // call flushHistory() right after they mutate so each lands as its OWN
      // undo step — without the flush, two fast structural edits within the
      // 250ms window would collapse into a single undo step.
      handleSet: (handleSet) => {
        let timer: ReturnType<typeof setTimeout> | null = null;
        // The latest state queued by the debounce — committed either when the
        // timer fires or when flushHistory() is invoked, whichever comes first.
        let pending: Parameters<typeof handleSet>[0] | null = null;
        flushHistory = () => {
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
          if (pending !== null) {
            const toCommit = pending;
            pending = null;
            handleSet(toCommit);
          }
        };
        // Drop the queued snapshot WITHOUT committing it — used by
        // clearUndoHistory() so authoritative loads can't leak the pre-load
        // state into pastStates after the debounce fires.
        cancelPendingHistory = () => {
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
          pending = null;
        };
        return (state) => {
          pending = state;
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => {
            timer = null;
            if (pending !== null) {
              const toCommit = pending;
              pending = null;
              handleSet(toCommit);
            }
          }, 250);
        };
      },
    },
  ),
);

/**
 * Hook to hydrate the editor from localStorage on the client AFTER mount.
 * Call once at the top of the editor page. Idempotent — only restores
 * during the first mount; later mounts (e.g. preset switches) keep current state.
 */
export function useHydrateEditor() {
  // Use React.useEffect via require to avoid pulling React into store.ts deps
  // (this module is mostly framework-agnostic apart from this hook).

  const React = require('react') as typeof import('react');
  React.useEffect(() => {
    // Nuke the legacy GLOBAL key — that single shared blob was the
    // cross-account leak (bug A2). Any draft worth keeping is already
    // re-scoped under ':anon' / ':<uid>' or lives in Firestore.
    try {
      window.localStorage.removeItem(LEGACY_LS_KEY);
    } catch {
      /* ignore */
    }
    // On mount we only know the anonymous scope. Restore the anon draft so
    // a logged-out drafting session survives a reload. For signed-in users
    // Firestore sync (useFirestoreSync) is authoritative and overrides this.
    //
    // BUT: when the URL requests a SPECIFIC CV via ?id=<docId>, that Firestore
    // doc is the intended target — do NOT seed the leftover anonymous draft on
    // top of it, or the editor flashes (and can re-save) a CV that "doesn't
    // exist" for this account while the real doc loads.
    let requestedId: string | null = null;
    try {
      requestedId = new URLSearchParams(window.location.search).get('id');
    } catch {
      /* ignore */
    }
    const saved = requestedId ? null : loadFromStorage(null);
    if (saved) {
      useEditor.setState({
        profile: saved.profile,
        document: saved.document,
        language: saved.language,
      });
      // Authoritative restore — drop the (bootstrap-skeleton) undo history so
      // a guest can't undo their restored draft into a blank and have the
      // blank re-persisted over it.
      clearUndoHistory();
    }

    // The wizard-seed prefill that used to live here was removed when we
    // consolidated onto a single signup form (/login). New users arrive
    // in the editor with the same empty profile as everyone else.
  }, []);
}

// Re-export for convenience
export { newId };

/**
 * Hook exposing undo / redo for the editor.
 * Returns { undo, redo, pastCount, futureCount, canUndo, canRedo }.
 */
 
const ReactForUndo = require('react') as typeof import('react');
export function useEditorUndoRedo() {
  const temporalStore = useEditor.temporal;
  const [pastCount, setPastCount] = ReactForUndo.useState(0);
  const [futureCount, setFutureCount] = ReactForUndo.useState(0);
  ReactForUndo.useEffect(() => {
    const update = () => {
      const s = temporalStore.getState();
      setPastCount(s.pastStates.length);
      setFutureCount(s.futureStates.length);
    };
    update();
    return temporalStore.subscribe(update);
  }, [temporalStore]);
  return {
    undo: () => temporalStore.getState().undo(),
    redo: () => temporalStore.getState().redo(),
    clear: () => temporalStore.getState().clear(),
    canUndo: pastCount > 0,
    canRedo: futureCount > 0,
    pastCount,
    futureCount,
  };
}
