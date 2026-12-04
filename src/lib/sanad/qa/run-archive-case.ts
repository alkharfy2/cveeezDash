import type { Firestore } from 'firebase-admin/firestore';
import { extractMasterCv } from '../cv/extract-master';
import { extractPopplerText } from '../cv/pdf-poppler';
import { renderMasterPdf, MASTER_REVIEW_MAX_PAGES } from '../cv/render-master';
import { checkCvPdf, presetLabels } from '../cv/pdf-gate';
import { expectedPrintedIdentifiers, expectedPrintedStrings } from '../cv/validate-cv';
import type { TailoredSelection } from '../cv/tailor-code';
import { prepareInboundFile } from '../funnel/cv-input';
import type { CvPart } from '../funnel/types';
import type { ExtractDeps } from '../funnel/extract';
import { sanadLog } from '../redact';
import { archiveGateDebug, archiveTaskHash, redactArchiveMeasurement, type ArchiveMeasurement } from './archive-privacy';
import { ArchiveFileError, downloadArchiveFile } from './archive-files';
import { qaProviders } from './providers';
import { measureTwin } from './run-twin';

export interface ArchivePipeline {
  download: typeof downloadArchiveFile; prepare: typeof prepareInboundFile;
  extract: typeof extractMasterCv; render: typeof renderMasterPdf; gate: typeof checkCvPdf;
}
const productionPipeline: ArchivePipeline = { download: downloadArchiveFile, prepare: prepareInboundFile,
  extract: extractMasterCv, render: renderMasterPdf, gate: checkCvPdf };

/** No persistence/transport deps: the only file reader is a private in-memory byte buffer.
 * extractMasterCv calls the shared prepareCvInput (sourceText:true), exactly as masterServices.buildMaster.
 * The native master is the only review variant that buildMaster produces in this tree; translation needs
 * a separate human-approved flow, so QA never silently translates or approves customer content. */
export async function measureArchiveCase(input: { taskHash: string; oldCvUrls: unknown; publicBase: string;
  extractionDeps: Omit<ExtractDeps, 'readFile'>; models: string[]; twin?: boolean }, pipeline = productionPipeline) {
  const started = Date.now();
  const raw: ArchiveMeasurement = { fileKind: 'unknown', sourcePages: 0, error: 'none', extraction: 'not_run',
    models: input.models, variants: [], verbatimDiagnostics: {},
    timings: { downloadMs: 0, extractMs: 0, renderMs: 0, gateMs: 0, totalMs: 0 } };
  let bytes: Uint8Array | undefined;
  let twin: Awaited<ReturnType<typeof measureTwin>> | { error: 'twin_failed' } | undefined;
  let phase: 'download' | 'extract' | 'render' | 'gate' = 'download';
  async function timed<T>(name: keyof ArchiveMeasurement['timings'], fn: () => Promise<T>): Promise<T> {
    const at = Date.now(); try { return await fn(); } finally { raw.timings[name] += Date.now() - at; }
  }
  try {
    const file = await timed('downloadMs', () => pipeline.download(input.oldCvUrls, input.publicBase));
    bytes = file.bytes; raw.fileKind = file.kind; phase = 'extract'; raw.extraction = 'failed';
    const prepared = await timed('extractMs', () => pipeline.prepare({ bytes: bytes!, mimeType: file.mimeType }));
    raw.sourcePages = prepared.pages ?? 0;
    const parts: CvPart[] = [{ kind: file.kind, fileId: 'qa-memory', text: null, mimeType: file.mimeType,
      bytes: bytes.byteLength, pages: prepared.pages ?? null, inboundId: 'qa-memory', atMs: started }];
    const extracted = await timed('extractMs', () => pipeline.extract({ ...input.extractionDeps,
      readFile: async id => id === 'qa-memory' ? bytes! : null }, parts,
    { dataClass: 'customer', verbatimDiagnostics: raw.verbatimDiagnostics }));
    if (!extracted.ok) raw.error = extracted.error;
    else {
      raw.extraction = 'ok'; raw.master = extracted.master; phase = 'render';
      const master = extracted.master, lang = master.lang === 'en' ? 'en' : 'ar';
      const rendered = await timed('renderMs', () => pipeline.render(master, { lang, years: null, nowMs: started }));
      phase = 'gate';
      const selection = { masterHash: master.hash, masterVersion: master.version, sections: master.sections } as TailoredSelection;
      const gate = await timed('gateMs', () => pipeline.gate(rendered.pdf, { strings: expectedPrintedStrings(master, selection, lang),
        identifiers: expectedPrintedIdentifiers(master, selection, lang), labels: presetLabels(lang), maxPages: MASTER_REVIEW_MAX_PAGES }));
      raw.variants.push({ name: lang === 'en' ? 'master-en' : 'master-ar', gate });
      if (!gate.ok) raw.error = 'gate_failed';
      if (input.twin) {
        // The recorder only ever sees synthetic PDF bytes; real gate diagnostics stay private.
        try { twin = await measureTwin(master, gate, pipeline); }
        catch { twin = { error: 'twin_failed' }; }
      }
    }
  } catch (error) {
    raw.error = error instanceof ArchiveFileError ? error.code : phase === 'render' ? 'render_failed'
      : phase === 'gate' ? 'gate_failed' : 'archive_failed';
  } finally {
    // Input extraction and the gate delete their own private Poppler temp directories.
    bytes?.fill(0); bytes = undefined;
    raw.timings.totalMs = Date.now() - started;
  }
  const result = redactArchiveMeasurement(input.taskHash, raw);
  return { result, debug: archiveGateDebug(raw.variants), ...(twin ? { twin } : {}) };
}

export async function runArchiveCase(db: Firestore, taskId: string, salt: string, twin = false) {
  const taskHash = archiveTaskHash(taskId, salt), models: string[] = [];
  const task = await db.collection('tasks').doc(taskId).get();
  if (!task.exists) {
    const result = redactArchiveMeasurement(taskHash, { fileKind: 'unknown', sourcePages: 0, error: 'not_found', extraction: 'not_run',
      models, variants: [], timings: { downloadMs: 0, extractMs: 0, renderMs: 0, gateMs: 0, totalMs: 0 } });
    sanadLog.info('qa', 'archive_complete', result);
    return { result, debug: [] };
  }
  const providers = qaProviders(db, process.env, model => { models.push(model); });
  const measured = await measureArchiveCase({ taskHash, oldCvUrls: task.data()?.oldCvUrls,
    publicBase: process.env.NEXT_PUBLIC_R2_PUBLIC_URL?.trim() ?? '',
    extractionDeps: { providers, env: process.env,
      pdfSourceText: bytes => extractPopplerText(bytes, { env: process.env }) }, models, twin });
  sanadLog.info('qa', 'archive_complete', measured.result);
  return measured;
}
