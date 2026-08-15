/**
 * Editor persistence — DASHBOARD REWRITE of the site's sync layer.
 *
 * The site's version is 734 lines and is, by its own comments, the most
 * dangerous file in that repo: it manages a per-USER Firestore tree, seeds a
 * "master profile", decides when a browsing session has earned a document, and
 * carries scars from bugs where "one CV's edit rewrote all of them" and
 * "browsing templates minted junk CVs".
 *
 * Almost none of that applies here, and copying it would import the risk
 * without the reason:
 *   - There is no per-user tree. A CV belongs to a TASK, in `cv_documents`.
 *   - There is no master profile to seed. The profile is assembled once from a
 *     WhatsApp conversation.
 *   - The document ALWAYS already exists — «أنشئ الخدمة» creates it before the
 *     editor can be opened — so the whole "may this session mint a document?"
 *     machinery, and the junk-CV bug it was built around, cannot occur.
 *   - The client SDK cannot write here at all; firestore.rules denies it, so
 *     every save goes through an Admin-SDK route that re-authorises the actor
 *     against the task.
 *
 * What IS kept, deliberately, because the failure it prevents is real anywhere:
 *
 *   1. NEVER PERSIST BEFORE HYDRATION. Until the remote document has loaded,
 *      the store holds a blank default. Saving that would overwrite a real CV
 *      with an empty one — the single worst thing this file could do.
 *   2. NEVER PERSIST A DIFFERENT DOCUMENT. If the store's document id is not
 *      the one this hook was asked for, a previous CV is still in memory and
 *      writing it would file one client's CV under another's order.
 *   3. DEBOUNCE, then flush. Typing must not be one request per keystroke.
 *   4. RETRY THE LOAD, don't give up. A failed load that silently leaves a blank
 *      editor is how a moderator overwrites a good CV by accident.
 */

'use client';

import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import { useEditor } from './store';
import { DocumentSchema, type Document as CvDoc } from '../schema';
import { apiFetch } from '@/lib/api-client';

// ── Status stores (same shape the editor's badge already consumes) ──────────

export type SaveStatus = 'idle' | 'pending' | 'saving' | 'saved' | 'error' | 'local-only';

interface SaveStatusStore {
  status: SaveStatus;
  lastSavedAt: number | null;
  /** Surfaced by the badge so a failure says WHY, not just that it happened. */
  errorMessage: string | null;
  /**
   * Consecutive failures. The badge escalates its wording on repeats — one
   * failed save is a blip, four in a row means the moderator should stop typing
   * and copy their work out.
   */
  consecutiveFailures: number;
  setStatus: (s: SaveStatus, errorMessage?: string | null) => void;
}

export const useSaveStatusStore = create<SaveStatusStore>((set) => ({
  status: 'idle',
  lastSavedAt: null,
  errorMessage: null,
  consecutiveFailures: 0,
  setStatus: (status, errorMessage = null) =>
    set((s) => ({
      status,
      errorMessage: status === 'error' ? errorMessage : null,
      lastSavedAt: status === 'saved' ? Date.now() : s.lastSavedAt,
      consecutiveFailures:
        status === 'error' ? s.consecutiveFailures + 1 : status === 'saved' ? 0 : s.consecutiveFailures,
    })),
}));

interface SyncHydrationStore {
  hydrated: boolean;
}
export const useSyncHydrationStore = create<SyncHydrationStore>(() => ({ hydrated: false }));

// ── Module context, mirrored from the store so saveNow() can read it ────────

let ctxDocId: string | null = null;
let ctxHydrated = false;
/** Set while a save is in flight so a flush cannot start a second one. */
let saving = false;

/** Debounce window. Long enough to coalesce typing, short enough that a closed
 *  tab loses at most a sentence. */
const SAVE_DEBOUNCE_MS = 1_500;

/** Load retry backoff — a cold serverless function can lose the first request. */
const LOAD_BACKOFF_MS = [1_000, 3_000, 8_000];

/**
 * Is it safe to write the store's current document to `docId`?
 *
 * Both guards must hold. Either one alone has a failure mode that ends with a
 * client's finished CV replaced by something else.
 */
