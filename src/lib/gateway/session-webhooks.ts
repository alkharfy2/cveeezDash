import { isDeepStrictEqual } from 'node:util';
import { wahaSessionApi } from './waha-client';
import { parseGatewaySessions } from '@/lib/sanad/gateway/config';

type Config = Record<string, unknown>;
const object = (v: unknown): v is Config => !!v && typeof v === 'object' && !Array.isArray(v);

/** Merge only our hook. Preserve other subscribers, hook options and the full session config. */
export function mergeGatewayWebhooks(config: Config, url: string, key: string, ack: boolean): Config {
  if (config.webhooks !== undefined && (!Array.isArray(config.webhooks) || !config.webhooks.every(object)))
    throw new Error('invalid_webhooks');
  const hooks = (config.webhooks ?? []) as Config[];
  const current = hooks.find(h => h.url === url);
  const events = [...new Set([...(Array.isArray(current?.events) ? current.events.filter(e => typeof e === 'string') : []),
    'session.status', 'message', 'message.any', ...(ack ? ['message.ack'] : [])])];
  const hook = { ...current, url, events, hmac: { ...(object(current?.hmac) ? current.hmac : {}), key },
    retries: { policy: 'exponential', delaySeconds: 2, attempts: 15, ...(object(current?.retries) ? current.retries : {}) } };
  return { ...config, webhooks: current ? hooks.map(h => h === current ? hook : h) : [...hooks, hook] };
}

export async function reconcileGatewayWebhook(session: string, env: Record<string, string | undefined> = process.env,
  api: typeof wahaSessionApi = wahaSessionApi): Promise<'updated' | 'unchanged'> {
  const url = env.WAHA_HOOK_URL?.trim(), key = env.WAHA_WEBHOOK_HMAC_KEY?.trim();
  if (!url || !key) throw new Error('gateway_not_configured');
  const path = `/api/sessions/${encodeURIComponent(session)}`;
  const live = await api('GET', path, undefined, 20_000);
  if (!live.ok || !object(live.data) || !object(live.data.config)) throw new Error('session_config_unavailable');
  const config = mergeGatewayWebhooks(live.data.config, url, key, parseGatewaySessions(env).has(session));
  // Event order has no meaning. A reordered event set alone must not restart a live number.
  const comparable = (c: Config) => ({ ...c, webhooks: (c.webhooks as Config[] | undefined)?.map(h =>
    ({ ...h, events: Array.isArray(h.events) ? [...h.events].sort() : h.events })) });
  if (isDeepStrictEqual(comparable(config), comparable(live.data.config))) return 'unchanged';
  const result = await api('PUT', path, { config }, 20_000);
  if (!result.ok) throw new Error('webhook_update_failed');
  return 'updated';
}
