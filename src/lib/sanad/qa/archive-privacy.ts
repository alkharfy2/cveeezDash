import { createHmac } from 'node:crypto';
import type { MasterCv } from '../cv/types';
import type { PdfGateResult } from '../cv/pdf-gate';
import { clauseSlots } from '../cv/structure';
import { VERBATIM_FAILURE_CODES, VERBATIM_RECOVERY_CODES, type VerbatimDiagnostics } from '../cv/verbatim';

export const ARCHIVE_ERRORS = ['none', 'not_found', 'no_supported_file', 'download_failed', 'file_too_large',
  'ambiguous_target', 'precheck', 'not_cv', 'unreadable', 'invalid_output', 'unavailable', 'budget_exhausted', 'no_provider',
  'render_failed', 'gate_failed', 'archive_failed', 'disabled'] as const;
export type ArchiveError = typeof ARCHIVE_ERRORS[number];
export type ArchiveFileKind = 'pdf' | 'image' | 'unknown';
export type RenderVariant = 'master-ar' | 'master-en';
const gateCodes = new Set(['too_many_pages', 'missing_text', 'extra_text', 'replacement_char', 'font_too_small',
  'clipped', 'unreadable', 'presentation_forms', 'split_words', 'engine_error', 'engine_disagreement', 'page_count_mismatch']);
const safeGateCode = (code: string) => gateCodes.has(code.replace(/^(pdfjs|poppler):/, '')) ? code : 'unknown';
const count = (n: number) => Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
export function archiveTaskHash(taskId: string, salt: string): string {
  if (!salt.trim()) throw new Error('qa_salt_missing');
  return createHmac('sha256', salt).update('sanad.qa.archive\0').update(taskId).digest('hex');
}
export interface ArchiveMeasurement {
  fileKind: ArchiveFileKind; sourcePages: number; master?: MasterCv;
  verbatimDiagnostics?: VerbatimDiagnostics;
  error: ArchiveError; extraction: 'ok' | 'failed' | 'not_run'; models: string[];
  variants: { name: RenderVariant; gate: PdfGateResult }[];
  timings: { downloadMs: number; extractMs: number; renderMs: number; gateMs: number; totalMs: number };
}
function gateSummary(gate: PdfGateResult) {
  const problems: Record<string, number> = {};
  for (const code of gate.problems) { const safe = safeGateCode(code); problems[safe] = (problems[safe] ?? 0) + 1; }
  return { ok: gate.ok === true, pages: count(gate.pages), problems,
    missingCount: count(gate.missing.length), extraCount: count(gate.extra.length),
    engines: {
      pdfjs: { missingCount: count(gate.engines.pdfjs.missing.length), extraCount: count(gate.engines.pdfjs.extra.length) },
      poppler: { missingCount: count(gate.engines.poppler.missing.length), extraCount: count(gate.engines.poppler.extra.length) },
    } };
}
/** An allowlist projection, never a spread of pipeline/model output. Also used verbatim for logs/storage. */
export function redactArchiveMeasurement(taskHash: string, input: ArchiveMeasurement) {
  const emptySection = () => ({ clauses: 0, verbatimFailures: 0, verbatimUnknown: 0,
    verbatimFailureReasons: {} as Record<string, number>, verbatimRecoveryReasons: {} as Record<string, number> });
  const sections: Record<string, ReturnType<typeof emptySection>> = {};
  if (input.master) for (const section of ['name', 'headline', 'summary', 'contact', 'experiences', 'education',
    'certifications', 'courses', 'activities', 'skills', 'languages', 'projects']) {
    sections[section] = emptySection();
  }
  if (input.master) for (const slot of clauseSlots(structuredClone(input.master.sections))) {
    const section = slot.section.split('.')[0];
    const entry = sections[section] ??= emptySection();
    for (const id of slot.ids) {
      const clause = input.master.clauses.find(c => c.id === id);
      if (clause) {
        entry.clauses++;
        const reasons = input.verbatimDiagnostics?.[id] ?? [];
        if (clause.verbatim === false) {
          entry.verbatimFailures++;
          const safe = VERBATIM_FAILURE_CODES.filter(code => reasons.includes(code));
          for (const code of safe.length ? safe : ['unknown_reason'])
            entry.verbatimFailureReasons[code] = (entry.verbatimFailureReasons[code] ?? 0) + 1;
        }
        if (clause.verbatim === true) for (const code of VERBATIM_RECOVERY_CODES.filter(code => reasons.includes(code)))
          entry.verbatimRecoveryReasons[code] = (entry.verbatimRecoveryReasons[code] ?? 0) + 1;
        if (clause.verbatim === null) entry.verbatimUnknown++;
      }
    }
  }
  const error = ARCHIVE_ERRORS.includes(input.error) ? input.error : 'archive_failed';
  return { kind: 'archive' as const, taskHash: /^[a-f0-9]{64}$/.test(taskHash) ? taskHash : 'invalid_hash',
    fileKind: (['pdf', 'image'] as string[]).includes(input.fileKind) ? input.fileKind : 'unknown',
    sourcePages: count(input.sourcePages), language: input.master && ['ar', 'en', 'mixed'].includes(input.master.lang) ? input.master.lang : 'unknown',
    extraction: ['ok', 'failed', 'not_run'].includes(input.extraction) ? input.extraction : 'failed', error,
    sections, variants: input.variants.filter(v => ['master-ar', 'master-en'].includes(v.name)).map(v => ({ name: v.name, gate: gateSummary(v.gate) })),
    // Provider model identifiers only; exception messages and model JSON can never enter this field.
    models: [...new Set(input.models.map(m => /^(?:gemini-(?:[0-9]+\.[0-9]+-(?:flash|pro)(?:-[0-9]+)?|flash-latest|pro-latest)|claude-(?:sonnet|haiku|opus)-[0-9-]+)$/.test(m) ? m : 'unknown'))],
    timings: { downloadMs: count(input.timings.downloadMs), extractMs: count(input.timings.extractMs),
      renderMs: count(input.timings.renderMs), gateMs: count(input.timings.gateMs), totalMs: count(input.timings.totalMs) } };
}
/** ONLY the secret-authenticated single-case response may contain this; never persist or log it. */
export function archiveGateDebug(variants: ArchiveMeasurement['variants']) {
  return variants.map(v => ({ name: v.name, missing: v.gate.missing, extra: v.gate.extra,
    engines: { pdfjs: { missing: v.gate.engines.pdfjs.missing, extra: v.gate.engines.pdfjs.extra },
      poppler: { missing: v.gate.engines.poppler.missing, extra: v.gate.engines.poppler.extra } } }));
}
