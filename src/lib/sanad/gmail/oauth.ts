import { readReviewerSession, reviewerHasCapacity } from './reviewer-access';
import { erasureActive } from '../funnel/erasure';
/**
 * C2 — Gmail OAuth for Sanad (scopes: gmail.send + openid + email, DECISIONS #22).
 *
 * WhatsApp link (signed, 24 h, one live per owner) → GET page (embedded-browser check, no side effect)
 * → POST start (PKCE S256; single-use 10-min state bound to a `__Host-` cookie) → Google →
 * callback (state consumed first; exact scope set; id_token checks; refresh token sealed with KMS)
 * → stored per owner. Owner = a customer conversation id, or `staff_<uid>` for the L5 smoke test.
 *
 * Google revokes a whole grant (user × client) at once, so a token from the SAME Google account as
 * the live connection is never revoked here — that would kill the live one too.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { businessYmd } from '@/lib/tz';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { resolveSanadRuntime, SANAD_RUNTIME_DOC } from '../config';
import { digestSkipReason } from '../daily/store';
import { hmacId, sanadIdKey } from '../funnel/ids';
import type { Conversation } from '../funnel/store';
import type { ConsentSnapshot, FunnelState } from '../funnel/types';
import { APPLY_CONSENT_VERSION } from '../funnel/types';
import { parseApplyConsent } from '../funnel/onboarding';
import { parseMailbox } from '../jobs/verify';
import { sanadLog } from '../redact';
import { deriveFromLinkKey, mintSignedLinkToken, validLinkId, verifySignedLinkToken, type SignedLinkKind } from '../signed-link';
import { SANAD_FILE_SUBJECTS_COLLECTION, validSubjectKey } from '../storage/files';
import { readCustomerKill } from '../safety/kill';
import type { GmailConfig } from './config';
import { openSecret, sealSecret, tokenAad, type SealedSecret } from './token-crypto';

type Env = Record<string, string | undefined>;
export const OAUTH = {
  links: 'sanad_oauth_links', heads: 'sanad_oauth_link_heads', states: 'sanad_oauth_states',
  tokens: 'sanad_oauth_tokens', events: 'sanad_oauth_events', retired: 'sanad_oauth_retired',
} as const;
const CLAIM_MS = 2 * 60_000;
export const CONNECT_LINK_TTL_SECONDS = 86_400;
export const OAUTH_STATE_TTL_MS = 10 * 60_000;
export const MAX_STARTS_PER_LINK = 10;
export const OAUTH_COOKIE = '__Host-sanad_oauth';
export const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
export const EMAIL_SCOPE = 'https://www.googleapis.com/auth/userinfo.email';
export const SANAD_GMAIL_SCOPES: readonly string[] = ['openid', EMAIL_SCOPE, GMAIL_SEND_SCOPE].sort();
const REQUEST_SCOPE = `openid email ${GMAIL_SEND_SCOPE}`;
const LINK_KIND: SignedLinkKind = { domain: 'sanad-gmail-connect-v1|', maxTtlSeconds: CONNECT_LINK_TTL_SECONDS, label: 'Gmail connect' };

export type GmailOwnerKind = 'customer' | 'staff' | 'reviewer';
const STAFF_ID = /^staff_[A-Za-z0-9]{6,128}$/, CUSTOMER_ID = /^(gateway|sim)_[A-Za-z0-9_-]{8,64}$/;
export const staffOwnerId = (uid: string): string | null => /^[A-Za-z0-9]{6,128}$/.test(uid) ? `staff_${uid}` : null;
export const ownerKindOf = (ownerId: string): GmailOwnerKind | null =>
  STAFF_ID.test(ownerId) ? 'staff' : /^reviewer_[A-Za-z0-9_-]{43}$/.test(ownerId) ? 'reviewer' : CUSTOMER_ID.test(ownerId) ? 'customer' : null;

export interface ConnectLink {
  ownerId: string; kind: GmailOwnerKind; subjectId: string | null;
  createdAtMs: number; expiresAtMs: number; revokedAtMs: number | null; usedAtMs: number | null; starts: number;
  /** One callback at a time per link: two tabs finishing together must not race (Google revokes whole grants). */
  completing?: { stateHash: string; untilMs: number } | null;
}
export interface OAuthState {
  linkId: string; ownerId: string; kind: GmailOwnerKind; bindingHash: string; pkceKid: string;
  createdAtMs: number; expiresAtMs: number; usedAtMs: number | null;
}
/** A replaced Google account's grant, kept sealed only until Google confirms the revocation. */
export interface RetiredGrant { ownerId: string; sealed: SealedSecret; subHash: string; atMs: number }
export type GmailTokenStatus = 'connected' | 'disconnected' | 'revoke_pending' | 'revoked';
export interface GmailToken {
  refreshFailure?: { code: 'token_unavailable' | 'kms_unavailable'; firstAtMs: number; lastAtMs: number; generation: number } | null;
  healthDay?: { ymd: string; disconnected: boolean; checkedGeneration: number | null };
  ownerId: string; kind: GmailOwnerKind; subjectId: string | null; status: GmailTokenStatus;
  /** The connected Google address; cleared on revoke (only the keyed hashes stay as proof). */
  email: string | null; emailHash: string; subHash: string; scopes: string[];
  sealed: SealedSecret | null; generation: number; connectedAtMs: number; updatedAtMs: number;
  endedAtMs: number | null; reason: string | null;
  /** Claimed by one immutable digest or summary; reconnect replaces the entire token document. */
  reconnectPending?: boolean;
  reconnectNotice?: { generation: number; summaryId: string | null; digestId?: string };
}
export const customerFixableGmailReason = (reason: string | null | undefined) =>
  ['invalid_grant', 'scope_removed', 'customer', 'token_unopenable', 'revoked_during_reconnect'].includes(reason ?? '');
