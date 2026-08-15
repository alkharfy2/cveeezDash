'use client';

/**
 * DocxDownloadButton — secondary action attached to the primary
 * Download button in the toolbar. One click → POST to
 * /api/cv-v2/export-docx → binary .docx response → triggers a
 * browser download.
 *
 * Why a separate component: the .docx export has its own auth +
 * rate-limit + entitlement flow (1/day for Free, unlimited for Pro)
 * that's distinct from the PDF route's flow. Keeping it in its own
 * component means the toolbar doesn't grow another async handler
 * branching on output format.
 *
 * Free-tier 429 handling: when the daily quota is exhausted, the
 * server returns 429 with `{ isFree: true }`. We surface a friendly
 * upgrade nudge instead of just "rate limited" so the user knows
 * how to unblock themselves.
 */

import React, { useState } from 'react';
import { auth } from '@/firebase/config';
import { pickBilingual } from '@/lib/cv-v2/schema/bilingual';
import type { Profile, Document } from '@/lib/cv-v2';
import { useToast } from '@/hooks/use-toast';
import { ToastAction } from '@/components/ui/toast';
import { saveNow } from '@/lib/cv-v2/editor/sync';
import { trackInitiateCheckout } from '@/lib/meta-pixel';

interface Props {
  profile: Profile;
  document: Document;
  language: 'ar' | 'en';
  /** 'attached' = the slim segment glued to the PDF button (desktop toolbar);
   *  'menu' = a full-width row inside the mobile overflow menu. */
  variant?: 'attached' | 'menu';
}

