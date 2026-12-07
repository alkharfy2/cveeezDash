/**
 * C3 — the Gmail implementation of `SanadMailSender` (the only mail transport).
 *
 * - `preflight` (before `authoriseSend`) opens the sealed refresh token and gets an access token, so a
 *   missing/broken connection or a KMS/Google outage never spends a ledger slot.
 * - Each HTTP call has a create-once attempt under the application's fence document. Only an explicit
 *   quota refusal permits a fresh attempt after backoff. Sending/unknown attempts, 5xx, timeouts and
 *   lost connections stay fenced for review. No SDK or in-call retries.
 * - Test-scope (staff) items go to a staff test inbox from `SANAD_GMAIL_TEST_INBOXES`, never to the employer.
 */
import type { DocumentReference, Firestore } from 'firebase-admin/firestore';
import { finalMailAuthorisation, mailHash, type SanadMailMessage, type SanadMailSender, type SanadPreflight, type SanadSendOutcome } from '../daily/sender';
import { parseMailbox } from '../jobs/verify';
import { sanadLog } from '../redact';
import { dogfoodMode } from '../dogfood';
import type { GmailConfig } from './config';
import { buildMime, SanadMimeError } from './mime';
import { GMAIL_SEND_SCOPE, markDisconnected, normaliseScopes, postForm, readGmailToken } from './oauth';
import { openSecret, tokenAad } from './token-crypto';

type Env = Record<string, string | undefined>;
export const MAIL_ATTEMPTS = 'sanad_mail_attempts';
export interface MailAttempt {
  applicationId: string; convId: string; scope: 'live' | 'test'; toDomain: string;
  state: 'sending' | 'sent' | 'failed' | 'ambiguous' | 'aborted' | 'retryable_rejection'; gmailId: string | null; code: string | null;
  startedAtMs: number; doneAtMs: number | null;
  attemptNo?: number; retryAtMs?: number;
}
export function testInboxes(env: Env = process.env): string[] {
  return (env.SANAD_GMAIL_TEST_INBOXES ?? '').split(',').map(s => parseMailbox(s.trim())).filter((m): m is string => !!m);
}

export interface GmailSenderDeps {
  db: Firestore; config: GmailConfig; env?: Env; now?: () => number; sendTimeoutMs?: number;
}
type Access = { ok: true; token: string; generation: number; subHash: string } | { ok: false; code: string };
const definite = (code: string): SanadSendOutcome => ({ result: 'failed_definite', code });
const ambiguous = (code: string): SanadSendOutcome => ({ result: 'ambiguous', code });
const aborted = (code: string): SanadSendOutcome => ({ result: 'aborted', code });

