import './sanad-test-guard';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Firestore } from 'firebase-admin/firestore';
import { fetchTelegramChannel, htmlToText, isAllowedTelegramPhotoUrl, parseTelegramPhotoPreview,
  parseTelegramPreview, telegramMessageToPosting, TELEGRAM_LOOKBACK_MS } from '../sanad/sources/telegram';
import { cheapestTelegramOcrProvider, collectTelegramOcr, downloadTelegramPhoto, telegramPhotoMime,
  TELEGRAM_OCR_MAX_BYTES, TELEGRAM_OCR_RUN_BUDGET_MS, type TelegramOcrDeps } from '../sanad/jobs/telegram-ocr';
import { fakeProvider } from '../sanad/llm/fake';
import { SanadBudgetDenied } from '../sanad/llm/types';
import { getSanadLlmProviders } from '../sanad/llm/providers';
import { judgePosting, normalizePosting } from '../sanad/jobs/normalize';
import { collectTelegram } from '../sanad/jobs/collect';
import { postingDocId, upsertPosting } from '../sanad/jobs/store';
import { saveTelegramOcrRunReport } from '../sanad/jobs/run-telegram-ocr';

const fixture = (name: string) => readFileSync(join(process.cwd(), 'src/lib/__tests__/fixtures/sanad/telegram-ocr', name), 'utf8');
const NOW = Date.parse('2026-12-06T08:00:00Z');
const CHANNEL = 'Test_Jobs_Eg';
const env = { SANAD_ENABLED: 'true', SANAD_TG_OCR_ENABLED: 'true', NODE_ENV: 'test' };
const runtime = async () => ({ enabled: true, killed: false, dryRun: true });
const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'));
const photoUrl = (id: number) => `https://cdn4.telesco.pe/file/synthetic-${id}.png`;
const photo = (id: number, caption = '', at = NOW - id * 1000) => `<div data-post="${CHANNEL}/${id}">
  <a class="tgme_widget_message_photo_wrap blurred" style="background-image:url('${photoUrl(id)}')"></a>
  ${caption ? `<div class="tgme_widget_message_text js-message_text">${caption}</div>` : ''}
  <time datetime="${new Date(at).toISOString()}"></time></div>`;
const preview = photo(1) + photo(2, 'مطلوب مهندس') + photo(3) + photo(4, '', NOW - TELEGRAM_LOOKBACK_MS - 1);
const job = { isJobPost: true, text: 'Civil Engineer in Cairo\nSend CV to jobs@synthetic-company.test\nهاتف 01000000000' };

// Frozen pre-OCR text-path behavior, captured from telegram.ts before this change.
function legacyTextPreview(html: string, channel: string) {
  const out = [];
  for (const block of html.split('data-post="').slice(1)) {
    const [ch, id] = block.slice(0, block.indexOf('"')).split('/');
    if (!id || ch.toLowerCase() !== channel.toLowerCase() || !/^\d+$/.test(id)) continue;
    const match = block.match(/class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/);
    const text = match ? htmlToText(match[1]) : '';
    const time = block.match(/<time[^>]*datetime="([^"]+)"/);
    const at = time ? Date.parse(time[1]) : NaN;
    if (text) out.push({ channel, id, postedAtMs: Number.isFinite(at) ? at : null, text });
  }
  return out;
}

