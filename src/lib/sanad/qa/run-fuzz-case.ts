import { checkCvPdf, presetLabels } from '../cv/pdf-gate';
import { renderMasterPdf, renderTailoredPdf, MASTER_REVIEW_MAX_PAGES, maxPagesFor } from '../cv/render-master';
import { tailorFromMaster, type TailoredSelection } from '../cv/tailor-code';
import { expectedPrintedIdentifiers, expectedPrintedStrings } from '../cv/validate-cv';
import { capturePoppler } from './capture-poppler';
import { FUZZ_GENERATOR_VERSION, generateFuzzCase } from './fuzz-generator';

const production = { renderMaster: renderMasterPdf, renderTailored: renderTailoredPdf, gate: checkCvPdf };
export async function runFuzzCase(seed: number, index: number, deps = production) {
  const { master, brief, lang } = generateFuzzCase(seed, index);
  const tailored = tailorFromMaster(master, brief, { years: 10 });
  const full = { masterHash: master.hash, masterVersion: master.version, sections: master.sections, lang } as TailoredSelection;
  const variants = [];
  for (const name of ['master', 'tailored'] as const) {
    const selection = name === 'master' ? full : tailored;
    const capture = capturePoppler();
    let pdfBase64: string | undefined;
    try {
      const rendered = name === 'master' ? await deps.renderMaster(master, { lang, years: null, nowMs: 0 })
        : await deps.renderTailored(master, selection, { years: 10, nowMs: 0 });
      pdfBase64 = Buffer.from(rendered.pdf).toString('base64');
      const gate = await deps.gate(rendered.pdf, { strings: expectedPrintedStrings(master, selection, selection.lang),
        identifiers: expectedPrintedIdentifiers(master, selection, selection.lang), labels: presetLabels(selection.lang),
        maxPages: name === 'master' ? MASTER_REVIEW_MAX_PAGES : maxPagesFor(10, master, 0) }, { poppler: capture.runner });
      variants.push({ name, ok: gate.ok, problemCodes: gate.problems,
        ...(!gate.ok ? { pdfBase64, popplerCalls: capture.calls, selection } : {}) });
    } catch {
      // Synthetic exceptions still use fixed codes, never exception objects or messages.
      variants.push({ name, ok: false, problemCodes: [pdfBase64 ? 'gate_failed' : 'render_failed'],
        ...(pdfBase64 ? { pdfBase64 } : {}), popplerCalls: capture.calls, selection });
    }
  }
  const ok = variants.every(v => v.ok);
  return { kind: 'fuzz' as const, seed, index, generatorVersion: FUZZ_GENERATOR_VERSION, ok,
    problemCodes: [...new Set(variants.flatMap(v => v.problemCodes))], variants, ...(!ok ? { master } : {}) };
}

/** Explicit storage projection: no synthetic artifacts, selections or Poppler output. */
export function fuzzMeasurement(result: Awaited<ReturnType<typeof runFuzzCase>>) {
  return { kind: 'fuzz', seed: result.seed, index: result.index, ok: result.ok, problemCodes: result.problemCodes,
    variants: result.variants.map(v => ({ name: v.name, ok: v.ok, problemCodes: v.problemCodes })) };
}
