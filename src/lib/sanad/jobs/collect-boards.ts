import type { Firestore } from 'firebase-admin/firestore';
import { readSanadRuntimeFresh, type SanadRuntime } from '../config';
import { readSanadHolidays } from '../alloc/config';
import { BOARD_ROLE_QUERIES } from './roles';
import { LINKEDIN_HEADERS, buildLinkedInSearchUrl, buildLinkedInPostingUrl, isAllowedLinkedInUrl, linkedInPostedAtMs,
  parseLinkedInSearch, parseLinkedInPosting, linkedInToRawPosting, type LinkedInCard } from '../sources/linkedin';
import { fetchIndeed, parseIndeedResults } from '../sources/indeed';
import type { RawPosting } from '../sources/types';
import { normalizePosting } from './normalize';
import { mxForPostings, storeAll } from './collect';
import { COL, postingDocId } from './store';
import type { MxDeps } from './verify';

type Env = Record<string, string | undefined>;
type Site = 'linkedin' | 'indeed';
export const linkedinConfigured = (env: Env = process.env) => env.SANAD_LINKEDIN_ENABLED === 'true';
export const indeedConfigured = (env: Env = process.env) => env.SANAD_INDEED_ENABLED === 'true';
export const boardsConfigured = (env: Env = process.env) => linkedinConfigured(env) || indeedConfigured(env);
export interface BoardSummary {
  queries: number; cards: number; fresh: number; alreadyStored: number; details: number;
  postings: number; newPostings: number; withEmail: number; errors: string[];
}
export type BoardsSummary = Record<Site, BoardSummary>;
export interface BoardsCollectDeps {
  db: Firestore; nowMs: number; env?: Env; fetchImpl?: typeof fetch; timeoutMs?: number;
  holidays?: ReadonlySet<string>; deadlineMs?: number; clock?: () => number; sleep?: (ms: number) => Promise<void>;
  random?: () => number; readRuntime?: () => Promise<SanadRuntime>; mx?: MxDeps;
}
const empty = (): BoardSummary => ({ queries: 0, cards: 0, fresh: 0, alreadyStored: 0, details: 0,
  postings: 0, newPostings: 0, withEmail: 0, errors: [] });

