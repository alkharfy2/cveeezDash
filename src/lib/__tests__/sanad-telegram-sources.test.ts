import './sanad-test-guard';
import assert from 'node:assert/strict';
import type { Firestore } from 'firebase-admin/firestore';
import { DEFAULT_TELEGRAM_CHANNELS, fetchTelegramChannel, parseTelegramPreview, TELEGRAM_LOOKBACK_MS } from '../sanad/sources/telegram';
import { parseTelegramConfig, readTelegramConfig } from '../sanad/sources/telegram-config';
import { collectTelegram, keepTelegramMessage } from '../sanad/jobs/collect';
import { sanadLog } from '../sanad/redact';

const NOW = Date.parse('2026-11-22T06:30:00Z');
const HOUR = 3_600_000;
function post(id: number, age = 1, text = 'مطلوب محاسب', channel = 'TestJobs'): string {
  return `<div data-post="${channel}/${id}">${text ? `<div class="tgme_widget_message_text">${text}</div>` : ''}<time datetime="${new Date(NOW - age * HOUR).toISOString()}"></time></div>`;
}
function fixture(pages: string[], extra: Partial<Parameters<typeof fetchTelegramChannel>[1]> = {}) {
  const urls: string[] = [], waits: number[] = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    urls.push(String(url));
    assert.equal((init?.headers as Record<string, string>)['user-agent'], 'Mozilla/5.0 (compatible; job-supply-check)');
    assert(init?.signal);
    return new Response(pages[Math.min(urls.length - 1, pages.length - 1)]);
  };
  return { urls, waits, run: () => fetchTelegramChannel('TestJobs', {
    nowMs: NOW, fetchImpl, sleep: async ms => { waits.push(ms); }, ...extra,
  }) };
}