export const gmailHealthPassPath = (ymd: string) => `sanad_digest_runs/gmail_health_${ymd}`;

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const idHash = (kind: 'sub' | 'email', value: string, env: Env) => hmacId(sanadIdKey(env), 'gmail', `${kind}|${value}`);
const linkLive = (l: ConnectLink | undefined, nowMs: number): l is ConnectLink =>
  !!l && l.revokedAtMs == null && l.usedAtMs == null && l.expiresAtMs > nowMs;
const RANDOM_43 = /^[A-Za-z0-9_-]{43}$/;

/** Scope strings Google returns use full URLs for `email`/`profile`; compare as a set. */
export function normaliseScopes(scope: unknown): string[] {
  if (typeof scope !== 'string') return [];
  const alias: Record<string, string> = { email: EMAIL_SCOPE, profile: 'https://www.googleapis.com/auth/userinfo.profile' };
  return [...new Set(scope.split(/\s+/).filter(Boolean).map(s => alias[s] ?? s))].sort();
}
export const exactScopes = (scope: unknown) => normaliseScopes(scope).join(' ') === SANAD_GMAIL_SCOPES.join(' ');

/** Embedded browsers Google refuses (`disallowed_useragent`): in-app WebViews of social apps. */
export function browserContext(ua: string | null | undefined): { embedded: boolean; platform: 'android' | 'ios' | 'other' } {
  const s = ua ?? '';
  const platform = /Android/i.test(s) ? 'android' : /iPhone|iPad|iPod/i.test(s) ? 'ios' : 'other';
  const inApp = /FBAN|FBAV|FB_IAB|FBIOS|FB4A|FBSV|Instagram|Messenger|WhatsApp|Line\/|MicroMessenger|Snapchat|TikTok|musical_ly|BytedanceWebview|Twitter|LinkedInApp|GSA\//i.test(s);
  return { embedded: inApp || (platform === 'android' && /; wv\)/.test(s)) || (platform === 'ios' && !/Safari\//.test(s)), platform };
}

export function idTokenClaims(idToken: unknown, clientId: string, nowMs: number): { sub: string; email: string } | null {
  if (typeof idToken !== 'string' || idToken.length > 8192) return null;
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;
  try {
    // Received directly from Google's token endpoint over TLS (OIDC Core §3.1.3.7): claims checked, signature not needed.
    const c = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>;
    const audOk = c.aud === clientId || (Array.isArray(c.aud) && c.aud.includes(clientId) && c.azp === clientId);
    const email = typeof c.email === 'string' ? parseMailbox(c.email)?.toLowerCase() : null;
    if (!['https://accounts.google.com', 'accounts.google.com'].includes(String(c.iss)) || !audOk
      || typeof c.exp !== 'number' || c.exp * 1000 <= nowMs || (c.email_verified !== true && c.email_verified !== 'true')
      || typeof c.sub !== 'string' || !/^[0-9]{1,64}$/.test(c.sub) || !email) return null;
    return { sub: c.sub, email };
  } catch { return null; }
}

async function runtimeOk(db: Firestore, tx: Transaction, env: Env): Promise<boolean> {
  const r = resolveSanadRuntime(env, (await tx.get(db.doc(SANAD_RUNTIME_DOC))).data() ?? null);
  return r.enabled && !r.killed;
}
type Eligible = { ok: true; subjectId: string | null } | { ok: false; reason: string };
export interface ApplyConsentTurn {
  leaseOwner: string; subjectId: string; consent: ConsentSnapshot & { decision: 'granted' };
}
/** Connecting is allowed during paid onboarding/review too; sending still requires active. */
export function gmailConnectSkipReason(state: FunnelState): string | null {
  if (state.pendingControl) return 'pending_control';
  const skip = digestSkipReason(state);
  return skip === 'not_active' && ['onboarding', 'cv_review', 'card', 'editing', 'awaiting_cv', 'collecting'].includes(state.stage)
    ? digestSkipReason({ ...state, stage: 'active' }) : skip;
}
/** Reads only. Same-turn consent can issue a link, but start/callback require the committed consent. */
async function eligibility(db: Firestore, tx: Transaction, ownerId: string, turn?: ApplyConsentTurn, nowMs = 0): Promise<Eligible> {
  const kind = ownerKindOf(ownerId);
  if (kind === 'staff') return { ok: true, subjectId: null };
  if (kind === 'reviewer') return await readReviewerSession(db, ownerId.slice('reviewer_'.length), nowMs, tx)
    ? { ok: true, subjectId: null } : { ok: false, reason: 'invalid_reviewer' };
  if (kind !== 'customer') return { ok: false, reason: 'invalid_owner' };
  const conv = (await tx.get(db.doc(`sanad_conversations/${ownerId}`))).data() as Conversation | undefined;
  if (!conv || erasureActive(conv.state, conv.purge) || !validSubjectKey(conv.subjectId) || conv.revokedSubjects.includes(conv.subjectId)) return { ok: false, reason: 'no_conversation' };
  const sub = (await tx.get(db.doc(`sanad_subscriptions/${ownerId}`))).data();
  if (sub?.status !== 'active' || !(sub.endsAtMs > nowMs) || sub.expiredAtMs != null) return { ok: false, reason: 'inactive' };
  const skip = gmailConnectSkipReason(conv.state);
  if (skip) return { ok: false, reason: skip };
  if (conv.state.applyConsent?.decision !== 'granted') {
    const parsed = turn ? parseApplyConsent(turn.consent.reply) : null;
    if (!turn || conv.state.stage !== 'onboarding' || conv.state.onboarding?.step !== 'apply_consent'
      || conv.subjectId !== turn.subjectId || !conv.lease || conv.lease.owner !== turn.leaseOwner || conv.lease.untilMs <= nowMs
      || turn.consent.version !== APPLY_CONSENT_VERSION || !turn.consent.inboundId || turn.consent.decision !== 'granted'
      || !Number.isFinite(turn.consent.atMs) || turn.consent.atMs > nowMs || !parsed?.ok || parsed.value !== 'granted') {
      return { ok: false, reason: 'no_apply_consent' };
    }
  }
  if ((await tx.get(db.doc(`${SANAD_FILE_SUBJECTS_COLLECTION}/${conv.subjectId}`))).data()?.revoked === true) return { ok: false, reason: 'revoked' };
  return { ok: true, subjectId: conv.subjectId };
}
function event(db: Firestore, tx: Transaction, ownerId: string, kind: string, nowMs: number, detail: Record<string, string | null> = {}) {
  tx.create(db.collection(OAUTH.events).doc(), { ownerId, kind, atMs: nowMs, ...detail });
}

/** A fresh connect link; the previous live link of this owner stops working. Null when not allowed. */
export async function issueConnectLink(db: Firestore, ownerId: string, opts: { env?: Env; nowMs: number; config: Pick<GmailConfig, 'publicOrigin'>; applyConsentTurn?: ApplyConsentTurn }): Promise<string | null> {
  const env = opts.env ?? process.env, kind = ownerKindOf(ownerId), now = opts.nowMs;
  if (!kind) return null;
  try {
    const linkId = randomBytes(32).toString('base64url'), token = mintSignedLinkToken(LINK_KIND, linkId, CONNECT_LINK_TTL_SECONDS, env, now);
    const issued = await db.runTransaction(async tx => {
      const headRef = db.doc(`${OAUTH.heads}/${ownerId}`);
      const [ok, eligible, head] = [await runtimeOk(db, tx, env), await eligibility(db, tx, ownerId, opts.applyConsentTurn, now), await tx.get(headRef)];
      if (!ok || !eligible.ok) return false;
      const previousId = head.data()?.linkId;
      const previous = typeof previousId === 'string' && validLinkId(previousId) ? await tx.get(db.doc(`${OAUTH.links}/${previousId}`)) : null;
      if (previous?.exists && previous.data()?.ownerId === ownerId && previous.data()?.revokedAtMs == null) tx.update(previous.ref, { revokedAtMs: now });
      tx.create(db.doc(`${OAUTH.links}/${linkId}`), { ownerId, kind, subjectId: eligible.subjectId, createdAtMs: now,
        expiresAtMs: now + CONNECT_LINK_TTL_SECONDS * 1000, revokedAtMs: null, usedAtMs: null, starts: 0 } satisfies ConnectLink);
      tx.set(headRef, { linkId });
      return true;
    });
    return issued ? `${opts.config.publicOrigin}/connect/${token}` : null;
  } catch {
    sanadLog.warn('gmail:oauth', 'connect_link_unavailable');
    return null;
  }
}

/** For the GET page only: no writes. */
export async function inspectConnectLink(db: Firestore, token: string, opts: { env?: Env; nowMs: number }): Promise<{ kind: GmailOwnerKind } | null> {
  const verified = verifySignedLinkToken(LINK_KIND, token, opts.env ?? process.env, opts.nowMs);
  if (!verified) return null;
  const link = (await db.doc(`${OAUTH.links}/${verified.linkId}`).get()).data() as ConnectLink | undefined;
  return linkLive(link, opts.nowMs) && link.starts < MAX_STARTS_PER_LINK ? { kind: link.kind } : null;
}

/** RFC 7636 verifier (43 chars) derived from the state; `kid` pins the signing key it was first derived with. */
export function pkceVerifier(state: string, env: Env, kid?: string): { kid: string; verifier: string } | null {
  const d = deriveFromLinkKey('sanad-gmail-pkce-v1|', state, env, kid);
  return d ? { kid: d.kid, verifier: d.value.toString('base64url') } : null;
}

export type StartResult = { kind: 'redirect'; url: string; cookie: string }
  | { kind: 'embedded'; platform: 'android' | 'ios' | 'other' } | { kind: 'invalid' };
export async function startConnect(db: Firestore, token: string, opts: {
  env?: Env; nowMs: number; config: GmailConfig; userAgent: string | null;
}): Promise<StartResult> {
  const env = opts.env ?? process.env, now = opts.nowMs, browser = browserContext(opts.userAgent);
  if (browser.embedded) return { kind: 'embedded', platform: browser.platform };
  const verified = verifySignedLinkToken(LINK_KIND, token, env, now);
  const state = randomBytes(32).toString('base64url'), binding = randomBytes(32).toString('base64url');
  const pkce = pkceVerifier(state, env);
  if (!verified || !pkce) return { kind: 'invalid' };
  const linkRef = db.doc(`${OAUTH.links}/${verified.linkId}`);
  const ok = await db.runTransaction(async tx => {
    const link = (await tx.get(linkRef)).data() as ConnectLink | undefined;
    if (!linkLive(link, now) || link.starts >= MAX_STARTS_PER_LINK) return false;
    const [runtime, eligible] = [await runtimeOk(db, tx, env), await eligibility(db, tx, link.ownerId, undefined, now)];
    if (!runtime || !eligible.ok || eligible.subjectId !== link.subjectId) return false;
    tx.update(linkRef, { starts: link.starts + 1 });
    tx.create(db.doc(`${OAUTH.states}/${sha256(state)}`), { linkId: verified.linkId, ownerId: link.ownerId, kind: link.kind,
      bindingHash: sha256(binding), pkceKid: pkce.kid, createdAtMs: now, expiresAtMs: now + OAUTH_STATE_TTL_MS, usedAtMs: null } satisfies OAuthState);
    return true;
  });
  if (!ok) return { kind: 'invalid' };
  const url = new URL(opts.config.endpoints.auth);
  for (const [k, v] of Object.entries({
    client_id: opts.config.clientId, redirect_uri: opts.config.redirectUri, response_type: 'code', scope: REQUEST_SCOPE,
    access_type: 'offline', prompt: 'consent', state, code_challenge: createHash('sha256').update(pkce.verifier).digest('base64url'),
    code_challenge_method: 'S256',
  })) url.searchParams.set(k, v);
  return { kind: 'redirect', url: url.toString(), cookie: binding };
}

export async function postForm(config: GmailConfig, url: string, form: Record<string, string>, timeoutMs = 15_000) {
  const res = await config.fetchImpl(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
    headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });
  return { status: res.status, body: await res.json().catch(() => null) as Record<string, unknown> | null };
}
/** Google: 200 = revoked; 400 invalid_token = nothing left to revoke. Anything else = try again later. */
export async function revokeAtGoogle(config: GmailConfig, token: string): Promise<boolean> {
  try {
    const r = await postForm(config, config.endpoints.revoke, { token }, 10_000);
    return r.status === 200 || (r.status === 400 && r.body?.error === 'invalid_token');
  } catch { return false; }
}

