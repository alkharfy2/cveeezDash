/** Parse the whole candidate so a path or a lookalike domain cannot claim the header.
 * Keep the original spelling for the interview's verbatim check. */
export function linkedinUrl(text: string, allowSingleLink = false): string | null {
  const candidates = text.match(/(?<![\p{L}\p{N}@./_-])(?:https?:\/\/|(?:[a-z\d-]+\.)+[a-z]{2,})[^\s,،؛؟«»"'<>()\[\]]*/giu) ?? [];
  for (const candidate of candidates) {
    const raw = candidate.replace(/[.)]+$/u, '');
    try {
      const url = new URL(/^https?:\/\//iu.test(raw) ? raw : 'https://' + raw);
      if (!url.hostname || url.username || url.password) continue;
      if (url.hostname === 'linkedin.com' || url.hostname.endsWith('.linkedin.com') || allowSingleLink && candidates.length === 1) return raw;
    } catch { /* Ignore malformed candidates. */ }
  }
  return null;
}
