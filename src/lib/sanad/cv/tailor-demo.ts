/** Admin preview only. No file upload, customer record, send, or approval writes. */
import { MASTER_CV_FIXTURES } from './fixtures';
import { JOB_POST_FIXTURES } from './fixtures-posts';
import { fixtureMaster, isFixtureMaster } from './fixture-master';
import { BRIEF_VERSION, checkedInstructions, jobKeywords, jobTextHash, type JobBrief } from './job-brief';
import { tailorFromMaster, trimForPages } from './tailor-code';
import { jobCoverage } from './coverage';
import { runModelLayer, MODEL_LAYER_PROMPT_VERSION, type ModelLayerDeps } from './model-layer';
import { attachModelPieces, eligibleBulletIds, type ModelPiece } from './model-piece';
import { renderTailoredPdf, maxPagesFor } from './render-master';
import { checkCvPdf, presetLabels, type PdfGateResult } from './pdf-gate';
import { validateTailoredCv, expectedPrintedStrings } from './validate-cv';
import { validateComposed, type ValidationResult } from './validate';
import { composeEmail, compositionLanguage } from './email';
import { composeKit } from './kit';
import { answerRequestedFields, requestedAnswerValues } from './requested';
import type { ComposedText } from './segments';
import { withoutBasis } from './types';