export type ConnectOutcome = { result: 'connected'; kind: GmailOwnerKind; ownerId: string; email: string }
  | { result: 'denied' | 'scope' | 'expired' | 'invalid' | 'error' | 'unavailable' | 'busy' };
export async function completeConnect(db: Firestore, q: {
  state: string | null; code: string | null; error: string | null; cookie: string | null;
}, opts: { env?: Env; nowMs: number; config: GmailConfig }): Promise<ConnectOutcome> {
  const env = opts.env ?? process.env, now = opts.nowMs, { config } = opts;
  const started = Date.now();
  if (!q.state || !RANDOM_43.test(q.state) || !q.cookie || !RANDOM_43.test(q.cookie)) return { result: 'invalid' };
  const stateHash = sha256(q.state), stateRef = db.doc(`${OAUTH.states}/${stateHash}`), cookieHash = Buffer.from(sha256(q.cookie), 'hex');
  // Single use: the state is spent before anything is exchanged, whatever happens next. The link is claimed for this
  // callback only, so a second tab finishing at the same moment never exchanges (and never revokes) in parallel.
  const consumed = await db.runTransaction(async tx => {
    const s = (await tx.get(stateRef)).data() as OAuthState | undefined;
    if (!s || s.usedAtMs != null || !timingSafeEqual(Buffer.from(s.bindingHash, 'hex'), cookieHash)) return { result: 'invalid' as const };
    const linkRef = db.doc(`${OAUTH.links}/${s.linkId}`), link = (await tx.get(linkRef)).data() as ConnectLink | undefined;
    const [runtime, eligible] = [await runtimeOk(db, tx, env), await eligibility(db, tx, s.ownerId, undefined, now)];
    const busy = !!link?.completing && link.completing.untilMs > now && link.completing.stateHash !== stateHash;
    tx.update(stateRef, { usedAtMs: now });
    if (s.expiresAtMs <= now || !linkLive(link, now) || link.ownerId !== s.ownerId) return { result: 'expired' as const };
    if (!runtime || !eligible.ok || eligible.subjectId !== link.subjectId) return { result: 'invalid' as const };
    if (busy) return { result: 'busy' as const };
    tx.update(linkRef, { completing: { stateHash, untilMs: now + CLAIM_MS } });
    return { result: 'ok' as const, s };
  });
  if (consumed.result !== 'ok') return { result: consumed.result };
  const { s } = consumed, linkRef = db.doc(`${OAUTH.links}/${s.linkId}`), tokenRef = db.doc(`${OAUTH.tokens}/${s.ownerId}`);
  const release = () => db.runTransaction(async tx => {
    if ((await tx.get(linkRef)).data()?.completing?.stateHash === stateHash) tx.update(linkRef, { completing: null });
  }).catch(() => undefined);
  const fail = async (result: Exclude<ConnectOutcome['result'], 'connected'>): Promise<ConnectOutcome> => { await release(); return { result }; };
  if (q.error) return fail(q.error === 'access_denied' ? 'denied' : 'error');
  const pkce = pkceVerifier(q.state, env, s.pkceKid);
  if (!q.code || q.code.length > 2048 || !pkce) return fail('invalid');
  let tokens: Record<string, unknown> | null;
  try {
    const r = await postForm(config, config.endpoints.token, { grant_type: 'authorization_code', code: q.code,
      client_id: config.clientId, client_secret: config.clientSecret, redirect_uri: config.redirectUri, code_verifier: pkce.verifier });
    tokens = r.status === 200 ? r.body : null;
  } catch { tokens = null; }
  if (!tokens) return fail('error');
  const refresh = typeof tokens.refresh_token === 'string' && tokens.refresh_token.length <= 2048 ? tokens.refresh_token : null;
  const anyToken = refresh ?? (typeof tokens.access_token === 'string' ? tokens.access_token : null);
  const claims = idTokenClaims(tokens.id_token, config.clientId, now);
  const subHash = claims ? idHash('sub', claims.sub, env) : null;
  // Never revoke a grant that may also back the owner's live connection: re-read right before revoking.
  const discard = async () => {
    if (!anyToken) return;
    const inUse = subHash ? await grantInUse(db, subHash, null)
      : ((await tokenRef.get()).data() as GmailToken | undefined)?.status === 'connected';
    if (!inUse) await revokeAtGoogle(config, anyToken);
  };
  if (!exactScopes(tokens.scope)) { await discard(); return fail('scope'); }
  if (!claims || !refresh || !subHash) { await discard(); return fail('error'); }
  let sealed: SealedSecret;
  try { sealed = await sealSecret(config.kek, refresh, tokenAad('gmail_refresh', s.ownerId)); }
  catch { await discard(); return fail('unavailable'); }
  let reviewerBusy = false;
  const stored = await db.runTransaction(async tx => {
    reviewerBusy = false;
    const link = (await tx.get(linkRef)).data() as ConnectLink | undefined;
    const current = (await tx.get(tokenRef)).data() as GmailToken | undefined;
    const publishAt = now + Math.max(0, Date.now() - started);
    const [runtime, eligible] = [await runtimeOk(db, tx, env), await eligibility(db, tx, s.ownerId, undefined, publishAt)];
    if (!linkLive(link, now) || link.completing?.stateHash !== stateHash || !runtime || !eligible.ok
      || eligible.subjectId !== link.subjectId) return null;
    if (s.kind === 'reviewer') {
      const lock = db.doc('sanad_config/gmail_reviewer_capacity'), revision = (await tx.get(lock)).data()?.revision ?? 0;
      const rows = await tx.get(db.collection(OAUTH.tokens).where('kind', '==', 'reviewer'));
      if (!reviewerHasCapacity(rows.docs.filter(d => d.data().status === 'connected').map(d => d.id), s.ownerId)) {
        reviewerBusy = true; return null;
      }
      // All remaining reads for this kind are complete (customer-only health reads below).
      tx.set(lock, { revision: revision + 1 });
    }
    const day = businessYmd(now), passRef = db.doc(gmailHealthPassPath(day));
    const pass = s.kind === 'customer' ? (await tx.get(passRef)).data() : undefined;
    const subscription = pass ? (await tx.get(db.doc(`sanad_subscriptions/${s.ownerId}`))).data() : undefined;
    const countedNow = pass && current?.healthDay?.ymd !== day && subscription?.status === 'active'
      && subscription.test !== true && subscription.transport !== 'sim' && subscription.endsAtMs > now
      && subscription.expiredAtMs == null && !await readCustomerKill(db, s.ownerId, tx);
    const healthDay = countedNow ? { ymd: day, disconnected: false, checkedGeneration: null } : current?.healthDay;
    if (s.kind === 'customer') tx.update(db.doc('sanad_conversations/' + s.ownerId), { gmailDisconnectPending: false });
    tx.set(tokenRef, { ownerId: s.ownerId, kind: s.kind, subjectId: eligible.subjectId, status: 'connected', email: claims.email,
      emailHash: idHash('email', claims.email, env), subHash, scopes: [...SANAD_GMAIL_SCOPES], sealed,
      generation: (current?.generation ?? 0) + 1, connectedAtMs: now, updatedAtMs: now, endedAtMs: null, reason: null,
      ...(healthDay ? { healthDay: { ...healthDay, checkedGeneration: null } } : {}) } satisfies GmailToken);
    if (countedNow) tx.update(passRef, { connected: (pass.connected ?? 0) + 1 });
    tx.update(linkRef, { usedAtMs: now, completing: null });
    event(db, tx, s.ownerId, 'connected', now, { emailDomain: claims.email.split('@')[1] });
    // A different account's grant (connected or still revoke_pending) is queued for revocation in the same commit,
    // so it can never be forgotten. The same account's grant is the one just stored: never revoked.
    if (current?.sealed && current.subHash !== subHash) {
      const retiredRef = db.collection(OAUTH.retired).doc();
      tx.create(retiredRef, { ownerId: s.ownerId, sealed: current.sealed, subHash: current.subHash, atMs: now } satisfies RetiredGrant);
      return { retiredRef };
    }
    return { retiredRef: null };
  });
  if (!stored) { await discard(); return fail(reviewerBusy ? 'busy' : 'expired'); }
  if (stored.retiredRef) await revokeRetired(db, config, stored.retiredRef.id);
  return { result: 'connected', kind: s.kind, ownerId: s.ownerId, email: claims.email };
}

