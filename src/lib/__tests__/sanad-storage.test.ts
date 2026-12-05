import './sanad-test-guard';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import http from 'node:http';
import type { Firestore } from 'firebase-admin/firestore';
import { sanadLog } from '../sanad/redact';
import { memoryBlobStore } from '../sanad/storage/blob-store';
import { MAX_FILE_BYTES, storeFile, revokeSubjectFiles, type SanadFileKind } from '../sanad/storage/files';
import { fileLinkUrl, mintFileToken, verifyFileToken } from '../sanad/storage/links';
import { privateR2Store, SanadStorageMisconfigured } from '../sanad/storage/r2-private';
import { handleSanadFileRequest } from '../sanad/storage/serve';

// L1 and L3: deterministic signing and validation, plus the real SDK against loopback S3.
const key = Buffer.alloc(32, 17).toString('base64');
const env = { SANAD_FILE_LINK_KEY: key, SANAD_FILE_LINK_KEY_ID: 'k1' };
const nowMs = Date.parse('2026-11-21T12:00:00Z');
const fileId = 'abcdefghijklmnopqrstuv';
const payloadOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
function signed(payload: unknown, kid = 'k1', signingKey = key): string {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const input = `${kid}.${encoded}`;
  return `${input}.${createHmac('sha256', Buffer.from(signingKey, 'base64')).update(input).digest('base64url')}`;
}

