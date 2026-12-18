/** WAHA may quote a bare key or a serialized true/false_<chat>_<key> id. */
export function providerMessageKey(id: string): string {
  return id.replace(/^(?:true|false)_[^_]+_/, '');
}

function jidDigits(jid: unknown): string {
  return typeof jid === 'string' ? jid.split('@')[0].replace(/\D/g, '') : '';
}

export function extractGatewayQuote(replyTo: unknown, me?: { id?: unknown; lid?: unknown } | null): {
  replyToKey: string;
  replyToPreview?: string;
  replyToDirection?: 'inbound' | 'outbound';
} | null {
  if (!replyTo || typeof replyTo !== 'object') return null;
  const { id, body, participant } = replyTo as Record<string, unknown>;
  if (typeof id !== 'string' || !id.trim()) return null;

  const preview = typeof body === 'string' ? body.trim().slice(0, 200) : '';
  let direction: 'inbound' | 'outbound' | undefined;
  if (id.startsWith('true_')) direction = 'outbound';
  else if (id.startsWith('false_')) direction = 'inbound';
  else if (typeof participant === 'string') {
    const digits = jidDigits(participant);
    direction = digits && (digits === jidDigits(me?.id) || digits === jidDigits(me?.lid)) ? 'outbound' : 'inbound';
  }

  return {
    replyToKey: providerMessageKey(id),
    ...(preview ? { replyToPreview: preview } : {}),
    ...(direction ? { replyToDirection: direction } : {}),
  };
}
