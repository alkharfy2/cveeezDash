export type Actor = 'human' | 'ai' | 'system' | 'phone' | 'unknown';
export function classifyActor(msg: {
  direction?: string;
  sentBy?: string | null;
  automated?: boolean;
}): Actor {
  if (msg.direction !== 'outbound') {
    return 'unknown';
  }
  const id = msg.sentBy || '';
  if (msg.automated === true) {
    return 'system';
  }
  if (id === 'phone') {
    return 'phone';
  }
  if (/^ai($|[-_])/i.test(id)) {
    return 'ai';
  }
  if (id === 'mcp-claude' || id.endsWith('-system') || id.startsWith('safety-')
    || [
      'smart-follow-up',
      'campaign',
      'broadcast',
      'system',
      'scheduled',
      'cross-sell',
      'auto-follow-up'
    ].includes(id)) {
    return 'system';
  }
  return /^[A-Za-z0-9]{20,40}$/.test(id) ? 'human' : 'unknown';
}

