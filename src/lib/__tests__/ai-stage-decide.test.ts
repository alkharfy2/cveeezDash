import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { runAiStageDecisions, type DecideDeps, type Heat } from '../whatsapp/ai-stage-decide';
import { DEFAULT_BRAND_ADS } from '../brands/ads-config';
import { nextFollowUp, DEFAULT_STAGE_FOLLOW_UP } from '../whatsapp/stage-follow-up';
import { proactiveAiPermission } from '../whatsapp/ai-policy-gate';

const H = 3_600_000;
const NOW = Date.UTC(2026, 9, 12, 12);
type Doc = Record<string, unknown>;
function fakeDb(seed: Record<string, Doc>) {
  const store = new Map(Object.entries(seed));
  const ms = (v: unknown) => typeof v === 'number' ? v : (v as { toMillis(): number }).toMillis();
  const ref = (path: string) => ({
    id: path.split('/')[1],
    get: async () => ({ exists: store.has(path), data: () => store.get(path) }),
    set: async (d: Doc, o?: { merge?: boolean }) => { store.set(path, o?.merge ? { ...store.get(path), ...d } : d); },
  });
  const query = (c: string, f: [string, string, unknown][] = [], desc = false, lim = 1e9) => ({
    where: (k: string, op: string, v: unknown) => query(c, [...f, [k, op, v]], desc, lim),
    orderBy: (_k: string, dir?: string) => query(c, f, dir === 'desc', lim),
    limit: (n: number) => query(c, f, desc, n),
    get: async () => {
      let docs = [...store.keys()].filter(k => k.startsWith(c + '/')).map(k => ({ id: k.split('/')[1], ref: ref(k), data: () => store.get(k)! }))
        .filter(d => f.every(([k, op, v]) => { const x = d.data()[k]; if (x == null) return false; return op === '==' ? x === v : op === '>=' ? ms(x) >= ms(v) : ms(x) < ms(v); }));
      docs = docs.sort((a, b) => ms(a.data().timestamp ?? 0) - ms(b.data().timestamp ?? 0));
      if (desc) docs.reverse();
      return { docs: docs.slice(0, lim), size: docs.length };
    },
  });
  const db = {
    collection: (c: string) => ({ ...query(c), doc: (id: string) => ref(c + '/' + id) }),
    runTransaction: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({ get: (r: ReturnType<typeof ref>) => r.get(), set: (r: ReturnType<typeof ref>, d: Doc, o?: { merge?: boolean }) => r.set(d, o) }),
  };
  return { store, db: db as unknown as Firestore };
}
const at49h = NOW - 49 * H;
const conv = (extra: Doc = {}) => ({ brandId: 'cveeez', clientPhone: '+201001234567', clientName: 'منى', firstMessageAt: at49h, lastMessageAt: at49h + H, lastMessageDirection: 'outbound', messageCount: 3, ...extra });
const msgs = (id: string) => ({
  [`gateway_messages/${id}1`]: { conversationId: id, direction: 'inbound', content: { text: 'بكام السي في؟' }, timestamp: at49h },
  [`gateway_messages/${id}2`]: { conversationId: id, direction: 'outbound', content: { text: '250 جنيه' }, timestamp: at49h + H },
});

