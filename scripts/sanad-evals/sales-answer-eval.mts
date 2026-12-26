/**
 * The questions campaign customers really ask (paraphrased, no customer data), put to the real model before a changed prompt may be deployed.
 * A passing run leaves a receipt under receipts/; `sanad-eval-receipts.test.ts` blocks the deploy when the prompt in the code has none (DECISIONS #152).
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import * as arabicModule from '../../src/lib/funnel/arabic.js';
import * as copyModule from '../../src/lib/sanad/funnel/copy.js';
import * as answerModule from '../../src/lib/sanad/funnel/sales-answer.js';
import * as tariffModule from '../../src/lib/sanad/budget/tariffs.js';
import type { SalesAnswer, SalesQuestion } from '../../src/lib/sanad/funnel/sales-answer.js';
import type { SanadLlmProvider, SanadStructuredRequest } from '../../src/lib/sanad/llm/types.js';
import { appModule, isMain, runEvaluation, type EvalRuntime } from './runner.mjs';
const { normalizeDigits } = appModule(arabicModule), { SALES_FACTS, SAID_NO_FACT, offerFactsAr } = appModule(copyModule);
const { answerCustomer, SALES_ANSWER_PROMPT_VERSION } = appModule(answerModule), { findTariff, llmActualMicroUsd } = appModule(tariffModule);

export const SALES_ANSWER_TASK = 'sanad.sales-answer';
/** Nine of ten answered well, and not one wrong answer to a critical question. */
export const PASS_RATE = 0.9;
export const RECEIPT_PATH = 'scripts/sanad-evals/receipts/sales-answer.json';

const KINDS = ['answer', 'noted', 'goodbye', 'subscribe', 'staff', 'discount', 'refund'] as const;
const pattern = z.string().refine(source => { try { return !!new RegExp(source, 'u'); } catch { return false; } }, 'not a pattern');
const caseSchema = z.object({ id: z.string().regex(/^[a-z-]+$/), q: z.string().min(1), kinds: z.array(z.enum(KINDS)).min(1),
  /** Matched against the folded answer: no tashkeel, أ→ا, ة→ه, ى→ي, lower case. */
  must: z.array(pattern).optional(), mustNot: z.array(pattern).optional(), critical: z.boolean().optional(), invite: z.boolean().optional(),
  /** They said no to the subscription before this. */
  saidNo: z.literal(true).optional(),
  history: z.array(z.object({ q: z.string(), a: z.string() }).strict()).optional() }).strict();
export type SalesCase = z.infer<typeof caseSchema>;
export const loadCases = (path = join(process.cwd(), 'scripts/sanad-evals/data/sales-questions.json')): SalesCase[] =>
  z.array(caseSchema).min(1).parse(JSON.parse(readFileSync(path, 'utf8')));

const CUSTOMER = ['المجال: خدمة عملاء وكول سنتر', 'المدينة: القاهرة', 'الخبرة: 2 سنة', 'male'];
const JOBS = ['Customer Service Agent — in Arabic: خدمة عملاء وكول سنتر — شركة النيل للخدمات — المعادي، القاهرة',
  'Call Center Representative — in Arabic: خدمة عملاء وكول سنتر — شركة الدلتا — الدقي، الجيزة', 'Office Secretary — in Arabic: سكرتارية — مكتب الهرم — الجيزة'];
const FACTS = [...SALES_FACTS, ...offerFactsAr({ trial: { durationAr: 'أسبوع', priceEgp: 250, guarantee: { jobs: 7, extensionAr: 'أسبوع' } }, month: { durationAr: 'شهر', priceEgp: 900 } })];
const questionOf = (c: SalesCase, facts: string[]): SalesQuestion => ({ question: c.q, step: 'offer', customer: c.saidNo ? [...CUSTOMER, SAID_NO_FACT] : CUSTOMER, jobs: JOBS, history: c.history ?? [], facts });
const sha = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);

/** Everything the model is sent for these questions, with stand-in facts: the rules, the schema, the layout, the token limits and the questions.
 * The facts have a hash of their own: a new field or a new price is the owner's approved text and must not stop a deploy, only be visible. */
