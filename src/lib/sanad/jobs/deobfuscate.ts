/**
 * Code-only email de-obfuscation (PLAN.md v1.4 S4, B4). Recruiters write «hr [at] acme [dot] com» or
 * "hr @ acme.com" to dodge scrapers; the verbatim rule then checks the address against the
 * de-obfuscated text. Only FIXED transforms, and each one only when the result is a valid mailbox —
 * "follow us @ 0100…" stays untouched, so prose never turns into an address.
 *
 * Deliberately NOT handled: bare " at " / " dot " in prose ("look at our site dot com") — too many
 * false addresses. Every transform applied is returned for the audit log.
 */
import { parseMailbox } from './verify';

export type DeobfuscationKind = 'bracket_at' | 'bracket_dot' | 'spaced_at';

const LOCAL = '[A-Za-z0-9._%+-]+';
const LABEL = '[A-Za-z0-9-]+';
const OPEN = '[\\[\\(\\{]';
const CLOSE = '[\\]\\)\\}]';
const DOT_TOKEN = `(?:\\s*${OPEN}\\s*(?:dot|\\.)\\s*${CLOSE}\\s*|\\.)`;
const BRACKET_AT = new RegExp(`(${LOCAL})\\s*${OPEN}\\s*(?:at|@)\\s*${CLOSE}\\s*(${LABEL}(?:${DOT_TOKEN}${LABEL})+)`, 'gi');
const SPACED_AT = new RegExp(`(${LOCAL})(?:\\s+@\\s*|\\s*@\\s+)(${LABEL}(?:\\.${LABEL})+)`, 'g');
const DOTS = new RegExp(`\\s*${OPEN}\\s*(?:dot|\\.)\\s*${CLOSE}\\s*`, 'gi');

export function deobfuscateEmails(text: string): { text: string; applied: DeobfuscationKind[] } {
  const applied = new Set<DeobfuscationKind>();
  let out = text.replace(BRACKET_AT, (whole, local: string, domain: string) => {
    const usedDot = DOTS.test(domain);
    DOTS.lastIndex = 0;
    const candidate = `${local}@${domain.replace(DOTS, '.')}`;
    if (!parseMailbox(candidate)) return whole;
    applied.add('bracket_at');
    if (usedDot) applied.add('bracket_dot');
    return candidate;
  });
  out = out.replace(SPACED_AT, (whole, local: string, domain: string) => {
    const candidate = `${local}@${domain}`;
    if (!parseMailbox(candidate)) return whole;
    applied.add('spaced_at');
    return candidate;
  });
  return { text: out, applied: [...applied] };
}
