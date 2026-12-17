import type { Firestore } from 'firebase-admin/firestore';
import { readSanadRuntimeFresh, type SanadRuntime } from '../config';
import { readSanadHolidays } from '../alloc/config';
import { TANQEEB_ORIGIN, isAllowedTanqeebUrl, parseTanqeebDate, parseTanqeebDetail, parseTanqeebListing,
  tanqeebListingUrls, tanqeebToRawPosting, type TanqeebCard, type TanqeebWave } from '../sources/tanqeeb';
import { parseJobPost, type SanadJobFlag } from './parse';
import { getSanadLlmProviders } from '../llm/providers';
import type { SanadLlmProvider } from '../llm/types';
import { normalizePosting, type NormalizedPosting } from './normalize';
import { mxForPostings, storeAll } from './collect';
import { closePosting, COL, postingDocId } from './store';
import type { RawPosting } from '../sources/types';
import type { MxDeps } from './verify';

import { postingRevalidations, type RevalidationPosting } from './revalidate';

type Env = Record<string, string | undefined>;
export const TANQEEB_USER_AGENT = 'Mozilla/5.0 (compatible; CveeezSanadBot/1.0; +https://sanad.cveeez.net)';
export const tanqeebConfigured = (env: Env = process.env) => env.SANAD_TANQEEB_ENABLED === 'true';
/** A wave longer than one run's page budget starts where the previous WORKING day's run stopped (wrapping around),
 * so the tail is read on the following runs instead of never. The cron skips Friday and Saturday, so counting
 * calendar days would leave the pages those days would have read unread forever. A list that fits is read whole. */
/** Sunday–Thursday UTC days counted from the epoch (Friday/Saturday share Thursday's index). */
export function workingDayIndex(nowMs: number): number {
  const days = Math.floor(nowMs / 86_400_000), weekday = (days + 4) % 7; // 1970-01-01 was a Thursday; 0 = Sunday
  return Math.floor((days + 4) / 7) * 5 + Math.min(weekday, 4);
}
export function dailyListingSlice<T>(urls: readonly T[], maxPages: number, nowMs: number): T[] {
  if (urls.length <= maxPages) return urls.slice(0, Math.max(0, maxPages));
  const start = (workingDayIndex(nowMs) * maxPages) % urls.length;
  return Array.from({ length: maxPages }, (_, i) => urls[(start + i) % urls.length]);
}

export interface TanqeebSummary {
  listingPages: number; cards: number; freshCards: number; alreadyStored: number; details: number;
  postings: number; newPostings: number; nonEgypt: number; withContactEmail: number; bySource: Record<string, number>; errors: string[];
}
export interface TanqeebCollectDeps {
  db: Firestore; nowMs: number; env?: Env; fetchImpl?: typeof fetch; timeoutMs?: number;
  holidays?: ReadonlySet<string>; deadlineMs?: number; clock?: () => number; sleep?: (ms: number) => Promise<void>;
  readRuntime?: () => Promise<SanadRuntime>; mx?: MxDeps; providers?: readonly SanadLlmProvider[];
  /** «core» (default) also revalidates stored Tanqeeb postings; «more» only reads the newer tracks' pages. */
  wave?: TanqeebWave;
}

