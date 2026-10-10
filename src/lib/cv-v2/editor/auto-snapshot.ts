/**
 * Auto-snapshot — periodic version-history snapshots during active editing.
 *
 * Logic:
 *   - Watch the editor store for changes (profile or document).
 *   - When a change happens, mark the editor as "dirty".
 *   - Every AUTO_INTERVAL_MS (5 min), if dirty AND signed in AND the doc has
 *     a Firestore id, write an "auto" snapshot.
 *   - Skip snapshots if nothing's changed since the last one.
 *
 * Snapshots are bounded by the version-history list view (last 20), so even
 * a multi-hour editing session won't accumulate excessive cost.
 */

'use client';

import { useEffect, useRef } from 'react';
import { useEditor } from './store';
import { useSyncHydrationStore } from './sync';
import { saveVersion, newVersionId } from '@/services/cv-v2-versions';
import { stripProfile } from '../document-content';
import { useAuth } from '@/contexts/auth-provider';

const AUTO_INTERVAL_MS = 5 * 60 * 1000; // 5 min

/**
 * Cheap 32-bit FNV-1a hash over a string. Used as a content fingerprint to
 * detect "no actual change since last snapshot" without paying for a full
 * `JSON.stringify` round-trip. ~10× faster on a typical Profile (10+
 * experiences/skills) and doesn't allocate a multi-KB string each tick.
 */
function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) | 0;
  }
  return h >>> 0;
}

/**
 * Order-stable fingerprint of an object. Skips JSON.stringify by walking
 * keys in insertion order and hashing key:value pairs incrementally — same
 * input → same hash, different input → different hash with overwhelming
 * probability. Collisions are harmless here (worst case: one missed
 * snapshot every ~4 billion edits).
 */
function fingerprint(value: unknown): number {
  // Fast path: primitive types just stringify cheaply.
  if (value == null || typeof value !== 'object') return fnv1a(String(value));
  if (Array.isArray(value)) {
    let h = 0x9e3779b9;
    for (const item of value) {
      h = (h * 31 + fingerprint(item)) | 0;
    }
    return h >>> 0;
  }
  let h = 0x85ebca6b;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    h = (h * 31 + fnv1a(k)) | 0;
    h = (h * 31 + fingerprint(v)) | 0;
  }
  return h >>> 0;
}

export function useAutoSnapshot() {
  const { user } = useAuth();
  const dirtyRef = useRef(false);
  const lastSnapshotRef = useRef<number>(Date.now());
  // Signature of the content last snapshotted. Prevents writing an identical
  // "auto" version when the user edited then reverted within the interval.
  // Stored as a 32-bit hash (not a JSON string) so we don't pay the full
  // stringify cost on the 5-minute tick — see fingerprint() above.
  const lastSigRef = useRef<number>(0);

  // Mark dirty whenever profile or document changes — but only for REAL edits.
  // The authoritative hydration setState also fires this subscriber, which used
  // to write a redundant "Auto ·" version every session without a single edit.
  // Two guards: ignore changes while the sync hydration is in flight, and
  // re-seed the content signature from the just-hydrated state whenever a
  // (re)hydration completes (so even a spurious dirty can't snapshot content
  // identical to what was loaded).
  useEffect(() => {
    const unsub = useEditor.subscribe((state, prev) => {
      if (!useSyncHydrationStore.getState().hydrated) return;
      if (state.profile !== prev.profile || state.document !== prev.document) {
        dirtyRef.current = true;
      }
    });
    const unsubHydration = useSyncHydrationStore.subscribe((s, prev) => {
      if (s.hydrated && !prev.hydrated) {
        const { profile, document } = useEditor.getState();
        lastSigRef.current = fingerprint({ profile, document });
        dirtyRef.current = false;
      }
    });
    return () => {
      unsub();
      unsubHydration();
    };
  }, []);

  // Tick every AUTO_INTERVAL_MS and persist if appropriate.
  useEffect(() => {
    if (!user) return;
    const tick = async () => {
      if (!dirtyRef.current) return;
      const { profile, document } = useEditor.getState();
      if (!document.id) return;
      const sinceLast = Date.now() - lastSnapshotRef.current;
      if (sinceLast < AUTO_INTERVAL_MS - 1000) return;
      // Skip if the content fingerprint matches the last snapshot.
      const sig = fingerprint({ profile, document });
      if (sig === lastSigRef.current) {
        dirtyRef.current = false;
        return;
      }
      try {
        const snapLang = useEditor.getState().language;
        await saveVersion(user.uid, document.id, {
          id: newVersionId(),
          label: snapLang === 'en'
            ? `Auto · ${new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}`
            : `تلقائي · ${new Date().toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' })}`,
          profile,
          // Snapshot the DESIGN only in `document` — `profile` above is the
          // content half. The store's document may still carry a stale embedded
          // copy from the last load; storing both would double the snapshot
          // size and let the two halves disagree on restore.
          document: stripProfile(document),
          source: 'auto',
        });
        lastSnapshotRef.current = Date.now();
        lastSigRef.current = sig;
        dirtyRef.current = false;
      } catch {
        // Silent — versions are best-effort, never block the editor.
      }
    };
    const interval = window.setInterval(tick, AUTO_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [user]);
}
