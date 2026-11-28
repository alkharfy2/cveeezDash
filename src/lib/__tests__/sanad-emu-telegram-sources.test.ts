import './sanad-test-guard';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { collectTelegram } from '../sanad/jobs/collect';
import { saveTelegramConfig, readTelegramConfig } from '../sanad/sources/telegram-config';
import { saveCollectionRunReport } from '../sanad/jobs/run';

async function main() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    console.log('- skipped: FIRESTORE_EMULATOR_HOST not set (run `npm run test:emu`)');
    return;
  }
  // Separate emulator namespace so this suite cannot change the pool suite's configuration/counts.
  const app = initializeApp({ projectId: 'demo-sanad-telegram' }, `sanad-emu-telegram-${Date.now()}`);
  const db = getFirestore(app);
  const nowMs = Date.now();
  const suffix = String(nowMs);
  const general = `General_${suffix}`, specialist = `Engineer_${suffix}`, disabled = `Disabled_${suffix}`;
  const refs = [db.doc('sanad_config/telegram'), db.doc('sanad_config/collection_last_run')];
  const previous = await Promise.all(refs.map(ref => ref.get()));
  try {
    const channels = [
      { name: general, kind: 'general', enabled: true },
      { name: specialist, kind: 'engineering', enabled: true },
      { name: disabled, kind: 'accounting', enabled: false },
    ];
    const save = await saveTelegramConfig(db, { channels, updatedBy: 'spoof', updatedAtMs: 1 }, { by: 'test-admin', nowMs });
    assert(save.ok);
    assert.deepEqual((await readTelegramConfig(db)).channels, channels);
    assert.deepEqual([save.config.updatedBy, save.config.updatedAtMs], ['test-admin', nowMs]);
    const audit = await db.collection('sanad_config_audit').where('atMs', '==', nowMs).get();
    assert.equal(audit.size, 1);
    assert.deepEqual(audit.docs[0].data().after, save.config);
    assert.deepEqual([audit.docs[0].data().doc, audit.docs[0].data().by], ['telegram', 'test-admin']);
    const invalid = await saveTelegramConfig(db, { channels: [{ ...channels[0], name: '../bad' }] }, { by: 'test-admin', nowMs });
    assert(!invalid.ok);
    assert.equal((await db.collection('sanad_config_audit').where('atMs', '==', nowMs).get()).size, 1);

    const requested: string[] = [];
    const telegram = await collectTelegram({ db, nowMs, holidays: new Set(), maxPages: 1, sleep: async () => {},
      mx: { resolveMx: async () => [{ exchange: 'mx.test', priority: 10 }] },
      fetchImpl: async url => {
        const channel = new URL(String(url)).pathname.split('/').pop()!;
        requested.push(channel);
        return new Response(['مطلوب محاسب بالقاهرة. ابعت CV على jobs@telegram-fixture.test', 'مطلوب كاشير بالقاهرة']
          .map((text, index) => `<div data-post="${channel}/${index + 1}"><div class="tgme_widget_message_text">${text}</div><time datetime="${new Date(nowMs - 3600_000).toISOString()}"></time></div>`).join(''));
      },
    });
    assert.deepEqual(requested, [general, specialist], 'stored config drives intake; disabled channel is never fetched');
    assert.equal(telegram.skippedOffTrack, 1);
    assert.deepEqual(telegram.perChannel.map(s => [s.name, s.pages, s.messages, s.kept, s.newPostings]),
      [[general, 1, 2, 1, 1], [specialist, 1, 2, 2, 2]]);
    const generalPosts = await db.collection('sanad_postings').where('publisher', '==', `telegram:${general}`).get();
    const specialistPosts = await db.collection('sanad_postings').where('publisher', '==', `telegram:${specialist}`).get();
    assert.equal(generalPosts.size, 1, 'cashier never reaches Firestore on general channels');
    assert.equal(specialistPosts.size, 2, 'engineering retains existing intake behavior');
    await saveCollectionRunReport(db, { ok: true, ms: 100, telegram, jsearch: { skipped: 'no_key' } }, nowMs);
    const report = (await refs[1].get()).data()!;
    assert.deepEqual(report.telegram.perChannel, telegram.perChannel);
    assert.equal(report.dataClass, 'public');
    assert.equal(report.atMs, nowMs);
    // A later partial run must replace the latest report, too.
    await saveCollectionRunReport(db, { ok: false, partial: true, error: 'seed_collection_failed', ms: 101, telegram,
      jsearch: { error: 'collection_failed' } }, nowMs + 1);
    assert.deepEqual((await refs[1].get()).data()!.telegram.perChannel, telegram.perChannel);
    console.log('✓ Telegram emulator: config-driven channels, atomic config/audit, public filtered storage and last-run stats');
  } finally {
    for (const [index, ref] of refs.entries()) {
      if (previous[index].exists) await ref.set(previous[index].data()!);
      else await ref.delete();
    }
    await deleteApp(app);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
