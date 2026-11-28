import './sanad-test-guard';
import assert from 'node:assert/strict';
import { sanadLog } from '../sanad/redact';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { businessYmd, businessStartOfDayMsForYmd } from '../tz';
import { dailyFixture, env, runtime, session } from './sanad-daily-fixtures';
import { cairoAt, isWorkingDay, nextCairoYmd } from '../sanad/alloc/config';
import { sweepAllocations } from '../sanad/alloc/ledger';
import { runDigests } from '../sanad/daily/digest';
import { runAutopilot } from '../sanad/daily/autopilot';
import { runSendQueue } from '../sanad/daily/send';
import { runSummaries } from '../sanad/daily/summary';
import { digestIdFor } from '../sanad/daily/store';
import type { Digest, Summary } from '../sanad/daily/types';
import { shiftYmd } from '../sanad/daily/summary-store';
import { applicationContentHash } from '../sanad/cv/application';
import { dispatchSanadOutbox } from '../sanad/gateway/dispatch';
import { recordSanadAck } from '../sanad/gateway/acks';
import { gatewayInboundId } from '../sanad/gateway/ids';
import { loadStatusPage } from '../sanad/daily/status-page';
import { purgeConversation } from '../sanad/funnel/purge';
import * as copy from '../sanad/funnel/copy';

const MINUTE = 60_000;
type Fixture = Awaited<ReturnType<typeof dailyFixture>>;
type Customer = Awaited<ReturnType<Fixture['customer']>>;
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

