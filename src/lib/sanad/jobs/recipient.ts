/**
 * The ONE recipient decision (PLAN.md v1.4 B4, review W3): which address in a post, if any, Sanad may
 * treat as the apply email. Used by the LLM parser and by the code-only path for search results, so
 * nothing downstream ever rebuilds it from candidates.
 *
 * Auto-fill only in the plainest case: exactly one valid address, no other `@` anywhere, nothing
 * address-like that failed validation, and — when a model proposed an address — the proposal is that
 * same address. Everything else leaves `applyEmail` null with a flag saying why.
 */
import { countAtSigns, parseMailbox, scanEmails, trimFormatEdges } from './verify';

export type RecipientFlag =
  /** No usable apply email in the post — never guessed. */
  | 'no_apply_email'
  /** A model returned an address that is not in the post; it was discarded. */
  | 'email_not_verbatim'
  /** The post holds several addresses — choosing one is choosing a recipient. */
  | 'multiple_emails'
  /** Something looks like an address but isn't a valid one; nothing is salvaged. */
  | 'malformed_email'
  /** One address, but other @ signs (handles, broken addresses) in the post. */
  | 'other_at_signs';

export interface RecipientDecision {
  /** The post's own token (local part as written, domain lower-cased), or null. */
  applyEmail: string | null;
  candidates: string[];
  malformed: string[];
  flags: RecipientFlag[];
  /** What a model proposed, normalised; shown for review, never used to send. */
  proposed: string | null;
}

export function decideRecipient(rawText: string, proposedByModel?: string | null): RecipientDecision {
  const flags: RecipientFlag[] = [];
  const scan = scanEmails(rawText);
  if (scan.malformed.length > 0) flags.push('malformed_email');

  // A model that copies the post's bidi marks along with the address is still "verbatim".
  const proposedRaw = proposedByModel ? trimFormatEdges(proposedByModel) || null : null;
  const proposed = proposedRaw ? parseMailbox(proposedRaw) : null;
  const proposedInPost = proposed !== null && scan.emails.some((c) => c.toLowerCase() === proposed.toLowerCase());
  if (proposedRaw && !proposedInPost) flags.push('email_not_verbatim');

  let applyEmail: string | null = null;
  if (scan.emails.length === 0) flags.push('no_apply_email');
  else if (scan.emails.length > 1) flags.push('multiple_emails');
  else if (countAtSigns(rawText) !== 1) flags.push('other_at_signs');
  else if (!flags.includes('email_not_verbatim') && !flags.includes('malformed_email')) applyEmail = scan.emails[0];

  return {
    applyEmail,
    candidates: scan.emails,
    malformed: scan.malformed,
    flags,
    proposed: proposed ?? (proposedRaw ? proposedRaw.slice(0, 254) : null),
  };
}
