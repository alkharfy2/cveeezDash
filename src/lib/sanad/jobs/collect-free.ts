/**
 * Two free sources with a run of their own: one issue of the labour ministry's bulletin (#160, on trial, started by hand) and Indeed (#162).
 * Public job data only; nothing is sent to anyone. Only jobs in a field Sanad serves are stored.
 */
import type { Firestore } from 'firebase-admin/firestore';
import type { OpsAlertDeps } from '../ops/alert';
import { recordSourceRun } from '../ops/source-alerts';
import type { BulletinIssue, BulletinSkip } from '../sources/labour-bulletin';
import type { RawPosting } from '../sources/types';
import { mxForNormalized, storeInLanes } from './collect';
import { normalizePosting } from './normalize';
import type { MxDeps } from './verify';

export interface FreeRunDeps {
  db: Firestore; nowMs: number; deadlineMs: number; holidays: ReadonlySet<string>;
  fetchImpl?: typeof fetch; env?: Record<string, string | undefined>; mx?: MxDeps; alertDeps?: Omit<OpsAlertDeps, 'db'>;
}
interface Stored { jobs: number; noRole: number; postings: number; newPostings: number; pending: number; byDisposition: Record<string, number>; errors: string[] }

async function store(deps: FreeRunDeps, source: string, raws: readonly RawPosting[], errors: string[]): Promise<Stored> {
  const all = raws.map(normalizePosting), served = all.filter(p => p.roleId), deadline = { deadlineMs: deps.deadlineMs, clock: Date.now };
  const out = { jobs: all.length, noRole: all.length - served.length, postings: 0, newPostings: 0, byDisposition: {}, errors };
  const mx = await mxForNormalized(served, new Map(), deps.mx, deadline);
  const { pending } = await storeInLanes(deps.db, served, deps.nowMs, mx, out, source, deps.holidays, deadline);
  return { ...out, pending };
}

export async function collectIndeed(deps: FreeRunDeps): Promise<Stored & { pages: number } | { skipped: 'no_key' }> {
  const { fetchIndeed } = await import('../sources/indeed');
  const key = (deps.env ?? process.env).SANAD_INDEED_API_KEY?.trim();
  if (!key) return { skipped: 'no_key' };
  const read = await fetchIndeed(key, { nowMs: deps.nowMs, fetchImpl: deps.fetchImpl });
  await recordSourceRun({ db: deps.db, env: deps.env, ...deps.alertDeps }, { source: 'indeed', nowMs: deps.nowMs, ok: !read.error, yielded: read.postings.length });
  return { pages: read.pages, ...await store(deps, 'indeed', read.postings, read.error ? [read.error] : []) };
}

const MAX_PDF_BYTES = 40 * 1024 * 1024;
export interface BulletinRun extends Stored { issue: number; companies: number; skipped: { page: number; why: BulletinSkip }[]; images: number; seconds: Record<string, number> }

export async function collectBulletin(deps: FreeRunDeps & { issue?: BulletinIssue; render?: (pdf: Uint8Array) => Promise<Map<number, Uint8Array>>;
  /** Puts one page's picture where anyone can open it and answers with its address. */ publish?: (name: string, jpeg: Uint8Array) => Promise<string> }): Promise<BulletinRun | { error: string }> {
  const { BULLETIN_ISSUE, bulletinPostings, bulletinSheets, readBulletin } = await import('../sources/labour-bulletin');
  const issue = deps.issue ?? BULLETIN_ISSUE, seconds: Record<string, number> = {};
  let last = Date.now();
  const lap = (name: string) => { seconds[name] = Math.round((Date.now() - last) / 100) / 10; last = Date.now(); };
  // Past its last day there is nothing in it for anyone.
  if (issue.validThroughMs <= deps.nowMs) return { error: 'issue_closed' };
  let pdf: Uint8Array;
  try {
    const res = await (deps.fetchImpl ?? fetch)(issue.url, { redirect: 'error', signal: AbortSignal.timeout(60_000), headers: { 'user-agent': 'Mozilla/5.0 (compatible; job-supply-check)' } });
    if (!res.ok) return { error: `http_${res.status}` };
    if (Number(res.headers.get('content-length')) > MAX_PDF_BYTES) return { error: 'too_large' };
    pdf = new Uint8Array(await res.arrayBuffer());
    if (pdf.byteLength > MAX_PDF_BYTES || new TextDecoder().decode(pdf.subarray(0, 5)) !== '%PDF-') return { error: 'not_a_pdf' };
  } catch { return { error: 'network' }; }
  lap('fetch');
  const { pages, skipped } = readBulletin(await bulletinSheets(pdf), issue.number);
  lap('read');
  if (!pages.length) return { error: 'unreadable' };

  // The customer's link opens the company's own page of the bulletin, with its number and address, not a hundred-page PDF. Without the picture: the PDF.
  const pictures = new Map<number, string>(), errors: string[] = [];
  try {
    const images = await (deps.render ?? (async bytes => (await import('../cv/pdf-poppler')).renderPdfPages(bytes)))(pdf);
    lap('render');
    const queue = pages.filter(page => images.has(page.page)), publish = deps.publish ?? publishPicture;
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (let page = queue.shift(); page; page = queue.shift()) {
        const url = await publish(`${issue.number}/${String(page.page).padStart(3, '0')}.jpg`, images.get(page.page)!).catch(() => null);
        if (url) pictures.set(page.page, url);
      }
    }));
  } catch { errors.push('render_failed'); }
  lap('pictures');
  if (pictures.size < pages.length) errors.push(`pictures ${pictures.size}/${pages.length}`);
  const raws = pages.flatMap(page => bulletinPostings(page, issue, deps.nowMs, pictures.get(page.page) ?? `${issue.url}#page=${page.page}`));
  const stored = await store(deps, 'bulletin', raws, errors);
  lap('store');
  return { ...stored, issue: issue.number, companies: pages.length, skipped, images: pictures.size, seconds };
}

async function publishPicture(name: string, jpeg: Uint8Array): Promise<string> {
  const { PutObjectCommand } = await import('@aws-sdk/client-s3');
  const { r2Client, R2_BUCKET, R2_PUBLIC_URL } = await import('@/lib/r2');
  if (!R2_PUBLIC_URL) throw new Error('no public address');
  const Key = `sanad/labour-bulletin/${name}`;
  await r2Client.send(new PutObjectCommand({ Bucket: R2_BUCKET, Key, Body: jpeg, ContentType: 'image/jpeg', CacheControl: 'public, max-age=31536000' }));
  return `${R2_PUBLIC_URL}/${Key}`;
}
