'use client';

/**
 * Public client-side hook for the cv-v2 template catalog.
 *
 * Loads the merged catalog (BUILTIN_TEMPLATE_DEFAULTS + Firestore
 * overrides + admin-authored customs) from /api/cv-v2/template-meta.
 * One shared hook so /cv-v2/my-cvs, the editor's TemplatesPanel, the
 * StartWizard, and CvCard all show the same names / palettes for every
 * template — including admin-authored customs.
 *
 * Falls back to BUILTIN_TEMPLATE_DEFAULTS if the API is unreachable so
 * the surface never appears empty.
 */

import { useEffect, useState } from 'react';
import {
  BUILTIN_TEMPLATE_DEFAULTS,
  type TemplateMeta,
} from './template-catalog';

let cached: TemplateMeta[] | null = null;
let inflight: Promise<TemplateMeta[]> | null = null;

async function fetchCatalogOnce(): Promise<TemplateMeta[]> {
  if (cached) return cached;
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      // Server sends `Cache-Control: public, max-age=60` — honour it so the
      // browser/HTTP cache can satisfy re-navigations between
      // /cv-v2/my-cvs ↔ /editor ↔ /templates without re-hitting the network.
      // The module-level `cached` still dedupes within a single page.
      const res = await fetch('/api/cv-v2/template-meta');
      const d = await res.json();
      if (res.ok && Array.isArray(d.catalog)) {
        cached = d.catalog as TemplateMeta[];
        return cached;
      }
      console.warn('[catalog] API returned non-OK', { status: res.status });
    } catch (e) {
      console.warn('[catalog] fetch failed', e);
    }
    // Fall back to shipped defaults so the UI is never blank.
    cached = BUILTIN_TEMPLATE_DEFAULTS.map((t) => ({ ...t }));
    return cached;
  })();
  return inflight;
}

/**
 * useTemplateCatalog — returns the merged catalog, loading once per page
 * lifecycle. Returns BUILTIN_TEMPLATE_DEFAULTS synchronously on first
 * mount so the initial render isn't empty.
 */
export function useTemplateCatalog(): TemplateMeta[] {
  const [catalog, setCatalog] = useState<TemplateMeta[]>(
    cached ?? BUILTIN_TEMPLATE_DEFAULTS,
  );
  useEffect(() => {
    let alive = true;
    fetchCatalogOnce().then((c) => {
      if (alive) setCatalog(c);
    });
    return () => {
      alive = false;
    };
  }, []);
  return catalog;
}

/**
 * Invalidate the in-memory catalog cache. Call after admin save/delete so
 * subsequent reads hit the API again.
 */
export function invalidateTemplateCatalog(): void {
  cached = null;
  inflight = null;
}
