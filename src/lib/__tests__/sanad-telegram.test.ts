// B7: public Telegram previews → postings → B4/B6. Fixture HTML mirrors the real t.me/s structure
// (checked on the VPS 2026-11-21: data-post, tgme_widget_message_text with <br/>, <time datetime> in UTC).
import './sanad-test-guard';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { fetchTelegramChannel, htmlToText, parseTelegramPreview, telegramMessageToPosting } from '../sanad/sources/telegram';
import { judgePosting, normalizePosting } from '../sanad/jobs/normalize';
import { resolvePlace } from '../sanad/jobs/places';

const HTML = readFileSync(join(process.cwd(), 'src/lib/__tests__/fixtures/sanad/telegram-preview.html'), 'utf8');
const NOW = Date.parse('2026-11-22T10:00:00+02:00'); // Sunday

async function main() {
  const msgs = parseTelegramPreview(HTML, 'Test_Jobs_Eg');
  assert.deepEqual(msgs.map((m) => m.id), ['101', '103', '90'], 'image-only and other-channel messages skipped');
  assert.equal(msgs[0].postedAtMs, Date.parse('2026-11-21T08:00:00Z'), 'exact UTC time from <time datetime>');
  assert.ok(msgs[0].text.includes('jobs@nile-build.test'));
  assert.ok(msgs[1].text.includes('0155 000 0000 & شكراً'), 'entities decoded');
  assert.equal(htmlToText('a<br/>b &amp; c &#39;d&#39; &#x41;'), "a\nb & c 'd' A");
  console.log('✓ preview parsed: text with line breaks, exact time, entities');

  const judge = (i: number) => judgePosting(normalizePosting(telegramMessageToPosting(msgs[i], NOW)), { nowMs: NOW });
  const civil = judge(0);
  assert.equal(civil.posting.roleId, 'eng_civil');
  assert.equal(civil.posting.place.governorate, 'cairo', '«بالقاهرة الجديدة» → Cairo despite the attached ب');
  assert.equal(civil.posting.seniority, 'mid_3_5');
  assert.equal(civil.posting.recipient.applyEmail, 'jobs@nile-build.test');
  assert.equal(civil.freshness.fresh, true, 'posted Saturday → 10 working hours on Sunday 10:00');
  assert.equal(civil.check.disposition, 'email_needs_approval', 'no independent authority yet → the customer approves');
  assert.ok(civil.check.reasons.includes('no_recruitment_authority'));

  const office = judge(1);
  assert.equal(office.posting.roleId, 'eng_technical_office');
  assert.deepEqual([office.check.disposition, office.posting.applyUrl], ['kit', 'https://t.me/Test_Jobs_Eg/103'], 'WhatsApp-apply post → kit pointing to the post');

  const old = judge(2);
  assert.equal(old.freshness.expired, true, 'a post from 1 Oct is past the 10-day maximum');
  console.log('✓ Telegram postings: role, place, seniority, verbatim email, kit for WhatsApp-apply, expiry');

  for (const [t, gov] of [['بالقاهرة', 'cairo'], ['والجيزة', 'giza'], ['بمدينة نصر', 'cairo'], ['للإسكندرية', 'alexandria']] as const) {
    assert.equal(resolvePlace(t).governorate, gov, t);
  }
  assert.equal(resolvePlace('بلال').governorate, null, 'a word starting with ب is not split blindly');
  console.log('✓ places: attached prepositions (ب، و، ل) split off before matching');

  // Fetch against a loopback fake; bad names never reach the network.
  const server = createServer((req, res) => {
    if (req.url === '/s/Test_Jobs_Eg') res.writeHead(200, { 'content-type': 'text/html' }).end(HTML);
    else res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const ok = await fetchTelegramChannel('Test_Jobs_Eg', { baseUrl, nowMs: NOW });
    assert.equal(ok.ok, true);
    assert.equal(ok.messages.length, 2, 'paged intake excludes posts outside the 80-hour lookback');
    const warnings: unknown[][] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => { warnings.push(args); };
    try {
      const empty = await fetchTelegramChannel('Test_Jobs_Eg', {
        fetchImpl: async () => new Response('<div class="changed_markup">PRIVATE_POST_SENTINEL</div>', { status: 200 }),
      });
      assert.equal(empty.ok, true);
      assert.equal(empty.diagnostic, 'empty_preview');
      assert.deepEqual(empty.messages, [], 'changed markup never manufactures messages');
      assert.ok(JSON.stringify(warnings).includes('empty_preview'));
      assert.ok(JSON.stringify(warnings).includes('200'));
      assert.ok(!JSON.stringify(warnings).includes('PRIVATE_POST_SENTINEL'), 'post text never reaches logs');
      console.log('✓ empty_preview: HTTP 200 changed markup returns a safe diagnostic without messages');
    } finally {
      console.warn = originalWarn;
    }
    assert.equal((await fetchTelegramChannel('Missing_Channel', { baseUrl })).error, 'http_error');
    for (const bad of ['../etc', 'a b', 'x', 'ok/../../admin']) assert.equal((await fetchTelegramChannel(bad, { baseUrl })).error, 'bad_channel', bad);
    console.log('✓ fetch: allowlisted channel names only; HTTP errors returned, not thrown');
  } finally {
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
