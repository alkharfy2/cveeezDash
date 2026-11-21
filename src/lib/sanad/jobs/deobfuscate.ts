/**
 * Code-only email de-obfuscation (PLAN.md v1.4 S4, B4). Recruiters write «hr [at] acme [dot] com» to
 * dodge scrapers; the verbatim rule then checks the address against the de-obfuscated text.
 *
 * Only the BRACKETED forms — `[at]`, `(at)`, `{at}`, `[@]`, `[dot]`, `(.)` — which show the writer meant
 * an address. A bare spaced "@" is NOT joined: "Interviews 9am @ acme.com" or "Visit us @ acme.com" would
 * otherwise become a mailbox the post never contained (reviews G1, P1). Each transform applies only when
 * the result is a valid mailbox, and a de-obfuscated address never reaches autopilot (checks.ts).
 */
import { parseMailbox } from './verify';

export type DeobfuscationKind = 'bracket_at' | 'bracket_dot';

const LOCAL = '[A-Za-z0-9._%+-]+';
const LABEL = '[A-Za-z0-9-]+';
const OPEN = '[\\[\\(\\{]';
const CLOSE = '[\\]\\)\\}]';
const DOT_TOKEN = `(?:\\s*${OPEN}\\s*(?:dot|\\.)\\s*${CLOSE}\\s*|\\.)`;
const BRACKET_AT = new RegExp(`(${LOCAL})\\s*${OPEN}\\s*(?:at|@)\\s*${CLOSE}\\s*(${LABEL}(?:${DOT_TOKEN}${LABEL})+)`, 'gi');
const DOTS = new RegExp(`\\s*${OPEN}\\s*(?:dot|\\.)\\s*${CLOSE}\\s*`, 'gi');

export function deobfuscateEmails(text: string): { text: string; applied: DeobfuscationKind[] } {
  const applied = new Set<DeobfuscationKind>();
  const out = text.replace(BRACKET_AT, (whole, local: string, domain: string) => {
    const usedDot = new RegExp(DOTS.source, 'i').test(domain);
    const candidate = `${local}@${domain.replace(DOTS, '.')}`;
    if (!parseMailbox(candidate)) return whole;
    applied.add('bracket_at');
    if (usedDot) applied.add('bracket_dot');
    return candidate;
  });
  return { text: out, applied: [...applied] };
}