async function main() {
  const calls: string[] = [];
  const leads: string[] = [];
  const verdicts: Record<string, Heat> = { a: 'hot', b: 'cold', f: 'warm', k: 'hot' };
  const deps = (db: Firestore, over: Partial<DecideDeps> = {}): DecideDeps => ({
    db, now: NOW,
    classify: async history => { const id = Object.keys(verdicts).find(k => history.includes('#' + k)) ?? 'a'; calls.push(id); return { classification: verdicts[id] ?? 'hot', confidence: 0.8, reason: 'سأل عن السعر' }; },
    sendLead: async brandId => { leads.push(brandId); return true; },
    ...over,
  });
  const tag = (id: string) => ({ [`gateway_messages/${id}0`]: { conversationId: id, direction: 'inbound', content: { text: '#' + id }, timestamp: at49h - 1 } });
  const { db, store } = fakeDb({
    'gateway_conversations/a': conv(), ...msgs('a'), ...tag('a'),                                     // hot → «بيفكر» + Lead
    'gateway_conversations/b': conv(), ...msgs('b'), ...tag('b'),                                     // cold → «غير مهم»
    'gateway_conversations/c': conv({ stageOverride: 'in_conversation', stageSource: 'moderator' }), // moderator decided
    'gateway_conversations/d': conv({ ownerLocked: true }),                                           // bought
    'gateway_conversations/e': conv({ messageCount: 1 }), 'gateway_messages/e1': { conversationId: 'e', direction: 'outbound', content: { text: 'عرض' }, timestamp: at49h }, // campaign only
    'gateway_conversations/f': conv({ clientClassification: 'warm', classifiedAt: at49h + 30 * 60_000, classificationReason: 'بيفكر' }), ...msgs('f'), // classified after the customer's last message, before our reply → reused
    'gateway_conversations/g': conv({ firstMessageAt: NOW - 60 * H }),                                // outside the window
    'gateway_conversations/h': conv({ firstMessageAt: NOW - 30 * H }),                                // not 48h yet
    'gateway_conversations/i': conv({ tags: ['purchased'] }),                                          // bought (tag only)
    'gateway_conversations/j': conv({ stageOverride: 'thinking' }), ...msgs('j'),                     // old sourceless classification
    'gateway_conversations/k': conv({ clientClassification: 'spam', classifiedAt: NOW }), ...msgs('k'), ...tag('k'), // unknown stored verdict → asked again
  });
  const r = await runAiStageDecisions(deps(db));
  assert.equal(r.important, 3); assert.equal(r.unqualified, 1);
  assert.deepEqual(calls.sort(), ['a', 'b', 'k'], 'f reused its verdict; classified/sold/campaign threads never reach the AI; an unknown stored verdict is asked again');
  assert.equal(store.get('gateway_conversations/f')!.stageSource, 'ai');
  assert.equal(store.get('gateway_conversations/i')!.aiStageDecidedAt, undefined);
  assert.equal(store.get('gateway_conversations/j')!.stageSource, undefined, 'a sourceless old classification is never overwritten');
  const a = store.get('gateway_conversations/a')!;
  assert.equal(a.stageOverride, 'thinking'); assert.equal(a.stageSource, 'ai'); assert.equal(a.stageFollowUpDueAt, 0);
  assert.ok(a.leadEventSentAt); assert.equal(a.aiStageDecision, 'important'); assert.equal(a.clientClassification, 'hot');
  assert.deepEqual(leads, ['cveeez', 'cveeez', 'cveeez']);
  const b = store.get('gateway_conversations/b')!;
  assert.equal(b.leadQuality, 'unqualified'); assert.equal(b.stageOverride, undefined, '«غير مهم» is not a stage');
  assert.equal(store.get('gateway_conversations/c')!.stageSource, 'moderator');
  assert.equal(store.get('gateway_conversations/d')!.stageOverride, undefined);
  assert.equal(store.get('gateway_conversations/e')!.aiStageDecision, 'no_customer_message');
  assert.equal(store.get('gateway_conversations/g')!.aiStageDecidedAt, undefined);
  assert.equal(store.get('gateway_conversations/h')!.aiStageDecidedAt, undefined);

  // Decided threads are not re-judged on the next hourly run.
  calls.length = 0;
  const again = await runAiStageDecisions(deps(db));
  assert.equal(again.important + again.unqualified, 0); assert.equal(calls.length, 0);

  // The AI's «بيفكر» drives the reminders and silences AI follow-ups, exactly like a moderator's.
  assert.equal(nextFollowUp({ ...a, lastMessageAt: at49h + H }, { ...DEFAULT_STAGE_FOLLOW_UP, enabled: true }, NOW).send, true);
  assert.equal(proactiveAiPermission(a, NOW).allowed, false);

  // AI down: 3 failures in a row stop the run's AI calls; nothing is written, so the next run retries.
  const down = fakeDb(Object.fromEntries(['p', 'q', 'r', 's'].flatMap(id => [[`gateway_conversations/${id}`, conv()], ...Object.entries(msgs(id))])));
  let tries = 0;
  const d2 = await runAiStageDecisions(deps(down.db, { classify: async () => { tries++; throw new Error('quota'); } }));
  assert.equal(tries, 3); assert.equal(d2.aiFailures, 3); assert.equal(d2.skipped.ai_budget, 1);
  assert.equal(down.store.get('gateway_conversations/p')!.aiStageDecidedAt, undefined);

  // A brand with its own mark (24h) is decided at 24h; others still wait for 48h.
  const own = fakeDb({
    'gateway_brands/makkah-store': { ads: { ...DEFAULT_BRAND_ADS, aiDecidesAfterHours: 24 } },
    'gateway_conversations/m': conv({ brandId: 'makkah-store', firstMessageAt: NOW - 25 * H }), ...msgs('m'),
    'gateway_conversations/n': conv({ firstMessageAt: NOW - 25 * H }), ...msgs('n'),
  });
  await runAiStageDecisions(deps(own.db));
  assert.equal(own.store.get('gateway_conversations/m')!.stageSource, 'ai');
  assert.equal(own.store.get('gateway_conversations/n')!.aiStageDecidedAt, undefined);
  // A moderator classifying while the AI thinks «cold» wins (checked again inside the write).
  const race = fakeDb({ 'gateway_conversations/x': conv(), ...msgs('x') });
  await runAiStageDecisions(deps(race.db, { classify: async () => {
    await race.db.collection('gateway_conversations').doc('x').set({ stageOverride: 'in_conversation', stageSource: 'moderator' }, { merge: true });
    return { classification: 'cold', confidence: 0.9, reason: 'سؤال عام' };
  } }));
  assert.equal(race.store.get('gateway_conversations/x')!.leadQuality, undefined);

  // The daily catch-up reaches threads an AI outage left behind (here: 3 days past the mark).
  const late = fakeDb({ 'gateway_conversations/y': conv({ firstMessageAt: NOW - 120 * H }), ...msgs('y') });
  assert.equal((await runAiStageDecisions(deps(late.db))).scanned, 0);
  assert.equal((await runAiStageDecisions(deps(late.db), { catchUp: true })).important, 1);

  // A moderator's later call clears the AI's «غير مهم» (no longer in the exclusion audience).
  const { setConversationStage } = await import('../whatsapp/stage-write');
  await setConversationStage(db, 'gateway_conversations', 'b', { stage: 'in_conversation' }, { uid: 'm1', name: 'آية' });
  assert.equal(store.get('gateway_conversations/b')!.leadQuality, null); assert.equal(store.get('gateway_conversations/b')!.leadUnqualifiedAt, null);
  console.log('✓ AI 48h decision: moderator always wins, current verdict reused, «مهم» → بيفكر+Lead+reminders, «غير مهم» → exclusion, AI-down safe, per-brand hours');
}
main().catch(e => { console.error(e); process.exit(1); });
