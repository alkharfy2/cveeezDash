import { isValidApplyUrl, isValidPublicUrl, domainWithin } from '../jobs/checks';
import { MAX_POST_CHARS } from '../jobs/parse';
import { htmlToText } from './telegram';
import type { RawPosting } from './types';

/**
 * Indeed's newest ads in Egypt (#162), read the way the open-source JobSpy reads them (request shape and headers from JobSpy, MIT,
 * Copyright (c) 2023 Cullen Watson): Indeed's own app interface, which refuses any other caller. The owner knows this and asked for it
 * (2026-12-25). So: off unless the server holds the key, a handful of requests a day, and a refusal ends the run. Nothing here retries,
 * changes its address or its name to get past one.
 */
export const INDEED_API_URL = 'https://apis.indeed.com/graphql';
const MAX_PAGES = 6, PAGE_GAP_MS = 1_500;
const headers = (key: string) => ({
  'content-type': 'application/json', accept: 'application/json', 'accept-language': 'en-US,en;q=0.9', 'indeed-api-key': key,
  'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Indeed App 193.1',
  'indeed-app-info': 'appv=193.1; appid=com.indeed.jobsearch; osv=16.6.1; os=ios; dtype=phone', 'indeed-co': 'EG', 'indeed-locale': 'en-EG',
});
/** Every ad of the last three days, any job: about 300 in Egypt, 100 a page. */
const query = (cursor: string | null) => `query GetJobData { jobSearch(location: {where: "Egypt", radius: 50, radiusUnit: MILES} limit: 100 ${cursor ? `cursor: ${JSON.stringify(cursor)}` : ''} sort: DATE filters: [{ date: { field: "dateOnIndeed", start: "72h" } }]) {
  pageInfo { nextCursor } results { job { key title sourceEmployerName dateOnIndeed description { html } location { countryCode admin1Code city }
  employer { name dossier { links { corporateWebsite } } } recruit { viewJobUrl } } } } }`;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {};
const str = (v: unknown): string | null => typeof v === 'string' && v.trim() ? v.trim() : null;
/** ISO 3166-2:EG. The town alone is often one nobody listed; its governorate is always known. */
const GOVERNORATE: Record<string, string> = {
  ALX: 'Alexandria', ASN: 'Aswan', AST: 'Assiut', BA: 'Red Sea', BH: 'Beheira', BNS: 'Beni Suef', C: 'Cairo', DK: 'Dakahlia', DT: 'Damietta', FYM: 'Fayoum', GH: 'Gharbia',
  GZ: 'Giza', IS: 'Ismailia', JS: 'South Sinai', KB: 'Qalyubia', KFS: 'Kafr El Sheikh', KN: 'Qena', LX: 'Luxor', MN: 'Minya', MNF: 'Monufia', MT: 'Matrouh', PTS: 'Port Said',
  SHG: 'Sohag', SHR: 'Sharqia', SIN: 'North Sinai', SN: 'North Sinai', SUZ: 'Suez', WAD: 'New Valley',
};

export function indeedToPosting(value: unknown, observedAtMs: number): RawPosting | null {
  const job = obj(value), location = obj(job.location), employer = obj(job.employer), key = str(job.key), title = str(job.title);
  if (location.countryCode !== 'EG' || !key || !/^[a-zA-Z0-9_-]+$/.test(key) || !title) return null;
  const own = str(obj(job.recruit).viewJobUrl), page = `https://eg.indeed.com/viewjob?jk=${encodeURIComponent(key)}`;
  const website = str(obj(obj(employer.dossier).links).corporateWebsite), code = str(location.admin1Code) ?? '';
  const applyLink = own && isValidApplyUrl(own) && !domainWithin(new URL(own).hostname, 'indeed.com') ? own : page;
  return {
    source: 'indeed', sourceJobId: key, sourceUrl: page, observedAtMs, title, publisher: 'Indeed',
    employerName: str(employer.name) ?? str(job.sourceEmployerName), employerWebsite: website && isValidPublicUrl(website) ? website : null,
    locationText: [str(location.city), Object.hasOwn(GOVERNORATE, code) ? GOVERNORATE[code] : null, 'Egypt'].filter(Boolean).join(', '),
    description: htmlToText((str(obj(job.description).html) ?? '').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')).slice(0, MAX_POST_CHARS * 4),
    ageLabel: null, postedAtMs: typeof job.dateOnIndeed === 'number' && job.dateOnIndeed > 0 ? Math.min(job.dateOnIndeed, observedAtMs) : null,
    applyOptions: [{ publisher: 'Indeed', url: applyLink }], applyLink,
  };
}

/** `error` ends the reading; the pages before it are kept. */
export async function fetchIndeed(key: string, opts: { nowMs: number; fetchImpl?: typeof fetch; timeoutMs?: number; gapMs?: number }): Promise<{ postings: RawPosting[]; pages: number; error: string | null }> {
  const found = new Map<string, RawPosting>();
  let cursor: string | null = null, pages = 0;
  const end = (error: string | null) => ({ postings: [...found.values()], pages, error });
  while (pages < MAX_PAGES) {
    if (pages) await new Promise(done => setTimeout(done, opts.gapMs ?? PAGE_GAP_MS));
    let search: Obj;
    try {
      const res: Response = await (opts.fetchImpl ?? fetch)(INDEED_API_URL, { method: 'POST', redirect: 'error', headers: headers(key),
        body: JSON.stringify({ query: query(cursor) }), signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000) });
      if (!res.ok) return end(`http_${res.status}`);
      search = obj(obj(obj(await res.json()).data).jobSearch);
    } catch { return end('network'); }
    if (!Array.isArray(search.results)) return end('shape');
    pages++;
    for (const result of search.results) {
      const raw = indeedToPosting(obj(result).job, opts.nowMs);
      if (raw) found.set(raw.sourceJobId, raw);
    }
    cursor = str(obj(search.pageInfo).nextCursor);
    if (!cursor || !search.results.length) break;
  }
  return end(null);
}
