/**
 * cv-v2 template-gallery metadata (Admin SDK, server-only).
 *
 * Firestore: /cv-v2-template-meta/{id}
 *   - Built-in presets (id ∈ the 9 PresetIds): store ONLY the admin-edited
 *     fields; they're merged on top of BUILTIN_TEMPLATE_DEFAULTS at read time,
 *     so shipping a new default still flows through unless explicitly overridden.
 *   - Custom templates (id = `custom-<slug>`): the doc is the whole record;
 *     `basePreset` decides which of the 9 layouts the editor loads.
 *
 * Read (getMergedCatalog) is safe to expose publicly — it's just gallery copy.
 * Writes are admin-only (enforced in the API route via verifyAdminAuth).
 */

import { adminDb } from '@/firebase/admin-config';
import { logger } from '@/lib/utils/logger';
import {
  BUILTIN_TEMPLATE_DEFAULTS,
  mergeTemplateMeta,
  type TemplateMeta,
  type TemplateRecipe,
} from '@/lib/cv-v2/template-catalog';
import { AVAILABLE_PRESET_IDS } from '@/lib/cv-v2/presets';
import type { PresetId } from '@/lib/cv-v2/schema';
import { BlockSchema } from '@/lib/cv-v2/schema/block';
import { LayoutSchema, ThemeSchema } from '@/lib/cv-v2/schema/document';
import { z } from 'zod';

/**
 * Server-side recipe validator. Refuses arbitrary block payloads — every
 * block must round-trip through the canonical Block schema. Capped at 60
 * blocks to keep Firestore docs small and prevent runaway admin error.
 */
const RecipeSchema = z
  .object({
    layout: LayoutSchema,
    theme: ThemeSchema,
    blocks: z.array(BlockSchema).max(60),
  })
  .superRefine((data, ctx) => {
    // A template with zero blocks renders an empty page — users picking it
    // would land in an unusable editor. Block at the server so an admin
    // mid-edit can't accidentally publish a broken template.
    if (data.blocks.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'RECIPE_NEEDS_AT_LEAST_ONE_BLOCK',
        path: ['blocks'],
      });
    }
    // Every CV needs a header (name + photo + contact). Without it the
    // resulting Document has no identity — rejecting here is friendlier
    // than letting the user discover the issue inside the editor.
    if (!data.blocks.some((b) => b.type === 'header')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'RECIPE_MUST_INCLUDE_HEADER',
        path: ['blocks'],
      });
    }
  });

const COLL = 'cv-v2-template-meta';
/** Cap version history per template — older entries are pruned. */
const MAX_VERSIONS = 20;

const DEFAULT_BY_ID = new Map(
  BUILTIN_TEMPLATE_DEFAULTS.map((d) => [d.id, d] as const),
);

/** A blank base for a custom template, derived from its chosen layout. */
function customBase(id: string, basePreset: PresetId): TemplateMeta {
  const layoutDefault =
    DEFAULT_BY_ID.get(basePreset) ?? BUILTIN_TEMPLATE_DEFAULTS[0];
  return {
    ...layoutDefault,
    id,
    basePreset,
    builtin: false,
    tagAr: undefined,
    tagEn: undefined,
    nameAr: 'قالب مخصص',
    nameEn: 'Custom template',
    paid: false,
    price: undefined,
    imageArUrl: undefined,
    imageEnUrl: undefined,
    hidden: false,
    order: 100,
  };
}

export interface MergedCatalogOptions {
  /** Admin view also returns hidden entries. */
  includeHidden?: boolean;
}

