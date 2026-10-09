import assert from 'node:assert/strict';
import { NextResponse } from 'next/server';
import { createProfileHandler } from '../access/profile-handler';
import type { Firestore } from 'firebase-admin/firestore';
let actor = { uid: 'token-admin', role: 'admin', name: 'Admin' };
let stored: Record<string, unknown> = { name: 'Before', isActive: true, unrelated: 'preserved', attendanceProfile: { mode: 'office', track: true } };
let audits: Record<string, unknown>[] = [];
let failAudit = false;
let invalidated = '';
let reads = 0;
const db = {
  collection: (collection: string) => ({ doc: (id = 'audit-id') => ({ collection, id }) }),
  runTransaction: async (work: (tx: unknown) => Promise<void>) => {
    let patch: Record<string, unknown> = {};
    let event: Record<string, unknown> | undefined;
    await work({
      get: async () => { reads++; return { exists: true, data: () => stored }; },
      update: (_ref: unknown, changes: Record<string, unknown>) => { patch = changes; },
      create: (_ref: unknown, data: Record<string, unknown>) => { if (failAudit) throw new Error('audit unavailable'); event = data; },
    });
    stored = { ...stored, ...patch };
    if (event) audits.push(event);
  },
};
const handler = createProfileHandler({ authenticate: async () => actor, database: () => db as unknown as Firestore, timestamp: () => 'server-time', invalidate: uid => { invalidated = uid; } });
const request = (body: unknown) => new Request('http://localhost/profile', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const context = { params: Promise.resolve({ id: 'employee' }) };
async function main() {
  actor = { uid: 'spoof-admin', role: 'moderator', name: 'Moderator' };
  assert.equal((await handler(request({ changes: { isActive: false }, reason: 'reason' }), context)).status, 403);
  assert.equal(reads, 0);
  actor = { uid: 'token-admin', role: 'admin', name: 'Admin' };
  assert.equal((await handler(request({ changes: { isActive: false } }), context)).status, 400);
  assert.equal(audits.length, 0);
  assert.equal(stored.isActive, true);
  assert.equal((await handler(request({ changes: { name: 'After' } }), context)).status, 200);
  assert.equal(audits[0].actorId, 'token-admin');
  assert.equal(audits[0].targetId, 'employee');
  assert.equal(audits[0].timestamp, 'server-time');
  assert.equal(stored.unrelated, 'preserved');
  assert.equal(invalidated, 'employee');
  assert.equal((await handler(request({ actorId: 'forged', changes: { name: 'X' } }), context)).status, 400);
  failAudit = true;
  const oldError = console.error;
  console.error = () => {};
  try { assert.equal((await handler(request({ changes: { isActive: false }, reason: 'disable' }), context)).status, 500); }
  finally { console.error = oldError; }
  assert.equal(stored.isActive, true, 'audit failure must roll back profile');
  failAudit = false;
  assert.equal((await handler(request({ changes: { attendanceProfile: { mode: 'remote' } }, reason: 'remote' }), context)).status, 200);
  assert.deepEqual(stored.attendanceProfile, { mode: 'remote', track: true });
  const unauthenticated = createProfileHandler({ authenticate: async () => NextResponse.json({ error: 'unauthorized' }, { status: 401 }), database: () => { throw new Error('must not load'); }, timestamp: () => '', invalidate: () => {} });
  assert.equal((await unauthenticated(request({ changes: {} }), context)).status, 401);
  console.log('✓ profile API: admin only, token actor, atomic audit failure rollback, strict input, cache invalidation and preserved fields');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
