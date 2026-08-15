/**
 * Profile-photo upload — DASHBOARD REPLACEMENT.
 *
 * The site's version of this file is 256 lines of Supabase Storage. The
 * dashboard does not use Supabase at all — every file it owns lives in
 * Cloudflare R2 — and the ported editor calls exactly ONE function from it:
 * `uploadProfilePicture`, from PhotoUploadField.
 *
 * So rather than vendoring a storage backend this app does not have (and a
 * dependency, and two more env vars), this forwards to the upload route the
 * dashboard already ships. Same signature, so the editor file ports unedited.
 *
 * The route enforces the real limits server-side (staff auth, 5MB, JPG/PNG/WEBP
 * only), which is where they belong — a client-side check is a courtesy, not a
 * control.
 */

import { apiFetch } from '@/lib/api-client';

export async function uploadProfilePicture(
  file: File,
  userId: string,
): Promise<{ url: string | null; error: string | null }> {
  try {
    const form = new FormData();
    form.append('file', file);
    form.append('userId', userId);

    const res = await apiFetch('/api/profile-upload', { method: 'POST', body: form });
    const json = await res.json().catch(() => ({}));

    if (!res.ok) {
      // The route already answers in Arabic; pass it through rather than
      // replacing a specific message ("الملف كبير جداً") with a generic one.
      return { url: null, error: json?.error || `فشل رفع الصورة (${res.status})` };
    }
    return { url: json?.url ?? null, error: null };
  } catch (e) {
    return { url: null, error: e instanceof Error ? e.message : 'فشل رفع الصورة' };
  }
}