/** Revoke one retired grant; the sealed copy is deleted only once Google confirms (or it can never open). */
async function revokeRetired(db: Firestore, config: GmailConfig, id: string): Promise<boolean> {
  const ref = db.doc(`${OAUTH.retired}/${id}`), r = (await ref.get()).data() as RetiredGrant | undefined;
  if (!r) return true;
  if (await grantInUse(db, r.subHash, null)) { await ref.delete(); return true; }
  let token: string | null = null;
  try { token = await openSecret(config.kek, r.sealed, tokenAad('gmail_refresh', r.ownerId)); }
  catch (error) { if ((error as { code?: string }).code === 'kms_unavailable') return false; }
  if (token && !(await revokeAtGoogle(config, token))) return false;
  await ref.delete();
  return true;
}

type CustomerIdentity = {
  subjectId?: string; revokedSubjects?: string[]; purgedAtMs?: number; gmailDisconnectPending?: boolean;
};
export function customerGmailConnected(c: CustomerIdentity | undefined,
  grant: { status?: string; subjectId?: string | null; kind?: string; connectedAtMs?: number } | null | undefined): boolean {
  if (!c?.subjectId || c.revokedSubjects?.includes(c.subjectId) || c.gmailDisconnectPending || grant?.status !== 'connected'
    || (grant.kind && grant.kind !== 'customer')) return false;
  if (grant.subjectId != null) return grant.subjectId === c.subjectId;
  // Purge clears revokedSubjects. A legacy unbound grant must postdate that barrier,
  // and an outstanding rotation makes its ownership uncertain until reconnect.
  return !c.revokedSubjects?.length && (c.purgedAtMs == null || (grant.connectedAtMs ?? 0) > c.purgedAtMs);
}

