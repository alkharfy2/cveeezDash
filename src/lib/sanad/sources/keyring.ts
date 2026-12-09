import { createHash } from 'node:crypto';
import { DEFAULT_CAPS, type BudgetCaps } from '../budget/ledger';

type Env = Record<string, string | undefined>;

export function parseKeyList(list?: string, legacy?: string): string[] {
  return [...new Set([...(list ?? '').split(/[,\s]+/), legacy ?? ''].map(k => k.trim()).filter(Boolean))];
}

/** The only credential identifier permitted in reports, storage and alerts. */
export function keyId(key: string): string {
  return `k_${createHash('sha256').update(key).digest('hex').slice(0, 10)}`;
}

export const jsearchKeys = (env: Env = process.env): string[] => parseKeyList(env.JSEARCH_API_KEYS, env.JSEARCH_API_KEY);
export const apifyTokens = (env: Env = process.env): string[] => parseKeyList(env.SANAD_APIFY_TOKENS, env.SANAD_APIFY_TOKEN);

export function jsearchCaps(env: Env, keys: readonly string[]): BudgetCaps {
  const value = Number(env.SANAD_JSEARCH_MONTHLY_CAP);
  const perKey = Number.isInteger(value) && value >= 0 ? value : DEFAULT_CAPS.jsearch.total;
  return { ...DEFAULT_CAPS.jsearch, total: perKey * Math.max(1, keys.length),
    providerCaps: Object.fromEntries(keys.map(key => [keyId(key), perKey])) };
}
