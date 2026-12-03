import type { MasterCv, YearMonth } from './types';
import { selectionToCvV2 } from './selection-to-cv';
import type { TailoredSelection } from './tailor-code';
import type { ApprovedTranslations } from './segments';
export { printedFields, MASTER_PRESET } from './selection-to-cv';
export type { PrintedField } from './selection-to-cv';
/** Full master for customer review; application CVs retain maxPagesFor. */
export const MASTER_REVIEW_MAX_PAGES = 3;

type MapOptions = { lang: 'ar' | 'en'; years: number | null };
export function masterToCvV2(master: MasterCv, opts: MapOptions) {
  return selectionToCvV2(master, master.sections, opts.lang);
}
function monthIndex(value: YearMonth): number {
  const [year, month] = value.split('-').map(Number); return year * 12 + Math.max(1, month) - 1;
}
/** Non-overlapping elapsed months; year-only dates use January, open spans use the supplied UTC month. */
export function maxPagesFor(years: number | null, master: MasterCv, nowMs: number): 1 | 2 {
  if (years !== null && Number.isFinite(years) && years >= 0) return years <= 5 ? 1 : 2;
  const now = new Date(nowMs), current = now.getUTCFullYear() * 12 + now.getUTCMonth();
  const ranges = master.sections.experiences.flatMap(x => {
    if (!x.start || !x.end) return [];
    const start = monthIndex(x.start), end = x.end === 'present' ? current : monthIndex(x.end);
    return end > start ? [[start, end]] : [];
  }).sort((a, b) => a[0] - b[0]);
  let months = 0, through = -Infinity;
  for (const [start, end] of ranges) { months += Math.max(0, end - Math.max(start, through)); through = Math.max(through, end); }
  return months / 12 > 5 ? 2 : 1;
}
let tail: Promise<void> = Promise.resolve();
/** One Sanad Chromium at a time, including after a render failure. Renderer/global 2-slot cap is untouched. */
export async function renderMasterPdf(master: MasterCv, opts: MapOptions & { nowMs: number }) {
  const mapping = masterToCvV2(master, opts);
  return renderMappedPdf(mapping, opts.lang, MASTER_REVIEW_MAX_PAGES);
}
/** Master and tailored renders share this exact mutex and renderer path. */
async function renderMappedPdf(mapping: ReturnType<typeof selectionToCvV2>, lang: 'ar' | 'en', maxPages: 1 | 2 | 3) {
  const previous = tail; let release!: () => void;
  tail = new Promise<void>(resolve => { release = resolve; });
  await previous;
  try {
    const { renderSanadCvPdf } = await import('./render-pdf');
    const result = await renderSanadCvPdf({ ...mapping, language: lang });
    return { ...result, overPageLimit: result.pages > maxPages };
  } finally { release(); }
}

/** I-T4 may supply years/clock from the approved profile for the application page rule. */
export async function renderTailoredPdf(master: MasterCv, selection: TailoredSelection,
  opts: { years: number | null; nowMs: number; approvedTranslations?: ApprovedTranslations } = { years: selection.years ?? null, nowMs: Date.now() }) {
  if (selection.masterHash !== master.hash || selection.masterVersion !== master.version) throw new Error('Stale selection');
  const mapping = selectionToCvV2(master, selection.sections, selection.lang,
    { certificationsBeforeEducation: selection.certificationsBeforeEducation, generated: selection.generated, approvedTranslations: opts.approvedTranslations });
  return renderMappedPdf(mapping, selection.lang, maxPagesFor(opts.years, master, opts.nowMs));
}