export async function readConnectedGmail(db: Firestore, ownerId: string, expectedSubject?: string) {
  if (ownerKindOf(ownerId) !== 'customer') {
    const token = await readGmailToken(db, ownerId);
    return expectedSubject === undefined && token?.status === 'connected' ? token : null;
  }
  const [conversation, grant] = await db.getAll(db.doc('sanad_conversations/' + ownerId), db.doc(OAUTH.tokens + '/' + ownerId));
  const c = conversation.data(), token = grant.data() as GmailToken | undefined;
  return (expectedSubject === undefined || c?.subjectId === expectedSubject) && customerGmailConnected(c, token) ? token ?? null : null;
}

export async function readGmailToken(db: Firestore, ownerId: string): Promise<GmailToken | null> {
  return ownerKindOf(ownerId) ? ((await db.doc(`${OAUTH.tokens}/${ownerId}`).get()).data() as GmailToken | undefined) ?? null : null;
}

/** Google said the grant is gone (`invalid_grant`): drop the ciphertext; the customer must connect again. */
export async function markDisconnected(db: Firestore, ownerId: string, opts: { generation: number; reason: string; nowMs: number }): Promise<boolean> {
  const ref = db.doc(`${OAUTH.tokens}/${ownerId}`);
  return db.runTransaction(async tx => {
    const t = (await tx.get(ref)).data() as GmailToken | undefined;
    if (!t || t.status !== 'connected' || t.generation !== opts.generation) return false;
    let health = t.healthDay?.ymd === businessYmd(opts.nowMs) ? t.healthDay : undefined;
    const passRef = db.doc(gmailHealthPassPath(businessYmd(opts.nowMs)));
    const pass = t.kind === 'customer' ? (await tx.get(passRef)).data() : undefined;
    let countedNow = false;
    if (!health && pass) {
      const [sub, conv] = await tx.getAll(db.doc(`sanad_subscriptions/${ownerId}`), db.doc(`sanad_conversations/${ownerId}`));
      const subscription = sub.data(), c = conv.data() as Conversation | undefined;
      if (subscription?.status === 'active' && subscription.test !== true && subscription.transport !== 'sim'
        && subscription.endsAtMs > opts.nowMs && subscription.expiredAtMs == null && c?.subjectId === t.subjectId
        && c.transport !== 'sim' && !erasureActive(c.state, c.purge) && !gmailConnectSkipReason(c.state) && c.state.applyConsent?.decision === 'granted'
        && !await readCustomerKill(db, ownerId, tx)) {
        health = { ymd: businessYmd(opts.nowMs), disconnected: false, checkedGeneration: null }; countedNow = true;
      }
    }
    tx.update(ref, { status: 'disconnected', sealed: null, updatedAtMs: opts.nowMs, endedAtMs: opts.nowMs, reason: opts.reason,
      ...(customerFixableGmailReason(opts.reason) && t.kind === 'customer'
        ? { reconnectNotice: { generation: t.generation, summaryId: null }, reconnectPending: true } : {}),
      ...(health ? { healthDay: { ...health, disconnected: true, checkedGeneration: t.generation } } : {}) });
    if (pass && health && !health.disconnected) tx.update(passRef, { disconnected: (pass.disconnected ?? 0) + 1,
      ...(countedNow ? { connected: (pass.connected ?? 0) + 1 } : {}) });
    event(db, tx, ownerId, 'disconnected', opts.nowMs, { reason: opts.reason });
    return true;
  });
}