async function week(startDay: string, holidayTuesday: boolean) {
  const app = initializeApp({ projectId: `demo-week-${randomUUID().slice(0, 8)}` }, randomUUID());
  const db = getFirestore(app), holidays = new Set<string>(holidayTuesday ? [shiftYmd(startDay, 2)] : []);
  try {
    const f = await dailyFixture(db, startDay, { realDigests: true, dynamicDay: true });
    f.setClock(cairoAt(startDay, '08:00'));
    const customers = await Promise.all(Array.from({ length: 6 }, () => f.customer()));
    const [A, B, C, D, E, F] = customers;
    await db.doc('sanad_config/daily').update({ autopilotEnabled: true, statusPageEnabled: true, maxPerRun: 20 });
    const deps = { ...f.deps, runtime };
    const acked = new Set<string>();
    const published = new Map<string, Digest>();
    const dailyCounts = new Map<string, number>();
    let token: string | null = null, bounceAt = 0, stopAt = 0;
    let cancelledAuto: string | null = null, autoOffAt = 0;
    const bouncedInbox = 'hr@synthetic-bounced.test';
    const mondayHeld: string[] = [];
    let autoDeliveredAt = 0;
    let ticks = 0;
    async function send(c: Customer, text: string, atMs: number) {
      const result = await f.send(c, text, atMs);
      assert.equal(result.status, 'ok');
      return result;
    }
    async function dispatchAndAck(atMs: number, dayIndex: number) {
      await dispatchSanadOutbox(f.dispatch(atMs), { limit: 100 });
      const rows = await db.collection('sanad_outbox').where('status', '==', 'dry_run').get();
      for (const row of rows.docs) {
        if (acked.has(row.id)) continue;
        const entry = row.data();
        // B never reacts after Sunday; no delivered evidence on Monday/Tuesday exercises the ledger hold.
        if (entry.convId === B.convId && dayIndex > 0 && entry.digestId) continue;
        const providerMessageId = `synthetic-ack-${row.id}`;
        await db.doc(`sanad_outbox_acks/${gatewayInboundId(session, providerMessageId, env)}`).set({
          entryId: row.id, session, level: 0, levelAtMs: atMs - 1, history: [],
        });
        await recordSanadAck({ db, env, now: () => atMs }, { session, providerMessageId, level: 2, atMs });
        // A repeated ack must never redeliver a digest or a kit.
        await recordSanadAck({ db, env, now: () => atMs }, { session, providerMessageId, level: 2, atMs });
        acked.add(row.id);
      }
    }
    for (let dayIndex = 0; dayIndex < 7; dayIndex++) {
      const ymd = shiftYmd(startDay, dayIndex), working = isWorkingDay(ymd, holidays);
      const dayOffers = new Map<string, Awaited<ReturnType<Fixture['offer']>>[]>();
      // Iterate UTC instants between Cairo midnights: the October day has an extra hour, April loses one.
      const dayStart = businessStartOfDayMsForYmd(ymd), next = businessStartOfDayMsForYmd(nextCairoYmd(ymd));
      for (let atMs = dayStart; atMs < next; atMs += 5 * MINUTE) {
        ticks++; f.setClock(atMs);
        const local = clock.format(atMs);
        if (local === '08:45' && working) {
          await db.doc(`sanad_alloc_runs/${ymd}`).set({ state: 'complete' });
          for (const c of customers) {
            if (c === E && dayIndex > 3) continue;
            const size = c === A || (c === C && dayIndex === 0) || c === E ? 5 : c === C ? 3 : c === B ? 3 : 1;
            const offers = [];
            for (let n = 0; n < size; n++) {
              // D's Monday send and A's Tuesday reservation share an inbox, across distinct jobs.
              const inbox = (c === D && dayIndex === 1) || (c === A && dayIndex === 2 && n === 0) ? bouncedInbox : undefined;
              offers.push(await f.offer(c, false, 'email', { inbox, holidays }));
            }
            // One approved kit rides F's evening summary, using a real private-memory file.
            if (c === F) offers.push(await f.offer(c, false, 'kit', { holidays }));
            dayOffers.set(c.convId, offers);
            if (c === B && dayIndex === 1) mondayHeld.push(...offers.map(o => o.a.allocId));
          }
        }
        if (dayIndex === 2 && local === '08:55') {
          bounceAt = atMs;
          const reply = await send(D, 'الإيميل رجع 1', atMs);
          assert(reply.status === 'ok' && reply.replies.some(r => r.kind === 'text' && r.text.includes('وقفنا')));
          assert.equal((await db.collection('sanad_suppressed_inboxes').get()).size, 1);
        }
        if (dayIndex === 3 && local === '09:20') {
          stopAt = atMs; const reply = await send(E, 'STOP', atMs);
          assert(reply.status === 'ok' && reply.state.stage === 'stopped');
        }
        // The cron's own order, with dry dispatcher delivery evidence before auto approvals or sending.
        const digest = await runDigests(deps, { nowMs: atMs, holidays });
        if (!working) assert.equal(digest.status, 'not_a_working_day');
        await dispatchAndAck(atMs, dayIndex);
        if (local === '09:05' && working) {
          for (const c of customers) {
            if (c === E && dayIndex > 3) continue;
            const d = (await db.doc(`sanad_digests/${digestIdFor(c.convId, ymd)}`).get()).data() as Digest;
            assert(d && d.status === 'built');
            assert(d.turnCommittedAtMs! >= cairoAt(ymd, '09:00') && d.turnCommittedAtMs! < cairoAt(ymd, '09:05'));
            published.set(`${c.convId}_${ymd}`, d);
            if (c === A || c === D || c === E || c === F || (c === C && dayIndex === 0)) {
              await send(c, d.items.map(i => i.n).join(' '), atMs);
            } else if (c === B && dayIndex === 0) await send(c, 'كله', atMs);
          }
          if (dayIndex === 1) {
            const d = published.get(`${C.convId}_${ymd}`)!; assert(d.items.every(i => i.auto));
            autoDeliveredAt = d.deliveredAtMs!;
            cancelledAuto = d.items.find(i => i.n === 2)!.allocId;
            await send(C, 'الغي 2', atMs);
          }
          if (dayIndex === 0) {
            const result = await send(F, 'حالتي', atMs + 1000); assert(result.status === 'ok');
            const text = result.replies.find(r => r.kind === 'text' && r.text.includes('/s/'));
            assert(text?.kind === 'text'); token = text.text.split('/s/')[1];
            assert(await loadStatusPage(db, token, { env, nowMs: atMs + 1000 }));
          }
        }
        if (dayIndex === 1 && local === '11:10') {
          assert(f.sent.some(s => s.convId === C.convId && businessYmd(s.atMs) === ymd));
          autoOffAt = atMs; await send(C, 'وقّف التلقائي', atMs);
        }
        await runAutopilot(deps, { nowMs: atMs, holidays });
        await runSendQueue(f.deps, { nowMs: atMs, sender: f.sender, mx: f.mx, holidays });
        const summary = await runSummaries(deps, { nowMs: atMs, holidays });
        if (!working) assert.equal(summary.status, 'not_a_working_day');
        await dispatchAndAck(atMs, dayIndex);
        // Allocation cron sweeps independently. Monday's held rows cannot be revived on the Tuesday holiday.
        await sweepAllocations(db, { nowMs: atMs, budgetMs: 10_000, limit: 100 });
        if (dayIndex === 0 && local === '19:05') {
          const s = (await db.doc(`sanad_summaries/${digestIdFor(C.convId, ymd)}`).get()).data() as Summary;
          assert.deepEqual(s.offers, ['autopilot']); assert(s.deliveredAtMs);
          const on = await send(C, '1', atMs + 1000); assert(on.status === 'ok' && on.state.autopilot?.status === 'on');
        }
        if (dayIndex === 4 && local === '19:05') {
          const s = (await db.doc(`sanad_summaries/${digestIdFor(A.convId, ymd)}`).get()).data() as Summary;
          assert(s.weekly && s.weekly.asked.length >= 5);
          const result = await send(A, '2 5', atMs); assert(result.status === 'ok');
          assert.deepEqual(result.replies, [{ kind: 'text', text: copy.OUTCOME_RECORDED }]);
          const first = await Promise.all([2, 5].map(n => f.allocation(s.weekly!.asked[n - 1].allocId)));
          const repeated = await send(A, '2 5', atMs + 1000); assert(repeated.status === 'ok');
          assert.deepEqual(repeated.replies, [{ kind: 'text', text: copy.OUTCOME_ALREADY }]);
          for (let i = 0; i < 2; i++) {
            const a = await f.allocation(first[i].allocId); assert.equal(a.outcomes.called, atMs);
            assert.deepEqual(a.outcomes, first[i].outcomes);
          }
        }
        if (local === '21:00') {
          const ds = await db.collection('sanad_digests').where('ymd', '==', ymd).get();
          const ss = await db.collection('sanad_summaries').where('ymd', '==', ymd).get();
          assert.equal(ds.size, working ? dayOffers.size : 0);
          for (const c of customers) {
            assert.equal(ds.docs.filter(d => d.data().convId === c.convId).length, working && dayOffers.has(c.convId) ? 1 : 0);
            assert(ss.docs.filter(s => s.data().convId === c.convId).length <= 1);
            const turns = (await db.doc(`sanad_outbox_daily/${c.convId}_${ymd}`).get()).data();
            assert((turns?.count ?? 0) <= 2);
            const entries = await db.collection('sanad_outbox').where('convId', '==', c.convId).where('kind', '==', 'proactive').get();
            const keys = new Set(entries.docs.filter(r => businessYmd(r.data().createdAtMs) === ymd)
              .map(r => r.data().digestId ? `digest_${r.data().digestId}` : `summary_${r.data().summaryId}`));
            assert(keys.size <= 2);
          }
          dailyCounts.set(ymd, ds.size);
        }
        if (dayIndex === 4 && local === '21:05') {
          assert(token); await send(F, 'امسح بياناتي', atMs);
          assert.equal(await loadStatusPage(db, token, { env, nowMs: atMs }), null); // server page maps null to 404
          await purgeConversation({ db, blobStore: f.blobStore }, F.convId, 'erasure', atMs + 1000);
          for (const collection of ['sanad_tailored', 'sanad_digests', 'sanad_summaries', 'sanad_status_links', 'sanad_digest_builds', 'sanad_bounce_reports']) {
            assert.equal((await db.collection(collection).where('convId', '==', F.convId).get()).size, 0);
          }
          assert.equal((await db.doc(`sanad_status_link_heads/${F.convId}`).get()).exists, false);
          const files = await db.collection('sanad_files').where('subjectKey', '==', F.subjectId).get();
          assert(files.size > 0);
          for (const file of files.docs) {
            assert.equal(file.data().status, 'purged');
            assert.equal(await f.blobStore.get(file.data().objectKey), null);
          }
          assert.equal((await db.collection('sanad_outbox').where('convId', '==', F.convId).get()).size, 0);
        }
      }
      // These wall times must survive the DST offset change, including the skipped/repeated midnight.
      for (const hhmm of ['09:00', '13:00', '17:00', '19:00', '21:00']) assert.equal(clock.format(cairoAt(ymd, hhmm)), hhmm);
    }
    const seen = new Set<string>();
    for (const sent of f.sent) {
      assert(!seen.has(sent.message.applicationId)); seen.add(sent.message.applicationId);
      const day = businessYmd(sent.atMs), hhmm = clock.format(sent.atMs);
      assert(isWorkingDay(day, holidays)); assert(hhmm >= '09:00' && hhmm < '17:00');
      assert(!(sent.convId === D.convId && sent.message.to === bouncedInbox && sent.atMs >= bounceAt));
      assert(!(sent.convId === E.convId && sent.atMs >= stopAt));
      const d = published.get(`${sent.convId}_${day}`); assert(d);
      const item = d.items.find(i => i.applicationId === sent.message.applicationId); assert(item);
      assert.equal(item.contentHash, applicationContentHash({ email: { subject: { text: sent.message.subject, segments: [] },
        body: { text: sent.message.body, segments: [] }, words: 0 }, kit: null,
        cv: { sha256: sent.message.attachment.sha256 } as never }));
      if (sent.convId === C.convId && day !== startDay) {
        assert(sent.atMs >= autoDeliveredAt + 2 * 60 * MINUTE); assert(sent.atMs < autoOffAt);
      }
    }
    for (const c of customers) for (let n = 0; n < 7; n++) {
      const day = shiftYmd(startDay, n), sends = f.sent.filter(s => s.convId === c.convId && businessYmd(s.atMs) === day);
      assert(sends.length <= 5);
      for (let i = 1; i < sends.length; i++) assert(sends[i].atMs - sends[i - 1].atMs >= 8 * MINUTE && sends[i].atMs - sends[i - 1].atMs <= 25 * MINUTE);
      if (c === B && n > 0) assert.equal(sends.length, 0);
    }
    assert(f.sent.some(s => s.convId === E.convId && businessYmd(s.atMs) === shiftYmd(startDay, 3)));
    assert(cancelledAuto); assert.equal((await f.allocation(cancelledAuto)).releaseReason, 'declined');
    for (const id of mondayHeld) assert.equal((await f.allocation(id)).releaseReason, 'ack_timeout');
    if (holidayTuesday) assert.equal(dailyCounts.get(shiftYmd(startDay, 2)), 0);
    assert(ticks >= 2000);
    assert.equal((await db.collection('sanad_dry_sends').get()).size, 0, 'kind gmail fake exercised the wet ledger path');
    sanadLog.info('daily-week-test', 'Simulated week passed', { startDay, holidayTuesday, ticks });
  } finally { await deleteApp(app); }
}
async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { sanadLog.info('daily-week-test', 'Skipped: FIRESTORE_EMULATOR_HOST not set'); return; }
  await week('2026-11-22', false);
  await week('2026-11-22', true);
  await week('2026-10-25', false); // last Thursday: 29 Oct; clocks turn back that night
  await week('2027-04-25', false); // last Friday: 30 Apr; clocks turn forward at midnight
}
main().catch(error => {
  sanadLog.error('daily-week-test', 'Suite failed', { frames: error instanceof Error ? error.stack?.split('\n').filter(line => /^\s+at /.test(line)) : [] });
  process.exitCode = 1;
});