export function gmailMailSender(deps: GmailSenderDeps): SanadMailSender {
  const { db, config } = deps, env = deps.env ?? process.env, now = deps.now ?? Date.now;
  const cache = new Map<string, { token: string; untilMs: number; generation: number }>();

  async function access(ownerId: string): Promise<Access> {
    const t = await readGmailToken(db, ownerId);
    if (!t || t.status !== 'connected' || !t.sealed || !t.scopes.includes(GMAIL_SEND_SCOPE)) return { ok: false, code: 'gmail_not_connected' };
    const hit = cache.get(ownerId);
    if (hit && hit.generation === t.generation && hit.untilMs > now()) return { ok: true, token: hit.token, generation: t.generation, subHash: t.subHash };
    const disconnect = async (reason: string): Promise<Access> => {
      cache.delete(ownerId);
      await markDisconnected(db, ownerId, { generation: t.generation, reason, nowMs: now() });
      return { ok: false, code: 'gmail_disconnected' };
    };
    let refresh: string;
    try { refresh = await openSecret(config.kek, t.sealed, tokenAad('gmail_refresh', ownerId)); }
    catch (error) {
      if ((error as { code?: string }).code === 'kms_unavailable') return { ok: false, code: 'kms_unavailable' };
      sanadLog.warn('gmail:send', 'sealed token does not open');
      return disconnect('token_unopenable');
    }
    let r: Awaited<ReturnType<typeof postForm>>;
    try {
      r = await postForm(config, config.endpoints.token, { grant_type: 'refresh_token', refresh_token: refresh,
        client_id: config.clientId, client_secret: config.clientSecret }, 10_000);
    } catch { return { ok: false, code: 'token_unavailable' }; }
    if (r.status === 400 && r.body?.error === 'invalid_grant') return disconnect('invalid_grant');
    const token = r.body?.access_token;
    if (r.status !== 200 || typeof token !== 'string' || !token) return { ok: false, code: 'token_unavailable' };
    // The customer can remove gmail.send in their Google account while keeping the grant.
    if (typeof r.body?.scope === 'string' && !normaliseScopes(r.body.scope).includes(GMAIL_SEND_SCOPE)) return disconnect('scope_removed');
    const ttl = typeof r.body?.expires_in === 'number' ? r.body.expires_in : 3600;
    cache.set(ownerId, { token, untilMs: now() + Math.max(0, ttl - 120) * 1000, generation: t.generation });
    return { ok: true, token, generation: t.generation, subHash: t.subHash };
  }

  async function settle(ref: DocumentReference, attemptNo: number, patch: Partial<MailAttempt>) {
    try {
      const batch = db.batch(), update = { ...patch, doneAtMs: now() };
      batch.update(ref, update);
      batch.update(ref.collection('attempts').doc(String(attemptNo)), update);
      await batch.commit();
    }
    catch { sanadLog.error('gmail:send', 'attempt record not updated', { state: patch.state }); }
  }

  return {
    kind: 'gmail',
    async preflight(convId, scope): Promise<SanadPreflight> {
      if (dogfoodMode(env) && scope === 'live') return { ok: false, code: 'dogfood_live_scope' };
      if (scope === 'test' && !testInboxes(env).length) return { ok: false, code: 'no_test_inbox' };
      const a = await access(convId);
      return a.ok ? { ok: true, grant: { generation: a.generation, subHash: a.subHash } } : a;
    },
    async send(convId: string, m: SanadMailMessage, authorise: () => Promise<boolean>): Promise<SanadSendOutcome> {
      if (dogfoodMode(env) && m.scope === 'live') return aborted('dogfood_live_scope');
      if (!/^[A-Za-z0-9_-]{1,240}$/.test(m.applicationId)) return definite('invalid_message');
      const to = m.scope === 'test' ? testInboxes(env)[0] ?? null : parseMailbox(m.to);
      if (!to) return definite(m.scope === 'test' ? 'no_test_inbox' : 'invalid_recipient');
      const bytes = m.attachment.bytes;
      if (!bytes || mailHash(bytes) !== m.attachment.sha256) return definite('attachment_mismatch');
      let raw: string;
      try {
        raw = Buffer.from(buildMime({ to, subject: m.subject, body: m.body,
          attachment: { fileName: m.attachment.fileName, bytes, contentType: 'application/pdf' } }), 'utf8').toString('base64url');
      } catch (error) { return definite(error instanceof SanadMimeError ? error.code : 'mime_failed'); }
      let a: Access;
      try { a = await access(convId); }
      catch { return aborted('token_unavailable'); }
      if (!a.ok) return aborted(a.code);
      const ref = db.collection(MAIL_ATTEMPTS).doc(m.applicationId);
      let attemptNo: number;
      try {
        const claimed = await db.runTransaction<{ attemptNo: number } | { retryAtMs: number; code: string }>(async tx => {
          const prior = (await tx.get(ref)).data() as MailAttempt | undefined;
          // A quota refusal is known not to have sent. Every retry gets its OWN create-once HTTP record.
          // Legacy sending/unknown records remain fenced, even if they have no child attempt record.
          if (prior && prior.state !== 'aborted' && prior.state !== 'retryable_rejection') throw new Error('already_attempted');
          if (prior?.state === 'retryable_rejection' && (prior.retryAtMs ?? Infinity) > now()) {
            return { retryAtMs: prior.retryAtMs ?? Infinity, code: prior.code ?? 'gmail_quota' };
          }
          const next = (prior?.attemptNo ?? 0) + 1;
          const attempt: MailAttempt = { applicationId: m.applicationId, convId, scope: m.scope, toDomain: to.split('@')[1], state: 'sending',
            gmailId: null, code: null, startedAtMs: now(), doneAtMs: null, attemptNo: next };
          tx.create(ref.collection('attempts').doc(String(next)), attempt);
          if (prior) tx.set(ref, attempt); else tx.create(ref, attempt);
          return { attemptNo: next };
        });
        if ('retryAtMs' in claimed) return { result: 'retryable_rejection', code: claimed.code, retryAtMs: claimed.retryAtMs };
        attemptNo = claimed.attemptNo;
      } catch (error) {
        // A prior attempt may have sent. A failed write in this invocation never crossed HTTP.
        return error instanceof Error && error.message === 'already_attempted'
          ? ambiguous('already_attempted') : aborted('attempt_write_failed');
      }
      if (!await finalMailAuthorisation(authorise) || (dogfoodMode(env) && m.scope === 'live')) {
        await settle(ref, attemptNo, { state: 'aborted', code: 'authorisation_refused' });
        return { result: 'aborted', code: 'authorisation_refused' };
      }
      let res: Response;
      try {
        res = await config.fetchImpl(`${config.endpoints.gmail}/gmail/v1/users/me/messages/send`, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(deps.sendTimeoutMs ?? 30_000),
          headers: { authorization: `Bearer ${a.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ raw }),
        });
      } catch {
        await settle(ref, attemptNo, { state: 'ambiguous', code: 'gmail_network' });
        return ambiguous('gmail_network');
      }
      const body = await res.json().catch(() => null) as { id?: unknown; error?: { errors?: { reason?: unknown }[]; status?: unknown } } | null;
      if (res.ok && typeof body?.id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(body.id)) {
        await settle(ref, attemptNo, { state: 'sent', gmailId: body.id });
        return { result: 'sent', providerRef: `gmail:${body.id}` };
      }
      if (res.ok || res.status >= 500 || res.status === 408) {
        const code = res.ok ? 'gmail_no_id' : `gmail_${res.status}`;
        await settle(ref, attemptNo, { state: 'ambiguous', code });
        return ambiguous(code);
      }
      // 4xx: Google refused the request, so nothing was sent.
      if (res.status === 401) cache.delete(convId);
      const reason = body?.error?.errors?.[0]?.reason;
      const code = `gmail_${res.status}${typeof reason === 'string' && /^[A-Za-z]{1,40}$/.test(reason) ? `_${reason}` : ''}`;
      // P1-2: the account's DAILY sending limit is exhausted — this is a pause until the limit
      // resets (Google: up to 24h), never a quick retry, and Ops must hear about it: the account
      // is the customer's own Gmail. Previously this fell through to failed_definite, which
      // permanently consumed the approved application.
      if (res.status === 403 && (reason === 'dailyLimitExceeded' || reason === 'quotaExceeded')) {
        const retryAtMs = now() + 24 * 60 * 60_000;
        sanadLog.warn('gmail', 'Gmail daily sending limit reached; pausing this customer for 24h', { convId, code });
        await settle(ref, attemptNo, { state: 'retryable_rejection', code, retryAtMs });
        return { result: 'retryable_rejection', code, retryAtMs };
      }
      if (res.status === 429 || (res.status === 403 && (reason === 'rateLimitExceeded' || reason === 'userRateLimitExceeded'))) {
        const retryAtMs = now() + Math.min(6 * 60 * 60_000, 5 * 60_000 * 2 ** Math.min(attemptNo - 1, 7));
        await settle(ref, attemptNo, { state: 'retryable_rejection', code, retryAtMs });
        return { result: 'retryable_rejection', code, retryAtMs };
      }
      // The customer removed gmail.send in their Google account: later items wait for a new connection instead of failing.
      if (res.status === 403 && reason === 'insufficientPermissions') {
        cache.delete(convId);
        await markDisconnected(db, convId, { generation: a.generation, reason: 'scope_removed', nowMs: now() }).catch(() => false);
      }
      await settle(ref, attemptNo, { state: 'failed', code });
      return definite(code);
    },
  };
}