/** Independent site stops, sequential requests, one search page per canonical query. */
export async function collectBoards(deps: BoardsCollectDeps): Promise<BoardsSummary> {
  const summary: BoardsSummary = { linkedin: empty(), indeed: empty() };
  const env = deps.env ?? process.env;
  if (!boardsConfigured(env)) return summary;
  const runtime = deps.readRuntime ?? (() => readSanadRuntimeFresh(env, deps.db));
  if (!(await runtime()).enabled) return summary;
  const maxDetails = env.SANAD_LINKEDIN_MAX_DETAILS === undefined ? 30 : Number(env.SANAD_LINKEDIN_MAX_DETAILS);
  const timeout = deps.timeoutMs ?? 20_000;
  if ((linkedinConfigured(env) && (!Number.isSafeInteger(maxDetails) || maxDetails < 0 || maxDetails > 120))
    || !Number.isFinite(timeout) || timeout <= 0) {
    for (const site of ['linkedin', 'indeed'] as const) {
      if (site === 'linkedin' ? linkedinConfigured(env) : indeedConfigured(env)) summary[site].errors.push(`${site}:invalid_config`);
    }
    return summary;
  }
  const clock = deps.clock ?? Date.now;
  const deadlineMs = Math.min(deps.deadlineMs ?? Infinity, clock() + 420_000);
  const holidays = deps.holidays ?? await readSanadHolidays(deps.db);
  const sleep = deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const random = deps.random ?? Math.random;
  const deadline = { deadlineMs, clock };
  const stopped = new Set<Site>();
  const lastEnd: Partial<Record<Site, number>> = {};
  const error = (site: Site, code: string) => summary[site].errors.push(`${site}:${code}`);
  const stop = (site: Site, code: string) => { if (!stopped.has(site)) error(site, code); stopped.add(site); };
  const ready = async (site: Site, allowBlocked = false) => {
    if (stopped.has(site) && !allowBlocked) return false;
    if (clock() >= deadlineMs - 30_000) { stop(site, 'deadline'); return false; }
    if (!(await runtime()).enabled) { stop(site, 'runtime_disabled'); return false; }
    if (clock() >= deadlineMs - 30_000) { stop(site, 'deadline'); return false; }
    return true;
  };
  const request = async (site: Site, kind: 'query' | 'detail', queryOrUrl: string): Promise<string | null> => {
    if (stopped.has(site)) return null;
    if (site === 'linkedin' && !isAllowedLinkedInUrl(queryOrUrl)) { error(site, 'invalid_url'); return null; }
    if (lastEnd[site] !== undefined) {
      const interval = site === 'linkedin' ? 3000 + Math.floor(Math.min(1, Math.max(0, random())) * 4000) : 2000;
      const wait = Math.max(0, interval - (clock() - lastEnd[site]!));
      if (clock() + wait >= deadlineMs - 30_000) { stop(site, 'deadline'); return null; }
      if (wait) await sleep(wait);
    }
    if (!await ready(site)) return null;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Math.min(timeout, Math.max(1, deadlineMs - clock() - 30_000)));
    try {
      if (kind === 'query') summary[site].queries++; else summary[site].details++;
      const res = site === 'indeed' ? await fetchIndeed(queryOrUrl, { fetchImpl: deps.fetchImpl, signal: ctrl.signal })
        : await (deps.fetchImpl ?? fetch)(queryOrUrl, { headers: LINKEDIN_HEADERS, redirect: 'error', signal: ctrl.signal });
      if ([403, 429, 999].includes(res.status)) {
        stop(site, res.status === 429 ? 'rate_limited' : 'blocked'); return null;
      }
      if (!res.ok) { error(site, `${kind}:http_${res.status}`); return null; }
      return await res.text();
    } catch { error(site, `${kind}:${ctrl.signal.aborted ? 'timeout' : 'network'}`); return null; }
    finally { clearTimeout(timer); lastEnd[site] = clock(); }
  };
  const fresh = (ms: number | null) => ms !== null && ms <= deps.nowMs && ms >= deps.nowMs - 10 * 86_400_000;
  const pending = async <T extends { id: string }>(site: Site, items: T[], allowBlocked = false): Promise<T[]> => {
    const result: T[] = [];
    for (let i = 0; i < items.length; i += 250) {
      if (!await ready(site, allowBlocked)) break;
      const batch = items.slice(i, i + 250);
      try {
        const docs = await deps.db.getAll(...batch.map(item => deps.db.doc(`${COL.postings}/${postingDocId(site, item.id)}`)),
          { fieldMask: ['sourceJobId'] });
        docs.forEach((doc, index) => { if (doc.exists) summary[site].alreadyStored++; else result.push(batch[index]); });
      } catch { error(site, 'stored_lookup_failed'); }
    }
    return result;
  };
  const store = async (site: Site, raws: RawPosting[]) => {
    if (!raws.length) return;
    // A source block still permits persisting descriptions fetched successfully before the block.
    if (clock() >= deadlineMs - 5000) { error(site, 'deadline'); return; }
    if (!(await runtime()).enabled) { error(site, 'runtime_disabled'); return; }
    const normalized = raws.map(normalizePosting);
    summary[site].withEmail = normalized.filter(p => p.recipient.applyEmail).length;
    const mx = await mxForPostings(raws, new Map(), deps.mx, deadline);
    if (!(await runtime()).enabled) { error(site, 'runtime_disabled'); return; }
    const stored = { postings: 0, newPostings: 0, byDisposition: {}, errors: [] as string[] };
    const outcome = await storeAll(deps.db, normalized, deps.nowMs, mx, undefined, stored, site, holidays, deadline);
    summary[site].postings = stored.postings; summary[site].newPostings = stored.newPostings;
    if (stored.errors.length) error(site, 'store_failed');
    if (outcome.timedOut && !summary[site].errors.includes(`${site}:deadline`)) error(site, 'deadline');
  };

  if (linkedinConfigured(env)) {
    const cards = new Map<string, LinkedInCard>();
    for (const query of BOARD_ROLE_QUERIES) {
      if (stopped.has('linkedin')) break;
      const html = await request('linkedin', 'query', buildLinkedInSearchUrl(query));
      if (html === null) continue;
      try {
        for (const card of parseLinkedInSearch(html)) cards.set(card.id, card);
      } catch { error('linkedin', 'query:parse_failed'); }
    }
    summary.linkedin.cards = cards.size;
    const recent = [...cards.values()].filter(c => fresh(linkedInPostedAtMs(c.postedDate)))
      .sort((a, b) => linkedInPostedAtMs(b.postedDate)! - linkedInPostedAtMs(a.postedDate)!);
    summary.linkedin.fresh = recent.length;
    const raws: RawPosting[] = [];
    if (maxDetails) for (const card of (await pending('linkedin', recent)).slice(0, maxDetails)) {
      const html = await request('linkedin', 'detail', buildLinkedInPostingUrl(card.id));
      if (html === null) { if (stopped.has('linkedin')) break; continue; }
      try {
        const detail = parseLinkedInPosting(html);
        if (!detail.description) { error('linkedin', 'detail:empty_or_changed_template'); continue; }
        raws.push(linkedInToRawPosting(card, detail, deps.nowMs));
      } catch { error('linkedin', 'detail:parse_failed'); }
    }
    await store('linkedin', raws);
  }
  if (indeedConfigured(env)) {
    const cards = new Map<string, RawPosting>();
    for (const query of BOARD_ROLE_QUERIES) {
      if (stopped.has('indeed')) break;
      const json = await request('indeed', 'query', query);
      if (json === null) continue;
      try {
        for (const raw of parseIndeedResults(JSON.parse(json), deps.nowMs)) cards.set(raw.sourceJobId, raw);
      } catch { error('indeed', 'query:parse_failed'); }
    }
    summary.indeed.cards = cards.size;
    const recent = [...cards.values()].filter(c => fresh(c.postedAtMs)).sort((a, b) => b.postedAtMs! - a.postedAtMs!);
    summary.indeed.fresh = recent.length;
    const unstored = await pending('indeed', recent.map(raw => ({ id: raw.sourceJobId, raw })), true);
    await store('indeed', unstored.map(item => item.raw).filter(raw => raw.description.length > 0));
  }
  return summary;
}
