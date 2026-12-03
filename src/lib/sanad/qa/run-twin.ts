import { renderMasterPdf, MASTER_REVIEW_MAX_PAGES } from '../cv/render-master';
import { checkCvPdf, presetLabels, type PdfGateResult } from '../cv/pdf-gate';
import { expectedPrintedIdentifiers, expectedPrintedStrings } from '../cv/validate-cv';
import type { TailoredSelection } from '../cv/tailor-code';
import type { MasterCv } from '../cv/types';
import { structuralTwin } from './structural-twin';
import { capturePoppler } from './capture-poppler';

export async function measureTwin(source: MasterCv, real: PdfGateResult,
  deps = { render: renderMasterPdf, gate: checkCvPdf }) {
  const realCodes = [...new Set(real.problems)].sort();
  for (let tried = 1; tried <= 5; tried++) {
    try {
      const master = structuralTwin(source), lang = source.lang === 'en' ? 'en' : 'ar';
      const selection = { masterHash: master.hash, masterVersion: master.version, sections: master.sections } as TailoredSelection;
      const rendered = await deps.render(master, { lang, years: null, nowMs: 0 });
      const capture = capturePoppler();
      const gate = await deps.gate(rendered.pdf, { strings: expectedPrintedStrings(master, selection, lang),
        identifiers: expectedPrintedIdentifiers(master, selection, lang), labels: presetLabels(lang), maxPages: MASTER_REVIEW_MAX_PAGES },
      { poppler: capture.runner });
      const twinCodes = [...new Set(gate.problems)].sort();
      const reproduced = !real.ok && !gate.ok && JSON.stringify(realCodes) === JSON.stringify(twinCodes);
      if (reproduced || real.ok || tried === 5) return {
        tried, reproduced, realCodes, twinCodes, master, pdfBase64: Buffer.from(rendered.pdf).toString('base64'), popplerCalls: capture.calls,
      };
    } catch {
      return { error: 'twin_failed' as const, tried, reproduced: false, realCodes };
    }
  }
  throw new Error('twin_failed');
}
