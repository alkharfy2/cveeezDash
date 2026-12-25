/**
 * Two free sources with a run of their own: the labour ministry's bulletin (#160, every new issue by itself since #163) and Indeed (#162).
 * Public job data only; nothing is sent to anyone. Only jobs in a field Sanad serves are stored.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { businessYmd } from '@/lib/tz';
import { alertOps, type OpsAlertDeps } from '../ops/alert';
import { recordSourceRun } from '../ops/source-alerts';
import type { BulletinIssue, BulletinSheet, BulletinSkip, ListedIssue } from '../sources/labour-bulletin';
import type { RawPosting } from '../sources/types';
import { mxForNormalized, storeInLanes } from './collect';
import { MAX_OPEN_DAYS } from './dates';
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

const MAX_PDF_BYTES = 40 * 1024 * 1024, MAX_LIST_BYTES = 4 * 1024 * 1024, DAY_MS = 86_400_000;
export interface BulletinRun extends Stored { issue: number; companies: number; skipped: { page: number; why: BulletinSkip }[]; images: number; seconds: Record<string, number> }

/** Puts one page's picture where anyone can open it and answers with its address. It is handed in by the cron route: Sanad holds customers' CVs, so
 * nothing in it can reach the public bucket by itself (PLAN S12). */
export type PublishPicture = (name: string, jpeg: Uint8Array) => Promise<string>;
export interface BulletinDeps extends FreeRunDeps {
  sheets?: (pdf: Uint8Array) => Promise<BulletinSheet[]>; render?: (pdf: Uint8Array) => Promise<Map<number, Uint8Array>>; publish?: PublishPicture;
}

export const BULLETIN_STATE = 'sanad_config/labour_bulletin';
/** What has been dealt with, what is still open for applying, and how many runs in a row could not open the ministry's page or the next file. */
interface BulletinState { seen: string[]; open: (BulletinIssue & { readAtMs: number })[]; last: number; failures: number; tries: number }
/** A job not read for ten days leaves the customers' lists (loadRecentMatchJobs), so an open issue is read again every week. */
const REREAD_MS = 6.5 * DAY_MS;
const GIVE_UP_AFTER = 3;
type BulletinFailure = 'unreadable' | 'not_a_pdf' | 'too_large' | 'issue_closed' | 'unreachable';
const WHY_AR: Record<BulletinFailure, string> = {
  unreadable: 'الملف صور من غير كلام مكتوب، أو شكل صفحاته اتغيّر', not_a_pdf: 'الملف مش PDF سليم', too_large: 'حجم الملف أكبر من المسموح',
  issue_closed: 'الشهر المكتوب عليه خلص', unreachable: 'الملف مش بيفتح من ٣ أيام',
};

/** Once a day: is there an issue of the ministry's bulletin that has not been read? One file a run, and only from its own tab of the ministry's page. */
export async function collectBulletin(deps: BulletinDeps): Promise<BulletinRun | { nothingNew: true; open: number[] } | { error: string; issue?: number | null }> {
  const { BULLETIN_LIST_URL, listedIssues, titleDeadline } = await import('../sources/labour-bulletin');
  const ref = deps.db.doc(BULLETIN_STATE), state: BulletinState = { seen: [], open: [], last: 0, failures: 0, tries: 0, ...(await ref.get()).data() };
  const first = !state.seen.length;
  const save = (patch: Partial<BulletinState>) => ref.set({ ...state, ...patch, checkedAtMs: deps.nowMs });
  const alert = (key: string, titleAr: string, bodyAr: string) => alertOps({ db: deps.db, env: deps.env, ...deps.alertDeps }, { key: `bulletin_${key}`, titleAr, bodyAr, link: '/dashboard/sanad/supply' });

  const page = await download(deps, BULLETIN_LIST_URL, MAX_LIST_BYTES), listed = 'error' in page ? null : listedIssues(new TextDecoder().decode(page.bytes));
  // None of the files known so far: the tabs have moved, and this is some other publication.
  if (!listed || !first && !listed.some(issue => state.seen.includes(issue.url))) {
    const failures = state.failures + 1;
    await save({ failures });
    if (failures === GIVE_UP_AFTER) await alert(`list_${businessYmd(deps.nowMs)}`, '⚠️ سند: مش قادر أتابع نشرة وزارة العمل',
      'صفحة الإصدارات على موقع الوزارة مش بتفتح أو شكلها اتغيّر بقالها ٣ أيام، فسند مش هيعرف بأي عدد جديد لحد ما تتراجع.');
    return { error: 'error' in page ? page.error : 'list_changed' };
  }

  state.failures = 0;
  const urls = new Set(listed.map(issue => issue.url)), deadline = (issue: ListedIssue) => titleDeadline(issue.title, deps.nowMs);
  const fresh = listed.filter(issue => !state.seen.includes(issue.url)), over = fresh.filter(issue => (deadline(issue) ?? Infinity) <= deps.nowMs);
  // Taken off the ministry's page, or past its last day: not read again.
  state.open = state.open.filter(issue => issue.validThroughMs > deps.nowMs && urls.has(issue.url));
  state.seen = [...state.seen, ...over.map(issue => issue.url)];
  // An old issue is no news; a number above the last one with a month that is over may be a slip in its title.
  const refuse = async (issue: ListedIssue, why: BulletinFailure) => why === 'issue_closed' && (first || (issue.number ?? 0) <= state.last) ? undefined : alert(`issue_${issue.url}`, '⚠️ سند: عدد جديد من نشرة وزارة العمل ما اتقراش',
    `${issue.number ? `العدد ${issue.number}` : `«${issue.title.slice(0, 60)}»`} نزل على موقع الوزارة وسند ماقدرش يستخدمه: ${WHY_AR[why]}. وظايفه مش هتظهر للعملاء لحد ما يتراجع.`);
  for (const issue of over) await refuse(issue, 'issue_closed');

  const due = [...state.open].sort((a, b) => a.readAtMs - b.readAtMs).find(issue => deps.nowMs - issue.readAtMs >= REREAD_MS);
  const next = fresh.filter(issue => !over.includes(issue)).sort((a, b) => (a.number ?? Infinity) - (b.number ?? Infinity))[0] ?? listed.find(issue => issue.url === due?.url);
  if (!next) { await save({ tries: 0 }); return { nothingNew: true, open: state.open.map(issue => issue.number) }; }

  const again = state.open.find(issue => issue.url === next.url), read = await readIssue(deps, next, again), done = { seen: [...new Set([...state.seen, next.url])], tries: 0 };
  if ('error' in read) {
    const passing = read.error === 'network' || read.error.startsWith('http_'), tries = state.tries + 1;
    if (passing && tries < GIVE_UP_AFTER) { await save({ tries }); return { error: read.error, issue: next.number }; }
    // Not tried for ever: the next issue would wait behind it.
    await save({ ...done, open: state.open.filter(issue => issue.url !== next.url) });
    await refuse(next, passing ? 'unreachable' : read.error as BulletinFailure);
    return { error: read.error, issue: next.number };
  }
  const { run, issue } = read, unfinished = run.pending > 0 || run.errors.length > 0;
  await save({ ...done, last: Math.max(state.last, issue.number), open: [...state.open.filter(one => one.url !== issue.url && one.number !== issue.number), { ...issue, readAtMs: unfinished ? 0 : deps.nowMs }] });
  const lost = run.skipped.filter(skip => skip.why === 'unreadable').length;
  if (lost > (lost + run.companies) * 0.1) await alert(`pages_${issue.url}`, '⚠️ سند: عدد من نشرة وزارة العمل اتقرا ناقص',
    `العدد ${issue.number}: اتقرت ${run.companies} صفحة، و${lost} صفحة مش مقروءة، فوظايف الصفحات دي مش هتظهر للعملاء.`);
  return run;
}

