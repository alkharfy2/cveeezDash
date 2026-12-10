// request shapes ported from JobSpy v1.5.0, MIT
import type { RawPosting } from './types';
import { htmlToText } from './telegram';
import { MAX_POST_CHARS } from '../jobs/parse';
import { isValidApplyUrl, isValidPublicUrl, domainWithin } from '../jobs/checks';
import { BOARD_ROLE_QUERIES } from '../jobs/roles';

export const INDEED_API_URL = 'https://apis.indeed.com/graphql';
export const INDEED_HEADERS = {
  'content-type': 'application/json',
  'indeed-api-key': '161092c2017b5bbab13edb12461a62d5a833871e7cad6d9d475304573de67ac8',
  accept: 'application/json', 'accept-language': 'en-US,en;q=0.9',
  'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Indeed App 193.1',
  'indeed-app-info': 'appv=193.1; appid=com.indeed.jobsearch; osv=16.6.1; os=ios; dtype=phone',
  'indeed-co': 'EG', 'indeed-locale': 'en-EG',
} as const;

/** One page only: the public app query, 72-hour filter, no cursor input. */
export function buildIndeedRequest(query: string, limit = 100) {
  if (!BOARD_ROLE_QUERIES.includes(query) || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new Error('invalid_query');
  }
  return { url: INDEED_API_URL, headers: { ...INDEED_HEADERS }, requestJson: { query: `
    query GetJobData {
        jobSearch(
            what: ${JSON.stringify(query)}
            location: {where: "Egypt", radius: 50, radiusUnit: MILES}
            limit: ${limit}
            
            sort: RELEVANCE
            filters: [{ date: { field: "dateOnIndeed", start: "72h" } }]
        ) {
            pageInfo {
                nextCursor
            }
            results {
                job {
                    key
                    title
                    sourceEmployerName
                    dateOnIndeed
                    description {
                        html
                    }
                    location {
                        countryCode
                        admin1Code
                        city
                    }
                    compensation {
                        estimated {
                            currencyCode
                            baseSalary {
                                unitOfWork
                                range {
                                    ... on Range { min max }
                                    ... on AtLeast { min }
                                    ... on AtMost { max }
                                    ... on Exactly { value }
                                }
                            }
                        }
                        baseSalary {
                            unitOfWork
                            range {
                                ... on Range { min max }
                                ... on AtLeast { min }
                                ... on AtMost { max }
                                ... on Exactly { value }
                            }
                        }
                        currencyCode
                    }
                    attributes {
                        key
                    }
                    employer {
                        relativeCompanyPageUrl
                        name
                        ugcStats {
                            ratings {
                                overallRating {
                                    value
                                    count
                                }
                            }
                        }
                        dossier {
                            employerDetails {
                                addresses
                                industry
                                employeesLocalizedLabel
                                revenueLocalizedLabel
                                briefDescription
                            }
                            images {
                                squareLogoUrl
                            }
                            links {
                                corporateWebsite
                            }
                        }
                    }
                    recruit {
                        viewJobUrl
                    }
                }
            }
        }
    }
` } };
}
export function fetchIndeed(query: string, opts: { fetchImpl?: typeof fetch; signal?: AbortSignal; limit?: number } = {}): Promise<Response> {
  const request = buildIndeedRequest(query, opts.limit);
  return (opts.fetchImpl ?? fetch)(request.url, { method: 'POST', headers: request.headers,
    body: JSON.stringify(request.requestJson), signal: opts.signal, redirect: 'error' });
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {};
const str = (v: unknown): string | null => typeof v === 'string' && v.trim() ? v.trim() : null;
const safeUrl = (v: unknown): string | null => {
  const s = str(v); return s && isValidApplyUrl(s) ? s : null;
};
/** The employer's corporate website is recorded metadata (host corroboration only, never handed
 * to a customer), so plain http is acceptable there — unlike an apply link (B15). */
const safeWebsite = (v: unknown): string | null => {
  const s = str(v); return s && isValidPublicUrl(s) ? s : null;
};
export function indeedToRawPosting(value: unknown, observedAtMs: number): RawPosting | null {
  const job = obj(value), location = obj(job.location), employer = obj(job.employer);
  const key = str(job.key), title = str(job.title);
  if (location.countryCode !== 'EG' || !key || !/^[a-zA-Z0-9_-]+$/.test(key) || !title) return null;
  const direct = safeUrl(obj(job.recruit).viewJobUrl);
  const applyLink = direct && !domainWithin(new URL(direct).hostname, 'indeed.com')
    ? direct : `https://eg.indeed.com/viewjob?jk=${encodeURIComponent(key)}`;
  const description = htmlToText((str(obj(job.description).html) ?? '')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')).slice(0, MAX_POST_CHARS * 4);
  return { source: 'indeed', sourceJobId: key, observedAtMs, title,
    employerName: str(employer.name) ?? str(job.sourceEmployerName),
    employerWebsite: safeWebsite(obj(obj(employer.dossier).links).corporateWebsite), publisher: 'Indeed',
    locationText: [str(location.city), str(location.admin1Code), 'Egypt'].filter(Boolean).join(', '),
    description, ageLabel: null,
    postedAtMs: typeof job.dateOnIndeed === 'number' && Number.isFinite(job.dateOnIndeed)
      && job.dateOnIndeed > 0 ? job.dateOnIndeed : null,
    applyLink, applyOptions: [] };
}
/** GraphQL errors are a fixed diagnostic; never return upstream error text. */
export function parseIndeedResults(value: unknown, observedAtMs: number): RawPosting[] {
  const root = obj(value), search = obj(obj(root.data).jobSearch);
  if ((Array.isArray(root.errors) && root.errors.length) || !Array.isArray(search.results)) throw new Error('invalid_response');
  const found = new Map<string, RawPosting>();
  for (const result of search.results.slice(0, 100)) {
    const raw = indeedToRawPosting(obj(result).job, observedAtMs);
    if (raw) found.set(raw.sourceJobId, raw);
  }
  return [...found.values()];
}
