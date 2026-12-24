import type { RawPosting } from './types';

/**
 * The Ministry of Labour's own job platform (#159): the ads employers file with its offices, mostly for workers. Its public list needs no
 * account and its robots.txt allows everything. One request a run reads all of it. Jobs abroad are left out: Sanad searches inside Egypt.
 */
const ORIGIN = 'https://egywork.labour.gov.eg';
export const EGYWORK_URL = `${ORIGIN}/api/public/job-opportunities?pageNumber=1&pageSize=200&status=Active`;

const text = (value: unknown): string => typeof value === 'string' ? value.replace(/[^\S\n]+/gu, ' ').trim() : '';
/** The platform writes Cairo wall time with no zone. Midday of the day is close enough for an age, and never tomorrow. */
function dayMs(value: unknown, clock: '12:00:00Z' | '21:59:59Z'): number | null {
  const day = /^(\d{4}-\d{2}-\d{2})T/.exec(text(value))?.[1];
  const ms = day ? Date.parse(`${day}T${clock}`) : NaN;
  return Number.isFinite(ms) ? ms : null;
}

export function egyworkToPosting(item: Record<string, unknown>, observedAtMs: number): RawPosting | null {
  const id = text(item.id), title = text(item.titleAr);
  if (!/^[0-9a-f-]{36}$/i.test(id) || !title || item.isAbroad !== false) return null;
  const money = (value: unknown) => typeof value === 'number' && value > 0 ? String(Math.round(value)) : null;
  const min = money(item.salaryMin), max = money(item.salaryMax), governorate = text(item.governorateNameAr);
  const url = `${ORIGIN}/jobs/${id}`, posted = dayMs(item.createdAt, '12:00:00Z');
  const parts = [text(item.descriptionAr), text(item.requirementsAr)].filter((part, i, all) => part && all.indexOf(part) === i);
  const facts = [
    text(item.educationLevelNameAr) && `المؤهل: ${text(item.educationLevelNameAr)}`,
    min && max && `المرتب: ${min === max ? min : `من ${min} إلى ${max}`} جنيه`,
    typeof item.vacancies === 'number' && item.vacancies > 1 && `العدد المطلوب: ${item.vacancies}`,
    text(item.workTypeNameAr) && `نظام العمل: ${text(item.workTypeNameAr)}`,
  ].filter(Boolean);
  return {
    source: 'egywork', sourceJobId: id, sourceUrl: url, observedAtMs, title,
    employerName: text(item.establishmentName) || null, employerWebsite: null, publisher: 'منصة العمل المصرية',
    locationText: governorate ? `${governorate}، مصر` : null,
    description: [...parts, ...facts].join('\n'),
    ageLabel: null, postedAtMs: posted && Math.min(posted, observedAtMs),
    validThroughMs: dayMs(item.applicationDeadline, '21:59:59Z'),
    applyOptions: [{ publisher: 'منصة العمل المصرية', url }], applyLink: url,
  };
}

type Fetched = { ok: true; postings: RawPosting[] } | { ok: false; error: string };
/** A second try before the source counts as failed: one slow answer is not a stopped source. */
export async function fetchEgywork(opts: { nowMs: number; fetchImpl?: typeof fetch; timeoutMs?: number }): Promise<Fetched> {
  const first = await readList(opts);
  return first.ok ? first : readList(opts);
}
async function readList(opts: { nowMs: number; fetchImpl?: typeof fetch; timeoutMs?: number }): Promise<Fetched> {
  try {
    const res = await (opts.fetchImpl ?? fetch)(EGYWORK_URL, { redirect: 'error', signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; job-supply-check)' } });
    if (!res.ok) return { ok: false, error: `http_${res.status}` };
    const items = (await res.json() as { data?: { items?: unknown } } | null)?.data?.items;
    if (!Array.isArray(items)) return { ok: false, error: 'shape' };
    return { ok: true, postings: items.flatMap(item => item && typeof item === 'object' ? egyworkToPosting(item, opts.nowMs) ?? [] : []) };
  } catch { return { ok: false, error: 'network' }; }
}
