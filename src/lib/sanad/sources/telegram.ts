/**
 * B7 — public Telegram channels (PLAN.md v1.4 B7). Reads the public web preview `https://t.me/s/<channel>`
 * (no login, no API). Only channels on the configured allowlist are read.
 *
 * The preview gives each message's exact UTC time (`<time datetime>`), so Telegram postings carry an
 * absolute publication time — no relative-age guessing.
 */
import type { Governorate } from '../jobs/places';
import type { RawPosting } from './types';
import { sanadLog } from '../redact';

export type TelegramChannelKind = 'engineering' | 'accounting' | 'general';
export interface TelegramChannel {
  name: string; kind: TelegramChannelKind; enabled: boolean;
  /** A channel of one governorate: its posts that name no place are there. */
  home?: Governorate;
}
/** Public Egyptian job channels; admins can replace this list in sanad_config/telegram. */
export const DEFAULT_TELEGRAM_CHANNELS: readonly TelegramChannel[] = [
  { name: 'Engineering_Jobs19', kind: 'engineering', enabled: true },
  ...['wazaf_eg', 'bta3sho8l2', 'JobsInEG', 'QenaLuxorJobs', 'bta3sho8l', 'Remotejobegy',
    'Jobs_Alexandria', 'Freejobs5', 'egyincs', 'jobsforegyptian'].map(name => ({ name, kind: 'general' as const, enabled: true })),
  { name: 'telecomcareers', kind: 'engineering', enabled: true },
  ...['egyworks', 'jobsandcoursesnew', 'jobs233'].map(name => ({ name, kind: 'general' as const, enabled: true })),
  { name: 'AccountantsSociety', kind: 'accounting', enabled: true },
  { name: 'egypt_job', kind: 'general', enabled: true },
  { name: 'engob_eg', kind: 'general', enabled: true },
  { name: 'egyterns', kind: 'general', enabled: true },
  // Owner, 2026-12-24 («دور اكتر على قنوات التليجرام»): 583 names tried, the live ones scored on four days of posts. The governorates' own first.
  { name: 'minyajobs', kind: 'general', enabled: true, home: 'minya' },
  { name: 'alexandriaJobs2', kind: 'general', enabled: true, home: 'alexandria' },
  { name: 'banha_jobs', kind: 'general', enabled: true, home: 'qalyubia' },
  ...['PwpndBwVwBiOWE8', 'Professionaljob1', 'AlaaSafwat2024', 'undergradjobs', 'remotejobschannel1', 'Zra3Awy', 'BeboJobsEgypt', 'bebojobs23',
    'tawzeefy'].map(name => ({ name, kind: 'general' as const, enabled: true })),
  { name: 'Accountantsjobs2', kind: 'accounting', enabled: true },
];

export const CHANNEL_RE = /^[A-Za-z][A-Za-z0-9_]{3,31}$/;
export const TELEGRAM_LOOKBACK_MS = 80 * 3_600_000;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

export function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x?[0-9a-f]+|[a-z]+|#39);/gi, (whole, code: string) => {
      const c = code.toLowerCase();
      if (c.startsWith('#x')) return String.fromCodePoint(parseInt(c.slice(2), 16));
      if (c.startsWith('#')) return String.fromCodePoint(parseInt(c.slice(1), 10));
      return ENTITIES[c] ?? whole;
    })
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export interface TelegramMessage { channel: string; id: string; postedAtMs: number | null; text: string }
export interface TelegramPhotoMessage {
  channel: string; messageId: string; postedAtMs: number | null; caption: string; photoUrls: string[];
}

/** Public Telegram photo CDNs only; credentials, alternate ports and lookalike hosts are refused. */
export function isAllowedTelegramPhotoUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port
      && /^cdn[0-9]+\.(?:telesco\.pe|telegram-cdn\.org)$/.test(url.hostname);
  } catch { return false; }
}

const textMessage = ({ channel, id, postedAtMs, text }: TelegramMessage): TelegramMessage => ({ channel, id, postedAtMs, text });
const photoMessage = (m: TelegramMessage & { photoUrls: string[] }): TelegramPhotoMessage => ({
  channel: m.channel, messageId: m.id, postedAtMs: m.postedAtMs, caption: m.text, photoUrls: m.photoUrls,
});
const isPhotoCandidate = (m: TelegramMessage & { photoUrls: string[] }) => m.text.length < 120 && m.photoUrls.length > 0;

export function parseTelegramPhotoPreview(html: string, channel: string): TelegramPhotoMessage[] {
  return parsePreviewPosts(html, channel).filter(isPhotoCandidate).map(photoMessage);
}

/** Existing text intake stays byte-for-byte compatible; photos have a separate candidate view. */
export function parseTelegramPreview(html: string, channel: string): TelegramMessage[] {
  return parsePreviewPosts(html, channel).filter(m => m.text).map(textMessage);
}

