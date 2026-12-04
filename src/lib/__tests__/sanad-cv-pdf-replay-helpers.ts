import assert from 'node:assert/strict';
import type { PdfExpectation, PopplerRunner } from '../sanad/cv/pdf-gate';
import type { MasterCv } from '../sanad/cv/types';
import type { TailoredSelection } from '../sanad/cv/tailor-code';
import { expectedPrintedStrings, expectedPrintedIdentifiers } from '../sanad/cv/validate-cv';
import { presetLabels } from '../sanad/cv/labels';
import { MASTER_REVIEW_MAX_PAGES, maxPagesFor } from '../sanad/cv/render-master';

export interface CapturedCall { file: string; args: string[]; stdout: string; stderr: string }
export interface FuzzCapture {
  id: string; master: MasterCv; selection: TailoredSelection; expectation: PdfExpectation;
  calls: CapturedCall[]; recordedProblems: string[]; expectedProblems: string[]; shapes: string[];
}
export const binaryName = (file: string): string => file.split(/[\\/]/u).at(-1)!.replace(/\.exe$/iu, '');
export function replayPoppler(calls: CapturedCall[]) {
  const seen = new Set<number>();
  const runner: PopplerRunner = async (file, args) => {
    const name = binaryName(file);
    const normalized = args.map((arg,i) => (name === 'pdfinfo' && i === 0)
      || (name === 'pdftotext' && args[0] === '-enc' && i === 2) ? '<pdf>' : arg);
    const index = calls.findIndex(call => binaryName(call.file) === name && JSON.stringify(call.args) === JSON.stringify(normalized));
    assert(index >= 0, `Uncaptured Poppler call: ${name} ${JSON.stringify(normalized)}`);
    assert(!seen.has(index), 'Captured Poppler call repeated');
    seen.add(index);
    return {stdout:calls[index].stdout,stderr:calls[index].stderr};
  };
  return {runner, seen};
}
export function captureExpectation(master: MasterCv, selection: TailoredSelection, variant: string, atMs: number): PdfExpectation {
  return { strings:expectedPrintedStrings(master,selection,selection.lang),
    identifiers:expectedPrintedIdentifiers(master,selection,selection.lang), labels:presetLabels(selection.lang),
    maxPages:variant === 'tailored' ? maxPagesFor(selection.years ?? null,master,atMs) : MASTER_REVIEW_MAX_PAGES };
}
