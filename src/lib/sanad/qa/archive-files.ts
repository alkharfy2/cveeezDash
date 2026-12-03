import type { Firestore } from 'firebase-admin/firestore';
import { FUNNEL_LIMITS } from '../funnel/types';

/** Same public task-file bucket boundary as cv-harvest/sources.ts's private isOwnR2Url.
 * That helper also runs harvesting models and logs file labels, so QA does not invoke it.
 * Match the parsed origin/path too, disallow credentials and reject redirects. */
export function ownTaskFileUrl(raw: string, publicBase: string): boolean {
  if (!publicBase) return false;
  try {
    const base = new URL(publicBase), url = new URL(raw);
    const prefix = `${base.pathname.replace(/\/$/, '')}/`;
    return base.protocol === 'https:' && url.protocol === 'https:' && !url.username && !url.password
      && url.origin === base.origin && raw.startsWith(`${publicBase.replace(/\/$/, '')}/`)
      && url.pathname.startsWith(prefix);
  } catch { return false; }
}
export function supportedKind(mime: string): 'pdf' | 'image' | null {
  if (mime === 'application/pdf') return 'pdf';
  return ['image/jpeg', 'image/png', 'image/webp'].includes(mime) ? 'image' : null;
}
export function urlFileKind(url: string): 'pdf' | 'image' | null {
  try {
    const path = new URL(url).pathname;
    if (/\.pdf$/i.test(path)) return 'pdf';
    return /\.(png|jpe?g|webp)$/i.test(path) ? 'image' : null;
  } catch { return null; }
}
export class ArchiveFileError extends Error {
  constructor(readonly code: 'download_failed' | 'file_too_large' | 'no_supported_file') { super(code); }
}
/** Buffers remain in memory; no QA temp files or uploads. Bounds streaming/chunked bodies as well. */
export async function downloadArchiveFile(urls: unknown, publicBase: string, fetcher: typeof fetch = fetch) {
  if (!Array.isArray(urls)) throw new ArchiveFileError('no_supported_file');
  let failure: ArchiveFileError['code'] = 'no_supported_file';
  for (const url of urls.slice(0, 10)) {
    if (typeof url !== 'string' || !ownTaskFileUrl(url, publicBase)) continue;
    try {
      const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(20_000), cache: 'no-store' });
      if (!response.ok) { await response.body?.cancel(); failure = 'download_failed'; continue; }
      const mimeType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
      const kind = supportedKind(mimeType);
      if (!kind) { await response.body?.cancel(); continue; }
      const max = kind === 'pdf' ? FUNNEL_LIMITS.pdfMaxBytes : FUNNEL_LIMITS.imageMaxBytes;
      if (Number(response.headers.get('content-length')) > max) { await response.body?.cancel(); failure = 'file_too_large'; continue; }
      const reader = response.body?.getReader();
      if (!reader) { failure = 'download_failed'; continue; }
      const chunks: Uint8Array[] = []; let size = 0;
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          size += next.value.byteLength;
          if (size > max) { await reader.cancel(); throw new ArchiveFileError('file_too_large'); }
          chunks.push(next.value);
        }
      } finally { reader.releaseLock(); }
      if (!size) { failure = 'download_failed'; continue; }
      return { kind, mimeType, bytes: new Uint8Array(Buffer.concat(chunks)) };
    } catch (error) { failure = error instanceof ArchiveFileError ? error.code : 'download_failed'; }
  }
  throw new ArchiveFileError(failure);
}
export interface ArchiveCandidate { id: string; language: 'ar' | 'en' | 'unknown'; pdf: boolean; order: number }
function taskLanguage(data: Record<string, unknown>): string {
  const direct = data.language ?? data.cvLanguage;
  if (typeof direct === 'string' && direct.trim()) return direct.trim().toLowerCase();
  // Current Task stores language on services; retain unknown for bilingual/conflicting services.
  const languages = new Set((Array.isArray(data.services) ? data.services : []).flatMap(service =>
    service && typeof service === 'object' && 'language' in service && typeof service.language === 'string'
      ? [service.language.trim().toLowerCase()] : []));
  return languages.size === 1 ? [...languages][0] : '';
}
export function selectArchiveCandidates(tasks: { id: string; data: Record<string, unknown> }[]): string[] {
  const candidates = tasks.flatMap(({ id, data }, order): ArchiveCandidate[] => {
    const urls = Array.isArray(data.oldCvUrls) ? data.oldCvUrls.filter((s): s is string => typeof s === 'string') : [];
    if (!urls.length || !urls.some(u => urlFileKind(u))) return [];
    const lang = taskLanguage(data);
    return [{ id, language: /^(ar|arabic|عربي|عربى|العربية)$/.test(lang) ? 'ar' : /^(en|english|انجليزي|إنجليزي|الإنجليزية)$/.test(lang) ? 'en' : 'unknown',
      pdf: urls.some(u => urlFileKind(u) === 'pdf'), order }];
  });
  const sorted = candidates.sort((a, b) => Number(b.pdf) - Number(a.pdf) || a.order - b.order || a.id.localeCompare(b.id));
  const selected = new Set([...sorted.filter(c => c.language === 'ar').slice(0, 10), ...sorted.filter(c => c.language === 'en').slice(0, 10)].map(c => c.id));
  for (const c of sorted) if (selected.size < 20) selected.add(c.id);
  return sorted.filter(c => selected.has(c.id)).map(c => c.id);
}
export async function archiveCandidateIds(db: Firestore) {
  // One bounded query: no paging/scanning beyond 300 task reads, stable tie order by document id.
  const snapshot = await db.collection('tasks').orderBy('createdAt', 'desc').orderBy('__name__', 'desc').limit(300).get();
  return selectArchiveCandidates(snapshot.docs.map(d => ({ id: d.id, data: d.data() })));
}
