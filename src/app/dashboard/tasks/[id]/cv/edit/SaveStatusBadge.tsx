'use client';

/**
 * Small status pill that surfaces the auto-save state to the user.
 *
 * Without this, the editor saved silently and users had no idea whether their
 * work was being persisted. The pill reads from useSaveStatusStore which is
 * updated by useFirestoreSync.
 *
 * States:
 *   idle        — no edits pending → quiet "Saved" with the last save time
 *   pending     — edits made, save debounced → "Editing…" (yellow)
 *   saving      — Firestore call in flight → "Saving…" (blue, spinner)
 *   saved       — last save succeeded → "Saved ✓" (green, fades to idle)
 *   error       — last save failed → "Save failed" (red, tooltip = message)
 *   local-only  — user not signed in → "Local only" (gray)
 */

import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useSaveStatusStore, saveNow } from '@/lib/cv-v2/editor/sync';
import { useEditor } from '@/lib/cv-v2/editor/store';
import { useAuth } from '@/contexts/auth-provider';

export function SaveStatusBadge() {
  const { status, lastSavedAt, errorMessage, consecutiveFailures } = useSaveStatusStore();
  const language = useEditor((s) => s.language);
  const isAr = language === 'ar';
  const { user } = useAuth();

  // Detect connectivity drops — the most common silent cause of save errors.
  // CRITICAL: must start as `true` on both server and client to avoid a
  // hydration mismatch (the server has no navigator). The real value is
  // sampled after mount; if the browser is already offline at that point,
  // the effect immediately flips it.
  const [isOnline, setIsOnline] = useState(true);
  useEffect(() => {
    // Sync to the real value on mount in case we hydrated mid-outage.
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setIsOnline(false);
    }
    const on = () => setIsOnline(true);
    const off = () => setIsOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  // After "saved", auto-fade to "idle" after 2 seconds.
  const [displayStatus, setDisplayStatus] = useState(status);
  useEffect(() => {
    setDisplayStatus(status);
    if (status === 'saved') {
      const t = setTimeout(() => setDisplayStatus('idle'), 2000);
      return () => clearTimeout(t);
    }
  }, [status]);

  // Escalate from a quiet pill to a loud toast when failures pile up.
  // Threshold of 3 because saveNow already does 4 internal retries, so 3
  // consecutive failures means the network has been bad for ~30+ seconds.
  // Toasts are shown once per failure streak to avoid spamming.
  useEffect(() => {
    if (consecutiveFailures === 3) {
      toast.error(
        isAr
          ? 'فشل الحفظ ٣ مرات متتالية. تأكد من الاتصال بالإنترنت.'
          : 'Save failed 3 times in a row. Check your internet connection.'
      );
    }
  }, [consecutiveFailures, isAr]);

  const labels = isAr
    ? {
        idle: lastSavedAt ? `محفوظ ${relativeTime(lastSavedAt, true)}` : '—',
        pending: 'يحرر…',
        saving: 'يحفظ…',
        saved: 'تم الحفظ ✓',
        error: 'فشل الحفظ',
        'local-only': 'محلي فقط',
      }
    : {
        idle: lastSavedAt ? `Saved ${relativeTime(lastSavedAt, false)}` : '—',
        pending: 'Editing…',
        saving: 'Saving…',
        saved: 'Saved ✓',
        error: 'Save failed',
        'local-only': 'Local only',
      };

  // Theme-aware (the toolbar is bg-card in both modes now).
  const styles: Record<typeof displayStatus, string> = {
    idle: 'border-border bg-muted/60 text-muted-foreground',
    pending: 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300',
    saving: 'border-sky-300 bg-sky-50 text-sky-800 dark:border-sky-900/60 dark:bg-sky-950/40 dark:text-sky-300',
    saved: 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300',
    error: 'border-red-300 bg-red-50 text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300',
    'local-only': 'border-border bg-muted/60 text-muted-foreground',
  };

  // When offline, show a dedicated badge regardless of save status — the
  // browser can't reach Firestore at all, so the regular "Save failed"
  // styling would be misleading.
  if (!isOnline) {
    return (
      <span
        className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300"
        title={isAr ? 'لا يوجد اتصال — تعديلاتك محفوظة محلياً' : 'Offline — edits saved locally'}
        aria-live="polite"
      >
        <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
        {isAr ? 'بدون اتصال' : 'Offline'}
      </span>
    );
  }

  // Hide when truly idle with no last save.
  if (displayStatus === 'idle' && !lastSavedAt) return null;

  return (
    <span
      className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-semibold ${styles[displayStatus]}`}
      title={errorMessage ?? labels[displayStatus]}
      aria-live="polite"
    >
      {displayStatus === 'saving' && (
        <span className="h-2 w-2 animate-spin rounded-full border border-current border-t-transparent" />
      )}
      {displayStatus === 'saved' && <span aria-hidden>✓</span>}
      {displayStatus === 'pending' && (
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />
      )}
      <span>{labels[displayStatus]}</span>
      {displayStatus === 'error' && user?.uid && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            saveNow(user.uid);
          }}
          className="ms-1 rounded border border-red-400/60 bg-red-500/10 px-1.5 py-0 text-[10px] font-bold text-red-700 hover:bg-red-500/20 dark:text-red-200"
          title={isAr ? 'إعادة المحاولة' : 'Retry save'}
        >
          ↻
        </button>
      )}
    </span>
  );
}

function relativeTime(ts: number, isAr: boolean): string {
  const diff = Math.floor((Date.now() - ts) / 1000);
  if (diff < 5) return isAr ? 'الآن' : 'just now';
  if (diff < 60) return isAr ? `قبل ${diff} ث` : `${diff}s ago`;
  if (diff < 3600) return isAr ? `قبل ${Math.floor(diff / 60)} د` : `${Math.floor(diff / 60)}m ago`;
  return isAr ? `قبل ${Math.floor(diff / 3600)} س` : `${Math.floor(diff / 3600)}h ago`;
}