/**
 * Revoke at Google, then keep only hashed proof (K4). If KMS or Google can't be reached the
 * ciphertext is kept as `revoke_pending` and `retryPendingRevokes` finishes it later.
 */
export async function revokeGmail(db: Firestore, ownerId: string, opts: { config: GmailConfig; nowMs: number; reason: string;
  expected?: Pick<GmailToken, 'generation' | 'subjectId' | 'status'> }): Promise<'revoked' | 'pending' | 'none'> {
  const ref = db.doc(`${OAUTH.tokens}/${ownerId}`);
  const t = (await ref.get()).data() as GmailToken | undefined;
  if (!t || t.status === 'revoked') return 'none';
  const expected = opts.expected;
  const matches = (grant?: GmailToken) => !expected || !!grant && grant.generation === expected.generation
    && grant.subjectId === expected.subjectId && grant.status === expected.status;
  if (!matches(t)) return 'none';
  let atGoogle = true, revokedAtGoogle = false;
  // Another owner (e.g. a staff smoke test) using the same Google account shares the grant: drop only our copy.
  if (t.sealed && !(await grantInUse(db, t.subHash, ownerId))) {
    if (expected && !matches((await ref.get()).data() as GmailToken | undefined)) return 'none';
    let refresh: string | null = null;
    try { refresh = await openSecret(opts.config.kek, t.sealed, tokenAad('gmail_refresh', ownerId)); }
    catch (error) {
      // A ciphertext that will never open can't be revoked; anything else may be transient.
      if ((error as { code?: string }).code === 'kms_unavailable') atGoogle = false;
      else sanadLog.warn('gmail:oauth', 'revoke_unopenable_token');
    }
    if (expected && !matches((await ref.get()).data() as GmailToken | undefined)) return 'none';
    if (refresh) revokedAtGoogle = atGoogle = await revokeAtGoogle(opts.config, refresh);
  }
  return db.runTransaction(async tx => {
    const cur = (await tx.get(ref)).data() as GmailToken | undefined;
    if (!cur || cur.status === 'revoked' || !matches(cur)) return 'none' as const;
    if (!atGoogle) {
      if (cur.generation === t.generation) tx.update(ref, { status: 'revoke_pending', updatedAtMs: opts.nowMs, reason: opts.reason });
      return 'pending' as const;
    }
    if (cur.generation !== t.generation) {
      // Reconnected while this revoke ran. Same Google account: Google just revoked that grant too, so the new
      // connection is dead — say so instead of leaving it "connected". Another account: untouched.
      if (revokedAtGoogle && cur.status === 'connected' && cur.subHash === t.subHash) {
        tx.update(ref, { status: 'disconnected', sealed: null, updatedAtMs: opts.nowMs, endedAtMs: opts.nowMs, reason: 'revoked_during_reconnect',
          ...(cur.kind === 'customer' ? { reconnectNotice: { generation: cur.generation, summaryId: null }, reconnectPending: true } : {}) });
        event(db, tx, ownerId, 'disconnected', opts.nowMs, { reason: 'revoked_during_reconnect' });
      }
      return 'revoked' as const;
    }
    tx.update(ref, { status: 'revoked', sealed: null, email: null, updatedAtMs: opts.nowMs, endedAtMs: opts.nowMs, reason: opts.reason,
      ...(cur.kind === 'customer' && customerFixableGmailReason(opts.reason)
        ? { reconnectNotice: { generation: cur.generation, summaryId: null }, reconnectPending: true } : { reconnectPending: false }) });
    event(db, tx, ownerId, 'revoked', opts.nowMs, { reason: opts.reason });
    return 'revoked' as const;
  });
}

