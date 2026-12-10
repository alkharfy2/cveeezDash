// request shapes ported from JobSpy v1.5.0, MIT
import type { RawPosting } from './types';
import { htmlToText } from './telegram';
import { MAX_POST_CHARS } from '../jobs/parse';
import { BOARD_ROLE_QUERIES } from '../jobs/roles';
import { businessStartOfDayMsForYmd } from '@/lib/tz';

const ORIGIN = 'https://www.linkedin.com';
const SEARCH = '/jobs-guest/jobs/api/seeMoreJobPostings/search';
export const LINKEDIN_HEADERS = {
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
  'accept-language': 'en-US,en;q=0.9',
  'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
} as const;
export function buildLinkedInSearchUrl(query: string): string {
  if (!BOARD_ROLE_QUERIES.includes(query)) throw new Error('invalid_query');
  const params = new URLSearchParams({ keywords: query, location: 'Egypt', f_TPR: 'r259200', start: '0' });
  return `${ORIGIN}${SEARCH}?${params}`;
}
export function buildLinkedInPostingUrl(id: string): string {
  if (!/^\d+$/.test(id)) throw new Error('invalid_id');
  return `${ORIGIN}/jobs-guest/jobs/api/jobPosting/${id}`;
}
export function isAllowedLinkedInUrl(value: string): boolean {
  try {
    const u = new URL(value);
    if (u.origin !== ORIGIN || u.username || u.password || value.includes('#')) return false;
    if (/^\/jobs-guest\/jobs\/api\/jobPosting\/\d+$/.test(u.pathname)) return !value.includes('?');
    if (u.pathname !== SEARCH || [...u.searchParams].length !== 4) return false;
    const query = u.searchParams.get('keywords');
    return query !== null && BOARD_ROLE_QUERIES.includes(query)
      && u.searchParams.get('location') === 'Egypt' && u.searchParams.get('f_TPR') === 'r259200'
      && u.searchParams.get('start') === '0'
      && ['keywords', 'location', 'f_TPR', 'start'].every(key => u.searchParams.getAll(key).length === 1);
  } catch { return false; }
}

const clean = (s: string) => htmlToText(s.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')).trim();
const attrs = (s: string): Record<string, string> => Object.fromEntries(
  [...s.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(m => [m[1], m[2] ?? m[3]]));
/** Balanced blocks keep nested markup and page chrome out of the description. */
function block(html: string, className: string): string {
  for (const m of html.matchAll(/<([a-z][\w-]*)\b[^>]*>/gi)) {
    if (!(attrs(m[0]).class ?? '').split(/\s+/).includes(className)) continue;
    const rest = html.slice(m.index! + m[0].length);
    let depth = 1;
    for (const end of rest.matchAll(new RegExp(`<(/?)${m[1]}\\b[^>]*>`, 'gi'))) {
      depth += end[1] ? -1 : 1;
      if (!depth) return rest.slice(0, end.index);
    }
  }
  return '';
}
const text = (html: string, cls: string) => clean(block(html, cls)).replace(/\s+/g, ' ');
export interface LinkedInCard {
  id: string; title: string; company: string | null; locationText: string | null;
  postedDate: string | null; url: string;
}
export interface LinkedInPosting { description: string; seniority: string | null; employmentType: string | null }

export function linkedInPostedAtMs(ymd: string | null): number | null {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
  const ms = Date.parse(`${ymd}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === ymd
    ? businessStartOfDayMsForYmd(ymd) : null;
}
export function parseLinkedInSearch(html: string): LinkedInCard[] {
  const cards = new Map<string, LinkedInCard>();
  for (const li of html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
    const body = li[1];
    const id = body.match(/data-entity-urn=["']urn:li:jobPosting:(\d+)["']/)?.[1];
    const title = text(body, 'base-search-card__title');
    if (!id || !title) continue;
    const date = attrs(body.match(/<time\b[^>]*>/i)?.[0] ?? '').datetime ?? null;
    cards.set(id, { id, title, company: text(body, 'base-search-card__subtitle') || null,
      locationText: text(body, 'job-search-card__location') || null,
      postedDate: linkedInPostedAtMs(date) !== null ? date : null, url: `${ORIGIN}/jobs/view/${id}` });
  }
  return [...cards.values()];
}
export function parseLinkedInPosting(html: string): LinkedInPosting {
  const criteria = new Map<string, string>();
  for (const li of block(html, 'description__job-criteria-list').matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
    criteria.set(text(li[1], 'description__job-criteria-subheader').toLowerCase(), text(li[1], 'description__job-criteria-text'));
  }
  const description = block(html, 'description__text');
  return { description: clean(block(description, 'show-more-less-html__markup')),
    seniority: criteria.get('seniority level') || null, employmentType: criteria.get('employment type') || null };
}
export function linkedInToRawPosting(card: LinkedInCard, detail: LinkedInPosting, observedAtMs: number): RawPosting {
  return { source: 'linkedin', sourceJobId: card.id, observedAtMs, title: card.title,
    employerName: card.company, employerWebsite: null, publisher: 'LinkedIn', locationText: card.locationText,
    description: detail.description.slice(0, MAX_POST_CHARS * 4), ageLabel: null,
    postedAtMs: linkedInPostedAtMs(card.postedDate), applyOptions: [], applyLink: `${ORIGIN}/jobs/view/${card.id}` };
}