type Ref = { path: string };
function fakeDb() {
  const saved = new Map<string, Record<string, unknown>>();
  const batches: string[][] = [];
  const snapshot = (ref: Ref) => ({ exists: saved.has(ref.path), data: () => saved.get(ref.path) });
  const tx = {
    get: async (ref: Ref) => snapshot(ref),
    set: (ref: Ref, value: Record<string, unknown>) => { saved.set(ref.path, value); },
    update: (ref: Ref, value: Record<string, unknown>) => { saved.set(ref.path, { ...saved.get(ref.path), ...value }); },
  };
  const db = {
    doc: (path: string) => ({ path, get: async () => snapshot({ path }),
      set: async (value: Record<string, unknown>) => { saved.set(path, value); } }),
    getAll: async (...args: (Ref | { fieldMask: string[] })[]) => {
      assert.deepEqual(args.pop(), { fieldMask: ['flags', 'applyEmail', 'applyUrl'] });
      const refs = args as Ref[];
      assert(refs.length > 0 && refs.length <= 250);
      assert(refs.every(ref => ref.path.startsWith('sanad_postings/telegram__')));
      batches.push(refs.map(ref => ref.path));
      return refs.map(snapshot);
    },
    runTransaction: async <T,>(fn: (transaction: typeof tx) => Promise<T>) => fn(tx),
  } as unknown as Firestore;
  saved.set('sanad_config/telegram', { channels: [{ name: CHANNEL, kind: 'engineering', enabled: true },
    { name: 'Disabled_Channel', kind: 'general', enabled: false }] });
  return { db, saved, batches };
}
function scenario(extra: Partial<TelegramOcrDeps> = {}) {
  const storage = fakeDb();
  const provider = fakeProvider(job);
  const requests: string[] = [];
  const deps: TelegramOcrDeps = {
    db: storage.db, nowMs: NOW, env, providers: [provider], readRuntime: runtime,
    holidays: new Set(), clock: () => NOW, sleep: async () => {},
    mx: { resolveMx: async () => [{ exchange: 'mx.synthetic.test', priority: 10 }], now: () => new Date(NOW) },
    fetchImpl: async (input, init) => {
      const url = String(input); requests.push(url);
      assert.equal(init?.redirect, 'error'); assert(init?.signal);
      return url.startsWith('https://t.me/s/') ? new Response(preview) : new Response(png);
    }, ...extra,
  };
  const postings = () => [...storage.saved.entries()].filter(([key]) => key.startsWith('sanad_postings/'));
  return { ...storage, deps, provider, requests, postings };
}