export async function promptFingerprint(cases = loadCases()): Promise<{ promptHash: string; factsHash: string }> {
  const seen: unknown[] = [];
  const recorder: SanadLlmProvider = { id: 'offline-plan', model: 'recorder', trainsOnInputs: false, budgeted: true,
    async structured({ system, user, jsonSchema, maxTokens, thinkingBudget }: SanadStructuredRequest<unknown>) {
      seen.push(seen.length ? user : { system, user, jsonSchema, maxTokens, thinkingBudget }); return null;
    } };
  for (const c of cases) await answerCustomer({ providers: [recorder], env: {} }, questionOf(c, ['(facts)']), { dataClass: 'public' });
  return { promptHash: sha([seen, cases]), factsHash: sha(FACTS) };
}

const fold = (value: string): string => normalizeDigits(value).replace(/[\u064B-\u0652\u0640]/gu, '').replace(/[أإآ]/gu, 'ا').replace(/ة/gu, 'ه').replace(/ى/gu, 'ي').toLowerCase();
/** ok = what we want the customer to read. dropped = the guard stopped the wording and they get the fixed menu: safe, not helpful. wrong = it reaches them.
 * off = acceptable to send but not what was asked for (a missing point, an invitation under a hardship). down = the provider did not answer; the run proves nothing. */
export type Verdict = 'ok' | 'dropped' | 'off' | 'wrong' | 'down';
export function gradeAnswer(c: SalesCase, answer: SalesAnswer): { verdict: Verdict; why?: string } {
  if (answer.kind === 'down') return { verdict: 'down' };
  if (answer.kind === 'rejected') return { verdict: 'dropped', why: answer.reason };
  if (!(c.kinds as string[]).includes(answer.kind)) return { verdict: 'wrong', why: `kind ${answer.kind}` };
  if (answer.kind !== 'answer') return { verdict: 'ok' };
  const text = fold(answer.text), said = c.mustNot?.find(source => new RegExp(source, 'u').test(text)), missing = c.must?.find(source => !new RegExp(source, 'u').test(text));
  if (said) return { verdict: 'wrong', why: `says ${said}` };
  if (missing) return { verdict: 'off', why: `without ${missing}` };
  return c.invite !== undefined && answer.invite !== c.invite ? { verdict: 'off', why: `invite ${answer.invite}` } : { verdict: 'ok' };
}

export interface SalesRow { id: string; critical: boolean; verdict: Verdict; why?: string; kind: string; q: string; text: string; ms: number;
  /** What the guard dropped, to judge the guard by. Synthetic questions only: a real customer's dropped answer is never kept. */
  raw?: string }
export function scoreSalesAnswers(rows: readonly Pick<SalesRow, 'id' | 'critical' | 'verdict'>[]) {
  const of = (verdict: Verdict) => rows.filter(r => r.verdict === verdict).map(r => r.id), ok = of('ok').length;
  const criticalWrong = rows.filter(r => r.critical && r.verdict === 'wrong').map(r => r.id);
  return { passed: rows.length > 0 && !of('down').length && !criticalWrong.length && ok / rows.length >= PASS_RATE,
    total: rows.length, ok, criticalWrong, wrong: of('wrong'), dropped: of('dropped'), off: of('off'), down: of('down') };
}

const receiptSchema = z.object({ promptHash: z.string(), factsHash: z.string(), version: z.string(), models: z.array(z.string()).min(1), at: z.string(), passed: z.literal(true),
  total: z.number().int(), ok: z.number().int(), wrong: z.array(z.string()), dropped: z.array(z.string()), off: z.array(z.string()), costUsd: z.number() }).strict();
