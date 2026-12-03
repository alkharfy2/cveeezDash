import './sanad-test-guard';
import assert from 'node:assert/strict';
import { startingMaster } from '../sanad/qa/correction-corpus';
import { archiveTaskHash, redactArchiveMeasurement, type ArchiveMeasurement } from '../sanad/qa/archive-privacy';
import { measureArchiveCase, type ArchivePipeline } from '../sanad/qa/run-archive-case';
import { downloadArchiveFile, ownTaskFileUrl, selectArchiveCandidates } from '../sanad/qa/archive-files';
import type { PdfGateResult } from '../sanad/cv/pdf-gate';
import { sanadLog } from '../sanad/redact';
import { finishMaster, validateMaster } from '../sanad/cv/master';

async function main() {
  const personal = ['Private Customer Name', 'private.customer@example.com', '01012345678',
    'https://files.example/old_cv/private-customer.pdf', 'private-task-id'];
  const master = startingMaster('engineer');
  master.clauses[0].text = personal[0];
  master.clauses.find(c => c.kind === 'email')!.text = personal[1];
  master.clauses.find(c => c.kind === 'phone')!.text = personal[2];
  master.clauses.find(c => c.kind === 'skill')!.verbatim = false;
  const engine = { ok: false, pages: 2, problems: ['missing_text' as const], missing: personal, extra: personal,
    minFontPt: 10, warnings: [] };
  const gate: PdfGateResult = { ...engine, problems: ['pdfjs:missing_text', 'poppler:split_words'], disagreement: true,
    engines: { pdfjs: engine, poppler: { ok: false, pages: 2, problems: ['split_words'], missing: personal,
      extra: personal, engine: 'poppler', version: personal[0] } } };
  const raw: ArchiveMeasurement = { fileKind: 'pdf', sourcePages: 2, master, extraction: 'ok', error: 'gate_failed',
    models: ['gemini-3.6-flash', personal[0]], variants: [{ name: 'master-en', gate }],
    timings: { downloadMs: 1, extractMs: 2, renderMs: 3, gateMs: 4, totalMs: 10 } };
  Object.assign(raw, { taskId: personal[4], url: personal[3], errorMessage: personal.join(' '), name: personal[0] });
  const hash = archiveTaskHash(personal[4], 'private-test-salt');
  assert.notEqual(hash, archiveTaskHash(personal[4], 'other-salt'));
  assert.throws(() => archiveTaskHash('id', ''));
  const redacted = redactArchiveMeasurement(hash, raw);
  const logs: string[] = [], original = console.log;
  try { console.log = (...args: unknown[]) => { logs.push(args.join(' ')); }; sanadLog.info('qa', 'archive_complete', redacted); }
  finally { console.log = original; }
  for (const text of personal) {
    assert(!JSON.stringify(redacted).includes(text));
    assert(!logs.join('').includes(text));
  }
  assert.equal(redacted.sections.skills.verbatimFailures, 1);
  assert.equal(redacted.sections.skills.verbatimFailureReasons.unknown_reason, 1);
  const skill = master.clauses.find(c => c.kind === 'skill')!;
  raw.verbatimDiagnostics = {};
  Object.assign(raw.verbatimDiagnostics, {
    [skill.id]: ['not_in_source', 'not_in_source', 'conflicting_row', personal[0]],
    [master.sections.name!]: ['only_visual_order', 'line_wrap', personal[1]],
    [personal[2]]: [personal[3]],
  });
  const withReasons = redactArchiveMeasurement(hash, raw);
  assert.deepEqual(withReasons.sections.skills.verbatimFailureReasons, { not_in_source: 1, conflicting_row: 1 });
  assert.deepEqual(withReasons.sections.name.verbatimRecoveryReasons, { only_visual_order: 1, line_wrap: 1 });
  assert.deepEqual(withReasons.sections.name.verbatimFailureReasons, {});
  assert.deepEqual(withReasons.sections.skills.verbatimRecoveryReasons, {});
  try { console.log = (...args: unknown[]) => { logs.push(args.join(' ')); }; sanadLog.info('qa', 'archive_complete', withReasons); }
  finally { console.log = original; }
  for (const text of personal) {
    assert(!JSON.stringify(withReasons).includes(text), 'diagnostics allowlist excludes text/unknown keys');
    assert(!logs.join('').includes(text), 'diagnostics logs contain counts/codes only');
  }
  assert.equal(redacted.variants[0].gate.missingCount, personal.length);
  assert.equal(redacted.variants[0].gate.problems['poppler:split_words'], 1);
  console.log('✓ archive projection and sanadLog contain codes/counts only; personal pipeline fields and diagnostics are removed');

  const bytes = new Uint8Array([1, 2, 3]); const calls: string[] = [];
  const pipeline: ArchivePipeline = {
    download: async () => { calls.push('download'); return { kind: 'pdf', mimeType: 'application/pdf', bytes }; },
    prepare: async () => { calls.push('prepare'); return { kind: 'pdf', pages: 2 }; },
    extract: async (deps, parts, opts) => {
      calls.push('extract'); assert.equal(opts.dataClass, 'customer');
      assert(opts.verbatimDiagnostics);
      opts.verbatimDiagnostics[skill.id] = ['grouping_window'];
      assert.deepEqual(await deps.readFile(parts[0].fileId!), bytes);
      assert.equal(await deps.readFile('customer-file'), null);
      return { ok: true, master };
    },
    render: async () => { calls.push('render'); return { pdf: Buffer.from([4]), pages: 2, squeezed: false, overPageLimit: false }; },
    gate: async () => { calls.push('gate'); return gate; },
  };
  const measured = await measureArchiveCase({ taskHash: hash, oldCvUrls: [personal[3]], publicBase: 'https://files.example',
    extractionDeps: { providers: [] }, models: [] }, pipeline);
  assert.deepEqual(calls, ['download', 'prepare', 'extract', 'render', 'gate']);
  assert.deepEqual([...bytes], [0, 0, 0]);
  assert.equal(measured.result.error, 'gate_failed');
  assert.deepEqual(measured.result.sections.skills.verbatimFailureReasons, { grouping_window: 1 });
  assert.equal(measured.debug[0].missing[0], personal[0]);
  for (const text of personal) assert(!JSON.stringify(measured.result).includes(text));
  const failed = await measureArchiveCase({ taskHash: hash, oldCvUrls: [], publicBase: '', extractionDeps: { providers: [] }, models: [] },
    { ...pipeline, download: async () => { throw new Error(personal.join(' ')); } });
  assert.equal(failed.result.error, 'archive_failed');
  for (const text of personal) assert(!JSON.stringify(failed).includes(text));
  console.log('✓ fake archive pipeline: real orchestration order, isolated memory reader, finally zeroing, secret diagnostics separated, errors redacted');

  finishMaster(master);
  let renders = 0, gates = 0;
  const twinMeasured = await measureArchiveCase({ taskHash: hash, oldCvUrls: [personal[3]], publicBase: 'https://files.example',
    extractionDeps: { providers: [] }, models: [], twin: true }, {
    ...pipeline,
    render: async cv => {
      if (++renders > 1) {
        assert.deepEqual(validateMaster(cv), []);
        for (const value of personal) assert(!JSON.stringify(cv).includes(value));
      }
      return { pdf: Buffer.from('synthetic-test-pdf'), pages: 2, squeezed: false, overPageLimit: false };
    },
    gate: async (_pdf, _expect, opts) => {
      gates++;
      assert.equal(typeof opts?.poppler, gates === 1 ? 'undefined' : 'function');
      return gate;
    },
  });
  assert(twinMeasured.twin && 'master' in twinMeasured.twin);
  assert.equal(twinMeasured.twin.tried, 1); assert.equal(twinMeasured.twin.reproduced, true);
  assert.equal(renders, 2); assert.equal(gates, 2);
  for (const value of personal) assert(!JSON.stringify(twinMeasured.twin).includes(value));
  assert(!JSON.stringify(twinMeasured.result).includes('pdfBase64'));
  assert(!JSON.stringify(twinMeasured.result).includes('popplerCalls'));
  console.log('✓ archive twin orchestration keeps real gate uncaptured, captures synthetic gate only, stops on reproduction and separates artifacts from stored measurements');

  const base = 'https://bucket.example/files';
  assert(ownTaskFileUrl(base + '/old_cv/a.pdf', base));
  for (const url of ['http://bucket.example/files/a.pdf', 'https://bucket.example.evil/files/a.pdf',
    'https://bucket.example@evil/files/a.pdf', 'https://bucket.example/files/../secret', 'https://127.0.0.1/a.pdf']) assert(!ownTaskFileUrl(url, base));
  let fetched = 0;
  const fakeFetch: typeof fetch = async (_url, opts) => {
    fetched++; assert.equal(opts?.redirect, 'error'); assert.equal(opts.cache, 'no-store');
    return new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'application/pdf' } });
  };
  const file = await downloadArchiveFile(['https://evil.example/a.pdf', base + '/old_cv/a.pdf'], base, fakeFetch);
  assert.equal(file.kind, 'pdf'); assert.equal(fetched, 1);
  await assert.rejects(downloadArchiveFile([base + '/large.pdf'], base, async () => new Response(
    new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(5 * 1024 * 1024 + 1)); controller.close(); } }),
    { headers: { 'Content-Type': 'application/pdf' } })), /file_too_large/);
  await assert.rejects(downloadArchiveFile([base + '/cv.docx'], base, async () => new Response('ignored', {
    headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' } })), /no_supported_file/);
  const tasks = Array.from({ length: 40 }, (_, i) => ({ id: `task-${i}`, data: {
    ...(i % 2 ? { language: 'English' } : { services: [{ language: 'عربي' }] }),
    oldCvUrls: [base + `/old_cv/${i}.${i < 4 ? 'png' : 'pdf'}`] } }));
  const selected = selectArchiveCandidates(tasks);
  assert.equal(selected.length, 20);
  assert.equal(selected.filter(id => Number(id.split('-')[1]) % 2 === 0).length, 10);
  assert.deepEqual(selected, selectArchiveCandidates(tasks));
  assert(selected.every(id => Number(id.split('-')[1]) >= 4));
  console.log('✓ task-file download: own bucket only, redirects rejected, stream capped, unsupported DOCX excluded; candidates deterministic, PDF preferred, 10 Arabic + 10 English');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
