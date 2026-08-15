'use client';

/**
 * Profile photo upload widget with auto center-square crop.
 *
 * Workflow:
 *   1. User picks an image file.
 *   2. We render it onto a hidden <canvas> sized to the shorter dimension,
 *      centered (square crop). Output is 512×512 JPEG max — tiny upload,
 *      perfect for the 64×64 avatar in the HeaderBlock.
 *   3. Cropped Blob is uploaded via the existing Supabase service.
 *   4. Returned URL written to profile.photoUrl → PDF preview updates.
 *
 * No interactive crop UI by design: real users almost always want the
 * subject centered, and the auto-crop gives that 95% of the time. If the
 * result is wrong they can re-upload a pre-cropped image.
 */

import React, { useRef, useState } from 'react';
import { useEditor } from '@/lib/cv-v2/editor/store';
import { useAuth } from '@/contexts/auth-provider';
import { uploadProfilePicture } from '@/services/storage';
import { PhotoIcon, TrashIcon } from './icons';

const MAX_SIZE_PX = 512;
const JPEG_QUALITY = 0.88;

/**
 * Center-crop the input file to a square JPEG, capped at MAX_SIZE_PX×MAX_SIZE_PX.
 * Returns a File so the upload service accepts it unchanged.
 */
async function centerSquareCrop(input: File): Promise<File> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('read_failed'));
    reader.readAsDataURL(input);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error('decode_failed'));
    i.src = dataUrl;
  });

  const side = Math.min(img.naturalWidth, img.naturalHeight);
  const sx = (img.naturalWidth - side) / 2;
  const sy = (img.naturalHeight - side) / 2;
  const targetSide = Math.min(MAX_SIZE_PX, side);

  const canvas = document.createElement('canvas');
  canvas.width = targetSide;
  canvas.height = targetSide;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas_unavailable');
  ctx.drawImage(img, sx, sy, side, side, 0, 0, targetSide, targetSide);

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY)
  );
  if (!blob) throw new Error('encode_failed');

  // Preserve original-ish name with a .jpg extension since we re-encoded.
  const baseName = input.name.replace(/\.[^.]+$/, '');
  return new File([blob], `${baseName}-crop.jpg`, { type: 'image/jpeg' });
}

export function PhotoUploadField({ label }: { label: string }) {
  const photoUrl = useEditor((s) => s.profile.photoUrl);
  const setProfileField = useEditor((s) => s.setProfileField);
  const isAr = useEditor((s) => s.language) === 'ar';
  const { user } = useAuth();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [warn, setWarn] = useState<string | null>(null);

  const pick = () => {
    if (!fileRef.current) {
      // Defensive — should never happen since the input is rendered
      // unconditionally in the JSX below, but if the ref hasn't attached
      // yet the user gets nothing on click. Surface it.
      setErr('File picker not ready — refresh and try again.');
      return;
    }
    fileRef.current.click();
  };
  const onPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.files?.[0];
    if (!raw) return;
    setBusy(true);
    setErr(null);
    setWarn(null);
    try {
      // Crop to centered square + cap at 512px before upload.
      let file: File;
      try {
        file = await centerSquareCrop(raw);
      } catch (cropErr) {
        // If crop fails (very rare — corrupt image, blocked canvas, etc.)
        // fall back to the original file so the upload still works, and
        // surface a non-blocking warning so the user knows the preview may
        // not match what they expected.
        console.warn('[photo-upload] crop failed, using original file', cropErr);
        setWarn(isAr
          ? 'تعذّر القصّ التلقائي — سنرفع الصورة الأصلية كما هي'
          : 'Auto-crop failed — uploading original image as-is');
        file = raw;
      }
      const ownerId = user?.uid || `anon-${Date.now()}`;
      const { url, error } = await uploadProfilePicture(file, ownerId);
      if (error || !url) {
        console.error('[photo-upload] upload failed', { error, ownerId });
        setErr(error || 'Upload failed');
      } else {
        setProfileField('photoUrl', url);
      }
    } catch (e) {
      console.error('[photo-upload] unexpected', e);
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };
  const clear = () => setProfileField('photoUrl', '');

  return (
    <div className="space-y-1.5">
      <label htmlFor="cv-photo-input" className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </label>
      <div className="flex items-center gap-3">
        <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-muted">
          {photoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={photoUrl}
              alt={isAr ? 'معاينة الصورة الشخصية' : 'Profile photo preview'}
              className="h-full w-full object-cover"
            />
          ) : (
            <PhotoIcon className="h-6 w-6 text-muted-foreground/50" />
          )}
        </div>
        <div className="flex flex-1 flex-col gap-1.5">
          <input
            ref={fileRef}
            id="cv-photo-input"
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            onChange={onPick}
            className="hidden"
          />
          <button
            type="button"
            disabled={busy}
            onClick={pick}
            className="flex items-center justify-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-xs font-semibold text-foreground transition hover:bg-muted disabled:opacity-50"
          >
            <PhotoIcon className="h-3.5 w-3.5" />
            {busy
              ? isAr ? 'جارٍ القص والرفع…' : 'Cropping & uploading…'
              : photoUrl
                ? isAr ? 'تغيير الصورة' : 'Replace photo'
                : isAr ? 'رفع صورة' : 'Upload photo'}
          </button>
          {photoUrl ? (
            <button
              type="button"
              onClick={clear}
              className="flex items-center justify-center gap-1.5 rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-semibold text-rose-600 transition hover:bg-rose-50 dark:border-rose-900 dark:hover:bg-rose-950/40"
            >
              <TrashIcon className="h-3.5 w-3.5" />
              {isAr ? 'إزالة' : 'Remove'}
            </button>
          ) : null}
          {err ? <p className="text-[11px] text-rose-600">{err}</p> : null}
          {warn ? <p className="text-[11px] text-amber-600">{warn}</p> : null}
          <p className="text-[10px] text-muted-foreground">
            {isAr ? 'تُقصّ تلقائياً لمربّع متمركز.' : 'Auto-cropped to a centered square.'}
          </p>
        </div>
      </div>
    </div>
  );
}