async function download(deps: FreeRunDeps, url: string, maxBytes: number): Promise<{ bytes: Uint8Array; modifiedMs: number | null } | { error: string }> {
  try {
    const res = await (deps.fetchImpl ?? fetch)(url, { redirect: 'error', signal: AbortSignal.timeout(60_000), headers: { 'user-agent': 'Mozilla/5.0 (compatible; job-supply-check)' } });
    if (!res.ok) return { error: `http_${res.status}` };
    if (Number(res.headers.get('content-length')) > maxBytes) return { error: 'too_large' };
    const bytes = new Uint8Array(await res.arrayBuffer()), modified = Date.parse(res.headers.get('last-modified') ?? '');
    return bytes.byteLength > maxBytes ? { error: 'too_large' } : { bytes, modifiedMs: modified <= deps.nowMs ? modified : null };
  } catch { return { error: 'network' }; }
}

async function readIssue(deps: BulletinDeps, listed: ListedIssue, again?: BulletinIssue): Promise<{ run: BulletinRun; issue: BulletinIssue } | { error: string }> {
  const { bulletinPostings, bulletinSheets, printedNumber, readBulletin, titleDeadline, uploadDeadline } = await import('../sources/labour-bulletin');
  const seconds: Record<string, number> = {};
  let last = Date.now();
  const lap = (name: string) => { seconds[name] = Math.round((Date.now() - last) / 100) / 10; last = Date.now(); };
  const file = await download(deps, listed.url, MAX_PDF_BYTES);
  if ('error' in file) return file;
  const pdf = file.bytes, postedAtMs = again?.postedAtMs ?? file.modifiedMs ?? deps.nowMs, validThroughMs = Math.min(titleDeadline(listed.title, postedAtMs) ?? uploadDeadline(postedAtMs), postedAtMs + MAX_OPEN_DAYS * DAY_MS);
  if (new TextDecoder().decode(pdf.subarray(0, 5)) !== '%PDF-') return { error: 'not_a_pdf' };
  // Past its last day there is nothing in it for anyone.
  if (validThroughMs <= deps.nowMs) return { error: 'issue_closed' };
  lap('fetch');
  const sheets = await (deps.sheets ?? bulletinSheets)(pdf).catch(() => null);
  if (!sheets) return { error: 'not_a_pdf' };
  const { pages, skipped } = readBulletin(sheets), number = listed.number ?? again?.number ?? printedNumber(sheets);
  lap('read');
  if (!pages.length || !number) return { error: 'unreadable' };
  const issue: BulletinIssue = { number, url: listed.url, postedAtMs, validThroughMs };

  // The customer's link opens the company's own page of the bulletin, with its number and address, not a hundred-page PDF. Without the picture: the PDF.
  const pictures = new Map<number, string>(), errors: string[] = [];
  const { publish } = deps;
  if (publish) try {
    const images = await (deps.render ?? (async bytes => (await import('../cv/pdf-poppler')).renderPdfPages(bytes)))(pdf);
    lap('render');
    const queue = pages.filter(page => images.has(page.page));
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
  return { run: { ...stored, issue: number, companies: pages.length, skipped, images: pictures.size, seconds }, issue };
}