/** Include image-only posts for paging cursors and cutoff checks. */
function parsePreviewPosts(html: string, channel: string): (TelegramMessage & { photoUrls: string[] })[] {
  const out: (TelegramMessage & { photoUrls: string[] })[] = [];
  for (const block of html.split('data-post="').slice(1)) {
    const post = block.slice(0, block.indexOf('"'));
    const [ch, id] = post.split('/');
    if (!id || ch.toLowerCase() !== channel.toLowerCase() || !/^\d+$/.test(id)) continue;
    const textMatch = block.match(/class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/);
    const text = textMatch ? htmlToText(textMatch[1]) : '';
    const time = block.match(/<time[^>]*datetime="([^"]+)"/);
    const t = time ? Date.parse(time[1]) : NaN;
    const photoUrls: string[] = [];
    for (const tag of block.matchAll(/<[^>]+class="[^"]*\btgme_widget_message_photo_wrap\b[^>]*"[^>]*>/g)) {
      const style = tag[0].match(/\bstyle="([^"]*)"/);
      // Decode HTML entities only, without treating URL characters as HTML markup.
      const url = style?.[1].match(/background-image\s*:\s*url\(\s*'([^']+)'\s*\)/i)?.[1]?.replace(/&amp;/g, '&');
      if (url && isAllowedTelegramPhotoUrl(url) && !photoUrls.includes(url)) photoUrls.push(url);
    }
    out.push({ channel, id, postedAtMs: Number.isFinite(t) ? t : null, text, photoUrls });
  }
  return out;
}

export function telegramMessageToPosting(m: TelegramMessage, observedAtMs: number): RawPosting {
  const lines = m.text.split('\n').map((l) => l.trim()).filter(Boolean);
  const title = (lines[0] ?? '').slice(0, 140);
  const link = `https://t.me/${m.channel}/${m.id}`;
  return {
    source: 'telegram',
    sourceJobId: `${m.channel}/${m.id}`,
    observedAtMs,
    // Role is read from the first lines (multi-job roundups stay noisy until the LLM parse).
    title: lines.slice(0, 3).join(' — ').slice(0, 300) || title,
    employerName: null,
    employerWebsite: null,
    publisher: `telegram:${m.channel}`,
    locationText: m.text,
    description: m.text,
    ageLabel: null,
    postedAtMs: m.postedAtMs,
    applyOptions: [],
    // The post itself: for a kit, the customer applies the way the post says.
    applyLink: link,
  };
}

export interface TelegramFetchResult {
  ok: boolean; messages: TelegramMessage[]; pages: number; error?: string; status?: number;
  photoMessages?: TelegramPhotoMessage[];
  diagnostic?: 'empty_preview'; stoppedBy?: 'deadline';
}
export interface TelegramFetchDeps {
  fetchImpl?: typeof fetch; baseUrl?: string; timeoutMs?: number;
  /** With OCR enabled, short-caption photos belong exclusively to that collector. */
  excludePhotoCandidates?: boolean;
  nowMs?: number; lookbackMs?: number; maxPages?: number; sleep?: (ms: number) => Promise<void>;
  deadlineMs?: number; clock?: () => number;
}

export async function fetchTelegramChannel(
  channel: string,
  deps: TelegramFetchDeps = {},
): Promise<TelegramFetchResult> {
  if (!CHANNEL_RE.test(channel)) return { ok: false, messages: [], pages: 0, error: 'bad_channel' };
  const base = (deps.baseUrl ?? 'https://t.me').replace(/\/+$/, '');
  const oldest = (deps.nowMs ?? Date.now()) - (deps.lookbackMs ?? TELEGRAM_LOOKBACK_MS);
  const sleep = deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const clock = deps.clock ?? Date.now;
  const deadline = () => deps.deadlineMs !== undefined && clock() > deps.deadlineMs - 30_000;
  const seen = new Set<string>();
  const out: TelegramFetchResult = { ok: true, messages: [], photoMessages: [], pages: 0 };
  let before: string | undefined;
  const maxPages = Math.max(1, Math.floor(deps.maxPages ?? 6));
  for (let page = 0; page < maxPages; page++) {
    if (deadline()) { out.stoppedBy = 'deadline'; break; }
    if (page) {
      await sleep(1000);
      if (deadline()) { out.stoppedBy = 'deadline'; break; }
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), deps.timeoutMs ?? 20_000);
    try {
      out.pages++;
      const res = await (deps.fetchImpl ?? fetch)(`${base}/s/${channel}${before ? `?before=${before}` : ''}`, {
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; job-supply-check)' }, signal: ctrl.signal,
        redirect: 'error',
      });
      out.status = res.status;
      if (!res.ok) return { ...out, ok: false, error: 'http_error' };
      const html = await res.text();
      const posts = parsePreviewPosts(html, channel);
      if (!posts.some(m => m.text) && page === 0) {
        sanadLog.warn('sources:telegram', 'empty_preview: possible layout change or empty/image-only preview', {
          channel, status: res.status, messages: 0, postMarkers: posts.length,
        });
        out.diagnostic = 'empty_preview';
      }
      const fresh = posts.filter(m => !seen.has(m.id));
      if (!fresh.length) break;
      for (const m of fresh) {
        if (seen.has(m.id)) continue;
        seen.add(m.id);
        if (m.text && !(deps.excludePhotoCandidates && isPhotoCandidate(m))
          && (m.postedAtMs === null || m.postedAtMs >= oldest)) out.messages.push(textMessage(m));
        // OCR requires a known publication time within the same lookback.
        if (isPhotoCandidate(m) && m.postedAtMs !== null && m.postedAtMs >= oldest) out.photoMessages!.push(photoMessage(m));
      }
      if (posts.some(m => m.postedAtMs !== null && m.postedAtMs < oldest)) break;
      before = posts.reduce((min, m) => BigInt(m.id) < BigInt(min) ? m.id : min, posts[0].id);
    } catch {
      return { ...out, ok: false, error: ctrl.signal.aborted ? 'timeout' : 'network' };
    } finally {
      clearTimeout(timer);
    }
  }
  return out;
}
