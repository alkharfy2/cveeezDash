/**
 * B7 — public Telegram channels (PLAN.md v1.4 B7). Reads the public web preview `https://t.me/s/<channel>`
 * (no login, no API, one page per channel per day). Only channels on the allowlist are read.
 *
 * The preview gives each message's exact UTC time (`<time datetime>`), so Telegram postings carry an
 * absolute publication time — no relative-age guessing.
 */
import type { RawPosting } from './types';
import { sanadLog } from '../redact';

/** Allowlist (PLAN.md §9: start with the channels from the §0 sample). Overridable per run. */
export const DEFAULT_TELEGRAM_CHANNELS: readonly string[] = ['Engineering_Jobs19'];

const CHANNEL_RE = /^[A-Za-z][A-Za-z0-9_]{3,31}$/;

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
  const out: TelegramMessage[] = [];
  for (const block of html.split('data-post="').slice(1)) {
    const post = block.slice(0, block.indexOf('"'));
    const [ch, id] = post.split('/');
    if (!id || ch.toLowerCase() !== channel.toLowerCase() || !/^\d+$/.test(id)) continue;
    const textMatch = block.match(/class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/);
    if (!textMatch) continue;
    const text = htmlToText(textMatch[1]);
    if (!text) continue;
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

export interface TelegramFetchResult { ok: boolean; messages: TelegramMessage[]; error?: string; status?: number; diagnostic?: 'empty_preview' }

export async function fetchTelegramChannel(
  channel: string,
  deps: { fetchImpl?: typeof fetch; baseUrl?: string; timeoutMs?: number } = {},
): Promise<TelegramFetchResult> {
  if (!CHANNEL_RE.test(channel)) return { ok: false, messages: [], error: 'bad_channel' };
  const base = (deps.baseUrl ?? 'https://t.me').replace(/\/+$/, '');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), deps.timeoutMs ?? 20_000);
  try {
    const res = await (deps.fetchImpl ?? fetch)(`${base}/s/${channel}`, {
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; job-supply-check)' }, signal: ctrl.signal,
    });
    if (!res.ok) return { ok: false, messages: [], error: 'http_error', status: res.status };
    const html = await res.text();
    const messages = parseTelegramPreview(html, channel);
    if (!messages.length) {
      sanadLog.warn('sources:telegram', 'empty_preview: possible layout change or empty/image-only preview', {
        status: res.status, messages: 0, postMarkers: html.split('data-post="').length - 1,
      });
      return { ok: true, messages, status: res.status, diagnostic: 'empty_preview' };
    }
    return { ok: true, messages, status: res.status };
  } catch {
    return { ok: false, messages: [], error: ctrl.signal.aborted ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}
