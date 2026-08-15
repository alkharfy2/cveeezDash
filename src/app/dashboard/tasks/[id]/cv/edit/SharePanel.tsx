'use client';

/**
 * Share panel — opens from the toolbar when a signed-in user has a saved CV.
 *
 * Two share surfaces:
 *  1. Canonical link  /cv/{uid}/{docId}        (always available)
 *  2. Vanity slug     /cv/s/{slug}             (claim once, globally unique)
 *
 * The slug claim hits POST /api/cv-v2/slug which enforces uniqueness in a
 * Firestore transaction. We surface the specific server errors (taken /
 * reserved / invalid) inline so the user can correct without guessing.
 */

import { useEffect, useState } from 'react';
import { useAuth } from '@/contexts/auth-provider';
import { useEditor } from '@/lib/cv-v2/editor/store';
import { saveNow } from '@/lib/cv-v2/editor/sync';

export function SharePanel() {
  const { user } = useAuth();
  const docId = useEditor((s) => s.document.id);
  const savedSlug = useEditor((s) => (s.document as { slug?: string }).slug || '');
  const isPublic = useEditor((s) => Boolean(s.document.isPublic));
  const language = useEditor((s) => s.language);
  const isAr = language === 'ar';

  const [open, setOpen] = useState(false);
  const [slug, setSlug] = useState(savedSlug);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [copied, setCopied] = useState<'canonical' | 'slug' | null>(null);

  useEffect(() => setSlug(savedSlug), [savedSlug]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!user) return null;

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const canonicalUrl = `${origin}/cv/${user.uid}/${docId}`;
  const slugUrl = savedSlug ? `${origin}/cv/s/${savedSlug}` : '';

  const copy = async (text: string, which: 'canonical' | 'slug') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(which);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      /* clipboard blocked — ignore */
    }
  };

  const ERR: Record<string, { ar: string; en: string }> = {
    slug_taken: { ar: 'الرابط محجوز لمستخدم آخر — جرّب اسم تاني', en: 'That slug is taken — try another' },
    reserved_slug: { ar: 'الرابط محجوز للنظام — اختار اسم مختلف', en: 'Reserved word — pick another' },
    invalid_slug: { ar: '٣–٤٠ حرف: أحرف صغيرة، أرقام، وشرطات فقط', en: '3–40 chars: lowercase, digits, dashes' },
    cv_not_found: { ar: 'احفظ السيرة الأول قبل تعيين رابط', en: 'Save the CV first' },
  };

  const claim = async () => {
    setMsg(null);
    const s = slug.trim().toLowerCase();
    if (!s) return;
    setBusy(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/cv-v2/slug', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ docId, slug: s }),
      });
      const data = await res.json();
      if (!res.ok) {
        const e = ERR[data.error] ?? { ar: 'تعذّر الحفظ، حاول تاني', en: 'Could not save, retry' };
        setMsg({ kind: 'err', text: isAr ? e.ar : e.en });
      } else {
        setMsg({
          kind: 'ok',
          text: isAr ? `تم! رابطك: /cv/s/${data.slug}` : `Done! Your link: /cv/s/${data.slug}`,
        });
        // Reflect locally so slugUrl renders without a reload.
        useEditor.setState((st) => ({
          document: { ...st.document, slug: data.slug } as typeof st.document,
        }));
      }
    } catch {
      setMsg({ kind: 'err', text: isAr ? 'خطأ في الشبكة' : 'Network error' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {/* Full-width menu row — the panel lives inside the mobile overflow menu,
          so the trigger must be visible at ALL widths. It was `hidden sm:` which
          hid it on the very phones the menu serves (Share was unreachable). */}
      <button
        type="button"
        onClick={() => {
          setOpen(true);
          // Opening Share is an EXPLICIT action: materialize the CV so the
          // link we're about to show actually resolves (a scratch session
          // otherwise has no Firestore document behind /cv/{uid}/{docId}).
          // See mayPersistDocument in editor/sync.ts.
          if (user) void saveNow(user.uid);
        }}
        className="flex min-h-[40px] w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start text-sm font-semibold text-foreground transition hover:bg-muted"
        title={isAr ? 'مشاركة السيرة' : 'Share CV'}
      >
        🔗 {isAr ? 'مشاركة السيرة (رابط عام)' : 'Share CV (public link)'}
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setOpen(false)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="w-full max-w-md rounded-xl bg-card p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
            dir={isAr ? 'rtl' : 'ltr'}
          >
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-lg font-bold text-foreground">
                {isAr ? 'مشاركة سيرتك' : 'Share your CV'}
              </h2>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded p-1 text-muted-foreground hover:bg-muted"
                aria-label={isAr ? 'إغلاق' : 'Close'}
              >
                ✕
              </button>
            </div>

            {!isPublic && (
              <p className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-800 dark:border-amber-500/40 dark:bg-amber-950/25 dark:text-amber-200">
                {isAr
                  ? '⚠ السيرة خاصة حالياً — فعّل "Public" في الشريط علشان الروابط تشتغل.'
                  : '⚠ This CV is private — toggle "Public" in the toolbar so links work.'}
              </p>
            )}

            {/* Canonical link */}
            <label className="mb-1 block text-xs font-semibold text-muted-foreground">
              {isAr ? 'الرابط المباشر' : 'Direct link'}
            </label>
            <div className="mb-4 flex gap-2">
              <input
                readOnly
                value={canonicalUrl}
                className="flex-1 truncate rounded border border-border bg-muted px-2 py-1.5 text-xs text-foreground"
              />
              <button
                type="button"
                onClick={() => copy(canonicalUrl, 'canonical')}
                className="rounded bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                {copied === 'canonical' ? (isAr ? 'تم ✓' : 'Copied ✓') : (isAr ? 'نسخ' : 'Copy')}
              </button>
            </div>

            {/* Vanity slug */}
            <label className="mb-1 block text-xs font-semibold text-muted-foreground">
              {isAr ? 'رابط مخصص (vanity)' : 'Custom link (vanity)'}
            </label>
            <div className="flex gap-2">
              <span className="flex items-center rounded-s border border-e-0 border-border bg-muted px-2 text-xs text-muted-foreground">
                /cv/s/
              </span>
              <input
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                placeholder={isAr ? 'khalifa-cv' : 'khalifa-cv'}
                className="flex-1 rounded-e rounded-s-none border border-border px-2 py-1.5 text-xs"
                dir="ltr"
              />
              <button
                type="button"
                onClick={claim}
                disabled={busy || !slug.trim()}
                className="rounded bg-cvteal-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-cvteal-700 disabled:opacity-50"
              >
                {busy ? '…' : (isAr ? 'احجز' : 'Claim')}
              </button>
            </div>

            {msg && (
              <p
                className={`mt-2 text-xs ${
                  msg.kind === 'ok'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-rose-700 dark:text-rose-400'
                }`}
              >
                {msg.text}
              </p>
            )}

            {slugUrl && (
              <div className="mt-3 flex gap-2">
                <input
                  readOnly
                  value={slugUrl}
                  className="flex-1 truncate rounded border border-cvteal-300 bg-cvteal-50 px-2 py-1.5 text-xs text-cvteal-800 dark:border-cvteal-700 dark:bg-cvteal-950/40 dark:text-cvteal-200"
                />
                <button
                  type="button"
                  onClick={() => copy(slugUrl, 'slug')}
                  className="rounded bg-cvteal-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-cvteal-700"
                >
                  {copied === 'slug' ? (isAr ? 'تم ✓' : 'Copied ✓') : (isAr ? 'نسخ' : 'Copy')}
                </button>
              </div>
            )}

            <p className="mt-4 text-[11px] text-muted-foreground">
              {isAr
                ? 'الرابط المخصص فريد عالمياً، وتقدر تغيّره أي وقت.'
                : 'The custom link is globally unique and can be changed anytime.'}
            </p>
          </div>
        </div>
      )}
    </>
  );
}
