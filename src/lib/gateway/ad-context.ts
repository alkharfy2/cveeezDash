/**
 * Click-to-WhatsApp ad context on a gateway (WAHA) message.
 *
 * October 2026: 0 of 612 new conversations carried any ad attribution — the official line reads Meta's `referral`, but
 * 95% of traffic arrives on the WAHA numbers and nothing there was ever stored, so even the field names on the live
 * engine were never seen. WAHA engines expose it differently (WEBJS `_data.ctwaContext`, NOWEB/GOWS
 * `…contextInfo.externalAdReply` + `conversionSource`), so search the raw payload for those keys and keep a small flat
 * summary plus the path it was found at. Nothing found → null → nothing is written.
 */
export interface AdContext {
  path: string;
  title?: string;
  body?: string;
  sourceUrl?: string;
  sourceId?: string;
  sourceType?: string;
  mediaUrl?: string;
  conversionSource?: string;
  ctwaClid?: string;
}
const CONTAINERS = ['ctwaContext', 'externalAdReply'];
const FIELDS: Record<Exclude<keyof AdContext, 'path'>, string[]> = {
  title: ['title'],
  body: ['body', 'description'],
  sourceUrl: ['sourceUrl', 'sourceURL'],
  sourceId: ['sourceId', 'sourceID'],
  sourceType: ['sourceType'],
  mediaUrl: ['mediaUrl', 'mediaURL'],
  conversionSource: ['conversionSource'],
  ctwaClid: ['ctwaClid'],
};
function summarize(node: Record<string, unknown>, path: string, parent?: Record<string, unknown>): AdContext | null {
  const out: AdContext = { path };
  for (const [field, names] of Object.entries(FIELDS) as [Exclude<keyof AdContext, 'path'>, string[]][]) {
    const value = names.map(n => node[n] ?? parent?.[n]).find(v => typeof v === 'string' || typeof v === 'number');
    if (value !== undefined && String(value).trim()) out[field] = String(value).slice(0, 300);
  }
  // A plain link preview can carry a title/url too; an ad always carries a tracking id.
  return out.sourceId || out.conversionSource || out.ctwaClid ? out : null;
}
export function extractAdContext(raw: unknown): AdContext | null {
  const queue: { node: unknown; path: string; depth: number }[] = [{ node: raw, path: '', depth: 0 }];
  for (let seen = 0; queue.length && seen < 500; seen++) {
    const { node, path, depth } = queue.shift()!;
    if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
    const obj = node as Record<string, unknown>;
    for (const key of CONTAINERS) {
      const inner = obj[key];
      if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
        const found = summarize(inner as Record<string, unknown>, (path ? path + '.' : '') + key, obj);
        if (found) return found;
      }
    }
    if (typeof obj.conversionSource === 'string' && (obj.sourceUrl || obj.sourceId)) return summarize(obj, path || '(root)');
    // A quoted older message can carry that message's ad — it is not a new click.
    if (depth < 6) for (const [k, v] of Object.entries(obj)) if (v && typeof v === 'object' && !/^quoted/i.test(k)) queue.push({ node: v, path: (path ? path + '.' : '') + k, depth: depth + 1 });
  }
  return null;
}
