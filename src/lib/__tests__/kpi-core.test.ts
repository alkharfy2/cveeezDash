import assert from 'node:assert/strict';
import { cycleBounds, cycleKeyFor, cycleYmds, workingDays } from '../kpi/cycle';
import { classifyActor } from '../kpi/actor';
import { computeEpisodes, replyDelayMinutes, type EpisodeMessage } from '../kpi/episodes';
import { activeTime } from '../kpi/active-time';
import { businessStartOfDayMsForYmd as day, businessYmd } from '../tz';
import { aggregateDaily } from '../kpi/aggregate';
import type { Daily } from '../kpi/server/processor';

let passed = 0;
function test(name: string, run: () => void) {
  run();
  passed++;
  console.log('  ✓ ' + name);
}
const start = Date.parse('2026-11-10T07:00:00Z'); // Cairo 09:00
const min = 60000;
const shift = (uid: string, t: number) => {
  if (uid === 'Abcdefghijklmnopqrstuvwxyz12' && t >= start && t < start + 8 * 60 * min) {
    return { startMs: start, endMs: start + 8 * 60 * min };
  }
  return null;
};
const msg = (direction: string, atMs: number, extra: Partial<EpisodeMessage> = {}): EpisodeMessage => ({
  id: String(atMs),
  direction,
  atMs,
  actor: direction === 'inbound' ? 'unknown' : 'human',
  uid: 'Abcdefghijklmnopqrstuvwxyz12',
  textLength: 15,
  contentType: 'text',
  ...extra
});
test(
  'first cycle has 33 working days, normal November has 26',
  () => {
    assert.equal(workingDays('2026-10'), 33);
    assert.equal(workingDays('2026-11'), 26);
    assert.equal(cycleYmds('2026-10').length, 39);
    assert.equal(cycleKeyFor(day('2026-10-01')), '2026-10');
  }
);
test(
  'half-open bounds and DST retain Cairo membership',
  () => {
    for (const key of ['2026-10', '2026-11']) {
      const b = cycleBounds(key);
      assert.equal(cycleKeyFor(b.startMs), key);
      assert.equal(cycleKeyFor(b.endMs - 1), key);
      assert.notEqual(cycleKeyFor(b.endMs), key);
    }
    assert.equal(businessYmd(day('2026-10-30') - 1), '2026-10-29');
    assert.equal(cycleKeyFor(day('2026-10-30')), '2026-10');
    assert.equal(day('2026-10-30') - day('2026-10-29'), 25 * 60 * 60 * 1000);
    assert.throws(() => cycleBounds('2026-13'));
    assert.throws(() => cycleBounds('2026-09'));
  }
);
test(
  'actor classification keeps automation and phone out of humans',
  () => {
    for (const id of [
      'smart-follow-up',
      'campaign',
      'broadcast',
      'mcp-claude',
      'delivery-system',
      'system',
      'scheduled',
      'safety-pii',
      'safety-toxicity',
      'cross-sell'
    ]) {
      assert.equal(classifyActor({ direction: 'outbound', sentBy: id }), 'system');
    }
    assert.equal(classifyActor({ direction: 'outbound', sentBy: 'ai-agent' }), 'ai');
    assert.equal(classifyActor({ direction: 'outbound', sentBy: 'AI' }), 'ai');
    assert.equal(classifyActor({ direction: 'outbound', sentBy: 'phone' }), 'phone');
    assert.equal(classifyActor({ direction: 'outbound', sentBy: 'Abcdefghijklmnopqrstuvwxyz12' }), 'human');
    assert.equal(
      classifyActor({
        direction: 'outbound',
        sentBy: 'Abcdefghijklmnopqrstuvwxyz12',
        automated: true
      }),
      'system'
    );
    assert.equal(classifyActor({ direction: 'outbound' }), 'unknown');
    assert.equal(classifyActor({ direction: 'inbound', sentBy: 'Abcdefghijklmnopqrstuvwxyz12' }), 'unknown');
  }
);
test(
  'short and normalized Arabic placeholders do not stop the clock; 15 chars count',
  () => {
    const episodes = computeEpisodes(
      [
        msg('inbound', start),
        msg('outbound', start + min, { text: ' ثَوَانِي ' }),
        msg('outbound', start + 2 * min, { text: 'أنتظر لحظة واحدة', textLength: 15 }),
        msg('outbound', start + 6 * min, { text: '123456789012345' })],
      shift,
      { placeholderPhrases: ['ثواني', 'انتظر لحظه واحده'] }
    );
    assert.equal(episodes[0].placeholders, 2);
    assert.equal(episodes[0].placeholderUids.Abcdefghijklmnopqrstuvwxyz12, 2);
    assert.equal(episodes[0].waitSec, 360);
    assert.equal(replyDelayMinutes(episodes[0]), 1);
  }
);
test(
  'each supported media kind is substantive even with empty text',
  () => {
    for (const contentType of ['image', 'document', 'audio', 'video']) {
      const e = computeEpisodes(
        [
          msg('inbound', start),
          msg(
            'outbound',
            start + min,
            {
              contentType,
              textLength: 0,
              text: ''
            }
          )],
        shift
      )[0];
      assert.equal(e.waitSec, 60);
      assert.equal(e.placeholders, 0);
    }
  }
);
test(
  'episode resets only at inbound after 24h since the previous message',
  () => {
    const e = computeEpisodes(
      [
        msg('inbound', start),
        msg('outbound', start + min),
        msg('inbound', start + 86400000),
        msg('outbound', start + 86400000 + min),
        msg('inbound', start + 2 * 86400000 + min)],
      shift
    );
    assert.equal(e.length, 2);
    assert.equal(e[1].startMs, start + 2 * 86400000 + min);
    assert.equal(e[1].unanswered, true);
    assert.equal(e[1].episodeId, String(e[1].startMs));
  }
);
test(
  'shift clips clock start, transfer raises it, outside-shift reply has no clipping',
  () => {
    assert.equal(computeEpisodes([msg('inbound', start - 60 * min), msg('outbound', start + min)], shift)[0].waitSec, 60);
    assert.equal(
      computeEpisodes([msg('inbound', start), msg('outbound', start + 10 * min, { assignedAtMs: start + 7 * min })], shift)[0].waitSec,
      180
    );
    const e = computeEpisodes([msg('inbound', start), msg('outbound', start + 9 * 60 * min)], shift)[0];
    assert.equal(e.clockStartMs, start);
    assert.equal(e.waitSec, 9 * 3600);
  }
);
test(
  'AI/system first only excludes arrivals outside replier shift',
  () => {
    for (const actor of ['ai', 'system'] as const) {
      const off = computeEpisodes(
        [msg('inbound', start - min), msg('outbound', start - 30 * 1000, { actor }), msg('outbound', start + min)],
        shift
      )[0];
      assert.equal(off.excluded, 'ai_first_off_shift');
      assert.equal(off.aiReplied, true);
      assert.equal(replyDelayMinutes(off), 0);
      const on = computeEpisodes(
        [msg('inbound', start), msg('outbound', start + min, { actor }), msg('outbound', start + 7 * min)],
        shift
      )[0];
      assert.equal(on.excluded, undefined);
      assert.equal(on.waitSec, 420);
      assert.equal(replyDelayMinutes(on), 2);
    }
  }
);
test(
  'substantive phone and unknown close unattributed; actual replier wins',
  () => {
    const e = computeEpisodes(
      [
        msg('inbound', start, { assigneeUid: 'owner' }),
        msg('outbound', start + min, { actor: 'phone' }),
        msg('outbound', start + 2 * min, { actor: 'unknown' }),
        msg('outbound', start + 3 * min, { actor: 'ai' }),
        msg('outbound', start + 4 * min, { textLength: 2 })],
      shift
    )[0];
    assert.equal(e.unanswered, false);
    assert.equal(e.excluded, 'unattributed');
    assert.equal(e.replierUid, undefined);
    assert.equal(e.assigneeUid, 'owner');
    assert.equal(e.waitSec, undefined);
    const reply = computeEpisodes(
      [msg('inbound', start, { assigneeUid: 'owner' }), msg('outbound', start + min, { uid: 'cover' })],
      shift
    )[0];
    assert.equal(reply.replierUid, 'cover');
  }
);
test(
  'active time unions overlaps, clips shifts, ignores nonhuman; presence hook is typed',
  () => {
    const a = activeTime(
      'Abcdefghijklmnopqrstuvwxyz12',
      [
        msg('outbound', start - 5 * min),
        msg('outbound', start + 2 * min),
        msg('outbound', start + 30 * min, { actor: 'ai' }),
        msg('outbound', start + 40 * min, { uid: 'other' })],
      [{ startMs: start, endMs: start + 10 * min }],
      [[start + 8 * min, start + 20 * min]]
    );
    assert.deepEqual(a.intervals, [[start, start + 10 * min]]);
    assert.equal(a.totalMinutes, 10);
    assert.equal(activeTime('Abcdefghijklmnopqrstuvwxyz12', [msg('outbound', start)], []).totalMinutes, 0);
  }
);
test(
  'cycle aggregation uses weighted samples, distinct customers, approximate median and null empty',
  () => {
    const make = (count: number, sumSec: number, customers: string[]): Daily => ({
      uid: 'Abcdefghijklmnopqrstuvwxyz12',
      ymd: '2026-11-10',
      cycleKey: '2026-11',
      firstReplies: {
        count,
        sumSec,
        buckets: [count, ...Array(120).fill(0)]
      },
      placeholders: 1,
      unanswered: 0,
      aiFirstExcluded: 0,
      replyDelayMinutes: 0,
      humanMessages: 2,
      customers,
      activeIntervals: [],
      activeMinutesFromReplies: 0,
      quietMinutes: 0,
      presenceAvailable: false,
      lateStartMinutes: 0,
      activeMinutes: 10,
      byBrand: {},
      computedAt: 0,
      version: 1
    });
    const a = aggregateDaily([make(1, 1, ['a']), make(3, 9, ['a', 'b'])], 'Abcdefghijklmnopqrstuvwxyz12');
    assert.equal(a.meanSec, 2.5);
    assert.equal(a.medianSec, 2.5);
    assert.equal(a.distinctCustomers, 2);
    assert.equal(a.activeMinutes, 20);
    assert.equal(aggregateDaily([], 'Abcdefghijklmnopqrstuvwxyz12').meanSec, null);
  }
);
test(
  'receipt time starts the clock while provider time remains visible',
  () => {
    const e = computeEpisodes(
      [msg('inbound', start + 60 * min, { seenMs: start + 100 * min }),
      msg('outbound', start + 105 * min)],
      shift
    )[0];
    assert.equal(e.firstInboundMs, start + 60 * min);
    assert.equal(e.waitSec, 300);
  }
);
test(
  'unknown ids are not Firebase humans or AI prefixes',
  () => {
    for (const sentBy of ['u', 'aisha', 'aioli', 'external-agent']) {
      assert.equal(classifyActor({ direction: 'outbound', sentBy }), 'unknown');
    }
  }
);
test(
  'AI/system and short unattributed messages leave episodes open',
  () => {
    for (const actor of ['ai', 'system', 'phone', 'unknown'] as const) {
      const e = computeEpisodes([msg('inbound', start),
      msg('outbound', start + min, { actor, text: 'لحظة' })], shift)[0];
      assert.equal(e.unanswered, true);
    }
    for (const actor of ['phone', 'unknown'] as const) {
      const e = computeEpisodes(
        [msg('inbound', start), msg('outbound', start + min, { actor }),
        msg('outbound', start + 2 * min)],
        shift
      )[0];
      assert.equal(e.excluded, 'unattributed');
      assert.equal(e.replierUid, undefined);
    }
  }
);
test(
  'after an escalation transfer the new holder is timed from the transfer (§5.4)',
  () => {
    const uid = 'Abcdefghijklmnopqrstuvwxyz12';
    const transferAt = start + 10 * min;
    const assignedAtFor = (u: string, fromMs: number, toMs: number) =>
      u === uid && transferAt >= fromMs && transferAt <= toMs ? transferAt : undefined;
    const e = computeEpisodes([msg('inbound', start), msg('outbound', start + 12 * min)], shift, { assignedAtFor })[0];
    assert.equal(e.clockStartMs, transferAt);
    assert.equal(e.waitSec, 120);
    // A transfer to someone else does not move her clock.
    const other = computeEpisodes([msg('inbound', start), msg('outbound', start + 12 * min)], shift, {
      assignedAtFor: () => undefined,
    })[0];
    assert.equal(other.waitSec, 720);
  }
);
console.log(passed + ' KPI tests passed');