export async function getMergedCatalog(
  opts: MergedCatalogOptions = {},
): Promise<TemplateMeta[]> {
  const byId = new Map<string, TemplateMeta>(
    BUILTIN_TEMPLATE_DEFAULTS.map((d) => [d.id, { ...d }] as const),
  );

  try {
    const snap = await adminDb.collection(COLL).get();
    snap.forEach((doc) => {
      const data = (doc.data() || {}) as Partial<TemplateMeta>;
      const id = doc.id;
      const def = DEFAULT_BY_ID.get(id);
      if (def) {
        byId.set(id, mergeTemplateMeta(def, data));
      } else {
        const basePreset =
          data.basePreset && AVAILABLE_PRESET_IDS.includes(data.basePreset)
            ? data.basePreset
            : 'classic-professional';
        byId.set(id, mergeTemplateMeta(customBase(id, basePreset), data));
      }
    });
  } catch (e) {
    // Firestore unreachable → fall back to shipped defaults (gallery still works).
    logger.warn('[cv-v2 template-meta] read failed, using defaults', e);
  }

  let list = Array.from(byId.values());
  // Public gallery shows only published, non-hidden templates. Admin
  // (includeHidden) sees drafts/archived too. (#27 — draft templates were
  // leaking into the public gallery because status was never enforced.)
  if (!opts.includeHidden) {
    list = list.filter((t) => !t.hidden && (t.status ?? 'published') === 'published');
  }
  list.sort((a, b) => a.order - b.order || a.nameEn.localeCompare(b.nameEn));
  return list;
}

const SLUG_RE = /^custom-[a-z0-9][a-z0-9-]{1,40}$/;