/**
 * Erasure (K4): Gmail access ends with the erased subject. With a Gmail config the grant is revoked at Google
 * (or left `revoke_pending` for the retry); without one the ciphertext and address are still dropped here.
 */
export async function endGmailForErasure(db: Firestore, ownerId: string, subjects: readonly string[],
  opts: { config: GmailConfig | null; nowMs: number }): Promise<'revoked' | 'pending' | 'none'> {
  if (!ownerKindOf(ownerId)) return 'none';
  for (const row of (await db.collection(OAUTH.retired).where('ownerId', '==', ownerId).limit(50).get()).docs) {
    // A failed revoke stays queued for retryPendingRevokes; without a config nothing could ever open it.
    if (!opts.config) await row.ref.delete(); else await revokeRetired(db, opts.config, row.id);
  }
  const t = await readGmailToken(db, ownerId);
  if (!t || t.status === 'revoked' || (t.subjectId != null && !subjects.includes(t.subjectId))) return 'none';
  if (opts.config) return revokeGmail(db, ownerId, { config: opts.config, nowMs: opts.nowMs, reason: 'erasure', expected: t });
  return db.runTransaction(async tx => {
    const ref = db.doc(`${OAUTH.tokens}/${ownerId}`);
    const current = (await tx.get(ref)).data();
    if (!current || current.generation !== t.generation || current.subjectId !== t.subjectId || current.status !== t.status) return 'none';
    tx.update(ref, { status: 'revoked', sealed: null, email: null, updatedAtMs: opts.nowMs, endedAtMs: opts.nowMs,
      reason: 'erasure_no_config', reconnectPending: false });
    return 'revoked';
  });
}

