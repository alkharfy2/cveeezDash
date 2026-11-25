import './sanad-test-guard';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { parseServiceAccount, serviceAccountTokenSource } from '../sanad/gmail/google-sa';
import { gcpKmsKek, kekFromEnv, KMS_SCOPE, SanadKmsError, validKmsKeyName } from '../sanad/gmail/kms';
import { isSealedSecret, openSecret, sealSecret, SanadTokenCryptoError, tokenAad } from '../sanad/gmail/token-crypto';
import { redactForLog } from '../sanad/redact';
import { fakeKek, startFakeGoogle, testServiceAccount } from './sanad-gmail-fixtures';

// C1 (L1 + L3): envelope crypto, tamper detection, AAD binding, KMS over loopback REST.
const SECRET = '1//0g-refresh-token-value-for-tests-only';
const code = async (p: Promise<unknown>) => { try { await p; return 'ok'; } catch (e) { return (e as { code?: string }).code ?? String(e); } };

async function main() {
  // L1 — round trip with a fresh data key per seal; the stored record never contains the secret.
  const kek = fakeKek(), aad = tokenAad('gmail_refresh', 'conv_A');
  const a = await sealSecret(kek, SECRET, aad), b = await sealSecret(kek, SECRET, aad);
  assert.ok(isSealedSecret(a));
  assert.notEqual(a.ct, b.ct); assert.notEqual(a.wrappedDek, b.wrappedDek);
  assert.equal(await openSecret(kek, a, aad), SECRET);
  assert.ok(!JSON.stringify(a).includes(SECRET) && !JSON.stringify(a).includes(Buffer.from(SECRET).toString('base64')));

  // Tamper: every field, a copy onto another customer, another KEK, extra and missing fields.
  const flip = (v: string) => { const x = Buffer.from(v, 'base64'); x[x.length - 1] ^= 1; return x.toString('base64'); };
  for (const field of ['ct', 'tag', 'iv', 'wrappedDek'] as const) {
    assert.equal(await code(openSecret(kek, { ...a, [field]: flip(a[field]) }, aad)), 'tamper', field);
  }
  assert.equal(await code(openSecret(kek, a, tokenAad('gmail_refresh', 'conv_B'))), 'tamper');
  assert.equal(await code(openSecret(fakeKek('projects/other-sanad/locations/global/keyRings/sanad/cryptoKeys/test'), a, aad)), 'kek_mismatch');
  assert.equal(await code(openSecret(fakeKek(a.kek), a, aad)), 'tamper');
  assert.equal(await code(openSecret(kek, { ...a, extra: 1 }, aad)), 'malformed');
  assert.equal(await code(openSecret(kek, { ...a, iv: a.iv + 'AA==' }, aad)), 'malformed');
  assert.equal(await code(openSecret(kek, { ...a, v: 2 }, aad)), 'malformed');
  assert.equal(await code(openSecret(kek, null, aad)), 'malformed');
  assert.throws(() => tokenAad('gmail_refresh', 'bad/id'), SanadTokenCryptoError);
  assert.equal(await code(sealSecret(kek, '', aad)), 'malformed');
  const err = new SanadTokenCryptoError('tamper');
  assert.equal(err.message, 'tamper');
  assert.ok(!redactForLog({ err, a }).includes(SECRET));

  // Service-account parsing: raw or base64 JSON; foreign token_uri ignored; bad shapes refused.
  const { json, publicKeyPem } = testServiceAccount();
  const sa = parseServiceAccount(JSON.stringify(json))!;
  assert.equal(sa.clientEmail, json.client_email);
  assert.deepEqual(parseServiceAccount(Buffer.from(JSON.stringify(json)).toString('base64')), sa);
  assert.equal(parseServiceAccount(JSON.stringify({ ...json, type: 'authorized_user' })), null);
  assert.equal(parseServiceAccount(JSON.stringify({ ...json, client_email: 'x@gmail.com' })), null);
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  assert.equal(parseServiceAccount(JSON.stringify({ ...json, private_key: ec })), null);
  assert.equal(parseServiceAccount('not json'), null);
  assert.equal(parseServiceAccount(undefined), null);

  // L3 — the real KMS client against loopback Google: signed assertion, cached bearer, AAD enforced.
  const keyName = 'projects/fake-sanad/locations/global/keyRings/sanad/cryptoKeys/refresh-token-kek';
  const google = await startFakeGoogle({ saPublicKeyPem: publicKeyPem, kmsKeyName: keyName });
  try {
    const tokens = serviceAccountTokenSource(sa, KMS_SCOPE, { tokenUrl: `${google.url}/token` });
    const kms = gcpKmsKek({ keyName, accessToken: tokens, baseUrl: google.url });
    const sealed = await sealSecret(kms, SECRET, aad);
    assert.equal(sealed.kek, keyName);
    assert.equal(await openSecret(kms, sealed, aad), SECRET);
    assert.equal(await code(openSecret(kms, sealed, tokenAad('gmail_refresh', 'conv_B'))), 'tamper');
    assert.equal(google.requests.filter(r => r.path === '/token').length, 1, 'bearer cached across KMS calls');
    const kmsCalls = google.requests.filter(r => r.path.includes(':'));
    assert.ok(kmsCalls.every(r => r.headers.authorization === 'Bearer sa-1'));
    assert.ok(kmsCalls.every(r => !r.body.includes(SECRET)), 'only the data key goes to KMS');
    const assertion = new URLSearchParams(google.requests[0].body).get('assertion')!;
    const claims = JSON.parse(Buffer.from(assertion.split('.')[1], 'base64url').toString('utf8'));
    assert.deepEqual([claims.iss, claims.scope, claims.aud], [json.client_email, KMS_SCOPE, 'https://oauth2.googleapis.com/token']);

    google.script(`/v1/${keyName}:decrypt`, { status: 503, body: { error: { code: 503 } } });
    const unavailable = await openSecret(kms, sealed, aad).catch(e => e);
    assert.ok(unavailable instanceof SanadKmsError && unavailable.code === 'kms_unavailable');
    assert.ok(!redactForLog(unavailable).includes('sa-1'));
    google.script(`/v1/${keyName}:decrypt`, { status: 400, body: { error: { code: 400, status: 'FAILED_PRECONDITION' } } });
    assert.equal(await code(openSecret(kms, sealed, aad)), 'kms_unavailable', 'a disabled key version is not tampering');
    google.script(`/v1/${keyName}:encrypt`, { status: 200, body: { ciphertext: 'A' } });
    assert.equal(await code(sealSecret(kms, SECRET, aad)), 'kms_unavailable', 'non-canonical base64 refused');

    // A wrong signing key is refused by the token endpoint and surfaces as unavailable.
    const other = parseServiceAccount(JSON.stringify(testServiceAccount().json))!;
    const bad = gcpKmsKek({ keyName, accessToken: serviceAccountTokenSource(other, KMS_SCOPE, { tokenUrl: `${google.url}/token` }), baseUrl: google.url });
    assert.equal(await code(bad.wrap(Buffer.alloc(32), aad)), 'kms_unavailable');
  } finally { await google.close(); }

  // Env wiring: both values required and validated.
  const b64 = Buffer.from(JSON.stringify(json)).toString('base64');
  assert.equal(kekFromEnv({ SANAD_KMS_KEY_NAME: keyName })?.id, undefined);
  assert.equal(kekFromEnv({ SANAD_KMS_KEY_NAME: 'projects/x', SANAD_KMS_SA_JSON: b64 }), null);
  assert.equal(kekFromEnv({ SANAD_KMS_KEY_NAME: keyName, SANAD_KMS_SA_JSON: b64 })?.id, keyName);
  assert.ok(validKmsKeyName(keyName) && !validKmsKeyName(`${keyName}/cryptoKeyVersions/1`));
  console.log('✓ sanad-gmail-crypto');
}

main().catch((error) => { console.error(error); process.exit(1); });
