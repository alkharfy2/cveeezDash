import type { Firestore } from 'firebase-admin/firestore';
import type { GmailConfig } from './config';
import { GMAIL_SEND_SCOPE, markDisconnected, normaliseScopes, postForm, readConnectedGmail, OAUTH, type GmailToken } from './oauth';
import { openSecret, tokenAad } from './token-crypto';

export type GmailAccess = { ok: true; token: string; generation: number; subHash: string; ttl: number }
  | { ok: false; code: string };
/** Token endpoint only; shared by send preflight and the morning grant check. Never sends mail. */
export async function refreshGmailAccess(deps: { db: Firestore; config: GmailConfig; now: () => number;
  beforeRefresh?: () => Promise<boolean> }, ownerId: string): Promise<GmailAccess> {
  const { db, config, now } = deps;
  const t = await readConnectedGmail(db, ownerId);
  if (!t || t.status !== 'connected') return { ok: false, code: 'gmail_not_connected' };
  const health = async (code: 'token_unavailable' | 'kms_unavailable' | null) => {
    // The healthy path (no failure recorded on the grant just read) costs no extra Firestore work.
    if (!code && !t.refreshFailure) return;
    await db.runTransaction(async tx => {
      const ref = db.doc(`${OAUTH.tokens}/${ownerId}`), current = (await tx.get(ref)).data() as GmailToken | undefined;
      if (current?.generation !== t.generation || current.status !== 'connected') return;
      if (!code && !current.refreshFailure) return;
      tx.update(ref, { refreshFailure: code ? { code, generation: t.generation, lastAtMs: now(),
        firstAtMs: current.refreshFailure?.generation === t.generation ? current.refreshFailure.firstAtMs : now() } : null });
    });
  };
  const unavailable = async (code: 'token_unavailable' | 'kms_unavailable'): Promise<GmailAccess> => {
    await health(code); return { ok: false, code };
  };
  const disconnect = async (reason: string): Promise<GmailAccess> => {
    await markDisconnected(db, ownerId, { generation: t.generation, reason, nowMs: now() });
    return { ok: false, code: 'gmail_disconnected' };
  };
  if (!t.scopes.includes(GMAIL_SEND_SCOPE)) return disconnect('scope_removed');
  if (!t.sealed) return disconnect('token_unopenable');
  let refresh: string;
  try { refresh = await openSecret(config.kek, t.sealed, tokenAad('gmail_refresh', ownerId)); }
  catch (error) {
    if ((error as { code?: string }).code === 'kms_unavailable') return unavailable('kms_unavailable');
    return disconnect('token_unopenable');
  }
  let r: Awaited<ReturnType<typeof postForm>>;
  try {
    if (deps.beforeRefresh && !await deps.beforeRefresh()) return { ok: false, code: 'token_unavailable' };
    r = await postForm(config, config.endpoints.token, { grant_type: 'refresh_token', refresh_token: refresh,
      client_id: config.clientId, client_secret: config.clientSecret }, 10_000);
  } catch { return unavailable('token_unavailable'); }
  if (r.status === 400 && r.body?.error === 'invalid_grant') return disconnect('invalid_grant');
  const token = r.body?.access_token;
  if (r.status !== 200 || typeof token !== 'string' || !token) return unavailable('token_unavailable');
  if (typeof r.body?.scope === 'string' && !normaliseScopes(r.body.scope).includes(GMAIL_SEND_SCOPE)) return disconnect('scope_removed');
  await health(null);
  return { ok: true, token, generation: t.generation, subHash: t.subHash,
    ttl: typeof r.body?.expires_in === 'number' ? r.body.expires_in : 3600 };
}