async function main() {
  for (const audience of ['staff', 'customer', 'transport'] as const) {
    const token = mintFileToken(fileId, { audience }, env, nowMs);
    assert.deepEqual(verifyFileToken(token, env, nowMs), { fileId, audience });
    assert.deepEqual(payloadOf(token), { f: fileId, exp: nowMs / 1000 + 300, a: audience });
    const [kid, payload, signature] = token.split('.');
    const tampered = Buffer.from(JSON.stringify({ ...payloadOf(token), f: 'another-file' })).toString('base64url');
    assert.equal(verifyFileToken(`${kid}.${tampered}.${signature}`, env, nowMs), null);
    const badSignature = `${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;
    assert.equal(verifyFileToken(`${kid}.${payload}.${badSignature}`, env, nowMs), null);
    assert.equal(verifyFileToken(`other.${payload}.${signature}`, env, nowMs), null);
    assert.equal(verifyFileToken(`${kid}.${payload}`, env, nowMs), null);
    assert.equal(verifyFileToken(token, env, nowMs + 300_000), null);
    assert.equal(verifyFileToken(`${token}.extra`, env, nowMs), null);
    assert.equal(verifyFileToken(`${kid}.${payload}.AA`, env, nowMs), null);
  }
  for (const ttl of [-100, 0, 0.5, 1, 300, 900, 901, Infinity]) {
    const token = mintFileToken(fileId, { audience: 'staff', ttlSeconds: ttl }, env, nowMs);
    assert.equal(payloadOf(token).exp - nowMs / 1000, Math.max(1, Math.min(900, Math.floor(ttl))));
  }
  const defaultKidToken = mintFileToken(fileId, { audience: 'staff' }, { SANAD_FILE_LINK_KEY: key }, nowMs);
  assert.ok(defaultKidToken.startsWith('k1.'));
  // The longest life a verifier accepts is exactly the 900 s minting cap.
  const payload = { f: fileId, exp: nowMs / 1000 + 900, a: 'staff' };
  assert.ok(verifyFileToken(signed(payload), env, nowMs));
  assert.equal(verifyFileToken(signed({ ...payload, exp: payload.exp + 1 }), env, nowMs), null);
  for (const invalid of [null, [], { ...payload, a: 'unknown' }, { ...payload, f: '../file' },
    { ...payload, exp: '123' }, { ...payload, exp: payload.exp - 0.5 }, { ...payload, exp: nowMs / 1000 }]) {
    assert.equal(verifyFileToken(signed(invalid), env, nowMs), null);
  }
  for (const signingKey of [undefined, '', ' ', Buffer.alloc(31).toString('base64'), 'not-base64!']) {
    const badEnv = { SANAD_FILE_LINK_KEY: signingKey, SANAD_FILE_LINK_KEY_PREV: key, SANAD_FILE_LINK_KEY_PREV_ID: 'k1' };
    assert.throws(() => mintFileToken(fileId, { audience: 'staff' }, badEnv, nowMs));
    assert.equal(verifyFileToken(defaultKidToken, badEnv, nowMs), null);
  }
  const rotated = {
    SANAD_FILE_LINK_KEY: Buffer.alloc(32, 29).toString('base64'), SANAD_FILE_LINK_KEY_ID: 'k2',
    SANAD_FILE_LINK_KEY_PREV: key, SANAD_FILE_LINK_KEY_PREV_ID: 'k1',
  };
  assert.ok(verifyFileToken(defaultKidToken, rotated, nowMs));
  assert.equal(verifyFileToken(signed(payload, 'unknown'), rotated, nowMs), null);
  const rotatedToken = mintFileToken(fileId, { audience: 'transport' }, rotated, nowMs);
  assert.ok(rotatedToken.startsWith('k2.'));
  assert.equal(verifyFileToken(rotatedToken, env, nowMs), null);
  // B13: with SANAD_FILE_LINK_KEY_PREV_UNTIL_MS set, the previous key stops being accepted at
  // that instant — even for a token whose own expiry is still in the future.
  const cappedRotation = { ...rotated, SANAD_FILE_LINK_KEY_PREV_UNTIL_MS: String(nowMs + 60_000) };
  assert.ok(verifyFileToken(defaultKidToken, cappedRotation, nowMs + 30_000), 'previous key accepted inside its window');
  assert.equal(verifyFileToken(defaultKidToken, cappedRotation, nowMs + 60_001), null, 'previous key rejected after its acceptance cap');
  assert.ok(verifyFileToken(rotatedToken, cappedRotation, nowMs + 60_001), 'the current key is unaffected by the cap');
  const oldAppUrl = process.env.NEXT_PUBLIC_APP_URL;
  try {
    delete process.env.NEXT_PUBLIC_APP_URL;
    assert.equal(fileLinkUrl(defaultKidToken), `https://dash.cveeez.net/api/sanad/files/${defaultKidToken}`);
    process.env.NEXT_PUBLIC_APP_URL = ' https://local.example/// ';
    assert.equal(fileLinkUrl(defaultKidToken), `https://local.example/api/sanad/files/${defaultKidToken}`);
  } finally {
    if (oldAppUrl === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
    else process.env.NEXT_PUBLIC_APP_URL = oldAppUrl;
  }

  const config = {
    SANAD_R2_BUCKET: 'sanad-private', SANAD_R2_ACCESS_KEY_ID: 'loopback-id',
    SANAD_R2_SECRET_ACCESS_KEY: 'loopback-secret', R2_ACCOUNT_ID: 'loopback-account',
  };
  for (const badConfig of [
    {}, { ...config, SANAD_R2_BUCKET: '' }, { ...config, SANAD_R2_BUCKET: '  ' },
    { ...config, SANAD_R2_BUCKET: ' CVeeez-FILES ' },
    { ...config, SANAD_R2_BUCKET: ' shared ', R2_BUCKET_NAME: ' SHARED ' },
    { ...config, SANAD_R2_ACCESS_KEY_ID: ' ' }, { ...config, SANAD_R2_SECRET_ACCESS_KEY: '' },
  ]) assert.throws(() => privateR2Store(badConfig), SanadStorageMisconfigured);
  assert.doesNotThrow(() => privateR2Store({ ...config, SANAD_R2_BUCKET: ' isolated ', R2_BUCKET_NAME: ' public ' }));
  const publicBucket = process.env.R2_BUCKET_NAME;
  try {
    process.env.R2_BUCKET_NAME = ' Runtime-Public ';
    for (const supplied of [{}, { R2_BUCKET_NAME: 'different-public' }]) {
      assert.throws(() => privateR2Store({ ...config, ...supplied, SANAD_R2_BUCKET: ' runtime-PUBLIC ' }), SanadStorageMisconfigured);
    }
  } finally {
    if (publicBucket === undefined) delete process.env.R2_BUCKET_NAME;
    else process.env.R2_BUCKET_NAME = publicBucket;
  }
  // Owner decision (2026-11-28): falling back to the shared dashboard R2_* credentials is
  // intentional and approved — SANAD_R2_* merely takes precedence when set.
  assert.doesNotThrow(() => privateR2Store({
    SANAD_R2_BUCKET: 'private', R2_ACCESS_KEY_ID: ' fallback-id ', R2_SECRET_ACCESS_KEY: ' fallback-secret ',
    R2_S3_ENDPOINT: ' http://127.0.0.1:1 ',
  }));
  // The kept B5 fix: plain http endpoints are refused; only https (or explicit loopback for
  // local tests) is accepted.
  assert.throws(() => privateR2Store({ ...config, SANAD_R2_S3_ENDPOINT: 'http://storage.example.com' }), SanadStorageMisconfigured);
  assert.doesNotThrow(() => privateR2Store({ ...config, SANAD_R2_S3_ENDPOINT: 'http://127.0.0.1:9000' }));

  const requests: { method: string | undefined; url: string | undefined; headers: http.IncomingHttpHeaders; body: Buffer }[] = [];
  const bytes = Buffer.from([0, 1, 2, 250, 255]);
  let fail = false;
  let missing = false;
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    requests.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks) });
    if (fail) { res.writeHead(500, { 'Content-Type': 'application/xml' }); res.end('<Error><Code>InternalError</Code></Error>'); }
    else if (missing) { res.writeHead(404, { 'Content-Type': 'application/xml' }); res.end('<Error><Code>NoSuchKey</Code></Error>'); }
    else if (req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': bytes.length }); res.end(bytes); }
    else { res.writeHead(200); res.end(); }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const store = privateR2Store({ ...config, SANAD_R2_BUCKET: ' sanad-private ',
      SANAD_R2_ACCESS_KEY_ID: ' loopback-id ', SANAD_R2_SECRET_ACCESS_KEY: ' loopback-secret ',
      SANAD_R2_S3_ENDPOINT: ` http://127.0.0.1:${address.port} `, R2_S3_ENDPOINT: 'https://must-not-be-used.example' });
    await store.put('sanad/pdf/test', bytes, 'application/pdf');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, 'PUT');
    assert.equal(requests[0].url?.split('?')[0], '/sanad-private/sanad/pdf/test');
    assert.equal(requests[0].headers['x-amz-acl'], undefined);
    assert.equal(requests[0].headers['cache-control'], 'private, no-store');
    assert.equal(requests[0].headers['content-type'], 'application/pdf');
    assert.deepEqual(requests[0].body, bytes);
    const blob = await store.get('sanad/pdf/test');
    assert.deepEqual(blob?.bytes, Uint8Array.from(bytes));
    assert.equal(blob?.contentType, 'application/pdf');
    await store.delete('sanad/pdf/test');
    assert.equal(requests.at(-1)?.method, 'DELETE');
    missing = true;
    assert.equal(await store.get('missing'), null);
    missing = false;
    fail = true;
    const before = requests.length;
    await assert.rejects(store.put('fails', bytes, 'application/pdf'));
    assert.equal(requests.length - before, 1, 'the SDK must never retry a failed put');
    const beforeGet = requests.length;
    await assert.rejects(store.get('fails'));
    assert.equal(requests.length - beforeGet, 1, 'the SDK must never retry a failed get');
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }

  const memory = memoryBlobStore();
  let dbCalls = 0;
  const db = { collection() { dbCalls++; throw new Error('validation must precede metadata writes'); } } as unknown as Firestore;
  for (const invalidBytes of [[], new Array(MAX_FILE_BYTES + 1).fill(0), new ArrayBuffer(8), 'bytes']) {
    await assert.rejects(storeFile({ db, store: memory }, {
      kind: 'pdf', subjectKey: 'hashed-subject', bytes: invalidBytes as unknown as Uint8Array, contentType: 'application/pdf',
    }), /Invalid Sanad file/);
  }
  for (const kind of ['cv', 'voice', 'image', 'pdf', 'kit'] as const) {
    const contentType = kind === 'voice' ? 'audio/ogg; codecs=opus' : kind === 'image' ? 'image/png' : 'application/pdf';
    for (const data of [new Uint8Array(), new Uint8Array(MAX_FILE_BYTES + 1)]) {
      await assert.rejects(storeFile({ db, store: memory }, { kind, subjectKey: 'hashed-subject', bytes: data, contentType }));
    }
    for (const disallowed of ['application/octet-stream', 'text/html', kind === 'voice' ? 'application/pdf' : 'audio/ogg']) {
      await assert.rejects(storeFile({ db, store: memory }, { kind, subjectKey: 'hashed-subject', bytes, contentType: disallowed }));
    }
  }
  await assert.rejects(storeFile({ db, store: memory }, { kind: 'other' as SanadFileKind, subjectKey: 'hash', bytes, contentType: 'application/pdf' }));
  for (const subjectKey of ['', 'short', '../unsafe-key', 'subject/key', 'space in key', 'a'.repeat(129)]) {
    await assert.rejects(storeFile({ db, store: memory }, { kind: 'pdf', subjectKey, bytes, contentType: 'application/pdf' }), /Invalid Sanad file/);
    await assert.rejects(revokeSubjectFiles(db, subjectKey, 'test'), /Invalid Sanad subject/);
  }
  assert.equal(memory.calls.put.length, 0);
  assert.equal(dbCalls, 0, 'invalid input must not write metadata either');
  const disabled = await handleSanadFileRequest(defaultKidToken, { db, store: memory, runtime: { enabled: false }, env, nowMs });
  const invalid = await handleSanadFileRequest('garbage', { db, store: memory, runtime: { enabled: true }, env, nowMs });
  assert.deepEqual(disabled, invalid);
  assert.equal(dbCalls, 0, 'disabled and invalid requests must not read Firestore');
  assert.equal(memory.calls.get.length, 0);
  sanadLog.info('test', 'storage signing, validation, private R2 headers, and single-attempt requests passed');
}

main().catch((error) => { sanadLog.error('test', 'storage suite failed', error); process.exitCode = 1; });
