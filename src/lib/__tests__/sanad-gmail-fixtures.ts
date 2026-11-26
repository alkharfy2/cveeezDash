/**
 * Shared L3 fakes for Phase C: an in-memory KEK and one loopback "Google" (token endpoint, Cloud KMS,
 * Gmail send, revoke). Not a `.test.ts` file. Every suite imports `./sanad-test-guard` first.
 */
import { createCipheriv, createDecipheriv, createHash, createPublicKey, createVerify, generateKeyPairSync, randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { SanadKek } from '../sanad/gmail/kms';
import type { Firestore } from 'firebase-admin/firestore';

/** Commit the sender's attempt, then hold its transaction promise while another slot changes control state. */
export function afterMailAttemptWrite(db: Firestore, hook: () => Promise<void>): Firestore {
  return new Proxy(db, { get(target, key) {
    if (key === 'runTransaction') return (async (...args: Parameters<Firestore['runTransaction']>) => {
      const result = await db.runTransaction(...args);
      await hook();
      return result;
    }) as Firestore['runTransaction'];
    const value = Reflect.get(target, key);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
}

function gcmSeal(key: Buffer, plain: Buffer, aad: Buffer): Buffer {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv).setAAD(aad);
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]);
}
function gcmOpen(key: Buffer, packed: Buffer, aad: Buffer): Buffer {
  const d = createDecipheriv('aes-256-gcm', key, packed.subarray(0, 12)).setAAD(aad).setAuthTag(packed.subarray(12, 28));
  return Buffer.concat([d.update(packed.subarray(28)), d.final()]);
}

/** In-memory KEK with real AAD binding; `calls` counts wraps/unwraps. */
export function fakeKek(id = 'projects/fake-sanad/locations/global/keyRings/sanad/cryptoKeys/test'): SanadKek & { calls: { wrap: number; unwrap: number } } {
  const key = randomBytes(32), calls = { wrap: 0, unwrap: 0 };
  return {
    id, calls,
    async wrap(dek, aad) { calls.wrap++; return gcmSeal(key, dek, aad); },
    async unwrap(wrapped, aad) {
      calls.unwrap++;
      try { return gcmOpen(key, wrapped, aad); } catch { throw Object.assign(new Error('rejected'), { code: 'kms_rejected' }); }
    },
  };
}

export function testServiceAccount(project = 'fake-sanad') {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const json = { type: 'service_account', client_email: `sanad-token-crypto@${project}.iam.gserviceaccount.com`,
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), private_key_id: 'a'.repeat(40),
    token_uri: 'https://evil.example/token' };
  return { json, publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString() };
}

export interface FakeGoogleRequest { path: string; headers: http.IncomingHttpHeaders; body: string }
export interface FakeGrant { sub: string; email: string; scope: string; revoked: boolean; refreshTokens: string[] }
export interface FakeGoogle {
  url: string; requests: FakeGoogleRequest[]; grants: Map<string, FakeGrant>; sentRaw: string[];
  /** Override the response for the next requests to a path (FIFO). */
  script(path: string, ...responses: Array<{ status: number; body?: unknown; delayMs?: number; hangUp?: boolean }>): void;
  /** What Google would put on the redirect after the user consents. */
  issueCode(input: { challenge: string; scope?: string; sub?: string; email?: string; omitRefresh?: boolean; idToken?: Record<string, unknown> | null }): string;
  /** A grant that already exists at Google (as if connected earlier); returns its refresh token. */
  seedGrant(input: { sub: string; email?: string; scope?: string }): string;
  close(): Promise<void>;
}
export const FAKE_CLIENT_ID = '123456789012-abcdefghijklmnop.apps.googleusercontent.com';
export const FAKE_CLIENT_SECRET = 'fake-client-secret-value';
export const FULL_SCOPE = 'https://www.googleapis.com/auth/gmail.send openid https://www.googleapis.com/auth/userinfo.email';
export const fakeIdToken = (claims: Record<string, unknown>) =>
  `${Buffer.from('{"alg":"RS256"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.c2ln`;

/**
 * Loopback Google. Default behaviour: the token endpoint grants (service account, authorization code with
 * PKCE, refresh), revoke ends the whole grant, KMS encrypts/decrypts with AAD, Gmail send returns an id.
 */
