/**
 * Shared contract for the CV-import staging area in Firebase Storage.
 *
 * WHY THIS EXISTS
 * ---------------
 * Import used to POST the raw file to /api/cv-v2/import-pdf as multipart. On
 * Vercel that can never work for anything but small files: the serverless
 * request-body limit is **4.5 MB** and is enforced by the platform edge, BEFORE
 * the function runs. The request is killed, no JSON is ever returned, and the
 * browser surfaces the bare fetch TypeError "Failed to fetch" — which is exactly
 * the production symptom users reported. Worse, multipart of a base64-inflated
 * payload wastes ~33% of that tiny budget.
 *
 * The permanent fix is to stop sending bytes through the function at all: the
 * BROWSER uploads straight to Firebase Storage (no 4.5 MB ceiling, no base64
 * inflation, resumable, and it's the same client SDK the app already uses for
 * photo/template uploads), then POSTs only a short storage PATH. The route reads
 * the bytes back with the Admin SDK and deletes the object when it's done.
 *
 * This module is the pure, dependency-free contract both sides agree on, so the
 * path format can be validated identically on the client, on the server, and in
 * the Storage security rules.
 */

/** Root of the staging area. Mirrored in storage.rules — keep them in sync. */
export const IMPORT_ROOT = 'cv-v2/imports';

/**
 * Hard cap on an uploaded CV file.
 *
 * 15 MB, not 5: the old 5 MB cap existed only to keep the multipart body small,
 * and it was itself above Vercel's real 4.5 MB limit (so the cap "passed" on the
 * client and the platform killed the request anyway). Direct-to-Storage uploads
 * have no such ceiling, so the number can now be set by what a *scanned* CV
 * actually weighs — multi-page 300 DPI scans routinely land at 8-12 MB.
 * Mirrored in storage.rules.
 */
export const MAX_IMPORT_BYTES = 15 * 1024 * 1024;

/** Extensions we accept, mapped to the content type we upload them as. */
export const IMPORT_EXTENSIONS: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

/** File-picker `accept` string — single source of truth for the panel. */
export const IMPORT_ACCEPT =
  'application/pdf,.pdf,image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp';

/**
 * Derive the storage extension for a file. Prefers the real MIME type (set by
 * the OS picker) and falls back to the filename suffix, so "cv" with no
 * extension but `application/pdf` still lands correctly.
 */
export function importExtensionFor(file: { name: string; type: string }): string | null {
  const byMime = Object.entries(IMPORT_EXTENSIONS).find(([, mime]) => mime === file.type);
  if (byMime) return byMime[0];
  const suffix = (file.name.split('.').pop() || '').toLowerCase();
  return suffix in IMPORT_EXTENSIONS ? suffix : null;
}

/**
 * Build the staging path for one upload:
 *   cv-v2/imports/{uid}/{timestamp}-{random}.{ext}
 *
 * The uid segment is what makes the security rule expressible (a user may only
 * write under their own folder) and what lets the server prove ownership of a
 * client-supplied path without an extra Firestore lookup.
 */
export function buildImportPath(uid: string, ext: string): string {
  const safeExt = ext.toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin';
  const rand = Math.random().toString(36).slice(2, 10);
  return `${IMPORT_ROOT}/${uid}/${Date.now()}-${rand}.${safeExt}`;
}

/**
 * Validate a client-supplied storage path server-side.
 *
 * This is an AUTHORIZATION check, not a formatting nicety: without it a signed-in
 * user could pass any path in the bucket (another user's CV photo, a portfolio
 * asset) and have the server download and AI-transcribe it for them. We require
 * an exact `cv-v2/imports/{uid}/` prefix, a single flat filename with no path
 * traversal, and a known extension.
 */
export function isValidImportPath(path: unknown, uid: string): path is string {
  if (typeof path !== 'string' || !path) return false;
  if (path.length > 512) return false;
  // No traversal, no absolute paths, no URL-encoded escapes, no backslashes.
  if (path.includes('..') || path.includes('%') || path.includes('\\')) return false;
  if (path.startsWith('/')) return false;

  const prefix = `${IMPORT_ROOT}/${uid}/`;
  if (!path.startsWith(prefix)) return false;

  const name = path.slice(prefix.length);
  // Exactly one flat segment — no nested folders under the user's own root.
  if (!name || name.includes('/')) return false;
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return false;

  const ext = (name.split('.').pop() || '').toLowerCase();
  return ext in IMPORT_EXTENSIONS;
}