export async function saveTemplateMeta(
  input: Record<string, unknown>,
  uid: string,
): Promise<TemplateMeta> {
  const id = String(input.id || '').trim();
  if (!id) throw new Error('MISSING_ID');

  const isBuiltin = DEFAULT_BY_ID.has(id);
  if (!isBuiltin && !SLUG_RE.test(id)) {
    throw new Error('INVALID_ID');
  }

  // Whitelist the writable fields; never trust `builtin` from the client.
  const num = (v: unknown) =>
    v === undefined || v === null || v === '' ? undefined : Number(v);
  const patch: Record<string, unknown> = {
    nameAr: input.nameAr,
    nameEn: input.nameEn,
    tagAr: input.tagAr,
    tagEn: input.tagEn,
    descriptionAr: input.descriptionAr,
    descriptionEn: input.descriptionEn,
    suitedForAr: input.suitedForAr,
    suitedForEn: input.suitedForEn,
    paid: Boolean(input.paid),
    price: num(input.price),
    currency: input.currency,
    imageArUrl: input.imageArUrl,
    imageEnUrl: input.imageEnUrl,
    hidden: Boolean(input.hidden),
    order: num(input.order),
  };
  if (!isBuiltin) {
    const bp = String(input.basePreset || 'classic-professional') as PresetId;
    patch.basePreset = AVAILABLE_PRESET_IDS.includes(bp)
      ? bp
      : 'classic-professional';
    patch.builtin = false;
  }

  // documentType — admin sets cv vs cover-letter. Defaults to 'cv'
  // when absent so the 13 existing CV templates stay valid without
  // migration. Reject unknown values (don't pass them through).
  if (input.documentType === 'cv' || input.documentType === 'cover-letter') {
    patch.documentType = input.documentType;
  }

  // vibes — multi-select chips ('bold' | 'creative' | …). Whitelisted to
  // the canonical list so an admin can't sprinkle arbitrary strings into
  // Firestore that the filter UI doesn't recognize.
  const ALLOWED_VIBES = new Set([
    'bold',
    'creative',
    'corporate',
    'elegant',
    'soft',
    'tech',
    'formal',
    'minimal',
  ]);
  if (Array.isArray(input.vibes)) {
    const cleaned = (input.vibes as unknown[])
      .map((v) => String(v).trim().toLowerCase())
      .filter((v) => ALLOWED_VIBES.has(v));
    // Dedupe + cap at 4 chips — keeps card UI predictable.
    patch.vibes = Array.from(new Set(cleaned)).slice(0, 4);
  }

  if (
    input.status === 'draft' ||
    input.status === 'published' ||
    input.status === 'archived'
  ) {
    patch.status = input.status;
  }

  // Every save bumps lastEditedAt — fuels the "recently edited" sort and
  // the "edited 2 days ago" hint shown on each gallery card.
  patch.lastEditedAt = new Date().toISOString();

  // Optional full Document recipe (layout + theme + blocks). Validated
  // server-side — invalid payloads are rejected loudly so an admin can't
  // brick the gallery by saving garbage. Pass `null` to clear an existing
  // recipe and fall the template back to its basePreset.
  if (input.recipe === null) {
    patch.recipe = null;
  } else if (input.recipe !== undefined) {
    const parsed = RecipeSchema.safeParse(input.recipe);
    if (!parsed.success) {
      // Promote the first issue's message to the thrown error so the route
      // can return a useful reason to the admin UI instead of a generic
      // INVALID_RECIPE. The route's catch block uses `e.message` verbatim,
      // and the modal's setErr already concatenates it after "فشل الحفظ:".
      const first = parsed.error.issues[0];
      logger.warn('[cv-v2 template-meta] recipe validation failed', {
        id,
        issues: parsed.error.issues.slice(0, 5),
      });
      throw new Error(first?.message || 'INVALID_RECIPE');
    }
    patch.recipe = parsed.data satisfies TemplateRecipe;
  }

  // Drop undefined so Firestore merge doesn't clobber with nulls.
  Object.keys(patch).forEach((k) => patch[k] === undefined && delete patch[k]);

  patch.updatedAt = new Date().toISOString();
  patch.updatedBy = uid;

  // Snapshot the PRE-save doc into the versions subcollection before
  // overwriting it. Lets admins roll back if they mess up. We keep the
  // last MAX_VERSIONS snapshots; older ones drop off.
  const docRef = adminDb.collection(COLL).doc(id);
  try {
    const before = await docRef.get();
    if (before.exists) {
      await docRef.collection('versions').add({
        snapshot: before.data(),
        savedAt: new Date().toISOString(),
        savedBy: uid,
      });
      // Trim history to MAX_VERSIONS most recent.
      const all = await docRef
        .collection('versions')
        .orderBy('savedAt', 'desc')
        .get();
      if (all.size > MAX_VERSIONS) {
        const batch = adminDb.batch();
        all.docs.slice(MAX_VERSIONS).forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
    }
  } catch (e) {
    // Don't block the save itself if versioning fails — log and continue.
    logger.warn('[cv-v2 template-meta] version snapshot failed', {
      id,
      e: e instanceof Error ? e.message : String(e),
    });
  }

  await docRef.set(patch, { merge: true });
  logger.info('[cv-v2 template-meta] saved', { id, by: uid, builtin: isBuiltin });

  const def = DEFAULT_BY_ID.get(id);
  const base = def ?? customBase(id, (patch.basePreset as PresetId) || 'classic-professional');
  return mergeTemplateMeta(base, patch as Partial<TemplateMeta>);
}

/**
 * Server-authoritative paywall check.
 *
 * The sync `isPaidPreset()` in template-catalog.ts only knows about the 9
 * built-ins shipped in code — that's enough for the editor and gallery
 * (which load the merged catalog client-side). But the render-pdf route
 * runs in Node with only the Document on hand, so it needs a fresh lookup
 * for admin-authored custom templates marked paid.
 *
 * Strategy:
 *   1. Built-ins → use the in-memory PAID_PRESET_IDS (no I/O, the
 *      authoritative shipped default the BUILTIN_TEMPLATE_DEFAULTS comment
 *      promises).
 *   2. Custom ids (`custom-…`) → read the Firestore override and respect
 *      its `paid` flag. Default to `false` if the doc is missing —
 *      consistent with "custom template was deleted ⇒ treat exports as
 *      free" (admins shouldn't delete a paid custom mid-use; that's a
 *      policy concern outside the gate).
 *   3. Anything else (unknown id) → false (fail-open for unknowns, since
 *      the editor wouldn't have a recipe to render anyway).
 */
export async function isPaidPresetServer(
  presetId: string | undefined | null,
): Promise<boolean> {
  if (!presetId) return false;
  const isBuiltin = DEFAULT_BY_ID.has(presetId);
  // Only built-ins and custom-* ids have catalog docs; anything else is free.
  if (!isBuiltin && !presetId.startsWith('custom-')) return false;

  // The shipped default (built-ins only) is one authority for `paid`. The
  // Firestore override doc is the OTHER — an admin can toggle "paid" on a
  // built-in via /cv-v2/admin/templates, and getMergedCatalog already merges
  // that override into the DISPLAYED price. Previously this gate read ONLY the
  // shipped default for built-ins, so an admin who marked a free built-in as
  // paid saw the price in the gallery but the PDF still exported free (display
  // vs enforcement divergence). OR the two so the effective paid flag wins.
  const shippedPaid = isBuiltin ? !!DEFAULT_BY_ID.get(presetId)?.paid : false;
  try {
    const snap = await adminDb.collection(COLL).doc(presetId).get();
    if (!snap.exists) return shippedPaid;
    const overridePaid = !!(snap.data() as { paid?: boolean } | undefined)?.paid;
    return shippedPaid || overridePaid;
  } catch (e) {
    logger.warn('[cv-v2 template-meta] paid-check read failed, using shipped default', {
      presetId,
      e: e instanceof Error ? e.message : String(e),
    });
    // Fail toward the shipped default: a paid built-in stays gated even if the
    // override read fails (never accidentally free a known-paid template).
    return shippedPaid;
  }
}

export interface TemplateVersion {
  id: string;
  savedAt: string;
  savedBy: string;
  /** The doc state at the time of the snapshot (pre-save). */
  snapshot: Partial<TemplateMeta>;
}

/** List version snapshots for a template, newest first. */
export async function listTemplateVersions(
  templateId: string,
): Promise<TemplateVersion[]> {
  const clean = String(templateId || '').trim();
  if (!clean) return [];
  try {
    const snap = await adminDb
      .collection(COLL)
      .doc(clean)
      .collection('versions')
      .orderBy('savedAt', 'desc')
      .limit(MAX_VERSIONS)
      .get();
    return snap.docs.map((d) => {
      const data = d.data() as { snapshot?: Partial<TemplateMeta>; savedAt?: string; savedBy?: string };
      return {
        id: d.id,
        savedAt: data.savedAt || '',
        savedBy: data.savedBy || '',
        snapshot: data.snapshot || {},
      };
    });
  } catch (e) {
    logger.warn('[cv-v2 template-meta] listVersions failed', {
      templateId: clean,
      e: e instanceof Error ? e.message : String(e),
    });
    return [];
  }
}

/**
 * Restore a previous version's snapshot as the current state. Goes
 * through saveTemplateMeta so:
 *   - the restore is itself versioned (a new snapshot is recorded with
 *     the current state right before it gets overwritten)
 *   - the sanitize / validate path runs (a corrupt snapshot from a
 *     pre-validation era won't bypass schema checks)
 */
export async function restoreTemplateVersion(
  templateId: string,
  versionId: string,
  uid: string,
): Promise<TemplateMeta> {
  const ref = adminDb
    .collection(COLL)
    .doc(templateId)
    .collection('versions')
    .doc(versionId);
  const doc = await ref.get();
  if (!doc.exists) throw new Error('VERSION_NOT_FOUND');
  const data = doc.data() as { snapshot?: Partial<TemplateMeta> };
  if (!data.snapshot) throw new Error('VERSION_EMPTY');
  return saveTemplateMeta(
    { ...data.snapshot, id: templateId } as Record<string, unknown>,
    uid,
  );
}

/**
 * Delete a custom template, or reset a built-in back to its shipped defaults
 * (both = remove the override doc).
 */
export async function deleteTemplateMeta(id: string): Promise<void> {
  const clean = String(id || '').trim();
  if (!clean) throw new Error('MISSING_ID');
  if (!DEFAULT_BY_ID.has(clean) && !SLUG_RE.test(clean)) {
    throw new Error('INVALID_ID');
  }
  await adminDb.collection(COLL).doc(clean).delete();
  logger.info('[cv-v2 template-meta] deleted/reset', { id: clean });
}