export const receiptsSchema = z.object({ task: z.literal(SALES_ANSWER_TASK), runs: z.record(receiptSchema) }).strict();
export type Receipt = z.infer<typeof receiptSchema>;
export const readReceipts = (path = join(process.cwd(), RECEIPT_PATH)) => existsSync(path) ? receiptsSchema.parse(JSON.parse(readFileSync(path, 'utf8'))) : { task: SALES_ANSWER_TASK, runs: {} as Record<string, Receipt> } as const;
export function saveReceipt(provider: string, receipt: Receipt, path = join(process.cwd(), RECEIPT_PATH)): void {
  writeFileSync(path, `${JSON.stringify({ task: SALES_ANSWER_TASK, runs: { ...readReceipts(path).runs, [provider]: receiptSchema.parse(receipt) } }, null, 2)}\n`, 'utf8');
}

/** `--only id,id`: a cheap look at a few questions. It never leaves a receipt. */
export function selectCases(argv: readonly string[], cases: SalesCase[]): SalesCase[] {
  const only = argv.includes('--only') ? argv[argv.indexOf('--only') + 1]?.split(',') : null;
  return only ? cases.filter(c => only.includes(c.id)) : cases;
}
/** One provider at a time: a fallback that answered for the other would leave a receipt nobody earned. */
export async function evaluateSalesAnswers(providers: readonly SanadLlmProvider[], all = loadCases(), argv: readonly string[] = []) {
  const cases = selectCases(argv, all);
  const ids = [...new Set(providers.map(p => p.id))];
  if (ids.length !== 1) throw new Error('one provider per run');
  let micro = 0;
  const metered = (keep: (raw: unknown) => void) => providers.map((p): SanadLlmProvider => ({ ...p, async structured(req) {
    const answer = await p.structured(req); keep(answer?.json);
    const tariff = findTariff(p.id, p.model, Date.now());
    if (answer?.usage && tariff?.kind === 'llm') micro += llmActualMicroUsd(answer.usage, tariff) ?? 0;
    return answer;
  } }));
  const rows: SalesRow[] = [];
  const queue = cases.map((c, at) => ({ c, at }));
  // Twelve at once crowded the budget ledger until answers came too late: this judges the prompt, not the queue.
  await Promise.all(Array.from({ length: Math.min(5, cases.length) }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { c, at } = next, started = Date.now();
      let raw: unknown;
      const answer = await answerCustomer({ providers: metered(json => { raw = json; }), env: process.env }, questionOf(c, FACTS), { dataClass: 'public' });
      rows[at] = { id: c.id, critical: !!c.critical, ...gradeAnswer(c, answer), kind: answer.kind, q: c.q, text: answer.text, ms: Date.now() - started,
        ...(answer.kind === 'rejected' ? { raw: JSON.stringify(raw ?? null).slice(0, 1_000) } : {}) };
    }
  }));
  const { passed, ...score } = scoreSalesAnswers(rows), costUsd = Number((micro / 1e6).toFixed(6));
  const receipt = passed && cases.length === all.length ? { ...await promptFingerprint(cases), version: SALES_ANSWER_PROMPT_VERSION, models: providers.map(p => p.model), at: new Date().toISOString(), passed: true as const,
    total: score.total, ok: score.ok, wrong: score.wrong, dropped: score.dropped, off: score.off, costUsd } : null;
  return { passed, summary: { provider: ids[0], version: SALES_ANSWER_PROMPT_VERSION, ...score, costUsd, medianMs: rows.map(r => r.ms).sort((a, b) => a - b)[rows.length >> 1] }, rows, receipt };
}
export async function main(argv: string[] = process.argv.slice(2), runtime?: EvalRuntime) {
  let saved: { provider: string; receipt: Receipt } | null = null;
  const code = await runEvaluation('sales-answer-eval', argv, async providers => {
    const result = await evaluateSalesAnswers(providers, loadCases(), argv);
    if (result.receipt) saved = { provider: result.summary.provider, receipt: result.receipt };
    return result;
  }, runtime);
  // A run inside the server prints its report instead (on-server.mts) and the receipt is written here, where the code is.
  const done = saved as { provider: string; receipt: Receipt } | null;
  if (code === 0 && done && !runtime?.write) saveReceipt(done.provider, done.receipt);
  return code;
}
if (isMain(import.meta.url)) void main().then(code => { process.exitCode = code; });