export function DocxDownloadButton({ profile, document, language, variant = 'attached' }: Props) {
  const [busy, setBusy] = useState(false);
  // Mirror the Toolbar's modal state — DOCX share the same gates as PDF
  // (guest signup wall + 3-download lifetime cap). Owning state locally
  // keeps the button self-contained instead of leaning on the parent.
  const [guestPromptOpen, setGuestPromptOpen] = useState(false);
  const [limitModal, setLimitModal] = useState<{ open: boolean; used: number; limit: number }>({
    open: false,
    used: 0,
    limit: 3,
  });
  const [unlockBusy, setUnlockBusy] = useState(false);
  const isAr = language === 'ar';
  const { toast } = useToast();

  // Buy the 50 EGP single-CV unlock from the DOCX cap modal (same flow as the
  // PDF path) → clean, uncapped exports of THIS CV, no subscription, no AI.
  const handleUnlockCv = async () => {
    const user = auth.currentUser;
    if (!user) { setGuestPromptOpen(true); return; }
    if (unlockBusy) return;
    setUnlockBusy(true);
    try {
      const token = await user.getIdToken();
      trackInitiateCheckout([{ id: document.id, name: 'single-cv-unlock', price: 49, quantity: 1 }], 49, 'EGP');
      const res = await fetch('/api/cv-v2/per-cv-unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ cvDocId: document.id }),
      });
      const d = await res.json().catch(() => ({}));
      if (res.ok && d.alreadyUnlocked) {
        setLimitModal((s) => ({ ...s, open: false }));
        toast({ title: isAr ? '✓ هذا الـ CV مفتوح بالفعل' : '✓ This CV is already unlocked' });
        // Auto-continue the Word download (matches the PDF flow) instead of
        // forcing the user to re-click. handle() guards on `busy`, so re-entry
        // is safe.
        void handle();
        return;
      }
      if (res.ok && d.paymentUrl) { window.location.href = d.paymentUrl; return; }
      throw new Error(d?.error || `HTTP ${res.status}`);
    } catch (e) {
      toast({ variant: 'destructive', title: isAr ? 'تعذّر بدء الدفع' : 'Could not start payment', description: e instanceof Error ? e.message : 'unknown' });
    } finally {
      setUnlockBusy(false);
    }
  };

  const handle = async () => {
    if (busy) return;
    const user = auth.currentUser;
    if (!user) {
      setGuestPromptOpen(true);
      return;
    }
    setBusy(true);
    try {
      // Explicit action → materialize the CV first (mirrors the PDF download;
      // see mayPersistDocument in editor/sync.ts). Best-effort.
      try {
        await saveNow(user.uid);
      } catch {
        /* the save badge surfaces its own error — don't block the export */
      }
      const token = await user.getIdToken();
      const res = await fetch('/api/cv-v2/export-docx', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ profile, document, language, cvDocId: document.id }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (res.status === 429 && err?.isFree) {
          // Free tier hit the 1/day quota — nudge to upgrade via a toast with
          // an inline action (no blocking browser confirm()).
          toast({
            title: isAr ? 'وصلت للحد المجاني' : 'Free limit reached',
            description: isAr
              ? 'ملف Word واحد كل ٢٤ ساعة. رقِّ إلى Pro لتنزيل غير محدود.'
              : '1 Word file per 24 hours. Upgrade to Pro for unlimited downloads.',
            action: (
              <ToastAction
                altText={isAr ? 'الترقية' : 'Upgrade'}
                onClick={() => {
                  window.location.href = '/cv-v2/pricing';
                }}
              >
                {isAr ? 'ترقية' : 'Upgrade'}
              </ToastAction>
            ),
          });
          return;
        }
        if (res.status === 403 && err?.error === 'feature_locked') {
          toast({
            variant: 'destructive',
            title: isAr ? 'ميزة Pro' : 'Pro feature',
            description: isAr
              ? 'تنزيل Word غير متاح حالياً — اشترك في Pro للتفعيل.'
              : 'Word export is not available — subscribe to Pro to enable.',
          });
          return;
        }
        // Free-tier lifetime 3-download cap hit (shared counter with PDF).
        if (res.status === 402 && err?.error === 'free_download_limit_exceeded') {
          setLimitModal({
            open: true,
            used: Number(err.used) || 3,
            limit: Number(err.limit) || 3,
          });
          return;
        }
        toast({
          variant: 'destructive',
          title: isAr ? 'فشل تنزيل Word' : 'Word download failed',
          description: String(err?.error || res.status),
        });
        return;
      }

      // Same naming convention as the PDF path: <fullName>-<preset>-<lang>.docx
      // (the server's Content-Disposition was a generic "cv-CV.docx"; the
      // anchor's download attribute wins for blob URLs, so we set it here).
      const rawName = pickBilingual(profile.fullName, language) || 'CV';
      const safeName = rawName.replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s+/g, '-');
      const filename = `${safeName || 'cv'}-${document.preset}-${language}.docx`;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = window.document.createElement('a');
      a.href = url;
      a.download = filename;
      window.document.body.appendChild(a);
      a.click();
      window.document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast({
        title: isAr ? '✓ تم التنزيل' : '✓ Downloaded',
        description: filename,
      });
    } catch (e) {
      console.error('[docx-download] failed', e);
      toast({
        variant: 'destructive',
        title: isAr ? 'خطأ في الشبكة' : 'Network error',
        description: isAr ? 'تعذّر تنزيل الملف. حاول مرة أخرى.' : 'Could not download the file. Try again.',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={handle}
        disabled={busy}
        title={isAr ? 'تنزيل ملف Word (.docx) — الأفضل للأنظمة الصارمة' : 'Download Word (.docx) — best for strict ATS systems'}
        className={
          variant === 'menu'
            ? 'flex w-full items-center gap-2 rounded-lg px-2 py-2 text-start text-sm text-foreground transition hover:bg-muted disabled:opacity-60'
            : 'flex items-center gap-1.5 bg-cvteal-700 px-3 py-2 text-sm font-bold text-white transition hover:bg-cvteal-800 disabled:opacity-60'
        }
      >
        <span aria-hidden>📄</span>
        <span>
          {busy
            ? '…'
            : variant === 'menu'
              ? (isAr ? 'تنزيل ملف Word' : 'Download Word file')
              : 'Word'}
        </span>
      </button>
    </>
  );
}