export function mayPersist(docId: string | null): boolean {
  if (!docId) return false;
  if (!ctxHydrated) return false;
  const inStore = useEditor.getState().document?.id;
  return inStore === docId;
}

async function persist(docId: string): Promise<void> {
  if (saving) return;
  saving = true;
  const { setStatus } = useSaveStatusStore.getState();
  setStatus('saving');
  try {
    const doc = useEditor.getState().document;
    const res = await apiFetch('/api/cv/document', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ docId, document: doc }),
    });
    if (!res.ok) {
      const raw = await res.text().catch(() => '');
      let msg = `فشل الحفظ (${res.status})`;
      try {
        msg = JSON.parse(raw).error || msg;
      } catch {
        /* not JSON — keep the status-code message */
      }
      throw new Error(msg);
    }
    setStatus('saved');
  } catch (e) {
    // 'error', never a silent failure: the badge is the only thing telling a
    // moderator their last ten minutes of edits are not stored.
    setStatus('error', e instanceof Error ? e.message : 'فشل الحفظ');
  } finally {
    saving = false;
  }
}

/**
 * Load the document once, then keep it saved.
 *
 * @param docId the cv_documents id, or null while the page is still resolving it.
 */
export function useFirestoreSync(docId: string | null) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadedFor = useRef<string | null>(null);

  // ── Hydrate ───────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!docId || loadedFor.current === docId) return;
    let cancelled = false;
    loadedFor.current = docId;
    ctxDocId = docId;
    ctxHydrated = false;
    useSyncHydrationStore.setState({ hydrated: false });

    (async () => {
      for (let attempt = 0; attempt <= LOAD_BACKOFF_MS.length; attempt++) {
        if (cancelled) return;
        try {
          const res = await apiFetch(`/api/cv/document?docId=${encodeURIComponent(docId)}`);
          if (!res.ok) throw new Error(String(res.status));
          const json = await res.json();
          const parsed = DocumentSchema.safeParse(json.document);
          if (!parsed.success) throw new Error('invalid document from server');
          if (cancelled) return;

          // Both halves in ONE setState: a two-step update would leave a frame
          // where the profile belongs to the new CV and the document to the old.
          useEditor.setState({
            profile: parsed.data.profile,
            document: parsed.data as CvDoc,
          });
          ctxHydrated = true;
          useSyncHydrationStore.setState({ hydrated: true });
          useSaveStatusStore.getState().setStatus('idle');
          return;
        } catch {
          const wait = LOAD_BACKOFF_MS[attempt];
          if (wait === undefined) {
            // Out of retries. Stay UNHYDRATED — that is what stops the empty
            // store from being written over the real CV.
            if (!cancelled) useSaveStatusStore.getState().setStatus('error');
            return;
          }
          await new Promise((r) => setTimeout(r, wait));
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [docId]);

  // ── Save on change, debounced ─────────────────────────────────────────────
  useEffect(() => {
    if (!docId) return;
    const unsub = useEditor.subscribe(() => {
      if (!mayPersist(docId)) return;
      useSaveStatusStore.getState().setStatus('pending');
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void persist(docId), SAVE_DEBOUNCE_MS);
    });
    return () => {
      unsub();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [docId]);

  // ── Flush on unload ───────────────────────────────────────────────────────
  useEffect(() => {
    const onHide = () => {
      if (!mayPersist(docId)) return;
      if (timer.current) {
        clearTimeout(timer.current);
        void persist(docId!);
      }
    };
    window.addEventListener('pagehide', onHide);
    return () => window.removeEventListener('pagehide', onHide);
  }, [docId]);
}

/**
 * Save immediately — Ctrl/Cmd+S, download, or any explicit action.
 *
 * Signature takes a uid for upstream compatibility; it is unused here, since
 * the server derives the actor from the request's token and the document from
 * its own id. Trusting a client-supplied uid would be a way to write into
 * someone else's record.
 */
export async function saveNow(_uid?: string): Promise<void> {
  if (!mayPersist(ctxDocId)) return;
  await persist(ctxDocId!);
}