export async function startFakeGoogle(opts: { saPublicKeyPem?: string; kmsKeyName?: string; redirectUri?: string } = {}): Promise<FakeGoogle> {
  const kmsKey = randomBytes(32), scripted = new Map<string, Array<{ status: number; body?: unknown; delayMs?: number; hangUp?: boolean }>>();
  const requests: FakeGoogleRequest[] = [], sentRaw: string[] = [];
  const codes = new Map<string, { challenge: string; scope: string; sub: string; email: string; omitRefresh: boolean; idToken: Record<string, unknown> | null }>();
  const grants = new Map<string, FakeGrant>(), byRefresh = new Map<string, string>(), byAccess = new Map<string, string>();
  let sent = 0, serial = 0;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8'), path = (req.url ?? '').split('?')[0];
      requests.push({ path, headers: req.headers, body });
      const reply = (status: number, payload: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(payload));
      };
      const next = scripted.get(path)?.shift();
      if (next) {
        if (next.hangUp) { setTimeout(() => req.socket.destroy(), next.delayMs ?? 0); return; }
        setTimeout(() => reply(next.status, next.body ?? {}), next.delayMs ?? 0); return;
      }
      if (path === '/token') {
        const form = new URLSearchParams(body);
        if (form.get('grant_type') === 'urn:ietf:params:oauth:grant-type:jwt-bearer') {
          const [h, c, s] = (form.get('assertion') ?? '').split('.');
          const claims = JSON.parse(Buffer.from(c ?? '', 'base64url').toString('utf8') || '{}');
          const ok = !!opts.saPublicKeyPem && createVerify('RSA-SHA256').update(`${h}.${c}`)
            .verify(createPublicKey(opts.saPublicKeyPem), Buffer.from(s ?? '', 'base64url'));
          if (!ok || claims.aud !== 'https://oauth2.googleapis.com/token') return reply(400, { error: 'invalid_grant' });
          return reply(200, { access_token: `sa-${requests.length}`, expires_in: 3600, scope: claims.scope });
        }
        if (form.get('client_id') !== FAKE_CLIENT_ID || form.get('client_secret') !== FAKE_CLIENT_SECRET) return reply(401, { error: 'invalid_client' });
        if (form.get('grant_type') === 'authorization_code') {
          const c = codes.get(form.get('code') ?? '');
          codes.delete(form.get('code') ?? '');
          const verifier = form.get('code_verifier') ?? '';
          if (!c || createHash('sha256').update(verifier).digest('base64url') !== c.challenge
            || (opts.redirectUri && form.get('redirect_uri') !== opts.redirectUri)) return reply(400, { error: 'invalid_grant' });
          const key = c.sub, grant = grants.get(key) ?? { sub: c.sub, email: c.email, scope: c.scope, revoked: false, refreshTokens: [] };
          grant.revoked = false; grant.scope = c.scope; grants.set(key, grant);
          const refresh = `rt-${++serial}`, access = `at-${serial}`;
          grant.refreshTokens.push(refresh); byRefresh.set(refresh, key); byAccess.set(access, key);
          return reply(200, { access_token: access, expires_in: 3599, scope: c.scope, token_type: 'Bearer',
            ...(c.omitRefresh ? {} : { refresh_token: refresh }),
            ...(c.idToken === null ? {} : { id_token: fakeIdToken(c.idToken ?? { iss: 'https://accounts.google.com', aud: FAKE_CLIENT_ID,
              sub: c.sub, email: c.email, email_verified: true, exp: Math.floor(Date.now() / 1000) + 3600 }) }) });
        }
        if (form.get('grant_type') === 'refresh_token') {
          const key = byRefresh.get(form.get('refresh_token') ?? ''), grant = key ? grants.get(key) : undefined;
          if (!grant || grant.revoked) return reply(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
          const access = `at-${++serial}`; byAccess.set(access, key!);
          return reply(200, { access_token: access, expires_in: 3599, scope: grant.scope, token_type: 'Bearer' });
        }
        return reply(400, { error: 'unsupported_grant_type' });
      }
      if (path === '/revoke') {
        const token = new URLSearchParams(body).get('token') ?? '', key = byRefresh.get(token) ?? byAccess.get(token);
        const grant = key ? grants.get(key) : undefined;
        if (!grant || grant.revoked) return reply(400, { error: 'invalid_token' });
        grant.revoked = true; return reply(200, {});
      }
      const kms = /^\/v1\/(.+):(encrypt|decrypt)$/.exec(path);
      if (kms) {
        if (opts.kmsKeyName && kms[1] !== opts.kmsKeyName) return reply(404, { error: { code: 404 } });
        if (!String(req.headers.authorization ?? '').startsWith('Bearer sa-')) return reply(401, { error: { code: 401 } });
        const json = JSON.parse(body) as Record<string, string>;
        const aad = Buffer.from(json.additionalAuthenticatedData ?? '', 'base64');
        if (kms[2] === 'encrypt') return reply(200, { name: `${kms[1]}/cryptoKeyVersions/1`,
          ciphertext: gcmSeal(kmsKey, Buffer.from(json.plaintext, 'base64'), aad).toString('base64') });
        try { return reply(200, { plaintext: gcmOpen(kmsKey, Buffer.from(json.ciphertext, 'base64'), aad).toString('base64') }); }
        catch { return reply(400, { error: { code: 400, message: 'Decryption failed: the ciphertext is invalid.', status: 'INVALID_ARGUMENT' } }); }
      }
      if (path === '/gmail/v1/users/me/messages/send') {
        const key = byAccess.get(String(req.headers.authorization ?? '').replace(/^Bearer /, ''));
        const grant = key ? grants.get(key) : undefined;
        if (!grant || grant.revoked) return reply(401, { error: { code: 401, status: 'UNAUTHENTICATED' } });
        if (!grant.scope.split(' ').includes('https://www.googleapis.com/auth/gmail.send')) return reply(403, { error: { code: 403, status: 'PERMISSION_DENIED' } });
        sentRaw.push((JSON.parse(body) as { raw: string }).raw);
        return reply(200, { id: `gm-${++sent}`, threadId: `th-${sent}`, labelIds: ['SENT'] });
      }
      reply(404, {});
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`, requests, grants, sentRaw,
    script(path, ...responses) { scripted.set(path, [...(scripted.get(path) ?? []), ...responses]); },
    seedGrant(input) {
      const grant = { sub: input.sub, email: input.email ?? 'staff.one@gmail.com', scope: input.scope ?? FULL_SCOPE, revoked: false, refreshTokens: [] as string[] };
      const refresh = `rt-seed-${++serial}`; grant.refreshTokens.push(refresh); grants.set(input.sub, grant); byRefresh.set(refresh, input.sub);
      return refresh;
    },
    issueCode(input) {
      const code = `code-${randomBytes(9).toString('base64url')}`;
      codes.set(code, { challenge: input.challenge, scope: input.scope ?? FULL_SCOPE, sub: input.sub ?? '100000000000000000001',
        email: input.email ?? 'staff.one@gmail.com', omitRefresh: !!input.omitRefresh, idToken: input.idToken === undefined ? undefined as never : input.idToken });
      return code;
    },
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