/** Expired connect links and states carry no token; they are deleted a day after expiry. */
export async function cleanupOAuthArtifacts(db: Firestore, nowMs: number, limit = 200): Promise<number> {
  let deleted = 0;
  for (const name of [OAUTH.states, OAUTH.links]) {
    const rows = await db.collection(name).where('expiresAtMs', '<', nowMs - 86_400_000).limit(limit).get();
    if (rows.empty) continue;
    const batch = db.batch();
    rows.docs.forEach(d => batch.delete(d.ref));
    await batch.commit();
    deleted += rows.size;
  }
  return deleted;
}

export async function retryPendingRevokes(db: Firestore, opts: { config: GmailConfig; nowMs: number; limit?: number }): Promise<number> {
  const rows = await db.collection(OAUTH.tokens).where('status', '==', 'revoke_pending').limit(opts.limit ?? 20).get();
  let done = 0;
  for (const row of rows.docs) {
    const grant = row.data() as GmailToken;
    if (await revokeGmail(db, row.id, { config: opts.config, nowMs: opts.nowMs, reason: grant.reason ?? 'retry',
      expected: { generation: grant.generation, subjectId: grant.subjectId, status: 'revoke_pending' } }) === 'revoked') done++;
  }
  const retired = await db.collection(OAUTH.retired).limit(opts.limit ?? 20).get();
  for (const row of retired.docs) if (await revokeRetired(db, opts.config, row.id)) done++;
  return done;
}

/** True when an owner other than `exceptOwnerId` is connected with this Google account (Google revokes per account). */
async function grantInUse(db: Firestore, subHash: string, exceptOwnerId: string | null): Promise<boolean> {
  const rows = await db.collection(OAUTH.tokens).where('subHash', '==', subHash).where('status', '==', 'connected').limit(20).get();
  return rows.docs.some(d => d.id !== exceptOwnerId && (d.data() as GmailToken).status === 'connected');
}
