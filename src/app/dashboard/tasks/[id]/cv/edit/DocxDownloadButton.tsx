'use client';

/**
 * DocxDownloadButton — secondary action attached to the primary
 * Download button in the toolbar. One click → POST to
 * /api/cv-v2/export-docx → binary .docx response → triggers a
 * browser download.
 *
 * Why a separate component: the .docx export has its own async flow
 * (save → POST → blob download) and keeping it here means the toolbar
 * does not grow another handler branching on output format.
 *
 * The upstream (consumer site) version carried guest-signup, free-tier and
 * per-CV-unlock gates. Staff exports run under a business entitlement with
 * every gate open (src/services/cv-v2-entitlements-server.ts), so none of
 * those server responses can occur here and the UI for them was removed.
 */

import React, { useState } from 'react';
import { auth } from '@/firebase/config';
import { pickBilingual } from '@/lib/cv-v2/schema/bilingual';
import type { Profile, Document } from '@/lib/cv-v2';
import { useToast } from '@/hooks/use-toast';
import { saveNow } from '@/lib/cv-v2/editor/sync';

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
  const isAr = language === 'ar';
  const { toast } = useToast();

  const handle = async () => {
    if (busy) return;
    const user = auth.currentUser;
    if (!user) return;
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
