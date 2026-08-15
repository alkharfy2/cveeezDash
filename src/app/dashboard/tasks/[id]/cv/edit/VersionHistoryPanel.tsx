'use client';

/**
 * Version history panel — saves snapshots of profile+document to Firestore so
 * users can roll back to a known-good state, not just within the in-memory
 * undo history.
 *
 * UX: toolbar button → modal listing the last 20 versions with label +
 * relative time + restore button. Plus a "Save current version" button
 * with an optional label. Manual save/restore plus automatic snapshots
 * (wired via useAutoSnapshot in the editor) both feed this list.
 *
 * Gated on the `version_history` entitlement — a Pro+ feature. Free users see
 * the trigger with a PRO badge and get the paywall instead of the modal.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { useEditor, clearUndoHistory, normalizeProfileArrays } from '@/lib/cv-v2/editor/store';
import { stripProfile } from '@/lib/cv-v2/document-content';
import { useAuth } from '@/contexts/auth-provider';
import {
  listVersions,
  saveVersion,
  loadVersion,
  deleteVersion,
  newVersionId,
  type CvVersionListItem,
} from '@/services/cv-v2-versions';
import { useEntitlement } from '@/lib/cv-v2/entitlements/use-entitlement';
import { PanelTriggerButton } from './PanelTriggerButton';
import { VersionHistoryIcon } from './panel-icons';

export function VersionHistoryPanel() {
  const language = useEditor((s) => s.language);
  const profile = useEditor((s) => s.profile);
  const document = useEditor((s) => s.document);
  const { user } = useAuth();
  const { allowed, openPaywall } = useEntitlement('version_history');
  const isAr = language === 'ar';
  // ar-EG keeps the Gregorian calendar (ar-SA defaults to Hijri), matching
  // the date locale used everywhere else in the app.
  const localeForDate = isAr ? 'ar-EG' : 'en-GB';

  const [open, setOpen] = useState(false);
  const [list, setList] = useState<CvVersionListItem[] | null>(null);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // Designed confirm modal (replaces raw browser confirm() — which isn't RTL-
  // aware and clashes with the editor's own dialog styling).
  const [confirming, setConfirming] = useState<{ kind: 'restore' | 'delete'; id: string } | null>(null);

  const refresh = useCallback(async () => {
    if (!user) return;
    const items = await listVersions(user.uid, document.id);
    setList(items);
  }, [user, document.id]);

  useEffect(() => {
    if (open && user) refresh();
  }, [open, user, refresh]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const saveCurrent = async () => {
    if (!user) return;
    if (!allowed) { openPaywall(); return; }
    setBusy(true);
    setErr(null);
    try {
      await saveVersion(user.uid, document.id, {
        id: newVersionId(),
        label: label.trim() || `${isAr ? 'يدوي' : 'Manual'} · ${new Date().toLocaleString(localeForDate)}`,
        profile,
        // Design half only — `profile` above is the content half (see
        // auto-snapshot.ts for why we don't store both copies).
        document: stripProfile(document),
        source: 'manual',
      });
      setLabel('');
      await refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const restore = async (versionId: string) => {
    if (!user) return;
    setBusy(true);
    setErr(null);
    try {
      const v = await loadVersion(user.uid, document.id, versionId);
      if (!v) {
        setErr(isAr ? 'الإصدار غير موجود' : 'Version not found');
        return;
      }
      // Risk-free restore: checkpoint the CURRENT state to Version History
      // first (mirrors the reset flow) so the user can roll forward again if
      // they change their mind. Best-effort — never blocks the restore.
      try {
        await saveVersion(user.uid, document.id, {
          id: newVersionId(),
          label: `${isAr ? 'قبل الاسترجاع' : 'Before restore'} · ${new Date().toLocaleString(localeForDate)}`,
          profile,
          document: stripProfile(document),
          source: 'manual',
        });
      } catch {
        /* best-effort checkpoint */
      }
      // Keep the LIVE document's identity instead of adopting the snapshot's —
      // mirroring loadPreset's keepIdentity — so future auto-saves stay bound to
      // the CV the user is viewing (a snapshot with a different document.id would
      // silently detach saving). Preserving title/isPublic/createdAt too avoids
      // clobbering the live CV's metadata with stale snapshot values.
      //
      // PER-DOCUMENT (2026-07-20): the restored content is written into THIS
      // document only. It used to land in the one global profile, so rolling
      // back one CV rolled back every CV the user owned.
      const restoredProfile = normalizeProfileArrays(v.profile);
      const restoredDoc = {
        ...v.document,
        id: document.id,
        userId: document.userId,
        profileId: document.profileId,
        type: document.type,
        title: document.title,
        isPublic: document.isPublic,
        createdAt: document.createdAt,
        // Keep the in-memory document coherent with the restored content right
        // away, instead of waiting for the debounced save to stamp it in.
        profile: restoredProfile,
      };
      // The LIVE slug is authoritative (claimed server-side) — never resurrect
      // a stale snapshot slug or drop a claimed one via the restore.
      delete restoredDoc.slug;
      if (document.slug !== undefined) restoredDoc.slug = document.slug;
      useEditor.setState({
        // Old snapshots may predate late-added array collections — backfill
        // them (same normalization as the Firestore hydration path) so the
        // section editors can't crash on an undefined .map.
        profile: restoredProfile,
        document: restoredDoc,
      });
      clearUndoHistory(); // restored snapshot is authoritative (bug #16)
      setOpen(false);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (versionId: string) => {
    if (!user) return;
    setBusy(true);
    try {
      await deleteVersion(user.uid, document.id, versionId);
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  // Run the pending confirmed action, then dismiss the confirm modal.
  const runConfirmed = () => {
    const c = confirming;
    setConfirming(null);
    if (!c) return;
    if (c.kind === 'restore') restore(c.id);
    else remove(c.id);
  };

  // Only show the button for signed-in users (versions are server-side).
  if (!user) return null;

  return (
    <>
      <PanelTriggerButton
        panelId="versions"
        onClick={() => (allowed ? setOpen(true) : openPaywall())}
        icon={<VersionHistoryIcon />}
        label={isAr ? 'الإصدارات' : 'Versions'}
        description={
          allowed
            ? isAr ? 'سجل الإصدارات — استرجاع نسخة قديمة' : 'Version history — roll back to a snapshot'
            : isAr ? 'سجل الإصدارات والاسترجاع — متاح في خطة Pro' : 'Version history & restore — available on Pro'
        }
        allowed={allowed}
        isAr={isAr}
        tone="utility"
      />

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="versions-title"
        >
          <div
            className="h-full max-h-[100dvh] w-full overflow-y-auto rounded-none bg-card shadow-xl sm:h-auto sm:max-h-[90dvh] sm:max-w-2xl sm:rounded-lg"
            onClick={(e) => e.stopPropagation()}
            dir={isAr ? 'rtl' : 'ltr'}
          >
            <div className="flex items-center justify-between border-b border-border px-5 py-3">
              <h2 id="versions-title" className="text-lg font-bold text-foreground">
                {isAr ? 'سجل الإصدارات' : 'Version History'}
              </h2>
              <button type="button" onClick={() => setOpen(false)} className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
                ✕
              </button>
            </div>

            <div className="space-y-4 p-5">
              <div className="rounded border bg-cvteal-50/50 p-3">
                <p className="mb-2 text-xs text-cvteal-900">
                  {isAr ? 'احفظ إصداراً من حالة سيرتك الحالية للرجوع إليه لاحقاً.' : 'Snapshot the current state of your CV so you can return to it later.'}
                </p>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder={isAr ? 'وصف الإصدار (اختياري)' : 'Version label (optional)'}
                    className="flex-1 rounded border border-border bg-background px-2 py-1 text-sm text-foreground"
                  />
                  <button
                    type="button"
                    onClick={saveCurrent}
                    disabled={busy}
                    className="rounded bg-cvteal-600 px-3 py-1 text-sm font-semibold text-white hover:bg-cvteal-700 disabled:opacity-50"
                  >
                    {busy ? (isAr ? 'حفظ…' : 'Saving…') : (isAr ? '+ احفظ' : '+ Save')}
                  </button>
                </div>
              </div>

              {err && (
                <p className="rounded border border-red-200 bg-red-50 p-2 text-xs text-red-700">{err}</p>
              )}

              {list === null ? (
                <p className="text-sm text-muted-foreground">{isAr ? 'جارٍ التحميل…' : 'Loading…'}</p>
              ) : list.length === 0 ? (
                <p className="rounded border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                  {isAr ? 'لا توجد إصدارات بعد — احفظ أول إصدار.' : 'No versions yet — save your first one above.'}
                </p>
              ) : (
                <ul className="space-y-2">
                  {list.map((v) => (
                    <li key={v.id} className="flex items-center gap-3 rounded border border-border bg-card px-3 py-2">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-cvteal-100 text-xs font-bold text-cvteal-700">
                        {v.source === 'manual' ? '👤' : '⚡'}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-semibold text-foreground">{v.label}</div>
                        <div className="text-[11px] text-muted-foreground">{new Date(v.createdAt).toLocaleString(localeForDate)}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setConfirming({ kind: 'restore', id: v.id })}
                        disabled={busy}
                        className="rounded border border-blue-300 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50 dark:border-blue-500/40 dark:bg-blue-950/30 dark:text-blue-300"
                      >
                        {isAr ? 'استرجاع' : 'Restore'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirming({ kind: 'delete', id: v.id })}
                        disabled={busy}
                        className="rounded border border-red-200 px-2 py-1 text-xs text-red-600 hover:bg-red-50 disabled:opacity-50 dark:border-red-500/40 dark:hover:bg-red-950/30"
                      >
                        ✕
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* Designed confirm modal — replaces the raw, non-RTL browser
              confirm() for restore + delete. */}
          {confirming && (
            <div
              className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4"
              onClick={(e) => { e.stopPropagation(); setConfirming(null); }}
              role="alertdialog"
              aria-modal="true"
            >
              <div
                className="w-full max-w-sm rounded-xl bg-card p-5 shadow-xl"
                onClick={(e) => e.stopPropagation()}
                dir={isAr ? 'rtl' : 'ltr'}
              >
                <p className="text-sm font-bold text-foreground">
                  {confirming.kind === 'restore'
                    ? isAr ? 'استعادة هذا الإصدار؟' : 'Restore this version?'
                    : isAr ? 'حذف هذا الإصدار؟' : 'Delete this version?'}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {confirming.kind === 'restore'
                    ? isAr ? 'سيتم استبدال بيانات سيرتك الحالية ببيانات هذا الإصدار. تقدر تحفظ إصدار من الحالي الأول.' : 'Your current CV data will be replaced with this version. You can save a snapshot of the current state first.'
                    : isAr ? 'هيتشال الإصدار ده نهائياً.' : 'This version will be permanently removed.'}
                </p>
                <div className="mt-4 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirming(null)}
                    className="rounded-lg border border-border px-4 py-1.5 text-sm font-semibold text-foreground transition hover:bg-muted"
                  >
                    {isAr ? 'إلغاء' : 'Cancel'}
                  </button>
                  <button
                    type="button"
                    onClick={runConfirmed}
                    className={`rounded-lg px-4 py-1.5 text-sm font-bold text-white transition ${
                      confirming.kind === 'delete'
                        ? 'bg-red-600 hover:bg-red-700'
                        : 'bg-cvteal-600 hover:bg-cvteal-700'
                    }`}
                  >
                    {confirming.kind === 'restore' ? (isAr ? 'استرجاع' : 'Restore') : (isAr ? 'حذف' : 'Delete')}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}
