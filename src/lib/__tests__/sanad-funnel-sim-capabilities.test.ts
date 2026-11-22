import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { simCapabilities } from '../sanad/funnel/sim-api';
import { sanadLog } from '../sanad/redact';

// Any attempted DB access throws; the L0 guard independently blocks provider network calls.
const db = new Proxy({} as Firestore, { get() { throw new Error('Capabilities must not access Firestore'); } });
const none = { customerAi: false, publicAi: false, voice: false, search: false };
assert.deepEqual(simCapabilities(db, {}), none);
assert.deepEqual(simCapabilities(db, { SANAD_ANTHROPIC_API_KEY: ' ', SANAD_GEMINI_API_KEY: ' ', SANAD_GROQ_API_KEY: ' ', JSEARCH_API_KEY: ' ' }), none);
assert.deepEqual(simCapabilities(db, { SANAD_GEMINI_API_KEY: 'fake-gemini-key' }), { ...none, publicAi: true });
assert.deepEqual(simCapabilities(db, { SANAD_GEMINI_API_KEY: 'fake-gemini-key', SANAD_GEMINI_PAID: 'false' }), { ...none, publicAi: true });
assert.deepEqual(simCapabilities(db, { SANAD_GEMINI_API_KEY: 'fake-gemini-key', SANAD_GEMINI_PAID: ' true ' }), { ...none, customerAi: true, publicAi: true });
assert.deepEqual(simCapabilities(db, { SANAD_ANTHROPIC_API_KEY: 'fake-anthropic-key' }), { ...none, customerAi: true, publicAi: true });
assert.deepEqual(simCapabilities(db, { SANAD_GROQ_API_KEY: 'fake-groq-key' }), { ...none, voice: true });
assert.deepEqual(simCapabilities(db, { JSEARCH_API_KEY: ' fake-jsearch-key ' }), { ...none, search: true });
assert.deepEqual(simCapabilities(db, { SANAD_GEMINI_PAID: 'true' }), none);
assert.deepEqual(simCapabilities(db, { SANAD_ANTHROPIC_API_KEY: 'fake-anthropic-key', SANAD_GROQ_API_KEY: 'fake-groq-key', JSEARCH_API_KEY: 'fake-jsearch-key' }),
  { customerAi: true, publicAi: true, voice: true, search: true });
sanadLog.info('test', 'Simulator capabilities reflect provider eligibility and keys without DB or provider calls');
