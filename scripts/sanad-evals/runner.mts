/** Live opt-in is checked BEFORE credentials, Firebase, providers, evaluation or output files. */
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import type { SanadLlmProvider, SanadStructuredRequest } from '../../src/lib/sanad/llm/types.js';
import * as tariffModule from '../../src/lib/sanad/budget/tariffs.js';
// This repository's src/*.ts modules are CommonJS under tsx, while .mts is ESM.
export function appModule<T extends object>(namespace: T): T { return (namespace as unknown as { default?: T }).default ?? namespace; }
const { findTariff, llmReserveMicroUsd } = appModule(tariffModule);

export interface EvalResult { passed: boolean; summary: unknown; rows: unknown[] }
export interface EvalRuntime {
  getProviders?: () => Promise<readonly SanadLlmProvider[]>;
  write?: (name: string, result: unknown) => Promise<void>;
  log?: (message: string) => void;
}
export const isMain = (url: string) => !!process.argv[1] && url === pathToFileURL(process.argv[1]).href;
export function estimateWorstCase(providers: readonly SanadLlmProvider[], requests: SanadStructuredRequest<unknown>[], nowMs = Date.now()) {
  let total = 0;
  // Sum ALL fallback attempts for EVERY pair, including Gemini's reserved thinking tokens.
  for (const provider of providers) {
    const tariff = findTariff(provider.id, provider.model, nowMs);
    if (!tariff || tariff.kind !== 'llm') return null;
    for (const req of requests) {
      const amount = llmReserveMicroUsd(req, tariff);
      if (amount === null) return null;
      total += amount;
    }
  }
  return total / 1_000_000;
}
async function budgetedProviders() {
  const [firebaseModule, providerModule] = await Promise.all([
    import('../../src/lib/firebase-admin.js'), import('../../src/lib/sanad/llm/providers/index.js'),
  ]);
  const { getAdminDb } = appModule(firebaseModule), { getSanadLlmProviders } = appModule(providerModule);
  // Our own cost, not a visitor's: in the 'free' pool a run was counted against the default visitors' limit and sent the owner a false «70%» alarm (2026-12-25).
  return getSanadLlmProviders(process.env, { db: getAdminDb(), pool: 'paid' });
}
export async function runEvaluation(name: string, argv: string[], evaluate: (providers: readonly SanadLlmProvider[]) => Promise<EvalResult>, runtime: EvalRuntime = {}) {
  const log = runtime.log ?? console.log;
  if (!argv.includes('--live')) { log('Refused: pass --live to allow budgeted provider calls. No provider or Firebase access performed.'); return 2; }
  try {
    const only = argv.includes('--provider') ? argv[argv.indexOf('--provider') + 1] : null;
    const providers = (await (runtime.getProviders ?? budgetedProviders)()).filter(p => only === null || p.id === only);
    log(`Providers (budgeted): ${providers.map(p => `${p.id}/${p.model}`).join(', ') || '(none)'}`);
    const requests: SanadStructuredRequest<unknown>[] = [];
    // Dry planning executes only local code with an inert recorder, before ANY actual provider call.
    await evaluate([{ id: 'offline-plan', model: 'recorder', trainsOnInputs: false, budgeted: true,
      async structured(request) { requests.push(request); return null; } }]);
    const worstCaseUsd = estimateWorstCase(providers, requests);
    log(`Worst-case cost: ${worstCaseUsd === null ? 'UNBOUNDED (missing tariff)' : `USD ${worstCaseUsd.toFixed(6)}`} (${requests.length} calls, every fallback included).`);
    if (!providers.length || worstCaseUsd === null || !requests.length) { log('Refused: no providers, no planned calls, or no bounded tariff.'); return 2; }
    const result = await evaluate(providers);
    if (!runtime.getProviders) await appModule(await import('../../src/lib/sanad/llm/budgeted.js')).llmBillsBooked();
    const report = { script: name, at: new Date().toISOString(), providers: providers.map(({ id, model }) => ({ id, model })), worstCaseUsd, ...result };
    if (runtime.write) await runtime.write(name, report);
    else {
      const dir = join(process.cwd(), '.tmp', 'sanad-evals');
      await mkdir(dir, { recursive: true });
      const path = join(dir, `${name}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
      await writeFile(path, JSON.stringify(report, null, 2), 'utf8');
      log(`Results: ${path}`);
    }
    log(JSON.stringify(result.summary, null, 2));
    return result.passed ? 0 : 1;
  } catch { log('Evaluation failed. No provider response text is logged.'); return 1; }
}
