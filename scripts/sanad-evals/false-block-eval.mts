import type { Firestore } from 'firebase-admin/firestore';
import * as fixtureModule from '../../src/lib/sanad/cv/fixtures.js';
import * as postModule from '../../src/lib/sanad/cv/fixtures-posts.js';
import * as masterModule from '../../src/lib/sanad/cv/fixture-master.js';
import * as demoModule from '../../src/lib/sanad/cv/tailor-demo.js';
import * as codeModule from '../../src/lib/sanad/cv/tailor-code.js';
import * as translationModule from '../../src/lib/sanad/cv/translate.js';
import * as cvValidatorModule from '../../src/lib/sanad/cv/validate-cv.js';
import * as emailModule from '../../src/lib/sanad/cv/email.js';
import * as kitModule from '../../src/lib/sanad/cv/kit.js';
import * as validatorModule from '../../src/lib/sanad/cv/validate.js';
import type { ApprovedTranslations } from '../../src/lib/sanad/cv/segments.js';
import type { SanadLlmProvider } from '../../src/lib/sanad/llm/types.js';
import { appModule, isMain, runEvaluation, type EvalRuntime } from './runner.mjs';
const { ARABIC_EVAL_FIXTURES } = appModule(fixtureModule), { JOB_POST_FIXTURES } = appModule(postModule);
const { fixtureMaster } = appModule(masterModule), { fixtureBrief } = appModule(demoModule), { tailorFromMaster } = appModule(codeModule);
const { translateMasterClauses } = appModule(translationModule), { validateTailoredCv } = appModule(cvValidatorModule);
const { composeEmail } = appModule(emailModule), { composeKit } = appModule(kitModule), { validateComposed } = appModule(validatorModule);

export function scoreFalseBlocks(rows: { blocked: boolean }[]) {
  const blocked = rows.filter(r => r.blocked).length, rate = rows.length ? blocked / rows.length : 1;
  return { pairs: rows.length, blocked, falseBlockRate: rate, target: .1, passed: rows.length === 30 && rate <= .1,
    scope: 'Mechanical translation checks and final CV/email/kit validator, assuming a bilingual reviewer confirms faithful translation. No approval is persisted; real translations still require human review.' };
}
export async function evaluateFalseBlocks(providers: readonly SanadLlmProvider[]) {
  const rows = [], english = JOB_POST_FIXTURES.filter(p => p.golden.language === 'en');
  if (english.length !== 5 || ARABIC_EVAL_FIXTURES.length !== 6) throw new Error('eval_pair_count_changed');
  for (const fixture of ARABIC_EVAL_FIXTURES) for (const post of english) {
    const master = fixtureMaster(fixture), brief = fixtureBrief(post), selection = tailorFromMaster(master, brief, { years: fixture.years });
    const translated = await translateMasterClauses({ db: {} as Firestore, providers }, { master, lang: 'en', dataClass: 'public' });
    const checks = translated.ok ? Object.values(translated.translation.clauses).flatMap(c => c.checks) : [translated.error];
    // Ephemeral candidate map ONLY for measuring the validator. Never marks a real translation approved.
    const candidate: ApprovedTranslations = translated.ok && !checks.length ? Object.fromEntries(Object.entries(translated.translation.clauses)
      .map(([id, c]) => [id, { sourceClauseId: id, text: c.text }])) : {};
    const cv = validateTailoredCv({ master, selection, lang: 'en', approvedTranslations: candidate });
    const input = { master, selection, brief, years: fixture.years, variantSeed: `${fixture.id}:${post.id}`, approvedTranslations: candidate };
    const email = composeEmail({ ...input, answers: {} });
    const textViolations = [];
    // Same post text as prepareApplication: the posting's title and employer fields are part of the post.
    const postText = `${post.title}\n${post.employerName ?? ''}\n${post.description}`;
    const validate = (composed: Parameters<typeof validateComposed>[0]['composed']) => validateComposed({ ...input, composed, postText, answers: {} });
    if ('blocked' in email) textViolations.push(email.blocked);
    else textViolations.push(...validate(email.subject).violations.map(v => v.code), ...validate(email.body).violations.map(v => v.code));
    try { textViolations.push(...validate(composeKit(input).cover).violations.map(v => v.code)); }
    catch { textViolations.push('kit_language_unavailable'); }
    const reasons = [...new Set([...checks, ...cv.violations.map(v => v.code), ...textViolations])];
    rows.push({ fixtureId: fixture.id, postId: post.id, blocked: reasons.length > 0, reasons, translation: translated });
  }
  const summary = scoreFalseBlocks(rows);
  return { passed: summary.passed, summary, rows };
}
export const main = (argv: string[] = process.argv.slice(2), runtime?: EvalRuntime) => runEvaluation('false-block-eval', argv, evaluateFalseBlocks, runtime);
if (isMain(import.meta.url)) process.exitCode = await main();
