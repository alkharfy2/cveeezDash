import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Firestore } from 'firebase-admin/firestore';
import * as fixtureModule from '../../src/lib/sanad/cv/fixtures.js';
import * as postModule from '../../src/lib/sanad/cv/fixtures-posts.js';
import * as masterModule from '../../src/lib/sanad/cv/fixture-master.js';
import * as demoModule from '../../src/lib/sanad/cv/tailor-demo.js';
import * as codeModule from '../../src/lib/sanad/cv/tailor-code.js';
import * as modelModule from '../../src/lib/sanad/cv/model-layer.js';
import * as pieceModule from '../../src/lib/sanad/cv/model-piece.js';
import type { ModelPiece } from '../../src/lib/sanad/cv/model-piece.js';
import * as vocabularyModule from '../../src/lib/sanad/cv/job-vocabulary.js';
import * as verbatimModule from '../../src/lib/sanad/cv/verbatim.js';
import type { SanadLlmProvider } from '../../src/lib/sanad/llm/types.js';
import { appModule, isMain, runEvaluation, type EvalRuntime } from './runner.mjs';
const { MASTER_CV_FIXTURES } = appModule(fixtureModule), { JOB_POST_FIXTURES } = appModule(postModule);
const { fixtureMaster } = appModule(masterModule), { fixtureBrief, pieceDecisions } = appModule(demoModule);
const { tailorFromMaster } = appModule(codeModule), { runModelLayer, MODEL_LAYER_PROMPT_VERSION } = appModule(modelModule);
const { attachModelPieces, eligibleBulletIds } = appModule(pieceModule), { selectedClauseIds } = appModule(vocabularyModule);
const { normalizeVerbatim, detectClauseLang } = appModule(verbatimModule);

export interface ScoredPiece { id: string; status: 'used' | 'fell_back'; violations: string[]; knownSafe: boolean | null }
export interface ScoredPair { id: string; pieces: ScoredPiece[]; error?: string }
type Annotation = { safe: boolean; textHash: string };
export function scoreTailoring(rows: ScoredPair[]) {
  const all = rows.flatMap(r => r.pieces), safe = all.filter(p => p.knownSafe === true), fallback = all.filter(p => p.status === 'fell_back');
  const pairScores = rows.map(r => ({ id: r.id, usedRate: r.pieces.length ? r.pieces.filter(p => p.status === 'used').length / r.pieces.length : 0 }));
  return { pairs: rows.length, pieces: all.length, used: all.length - fallback.length, fellBack: fallback.length,
    fallbackRate: all.length ? fallback.length / all.length : null,
    falseFallbackRate: safe.length ? safe.filter(p => p.status === 'fell_back').length / safe.length : null,
    knownSafeProposals: safe.length, unadjudicatedFallbacks: fallback.filter(p => p.knownSafe === null).length,
    falseFallbackBasis: 'Verbatim supported proposals plus optional independent human annotations; null means not measurable. Omitted pieces are fallbacks, not false fallbacks.',
    lowestTen: pairScores.sort((a, b) => a.usedRate - b.usedRate || a.id.localeCompare(b.id)).slice(0, 10) };
}
/** Independent labels are bound to the exact proposed text AND citations, never carried onto a changed answer. */
export async function evaluateTailoring(providers: readonly SanadLlmProvider[], annotations: Record<string, Annotation> = {}) {
  const rows: (ScoredPair & { output: Awaited<ReturnType<typeof runModelLayer>> })[] = [];
  for (const fixture of MASTER_CV_FIXTURES) for (const post of JOB_POST_FIXTURES) {
    const master = fixtureMaster(fixture), brief = fixtureBrief(post), selection = tailorFromMaster(master, brief, { years: fixture.years });
    const output = await runModelLayer({ db: {} as Firestore, providers, modelLayerEnabled: true, dataClass: 'public' }, { master, selection, brief, lang: selection.lang });
    const attached = attachModelPieces(selection, { ...output, promptVersion: MODEL_LAYER_PROMPT_VERSION }, master, brief);
    const id = `${fixture.id}:${post.id}`;
    const selected = new Set(selectedClauseIds(selection.sections));
    const knownSafe = (piece: ModelPiece | null | undefined, key: string): boolean | null => {
      if (!piece) return null;
      const summary = key === 'summary', words = piece.text.trim().split(/\s+/u).filter(Boolean).length;
      const sentencesCount = piece.text.split(/[.!?؟。]+(?:\s|$)/u).filter(s => s.trim()).length;
      if (!words || words > (summary ? 60 : 30) || sentencesCount > (summary ? 3 : 1)
        || !piece.cites.length || piece.cites.some(id => !selected.has(id))) return false;
      if (key.startsWith('bullet:') && (!eligibleBulletIds(selection).has(key.slice(7)) || !piece.cites.includes(key.slice(7)))) return false;
      const sentences = piece.sentences ?? [{ text: piece.text, cites: piece.cites }];
      if (!sentences.length || sentences.map(s => s.text).join(' ') !== piece.text) return false;
      return sentences.every(s => detectClauseLang(s.text) === selection.lang && s.cites.some(cid => {
        const source = master.clauses.find(c => c.id === cid);
        return source && normalizeVerbatim(source.text) === normalizeVerbatim(s.text);
      })) ? true : null;
    };
    const pieces = Object.entries(pieceDecisions(attached, output.error)).map(([key, decision]) => {
      const piece = key === 'summary' ? output.summary : key === 'whyMe' ? output.whyMe : output.bullets[key.slice(7)];
      const textHash = piece ? createHash('sha256').update(JSON.stringify({ text: piece.text, cites: piece.cites,
        lang: piece.lang, sentences: piece.sentences ?? null })).digest('hex') : null;
      const annotation = annotations[`${id}/${key}`];
      return { id: key, ...decision, textHash, knownSafe: annotation?.textHash === textHash ? annotation.safe : knownSafe(piece, key) };
    });
    rows.push({ id, pieces, output, ...(output.error ? { error: output.error } : {}) });
  }
  return { passed: rows.every(r => !r.error), summary: scoreTailoring(rows), rows };
}
export function main(argv: string[] = process.argv.slice(2), runtime?: EvalRuntime) {
  return runEvaluation('tailor-eval', argv, providers => {
    const index = argv.indexOf('--annotations');
    const annotations = index >= 0 ? z.record(z.object({ safe: z.boolean(), textHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict())
      .parse(JSON.parse(readFileSync(argv[index + 1], 'utf8'))) : {};
    return evaluateTailoring(providers, annotations);
  }, runtime);
}
if (isMain(import.meta.url)) process.exitCode = await main();