export function fixtureBrief(post: (typeof JOB_POST_FIXTURES)[number]): JobBrief {
  const flags = new Set<JobBrief['flags'][number]>();
  const instructions = checkedInstructions(post.golden, post.description, flags);
  const roleIds = post.roleId ? [post.roleId] : [];
  return { postingId: post.id, textHash: jobTextHash(post.description), briefVersion: BRIEF_VERSION, parseVersion: 'fixture-golden',
    language: post.golden.language, title: post.title, employerName: post.confidential ? null : post.employerName,
    confidential: post.confidential, roleIds, track: post.track, ...instructions,
    keywords: jobKeywords(post.title, post.description, roleIds), parseOk: true, flags: [...flags] };
}
/** Stable weighted relevance from the code selector, never a model's assessment. */
export function exitGatePairs() {
  return MASTER_CV_FIXTURES.flatMap(fixture => {
    const master = fixtureMaster(fixture);
    return JOB_POST_FIXTURES.map(post => {
      const selection = tailorFromMaster(master, fixtureBrief(post), { years: fixture.years });
      return { fixtureId: fixture.id, postId: post.id, score: Object.values(selection.relevance).reduce((a, b) => a + b, 0) };
    }).sort((a, b) => b.score - a.score || a.postId.localeCompare(b.postId)).slice(0, 2);
  });
}
export interface PieceDecision { status: 'used' | 'fell_back'; violations: string[] }
export function pieceDecisions(selection: ReturnType<typeof tailorFromMaster>, error?: string): Record<string, PieceDecision> {
  const generated = selection.generated;
  const entries: [string, ModelPiece | null | undefined][] = [['summary', generated?.summary], ['whyMe', generated?.whyMe],
    ...[...new Set([...eligibleBulletIds(selection), ...Object.keys(generated?.bullets ?? {})])]
      .map(id => [`bullet:${id}`, generated?.bullets[id]] as [string, ModelPiece | undefined])];
  return Object.fromEntries(entries.map(([key, piece]) => [key, { status: piece?.ok ? 'used' : 'fell_back',
    violations: piece?.violations.length ? piece.violations : piece ? [] : [error ?? 'not_proposed'] }]));
}
export async function buildTailorDemo(deps: ModelLayerDeps & {
  render?: typeof renderTailoredPdf; gate?: typeof checkCvPdf;
}, input: { fixtureId: string; brief: JobBrief; postText: string; modelLayer: boolean; nowMs: number }) {
  const fixture = MASTER_CV_FIXTURES.find(f => f.id === input.fixtureId);
  if (!fixture) throw new Error('invalid_fixture');
  const master = fixtureMaster(fixture);
  // Explicit public exception is never based on a caller-provided flag or ID alone.
  if (!isFixtureMaster(master)) throw new Error('public_master_refused');
  const { brief, nowMs } = input, years = fixture.years;
  let selection = tailorFromMaster(master, brief, { years });
  const before = jobCoverage(master, master.sections, brief);
  const model = await runModelLayer({ ...deps, dataClass: 'public', modelLayerEnabled: input.modelLayer },
    { master, selection, brief, lang: selection.lang });
  selection = attachModelPieces(selection, { ...model, promptVersion: MODEL_LAYER_PROMPT_VERSION }, master, brief);
  const warnings: string[] = [...brief.flags];
  if (selection.needsTranslation.length || selection.lang !== compositionLanguage(brief)) warnings.push('needs_translation');
  let pdfBase64: string | null = null, gate: PdfGateResult | null = null, pageCount: number | null = null;
  try {
    for (let attempt = 0; attempt <= 3; attempt++) {
      const rendered = await (deps.render ?? renderTailoredPdf)(master, selection, { years, nowMs });
      gate = await (deps.gate ?? checkCvPdf)(Uint8Array.from(rendered.pdf), { strings: expectedPrintedStrings(master, selection, selection.lang),
        labels: presetLabels(selection.lang), maxPages: maxPagesFor(years, master, nowMs) });
      pageCount = gate.pages;
      if (rendered.pdf.byteLength <= 300_000) pdfBase64 = Buffer.from(rendered.pdf).toString('base64');
      else { pdfBase64 = null; warnings.push('pdf_too_large'); }
      if (gate.pages <= maxPagesFor(years, master, nowMs) || attempt === 3) break;
      selection = trimForPages(selection, master, 'one_step');
      selection = attachModelPieces(selection, selection.generated!, master, brief);
    }
    warnings.push(...(gate?.warnings ?? []));
  } catch { warnings.push('pdf_render_failed'); }
  const compositionInput = { master, selection, brief, years, variantSeed: `${fixture.id}:${brief.postingId}` };
  // Synthetic onboarding answers are visibly tagged as answers in both texts.
  const answers = { noticePeriod: 'one_month' as const }, masterAnswers = {
    expected_salary: { text: '15000', atMs: nowMs, inboundId: 'fixture' }, current_salary: { text: '12000', atMs: nowMs, inboundId: 'fixture' } };
  const ctx = { answers, masterAnswers, lang: compositionLanguage(brief) };
  const emailResult = composeEmail({ ...compositionInput, answers, masterAnswers });
  const email = 'blocked' in emailResult ? null : emailResult;
  if ('blocked' in emailResult) warnings.push(emailResult.blocked);
  let kit: ReturnType<typeof composeKit> | null = null;
  try { kit = composeKit(compositionInput); } catch { warnings.push('kit_language_unavailable'); }
  const validateText = (composed: ComposedText) => validateComposed({ composed, master, selection, brief, postText: input.postText,
    answers: requestedAnswerValues(ctx), years });
  const validation: Record<string, ValidationResult> = { cv: validateTailoredCv({ master, selection, lang: selection.lang }) };
  if (email) { validation.subject = validateText(email.subject); validation.body = validateText(email.body); }
  if (kit) validation.kit = validateText(kit.cover);
  const needsAnswer = answerRequestedFields(brief, ctx).needsAnswer;
  return { fixtureId: fixture.id, fixtureLabel: fixture.golden.name ?? fixture.id, postId: brief.postingId, postTitle: brief.title,
    master: { hash: master.hash, clauses: master.clauses.map(withoutBasis) }, pdfBase64, email, kit, pageCount, gate, validation,
    ok: brief.parseOk && Object.values(validation).every(v => v.ok) && gate?.ok === true && !!pdfBase64 && !!email && !!kit && !warnings.includes('needs_translation') && !needsAnswer.length,
    coverage: { before, after: jobCoverage(master, selection.sections, brief, { lang: selection.lang, generated: selection.generated }) },
    model: { ...model, decisions: pieceDecisions(selection, model.error) }, needsAnswer, warnings: [...new Set(warnings)] };
}
export type TailorDemoResult = Awaited<ReturnType<typeof buildTailorDemo>>;
