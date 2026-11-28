/**
 * B7 — public Telegram channels (PLAN.md v1.4 B7). Reads the public web preview `https://t.me/s/<channel>`
 * (no login, no API). Only channels on the configured allowlist are read.
 *
 * The preview gives each message's exact UTC time (`<time datetime>`), so Telegram postings carry an
 * absolute publication time — no relative-age guessing.
 */
import type { RawPosting } from './types';
import { sanadLog } from '../redact';

export type TelegramChannelKind = 'engineering' | 'accounting' | 'general';
export interface TelegramChannel { name: string; kind: TelegramChannelKind; enabled: boolean }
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

/** Parse the preview page. Messages without text (images only) are skipped. */
export function parseTelegramPreview(html: string, channel: string): TelegramMessage[] {
  return parsePreviewPosts(html, channel).filter(m => m.text);
}

/** Include image-only posts for paging cursors and cutoff checks. */
function parsePreviewPosts(html: string, channel: string): TelegramMessage[] {
  const out: TelegramMessage[] = [];
  for (const block of html.split('data-post="').slice(1)) {
    const post = block.slice(0, block.indexOf('"'));
    const [ch, id] = post.split('/');
    if (!id || ch.toLowerCase() !== channel.toLowerCase() || !/^\d+$/.test(id)) continue;
    const textMatch = block.match(/class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/);
    const text = textMatch ? htmlToText(textMatch[1]) : '';
    const time = block.match(/<time[^>]*datetime="([^"]+)"/);
    const t = time ? Date.parse(time[1]) : NaN;
    out.push({ channel, id, postedAtMs: Number.isFinite(t) ? t : null, text });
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
  diagnostic?: 'empty_preview'; stoppedBy?: 'deadline';
}
export interface TelegramFetchDeps {
  fetchImpl?: typeof fetch; baseUrl?: string; timeoutMs?: number;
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
  const out: TelegramFetchResult = { ok: true, messages: [], pages: 0 };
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
        if (m.text && (m.postedAtMs === null || m.postedAtMs >= oldest)) out.messages.push(m);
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