/** Free direct HTML intake. All fetches are sequential, allowlisted and separated by a quiet interval. */
export async function collectTanqeeb(deps: TanqeebCollectDeps): Promise<TanqeebSummary> {
  const s: TanqeebSummary = { listingPages: 0, cards: 0, freshCards: 0, alreadyStored: 0, details: 0,
    postings: 0, newPostings: 0, nonEgypt: 0, withContactEmail: 0, bySource: {}, errors: [] };
  const env = deps.env ?? process.env;
  if (!tanqeebConfigured(env)) return s;
  const runtime = deps.readRuntime ?? (() => readSanadRuntimeFresh(env, deps.db));
  if (!(await runtime()).enabled) return s;
  const setting = (key: string, fallback: number) => env[key] === undefined ? fallback : Number(env[key]);
  const maxPages = setting('SANAD_TANQEEB_MAX_LISTING_PAGES', 40);
  const maxDetails = setting('SANAD_TANQEEB_MAX_DETAILS', 120);
  const delay = setting('SANAD_TANQEEB_DELAY_MS', 1500);
  const timeout = deps.timeoutMs ?? 20_000;
  if (!Number.isSafeInteger(maxPages) || maxPages < 0 || maxPages > 40
    || !Number.isSafeInteger(maxDetails) || maxDetails < 0 || maxDetails > 120
    || !Number.isSafeInteger(delay) || delay < 0 || delay > 420_000
    || !Number.isFinite(timeout) || timeout <= 0) { s.errors.push('invalid_config'); return s; }
  const clock = deps.clock ?? Date.now;
  // Direct callers receive the same bounded run as cron. Reserve time for MX and storeAll.
  const deadlineMs = Math.min(deps.deadlineMs ?? Infinity, clock() + 420_000);
  const holidays = deps.holidays ?? await readSanadHolidays(deps.db);
  const sleep = deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  let stopped = false, lastRequestEnd: number | null = null;
  const stop = (code: string) => { if (!stopped) s.errors.push(code); stopped = true; };
  const atDeadline = () => clock() >= deadlineMs - 30_000;
  const ready = async () => {
    if (stopped) return false;
    if (atDeadline()) { stop('deadline'); return false; }
    if (!(await runtime()).enabled) { stop('runtime_disabled'); return false; }
    if (atDeadline()) { stop('deadline'); return false; }
    return true;
  };
  const request = async (url: string, kind: 'listing' | 'detail', closed?: () => Promise<void>): Promise<string | null> => {
    if (!isAllowedTanqeebUrl(url)) { s.errors.push(`${kind}:invalid_url`); return null; }
    if (stopped) return null;
    if (atDeadline()) { stop('deadline'); return null; }
    if (lastRequestEnd !== null) {
      const wait = Math.max(0, delay - (clock() - lastRequestEnd));
      if (clock() + wait >= deadlineMs - 30_000) { stop('deadline'); return null; }
      if (wait) await sleep(wait);
    }
    if (!await ready()) return null;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Math.min(timeout, Math.max(1, deadlineMs - clock() - 30_000)));
    try {
      if (kind === 'listing') s.listingPages++; else s.details++;
      const res = await (deps.fetchImpl ?? fetch)(url, { headers: { 'user-agent': TANQEEB_USER_AGENT },
        redirect: 'error', signal: ctrl.signal });
      if (res.status === 403 || res.status === 429) {
        stop(res.status === 403 ? 'blocked' : 'rate_limited'); return null;
      }
      if (kind === 'detail' && (res.status === 404 || res.status === 410)) { await closed?.(); return null; }
      if (!res.ok) { s.errors.push(`${kind}:http_${res.status}`); return null; }
      return await res.text();
    } catch {
      s.errors.push(`${kind}:${ctrl.signal.aborted ? 'timeout' : 'network'}`); return null;
    } finally { clearTimeout(timer); lastRequestEnd = clock(); }
  };

  const revalidate: TanqeebCard[] = [];
  const previous = new Map<string, RevalidationPosting>();
  const wave = deps.wave ?? 'core';
  if (wave === 'core' && maxDetails && await ready()) {
    try {
      for (const post of await postingRevalidations(deps.db, 'tanqeeb', deps.nowMs, holidays)) {
        if (!/^\d{1,12}$/.test(post.sourceJobId)) continue;
        const url = post.sourceUrl ?? `${TANQEEB_ORIGIN}/jobs-in-egypt/all/jobs/0${post.sourceJobId}.html`;
        if (!isAllowedTanqeebUrl(url)) continue;
        previous.set(post.sourceJobId, post);
        revalidate.push({ id: post.sourceJobId, url, title: post.title, company: post.employerName ?? null,
          country: null, locationText: null, dateText: null, source: post.publisher ?? null, contactEmail: null,
          applyUrl: null, confidential: post.confidential === true, closed: false });
      }
    } catch { s.errors.push('revalidation:lookup_failed'); }
  }
  const cards = new Map<string, TanqeebCard>(), closedIds = new Set<string>();
  for (const url of dailyListingSlice(tanqeebListingUrls(wave), maxPages, deps.nowMs)) {
    if (stopped) break;
    const html = await request(url, 'listing');
    if (html === null) continue;
    let parsed: ReturnType<typeof parseTanqeebListing>;
    try { parsed = parseTanqeebListing(html, new URL(url).pathname.startsWith('/ar/') ? 'ar' : 'en'); }
    catch { s.errors.push('listing:parse_failed'); continue; }
    for (const id of parsed.closedIds) {
      cards.delete(id);
      if (closedIds.has(id)) continue;
      closedIds.add(id);
      if (!await ready()) break;
      try { await closePosting(deps.db, 'tanqeeb', id, deps.nowMs); }
      catch { s.errors.push('listing:close_failed'); }
    }
    if (!parsed.cards.length && !parsed.closedIds.length) s.errors.push('listing:empty_or_changed_template');
    for (const card of parsed.cards) {
      if (closedIds.has(card.id)) continue;
      const prior = cards.get(card.id);
      // Prefer structured English metadata over the same id's sparse Arabic/mobile card.
      if (!prior || (!prior.contactEmail && card.contactEmail)) cards.set(card.id, card);
    }
  }
  s.cards = cards.size;
  const fresh = [...cards.values()].map(card => ({ card, date: parseTanqeebDate(card.dateText ?? '', deps.nowMs) }))
    .filter(({ date }) => !('postedAtMs' in date) || date.postedAtMs >= deps.nowMs - 10 * 86_400_000)
    .sort((a, b) => ('postedAtMs' in b.date ? b.date.postedAtMs : -Infinity)
      - ('postedAtMs' in a.date ? a.date.postedAtMs : -Infinity));
  s.freshCards = fresh.length;
  if (stopped || !maxDetails) return s;

  const pending: TanqeebCard[] = [];
  // One existence read per fresh id, in bounded getAll batches, never a per-card get().
  for (let i = 0; i < fresh.length; i += 250) {
    if (!await ready()) break;
    const batch = fresh.slice(i, i + 250);
    try {
      const docs = await deps.db.getAll(...batch.map(({ card }) => deps.db.doc(`${COL.postings}/${postingDocId('tanqeeb', card.id)}`)),
        { fieldMask: ['sourceJobId'] });
      docs.forEach((doc, index) => { if (doc.exists) s.alreadyStored++; else pending.push(batch[index].card); });
    } catch { s.errors.push('listing:stored_lookup_failed'); }
  }
  const raws: RawPosting[] = [], normalized: NormalizedPosting[] = [];
  let providers = deps.providers;
  // Revalidate even if the posting disappeared from all current listing pages.
  const revisits = revalidate.filter(card => !closedIds.has(card.id)).map(card => cards.get(card.id) ?? card);
  const details = [...revisits, ...pending.filter(card => !revisits.some(old => old.id === card.id))].slice(0, maxDetails);
  for (const card of details) {
    if (stopped) break;
    const close = () => closePosting(deps.db, 'tanqeeb', card.id, deps.nowMs);
    const html = await request(card.url, 'detail', close);
    if (html === null) continue;
    let detail;
    try { detail = parseTanqeebDetail(html); }
    catch { s.errors.push('detail:parse_failed'); continue; }
    if (detail.closed || (detail.validThroughMs != null && detail.validThroughMs <= deps.nowMs)) {
      try { await close(); } catch { s.errors.push('detail:close_failed'); }
      continue;
    }
    if (!detail.title || !detail.description) { s.errors.push('detail:empty_or_changed_template'); continue; }
    const raw = tanqeebToRawPosting(card, detail, deps.nowMs);
    if (!raw) {
      s.nonEgypt++;
      try { await close(); } catch { s.errors.push('detail:close_failed'); }
      continue;
    }
    const post = normalizePosting(raw), prior = previous.get(card.id);
    if (prior && (post.description !== prior.description || prior.flags?.includes('parse_failed'))
      && !post.flags.includes('fee_request') && !post.flags.includes('truncated')) {
      // Reuse the budgeted public-post parser, including its scam check. Missing verdicts
      // stay held; the same bounded revalidation path retries them on a later run.
      let flags: SanadJobFlag[] = ['parse_failed'];
      if (!atDeadline()) {
        try {
          providers ??= getSanadLlmProviders(env, { db: deps.db, pool: 'free' });
          const result = await parseJobPost({ rawText: raw.description, providers, env });
          flags = result.flags.filter(flag => ['fee_request', 'scam_signals', 'parse_failed', 'truncated'].includes(flag));
        } catch { /* No parser/network error text enters the source report. */ }
      }
      post.flags = [...new Set([...post.flags, ...flags])];
    }
    raws.push(raw); normalized.push(post);
    if (raw.contactEmail) s.withContactEmail++;
    // Fixed labels keep untrusted source text (including possible emails) out of the public report.
    const source = ['Tanqeeb.com', 'Forasna', 'LinkedIn', 'mourjan', 'وظف.كوم', 'Wuzzuf .com'].includes(raw.publisher ?? '')
      ? raw.publisher! : 'other';
    s.bySource[source] = (s.bySource[source] ?? 0) + 1;
  }
  if (raws.length) {
    if (!(await runtime()).enabled) { stop('runtime_disabled'); return s; }
    const deadline = { deadlineMs, clock };
    const mx = await mxForPostings(raws, new Map(), deps.mx, deadline);
    if (!(await runtime()).enabled) { stop('runtime_disabled'); return s; }
    const stored = { postings: 0, newPostings: 0, byDisposition: {}, errors: [] as string[] };
    const outcome = await storeAll(deps.db, normalized, deps.nowMs, mx, undefined, stored, 'tanqeeb', holidays, deadline);
    s.postings = stored.postings; s.newPostings = stored.newPostings;
    if (stored.errors.length) s.errors.push('store_failed');
    if (outcome.timedOut && !s.errors.includes('deadline')) s.errors.push('deadline');
  }
  return s;
}