async function main() {
  assert.equal(DEFAULT_TELEGRAM_CHANNELS.length, 32);
  assert.deepEqual(DEFAULT_TELEGRAM_CHANNELS.filter(c => c.home).map(c => [c.name, c.home]),
    [['minyajobs', 'minya'], ['alexandriaJobs2', 'alexandria'], ['banha_jobs', 'qalyubia']]);
  assert(parseTelegramConfig({ channels: DEFAULT_TELEGRAM_CHANNELS }).ok, 'the default list is a valid stored list');
  assert(!parseTelegramConfig({ channels: [{ name: 'minyajobs', kind: 'general', enabled: true, home: 'dubai' }] }).ok);
  assert.equal(TELEGRAM_LOOKBACK_MS, 80 * HOUR);
  const cutoff = fixture([post(9, 2) + post(10, 1), post(8, 79) + post(7, 81), post(6, 90)]);
  const a = await cutoff.run();
  assert.equal(a.pages, 2);
  assert.deepEqual(a.messages.map(m => m.id), ['9', '10', '8']);
  assert.deepEqual(cutoff.urls, ['https://t.me/s/TestJobs', 'https://t.me/s/TestJobs?before=9']);
  assert.deepEqual(cutoff.waits, [1000]);

  const duplicates = fixture([post(10) + post(10), post(10) + post(9), post(9) + post(10), post(8)]);
  const b = await duplicates.run();
  assert.equal(b.pages, 3, 'stop when a page adds no new ids');
  assert.deepEqual(b.messages.map(m => m.id), ['10', '9']);
  const max = fixture([post(10), post(9), post(8), post(7)], { maxPages: 3 });
  assert.equal((await max.run()).pages, 3);
  const defaultMax = fixture(Array.from({ length: 8 }, (_, i) => post(20 - i)));
  assert.equal((await defaultMax.run()).pages, 6);
  const boundary = fixture([post(2, 80), post(1, 81)]);
  assert.deepEqual((await boundary.run()).messages.map(m => m.id), ['2'], 'cutoff is inclusive');
  const custom = fixture([post(2, 3)], { lookbackMs: 2 * HOUR });
  assert.equal((await custom.run()).messages.length, 0);

  const media = fixture([post(10, 1, '') + post(11), post(9, 81, '') + post(8, 82)]);
  assert.equal((await media.run()).pages, 2);
  assert.equal(media.urls[1], 'https://t.me/s/TestJobs?before=10');
  assert.equal(parseTelegramPreview(post(1, 1, ''), 'TestJobs').length, 0);
  const empty = fixture(['<div>empty preview</div>']);
  assert.equal((await empty.run()).diagnostic, 'empty_preview');
  let clock = 0;
  const deadline = fixture([post(5), post(4)], {
    deadlineMs: 100_000, clock: () => clock, sleep: async () => { clock = 71_000; },
  });
  const d = await deadline.run();
  assert.deepEqual([d.pages, d.stoppedBy, deadline.urls.length], [1, 'deadline', 1]);
  const blocked = fixture([post(1)], { deadlineMs: 100_000, clock: () => 71_000 });
  assert.equal((await blocked.run()).pages, 0);
  let requests = 0;
  const failure = await fetchTelegramChannel('TestJobs', { nowMs: NOW, sleep: async () => {}, fetchImpl: async () => {
    if (++requests === 2) return new Response('', { status: 503 });
    return new Response(post(5));
  } });
  assert.deepEqual([failure.ok, failure.pages, failure.error, failure.messages.length], [false, 2, 'http_error', 1]);
  assert.equal((await fetchTelegramChannel('../bad')).error, 'bad_channel');
  console.log('✓ Telegram paging: cutoff, no new ids, max pages, deduplication, media, deadline and partial failure');

  assert(keepTelegramMessage('مطلوب محاسب', 'general'));
  assert(!keepTelegramMessage('مطلوب صيدلي', 'general'));
  assert(keepTelegramMessage('📡 Field Engineer | Demo Telecom\nExperience: 3-5 years', 'engineering'));
  assert(!keepTelegramMessage('الفرق بين الـ Tilt الميكانيكي والكهربائي\n' + 'لو بصيت على البرج هتلاقي منافذ أكتر\n'.repeat(8), 'engineering'), 'an article');
  assert(!keepTelegramMessage('📢 متاح للعمل بالموتوسيكل الخاص\nفي توصيل الطلبات 01012345678', 'general'), 'somebody looking for work');
  assert(keepTelegramMessage('مطلوب كاشير', 'general'), '#146'); assert(!keepTelegramMessage('كاشير', 'general'), 'no vacancy cue');
  assert(keepTelegramMessage('مطلوب مبيعات وكول سنتر', 'general'), 'sales and call center are served since Dec 17');
  assert(!keepTelegramMessage('مطلوب مدرسين وممرضات', 'general'));
  // Review Dec 17: advice posts use the newer tracks' words too — they need a vacancy cue.
  assert(!keepTelegramMessage('إزاي تزود مبيعات شركتك\nنصايح للمديرين', 'general'), 'sales advice is not a vacancy');
  assert(keepTelegramMessage('مطلوب مندوب مبيعات\nالقاهرة', 'general'));
  assert(keepTelegramMessage('Sales Representative\nApply: jobs@example.com', 'general'));
  assert(keepTelegramMessage('مطلوبة موظفة مبيعات بالقاهرة للتواصل 01012345678', 'general'), 'feminine form + phone');
  assert(!keepTelegramMessage('تعلم كتابة CV لمندوب مبيعات', 'general'), 'a bare CV mention is no vacancy');
  assert(keepTelegramMessage('وظائف اليوم\n\nالقاهرة\nشركة كبيرة\nمطلوب محاسب', 'general'), 'fallback to whole post');
  assert(keepTelegramMessage('مطلوب كاشير', 'engineering'));
  assert(keepTelegramMessage('مطلوب كاشير', 'accounting'));
  const fakeDb = { doc: () => ({ get: async () => ({ data: () => undefined }), set: async () => {} }) } as unknown as Firestore;
  const filtered = await collectTelegram({ db: fakeDb, nowMs: NOW, holidays: new Set(), maxPages: 1,
    channels: [{ name: 'TestJobs', kind: 'general', enabled: true }], fetchImpl: async () => new Response(post(1, 1, 'مطلوب صيدلي')),
  });
  assert.deepEqual([filtered.messages, filtered.skippedOffTrack, filtered.postings], [1, 1, 0]);
  assert.deepEqual(filtered.perChannel, [{ name: 'TestJobs', pages: 1, messages: 1, kept: 0, newPostings: 0 }]);
  const stopped = await collectTelegram({ db: fakeDb, nowMs: NOW, holidays: new Set(), channels: ['TestJobs'],
    deadlineMs: 100_000, clock: () => 71_000, fetchImpl: async () => { throw new Error('must not fetch'); } });
  assert.deepEqual([stopped.stoppedBy, stopped.perChannel.length], ['deadline', 0]);
  const errors = await collectTelegram({ db: fakeDb, nowMs: NOW, holidays: new Set(), maxPages: 1,
    channels: ['FailedJobs', { name: 'TestJobs', kind: 'general' }], fetchImpl: async url =>
      String(url).includes('FailedJobs') ? new Response('', { status: 503 }) : new Response(post(1, 1, 'مطلوب صيدلي')),
  });
  assert.deepEqual(errors.perChannel.map(s => [s.name, s.error ?? null]), [['FailedJobs', 'http_error (503)'], ['TestJobs', null]]);
  const storageErrors = await collectTelegram({
    db: { doc: () => ({ get: async () => { throw new Error('storage unavailable'); } }) } as unknown as Firestore,
    nowMs: NOW, holidays: new Set(), maxPages: 1, channels: ['TestJobs', 'NextJobs'],
    fetchImpl: async url => new Response(post(1, 1, 'مطلوب كاشير', new URL(String(url)).pathname.split('/').pop())),
  });
  assert.equal(storageErrors.perChannel.length, 2, 'channel storage failure does not discard the report or stop other channels');
  assert(storageErrors.perChannel.every(s => s.error === 'channel_storage_failed'));
  console.log('✓ General channels drop off-track messages before storage; specialist channels keep all');

  const channel = { name: 'TestJobs', kind: 'general', enabled: true };
  assert(parseTelegramConfig({ channels: [channel] }).ok);
  for (const input of [null, {}, { channels: 'bad' }, { channels: [{ ...channel, name: 'bad/name' }] },
    { channels: [channel, { ...channel, name: 'testjobs' }] },
    { channels: Array.from({ length: 61 }, (_, i) => ({ ...channel, name: `Jobs_${i}` })) },
    { channels: [{ ...channel, kind: 'sales' }] }, { channels: [{ name: 'TestJobs', kind: 'general' }] }]) {
    assert.equal(parseTelegramConfig(input).ok, false);
  }
  assert(parseTelegramConfig({ channels: [] }).ok, 'allow disabling all sources');
  assert(parseTelegramConfig({ channels: Array.from({ length: 60 }, (_, i) => ({ ...channel, name: `Jobs_${i}` })) }).ok);
  const storedDb = (exists: boolean, data: unknown) => ({ doc: () => ({ get: async () => ({ exists, data: () => data }) }) }) as unknown as Firestore;
  let warnings = 0;
  const originalWarn = sanadLog.warn;
  sanadLog.warn = () => { warnings++; };
  try {
    assert.deepEqual((await readTelegramConfig(storedDb(false, null))).channels, DEFAULT_TELEGRAM_CHANNELS);
    assert.equal(warnings, 0);
    assert.deepEqual((await readTelegramConfig(storedDb(true, { channels: 'bad' }))).channels, DEFAULT_TELEGRAM_CHANNELS);
    assert.equal(warnings, 1);
    assert.deepEqual((await readTelegramConfig(storedDb(true, { channels: [channel] }))).channels, [channel]);
  } finally { sanadLog.warn = originalWarn; }
  console.log('✓ Config validation: names, case-insensitive duplicates, 60-channel limit and safe defaults');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
