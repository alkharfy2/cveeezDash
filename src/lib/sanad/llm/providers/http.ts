export interface ProviderOptions {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  timeoutMs?: number;
}

/** An overridden endpoint must not inherit a trusted provider's data guarantees. */
export function isTestEndpoint(baseUrl: string, officialOrigin: string): boolean {
  const url = new URL(baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Invalid Sanad provider endpoint');
  }
  if (['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return true;
  if (url.origin !== officialOrigin || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Invalid Sanad provider endpoint');
  }
  return false;
}

export class SanadProviderHttpError extends Error {
  constructor(public readonly status: number) {
    super(`Sanad provider HTTP ${status}`);
    this.name = 'SanadProviderHttpError';
  }
}

export class SanadProviderParseError extends Error {
  constructor() {
    super('Sanad provider invalid JSON');
    this.name = 'SanadProviderParseError';
  }
}

/** Never include response bodies or underlying fetch errors, which may echo private inputs. */
async function sendJson<T>(method: 'POST' | 'PATCH', url: string, init: RequestInit, timeoutMs = 60_000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let status: number | undefined;
  try {
    const response = await fetch(url, { ...init, method, redirect: 'error', signal: controller.signal });
    status = response.status;
    if (!response.ok) throw new SanadProviderHttpError(status);
    return await response.json() as T;
  } catch (err) {
    if (err instanceof SanadProviderHttpError) throw err;
    if (controller.signal.aborted) throw new Error('Sanad provider timeout');
    if (status !== undefined) throw new SanadProviderParseError();
    throw new Error('Sanad provider request failed');
  } finally {
    clearTimeout(timer);
  }
}

export const postJson = <T>(url: string, init: RequestInit, timeoutMs?: number) => sendJson<T>('POST', url, init, timeoutMs);
export const patchJson = <T>(url: string, init: RequestInit, timeoutMs?: number) => sendJson<T>('PATCH', url, init, timeoutMs);

export function requiredMaxTokens(maxTokens: number | undefined): number {
  if (maxTokens === undefined || !Number.isSafeInteger(maxTokens) || maxTokens <= 0) {
    throw new Error('Sanad provider requires positive maxTokens');
  }
  return maxTokens;
}
