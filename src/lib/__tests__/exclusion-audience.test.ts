import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { buildExclusionReport, exclusionCsv, isOneQuestion, monthBounds } from '../brands/exclusion-audience';
import { hashPhone } from '../facebook-conversions';

const M = 60_000, D = 86_400_000;
const T = Date.UTC(2026, 8, 10, 10); // 10 Sep 2026
const msg = (direction: string, at: number) => ({ direction, timestamp: at });

// ── the «one question» rule ──
assert.equal(isOneQuestion([msg('inbound', T), msg('outbound', T + 2 * M)]), true);
assert.equal(isOneQuestion([msg('inbound', T), msg('inbound', T + 3 * M), msg('outbound', T + 5 * M), msg('outbound', T + 9 * M)]), true, 'hi + question in one burst');
assert.equal(isOneQuestion([msg('inbound', T), msg('outbound', T + 2 * M), msg('inbound', T + 60 * M)]), false, 'came back = a conversation');
assert.equal(isOneQuestion([msg('outbound', T), msg('inbound', T + M), msg('outbound', T + 2 * M)]), false, 'we started it (campaign)');
assert.equal(isOneQuestion([msg('inbound', T)]), false, 'never answered = our failure, not theirs');
assert.equal(isOneQuestion([]), false);

// ── month bounds are Cairo midnights ──
const [s, e] = monthBounds('2026-09');
assert.equal(new Date(s).toISOString(), '2026-08-31T21:00:00.000Z');
assert.equal(new Date(e).toISOString(), '2026-09-30T21:00:00.000Z');
assert.throws(() => monthBounds('2026-13'));

// ── report on a fake Firestore ──
type Doc = Record<string, unknown>;
function fakeDb(seed: Record<string, Doc>) {
  let reads = 0;
  const docsOf = (c: string) => Object.entries(seed).filter(([k]) => k.startsWith(c + '/')).map(([k, v]) => ({ id: k.slice(c.length + 1), data: () => v }));
  const ms = (v: unknown) => typeof v === 'number' ? v : (v as { toMillis(): number }).toMillis();
  const query = (c: string, f: [string, string, unknown][] = []) => ({
    where: (k: string, op: string, v: unknown) => query(c, [...f, [k, op, v]]),
    select: () => query(c, f),
    limit: () => query(c, f),
    get: async () => {
      const docs = docsOf(c).filter(d => f.every(([k, op, v]) => {
        const x = d.data()[k];
        if (op !== '==' && x == null) return false; // like Firestore: a range never matches a missing field
        return op === '==' ? x === v : op === '>=' ? ms(x) >= ms(v) : ms(x) < ms(v);
      }));
      reads += docs.length;
      return { size: docs.length, docs };
    },
  });
  return { db: { collection: (c: string) => query(c) } as unknown as Firestore, reads: () => reads };
}
const conv = (extra: Doc) => ({ brandId: 'cveeez', clientPhone: '+201001234567', clientName: 'منى', firstMessageAt: T, lastMessageAt: T + 2 * M, lastMessageDirection: 'outbound', messageCount: 2, ...extra });

async function main() {
  const { db } = fakeDb({
    // one question → in
    'gateway_conversations/a': conv({}),
    'gateway_messages/a1': { conversationId: 'a', ...msg('inbound', T) },
    'gateway_messages/a2': { conversationId: 'a', ...msg('outbound', T + 2 * M) },
    // a buyer with the same shape → out
    'gateway_conversations/b': conv({ clientPhone: '+201002223334', ownerLocked: true }),
    'gateway_messages/b1': { conversationId: 'b', ...msg('inbound', T) },
    'gateway_messages/b2': { conversationId: 'b', ...msg('outbound', T + 2 * M) },
    // another brand → out
    'gateway_conversations/c': conv({ clientPhone: '+201005556667', brandId: 'makkah-store' }),
    'gateway_messages/c1': { conversationId: 'c', ...msg('inbound', T) },
    'gateway_messages/c2': { conversationId: 'c', ...msg('outbound', T + 2 * M) },
    // the moderator's «خسران» in September → in (with reason); the migration's value without a source → out
    'gateway_conversations/d': conv({ clientPhone: '+201007778889', stageOverride: 'lost', stageSource: 'moderator', stageOverrideAt: T + D, lostReason: 'السعر', firstMessageAt: T - 40 * D }),
    'whatsapp_conversations/e': conv({ clientPhone: '+201009990001', brandId: undefined, stageOverride: 'lost', stageOverrideAt: T }),
    // official line «one question» (cveeez only)
    'whatsapp_conversations/f': conv({ clientPhone: '01011112222', brandId: undefined }),
    'whatsapp_messages/f1': { conversationId: 'f', ...msg('inbound', T) },
    'whatsapp_messages/f2': { conversationId: 'f', ...msg('outbound', T + M) },
    // the AI's «غير مهم» in September → in; one that later bought → out
    'gateway_conversations/u': conv({ clientPhone: '+201003334445', leadQuality: 'unqualified', leadUnqualifiedAt: T + 2 * D, leadQualityReason: 'سؤال عام' }),
    'gateway_conversations/v': conv({ clientPhone: '+201004445556', leadQuality: 'unqualified', leadUnqualifiedAt: T + 2 * D, tags: ['purchased'] }),
    // a hidden-number customer cannot be matched → out
    'gateway_conversations/g': conv({ clientPhone: null, clientLid: '123@lid' }),
  });
  const r = await buildExclusionReport(db, 'cveeez', '2026-09', T + 30 * D);
  assert.deepEqual(r.lost.map(x => x.conversationId), ['d']);
  assert.equal(r.lost[0].detail, 'السعر');
  assert.deepEqual(r.oneQuestion.map(x => x.conversationId).sort(), ['a', 'f']);
  assert.deepEqual(r.unqualified.map(x => [x.conversationId, x.detail]), [['u', 'سؤال عام']]);
  assert.equal(r.oneQuestion.find(x => x.conversationId === 'f')!.phoneHash, hashPhone('+201011112222'));
  assert.equal(r.oneQuestion[0].phoneLast4.length, 4);
  // Too recent: silence shorter than 7 days is not «never replied» yet.
  assert.equal((await buildExclusionReport(db, 'cveeez', '2026-09', T + 3 * D)).oneQuestion.length, 0);
  // Other brands never see the official line.
  const mk = await buildExclusionReport(db, 'makkah-store', '2026-09', T + 30 * D);
  assert.deepEqual(mk.oneQuestion.map(x => x.conversationId), ['c']);
  const csv = exclusionCsv(r).trim().split('\n');
  assert.equal(csv[0], 'phone'); assert.equal(csv.length, 5); assert.match(csv[1], /^[0-9a-f]{64}$/);
  console.log('✓ exclusion audience: moderator «خسران» + one-question-never-replied, buyers/campaigns/other brands/hidden numbers out, hashed phones only');
}
main().catch(e => { console.error(e); process.exit(1); });