async function main() {
  assert(TELEGRAM_OCR_RUN_BUDGET_MS <= 420_000);
  for (const [file, channel] of [['QenaLuxorJobs.html', 'QenaLuxorJobs'], ['Freejobs5.html', 'Freejobs5']] as const) {
    const html = fixture(file);
    assert(Buffer.byteLength(html) < 40_000);
    assert(html.split('data-post="').length - 1 <= 4);
    assert.deepEqual(parseTelegramPreview(html, channel), legacyTextPreview(html, channel));
  }
  assert.equal(parseTelegramPhotoPreview(fixture('Freejobs5.html'), 'Freejobs5').length, 0, 'long captions stay with text intake');
  const photos = parseTelegramPhotoPreview(fixture('QenaLuxorJobs.html'), 'QenaLuxorJobs');
  assert.deepEqual(photos.map(m => m.messageId), ['40666', '40670']);
  assert(photos[0].caption.length > 0 && photos[0].caption.length < 120);
  assert.equal(photos[1].caption, ''); assert.equal(photos[1].photoUrls.length, 1);
  assert.equal(photos[0].postedAtMs, Date.parse('2026-12-01T13:51:01+00:00'));
  assert.deepEqual(parseTelegramPreview(preview, CHANNEL), legacyTextPreview(preview, CHANNEL));
  assert.equal(parseTelegramPhotoPreview(photo(1, 'x'.repeat(120)), CHANNEL).length, 0);
  assert.equal(parseTelegramPhotoPreview(photo(1, 'x'.repeat(119)), CHANNEL).length, 1);

  for (const url of [photoUrl(1), 'https://cdn12.telegram-cdn.org/file/a.webp?token=synthetic', 'https://cdn0.telesco.pe/a']) {
    assert(isAllowedTelegramPhotoUrl(url));
    assert.equal(parseTelegramPhotoPreview(photo(1).replace(photoUrl(1), url), CHANNEL)[0].photoUrls[0], url);
  }
  for (const url of ['http://cdn4.telesco.pe/a', 'https://telesco.pe/a', 'https://cdn.telesco.pe/a',
    'https://cdn4.telesco.pe.evil.test/a', 'https://cdn4.telegram-cdn.org.evil.test/a',
    'https://cdn4.telesco.pe@evil.test/a', 'https://user@cdn4.telesco.pe/a',
    'https://cdn4.telesco.pe:444/a', 'https://127.0.0.1/a', '//cdn4.telesco.pe/a', 'invalid']) {
    assert.equal(isAllowedTelegramPhotoUrl(url), false, url);
    assert.equal(parseTelegramPhotoPreview(photo(1).replace(photoUrl(1), url), CHANNEL).length, 0);
  }
  assert.equal(telegramPhotoMime(png), 'image/png');
  assert.equal(telegramPhotoMime(Uint8Array.from([255, 216, 255, 224])), 'image/jpeg');
  assert.equal(telegramPhotoMime(Buffer.from('RIFF0000WEBPdata')), 'image/webp');
  assert.equal(telegramPhotoMime(Uint8Array.from([210, 201, 198, 198, 0, 0, 0, 0, 215, 197, 194, 208])), null);
  for (const bytes of [Buffer.from('<html>image/png</html>'), png.slice(0, 7), Buffer.from('RIFF0000WAVE')]) assert.equal(telegramPhotoMime(bytes), null);
  assert.equal(await downloadTelegramPhoto('https://evil.test/a', { fetchImpl: async () => assert.fail('invalid host fetched') }), null);
  assert.equal(await downloadTelegramPhoto(photoUrl(1), { fetchImpl: async () => new Response('bad', { headers: { 'content-type': 'image/png' } }) }), null);
  assert.equal(await downloadTelegramPhoto(photoUrl(1), { fetchImpl: async () => new Response(png, { headers: { 'content-length': String(TELEGRAM_OCR_MAX_BYTES + 1) } }) }), null);
  assert.equal(await downloadTelegramPhoto(photoUrl(1), { fetchImpl: async () => new Response(new Uint8Array(TELEGRAM_OCR_MAX_BYTES + 1)) }), null);
  assert.equal(await downloadTelegramPhoto(photoUrl(1), { fetchImpl: async (_input, init) => {
    assert.equal(init?.redirect, 'error');
    return new Response(null, { status: 302, headers: { location: 'https://evil.test/image.png' } });
  } }), null);
  assert.equal((await downloadTelegramPhoto(photoUrl(1), { fetchImpl: async () => new Response(png) }))?.mimeType, 'image/png');
  assert.equal(await downloadTelegramPhoto(photoUrl(1), { timeoutMs: 5, fetchImpl: async (_input, init) =>
    new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('timeout')))) }), null);
  const fetched = await fetchTelegramChannel(CHANNEL, { nowMs: NOW, maxPages: 2, sleep: async () => {},
    fetchImpl: async () => new Response(preview) });
  assert.equal(fetched.photoMessages?.length, 3, 'old images excluded; repeated pages deduplicated');

  for (const disabled of [{}, { SANAD_TG_OCR_ENABLED: 'false' }, { SANAD_TG_OCR_ENABLED: 'TRUE' }]) {
    const sc = scenario({ env: disabled, readRuntime: async () => assert.fail('disabled source read runtime') });
    const result = await collectTelegramOcr(sc.deps);
    assert(Object.values(result.summary).every(n => n === 0));
    assert.equal(sc.requests.length, 0); assert.equal(sc.provider.calls.length, 0);
  }
  const off = scenario({ readRuntime: async () => ({ enabled: false, killed: true, dryRun: true }) });
  await collectTelegramOcr(off.deps); assert.equal(off.requests.length, 0);
  const zero = scenario({ env: { ...env, SANAD_TG_OCR_MAX_IMAGES: '0' } });
  await collectTelegramOcr(zero.deps); assert.equal(zero.requests.length, 0);
  const noChannels = scenario();
  noChannels.saved.set('sanad_config/telegram', { channels: [] });
  assert.equal((await collectTelegramOcr(noChannels.deps)).summary.channels, 0); assert.equal(noChannels.requests.length, 0);
  for (const cap of ['41', '-1', '1.5', 'bad']) {
    const sc = scenario({ env: { ...env, SANAD_TG_OCR_MAX_IMAGES: cap } });
    assert.equal((await collectTelegramOcr(sc.deps)).summary.errors, 1); assert.equal(sc.requests.length, 0);
  }
  const capped = scenario({ env: { ...env, SANAD_TG_OCR_MAX_IMAGES: '2' } });
  const capResult = await collectTelegramOcr(capped.deps);
  assert.equal(capResult.summary.channels, 1); assert.equal(capResult.summary.candidates, 3);
  assert.equal(capResult.summary.images, 2); assert.equal(capResult.summary.ocrCalls, 2);
  assert.equal(capResult.summary.newPostings, 2); assert.equal(capResult.summary.withEmail, 2);
  assert.equal(capResult.summary.withUrl, 0, 'Telegram permalinks do not inflate URL yield');
  assert.equal(capResult.summary.errors, 0);
  assert.deepEqual(capped.requests.filter(isAllowedTelegramPhotoUrl), [photoUrl(1), photoUrl(2)], 'newest first');
  assert(capped.requests.filter(u => u.startsWith('https://t.me/')).length <= 2);
  for (const req of capped.provider.calls) {
    assert.equal(req.dataClass, 'public'); assert.equal(req.images?.length, 1);
    assert.equal(req.images[0].base64, Buffer.from(png).toString('base64'));
    assert(req.system.includes('VERBATIM')); assert(req.schema.safeParse(job).success);
    assert.equal(req.schema.safeParse({ ...job, extra: 'invented' }).success, false);
  }
  const stored = capped.postings()[0][1];
  assert((stored.flags as string[]).includes('ocr_text'));
  assert.equal(stored.description, `\n${job.text}`);
  assert.equal(stored.disposition, 'email_needs_approval');
  assert((stored.reasons as string[]).includes('ocr_text'));
  assert(Object.values(capResult.summary).every(value => typeof value === 'number'));
  await saveTelegramOcrRunReport(capped.db, { ok: true, ms: 1, ...capResult }, NOW);
  const report = capped.saved.get('sanad_config/telegram_ocr_last_run')!;
  assert(!JSON.stringify(report).includes('synthetic-company')); assert(!JSON.stringify(report).includes('base64'));

  const existing = scenario({ env: { ...env, SANAD_TG_OCR_MAX_IMAGES: '1' } });
  existing.saved.set(`sanad_postings/${postingDocId('telegram', `${CHANNEL}/1`)}`, { sourceJobId: `${CHANNEL}/1`, flags: ['ocr_text'] });
  const existingResult = await collectTelegramOcr(existing.deps);
  assert.equal(existingResult.summary.alreadyStored, 1); assert.equal(existing.batches.length, 1);
  assert.deepEqual(existing.requests.filter(isAllowedTelegramPhotoUrl), [photoUrl(2)]);
  const again = await collectTelegramOcr(capped.deps);
  assert.equal(again.summary.alreadyStored, 2); assert.equal(again.summary.ocrCalls, 1);

  // Text collection must preserve legacy intake while OCR is off, and leave photo candidates alone
  // while it is on (including undated photos, which OCR itself cannot safely date).
  const ownershipHtml = photo(10, 'Civil Engineer Cairo')
    + photo(11, `Civil Engineer Cairo ${'x'.repeat(120)}`)
    + photo(12, 'Civil Engineer Cairo').replace(/<a\b[^>]*><\/a>/, '')
    + photo(13, 'Civil Engineer Cairo').replace(/<time[^>]*><\/time>/, '');
  const legacyMessages = legacyTextPreview(ownershipHtml, CHANNEL);
  for (const flag of [undefined, 'false', 'TRUE', 'true']) {
    const textRun = scenario({ fetchImpl: async () => new Response(ownershipHtml) });
    const result = await collectTelegram({ ...textRun.deps, channels: [CHANNEL], maxPages: 1,
      env: { SANAD_TG_OCR_ENABLED: flag } });
    assert.deepEqual(result.errors, []);
    const expected = flag === 'true' ? legacyMessages.filter(m => ['11', '12'].includes(m.id)) : legacyMessages;
    assert.equal(result.postings, expected.length);
    assert.deepEqual(textRun.postings().map(([, p]) => ({ sourceJobId: p.sourceJobId, description: p.description })),
      expected.map(m => {
        const raw = telegramMessageToPosting(m, NOW);
        return { sourceJobId: raw.sourceJobId, description: raw.description };
      }), `text intake with OCR switch ${String(flag)}`);
  }

  // An existing apply route is already actionable, even without OCR; do not spend on it.
  for (const route of [{ applyEmail: 'jobs@synthetic.test' }, { applyUrl: `https://t.me/${CHANNEL}/1` }]) {
    const routed = scenario({ env: { ...env, SANAD_TG_OCR_MAX_IMAGES: '1' } });
    routed.saved.set(`sanad_postings/${postingDocId('telegram', `${CHANNEL}/1`)}`, { flags: [], ...route });
    const result = await collectTelegramOcr(routed.deps);
    assert.equal(result.summary.alreadyStored, 1); assert.equal(result.summary.enriched, 0);
    assert.deepEqual(routed.requests.filter(isAllowedTelegramPhotoUrl), [photoUrl(2)]);
  }

  // Recover an older caption-only posting without an apply route, under its original document id.
  const caption = 'Civil Engineer Cairo';
  const enrichment = scenario({ fetchImpl: async input => String(input).startsWith('https://t.me/s/')
    ? new Response(photo(2, caption)) : new Response(png) });
  const captionRaw = telegramMessageToPosting({ channel: CHANNEL, id: '2', text: caption, postedAtMs: NOW - 2000 }, NOW - 1000);
  const captionPost = normalizePosting({ ...captionRaw, applyLink: null });
  await upsertPosting(enrichment.db, captionPost, { nowMs: NOW - 1000, holidays: new Set() });
  const originalId = `sanad_postings/${postingDocId('telegram', `${CHANNEL}/2`)}`;
  assert.equal(enrichment.saved.get(originalId)?.applyUrl, null);
  const enriched = await collectTelegramOcr(enrichment.deps);
  assert.equal(enriched.summary.enriched, 1); assert.equal(enriched.summary.newPostings, 0);
  assert.equal(enriched.summary.alreadyStored, 0); assert.equal(enriched.summary.ocrCalls, 1);
  assert.equal(enrichment.postings().length, 1);
  assert.equal(enrichment.saved.get(originalId)?.description, `${caption}\n${job.text}`);
  assert((enrichment.saved.get(originalId)?.flags as string[]).includes('ocr_text'));
  const afterOcr = enrichment.saved.get(originalId);
  const nextText = await collectTelegram({ ...enrichment.deps, channels: [CHANNEL], maxPages: 1, nowMs: NOW + 86_400_000 });
  assert.deepEqual(nextText.errors, []); assert.equal(nextText.postings, 0);
  assert.deepEqual(enrichment.saved.get(originalId), afterOcr, 'next text run must not overwrite the OCR posting');
  const beforeRepeatCalls = enrichment.provider.calls.length;
  const repeat = await collectTelegramOcr(enrichment.deps);
  assert.equal(repeat.summary.alreadyStored, 1); assert.equal(repeat.summary.enriched, 0);
  assert.equal(repeat.summary.ocrCalls, 0); assert.equal(enrichment.provider.calls.length, beforeRepeatCalls);

  const failedEnrichment = scenario({ providers: [fakeProvider({ isJobPost: false, text: '' })] });
  failedEnrichment.saved.set(`sanad_postings/${postingDocId('telegram', `${CHANNEL}/2`)}`, { flags: [], applyEmail: null, applyUrl: null });
  assert.equal((await collectTelegramOcr(failedEnrichment.deps)).summary.enriched, 0, 'only successful storage counts as enrichment');

  const denied = fakeProvider(() => { throw new SanadBudgetDenied('total_cap'); });
  const budget = scenario({ providers: [denied, fakeProvider(job)] });
  const budgetResult = await collectTelegramOcr(budget.deps);
  assert.equal(budgetResult.stoppedBy, 'budget_refused'); assert.equal(budgetResult.summary.ocrCalls, 1);
  assert.equal(denied.calls.length, 1); assert.equal(budget.postings().length, 0);
  assert.equal(budget.requests.filter(isAllowedTelegramPhotoUrl).length, 1);
  const manyProvider = fakeProvider({ isJobPost: false, text: '' });
  const many = scenario({ providers: [manyProvider], fetchImpl: async input => String(input).startsWith('https://t.me/s/')
    ? new Response(Array.from({ length: 41 }, (_, i) => photo(i + 1)).join('')) : new Response(png) });
  assert.equal((await collectTelegramOcr(many.deps)).summary.ocrCalls, 40, 'default image cap');
  assert.equal(manyProvider.calls.length, 40);
  let pages = 0;
  const paged = scenario({ providers: [fakeProvider({ isJobPost: false, text: '' })], fetchImpl: async input => {
    if (!String(input).startsWith('https://t.me/s/')) return new Response(png);
    pages++;
    // Each page has a fresh id; a third would be available if the collector requested it.
    return new Response(photo(100 - pages));
  } });
  assert.equal((await collectTelegramOcr(paged.deps)).summary.candidates, 2); assert.equal(pages, 2);
  const onePhoto = scenario({ env: { ...env, SANAD_TG_OCR_MAX_IMAGES: '1' }, fetchImpl: async input => {
    if (String(input).startsWith('https://t.me/s/')) return new Response(photo(1).replace('</a>', `</a><a class="tgme_widget_message_photo_wrap" style="background-image:url('${photoUrl(999)}')"></a>`));
    assert.equal(String(input), photoUrl(1), 'only the first image is downloaded');
    return new Response(png);
  } });
  assert.equal((await collectTelegramOcr(onePhoto.deps)).summary.ocrCalls, 1);
  const negativeProvider = fakeProvider({ isJobPost: false, text: 'Public event' });
  const nonJob = scenario({ providers: [negativeProvider] });
  assert.equal((await collectTelegramOcr(nonJob.deps)).summary.jobPosts, 0); assert.equal(nonJob.postings().length, 0);
  // Review round 2, S2#19: a completed negative verdict is remembered per image revision; the next run pays nothing
  // for it, an edited photo (new CDN path) is read again, and the record carries no OCR text.
  const negativeCalls = negativeProvider.calls.length;
  assert.equal(negativeCalls, 3);
  const nonJobAgain = await collectTelegramOcr(nonJob.deps);
  assert.equal(nonJobAgain.summary.knownNegative, 3); assert.equal(nonJobAgain.summary.ocrCalls, 0);
  assert.equal(negativeProvider.calls.length, negativeCalls);
  const negativeDoc = nonJob.saved.get(`sanad_telegram_cursors/ocr-${CHANNEL.toLowerCase()}`)!;
  assert(!JSON.stringify(negativeDoc).includes('Public event'), 'verdicts store ids and revisions only');
  const verdicts = negativeDoc.negatives as Record<string, { rev: string; atMs: number }>;
  verdicts['1'] = { ...verdicts['1'], rev: 'older-photo' };
  const edited = await collectTelegramOcr(nonJob.deps);
  assert.equal(edited.summary.knownNegative, 2); assert.equal(edited.summary.ocrCalls, 1, 'a changed image is read again');
  const negativesNow = () => nonJob.saved.get(`sanad_telegram_cursors/ocr-${CHANNEL.toLowerCase()}`)!.negatives as Record<string, { rev: string; atMs: number }>;
  assert.notEqual(negativesNow()['1'].rev, 'older-photo', 'the re-read verdict is stored under the current revision');
  await collectTelegramOcr({ ...nonJob.deps, providers: [fakeProvider(() => { throw new Error('synthetic outage'); })] });
  assert.equal(Object.keys(negativesNow()).length, 3, 'an outage records nothing new');
  // Bounded: a write drops verdicts past the 104-hour window (the lookback is 80 hours).
  negativesNow()['2'] = { ...negativesNow()['2'], atMs: NOW - 105 * 3_600_000 };
  negativesNow()['1'] = { ...negativesNow()['1'], rev: 'older-photo' };
  await collectTelegramOcr(nonJob.deps);
  assert.deepEqual(Object.keys(negativesNow()).sort(), ['1', '3']);
  const flaky = scenario({ providers: [fakeProvider(() => { throw new Error('synthetic outage'); })] });
  await collectTelegramOcr(flaky.deps);
  assert.equal(flaky.saved.has(`sanad_telegram_cursors/ocr-${CHANNEL.toLowerCase()}`), false, 'transient failures stay retryable');
  const unreadable = scenario({ providers: [fakeProvider({ isJobPost: true, text: '  ' })] });
  assert.equal((await collectTelegramOcr(unreadable.deps)).summary.postings, 0);
  const phone = scenario({ providers: [fakeProvider({ isJobPost: true, text: 'Civil Engineer Cairo\nWhatsApp 01000000000' })] });
  const phoneResult = await collectTelegramOcr(phone.deps);
  assert.equal(phoneResult.summary.phoneOnly, 3); assert.equal(phoneResult.summary.withEmail, 0); assert.equal(phoneResult.summary.withUrl, 0);
  assert(phone.postings().every(([, post]) => post.disposition === 'kit'));
  const linked = scenario({ providers: [fakeProvider({ isJobPost: true, text: 'Civil Engineer Cairo\nApply https://synthetic.test/jobs/1' })] });
  assert.equal((await collectTelegramOcr(linked.deps)).summary.withUrl, 3);
  const offTrack = scenario({ providers: [fakeProvider({ isJobPost: true, text: 'Cashier in Cairo' })] });
  offTrack.saved.set('sanad_config/telegram', { channels: [{ name: CHANNEL, kind: 'general', enabled: true }] });
  assert.equal((await collectTelegramOcr(offTrack.deps)).summary.postings, 0);
  let enabled = true;
  const killed = scenario({ readRuntime: async () => ({ enabled, killed: !enabled, dryRun: true }),
    providers: [fakeProvider(() => { enabled = false; return job; })] });
  assert.equal((await collectTelegramOcr(killed.deps)).stoppedBy, 'runtime_disabled'); assert.equal(killed.postings().length, 0);
  const timed = scenario({ deadlineMs: NOW + 20_000 });
  assert.equal((await collectTelegramOcr(timed.deps)).stoppedBy, 'deadline'); assert.equal(timed.requests.length, 0);

  const providers = getSanadLlmProviders({ SANAD_ANTHROPIC_API_KEY: 'synthetic', SANAD_GEMINI_API_KEY: 'synthetic', SANAD_GEMINI_PAID: 'true' }, { db: fakeDb().db, pool: 'paid' });
  assert.equal(cheapestTelegramOcrProvider([...providers].reverse(), env, NOW)?.id, 'gemini-paid', 'a Claude key alone moves no task: the OCR has no eval on it');
  assert.equal(cheapestTelegramOcrProvider(providers.filter(p => p.id === 'anthropic'), env, NOW), undefined);
  assert.equal(cheapestTelegramOcrProvider(providers.filter(p => p.id === 'gemini-paid'), env, NOW)?.id, 'gemini-paid');
  const raw = { ...telegramMessageToPosting({ channel: CHANNEL, id: '777', postedAtMs: NOW - 1000, text: job.text }, NOW),
    employerName: 'Synthetic Engineering' };
  const normal = normalizePosting(raw);
  const ocr = normalizePosting({ ...raw, flags: ['ocr_text'] });
  const judgeOpts = { nowMs: NOW, holidays: new Set<string>(), employerDomains: ['synthetic-company.test'],
    curatedKnown: true, mx: { 'synthetic-company.test': 'ok' as const } };
  assert.equal(judgePosting(normal, judgeOpts).check.disposition, 'email_auto');
  assert.equal(judgePosting(ocr, judgeOpts).check.disposition, 'email_needs_approval');
  assert.deepEqual(ocr.recipient, normal.recipient, 'OCR changes trust only, never the recipient');
  const edit = scenario();
  await upsertPosting(edit.db, ocr, { nowMs: NOW, holidays: new Set(), mx: judgeOpts.mx });
  await upsertPosting(edit.db, normal, { nowMs: NOW + 1000, holidays: new Set(), mx: judgeOpts.mx });
  assert.equal(edit.postings().length, 1, 'later text uses the same posting doc id');
  assert.equal(edit.postings()[0][0], `sanad_postings/${postingDocId('telegram', `${CHANNEL}/777`)}`);
  console.log('✓ Telegram OCR parsing, bounded intake, budget refusal, yield counters and email approval');
}

main().catch(err => { console.error(err); process.exitCode = 1; });
