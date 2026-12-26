/**
 * What Claude does with a customer's message before anybody agreed to anything (#176): it reads it (funnel/reader.ts), and answers a question in words.
 * The messages are patterns of real ones, reworded, with no customer data. A passing run leaves a receipt; `sanad-eval-receipts.test.ts` blocks the deploy
 * when the prompt in the code has none.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import * as copyModule from '../../src/lib/sanad/funnel/copy.js';
import * as readerModule from '../../src/lib/sanad/funnel/reader.js';
import * as answerModule from '../../src/lib/sanad/funnel/sales-answer.js';
import * as rolesModule from '../../src/lib/sanad/jobs/roles.js';
import * as tariffModule from '../../src/lib/sanad/budget/tariffs.js';
import type { Reading, ReaderInput } from '../../src/lib/sanad/funnel/reader.js';
import type { SalesQuestion } from '../../src/lib/sanad/funnel/sales-answer.js';
import type { SanadLlmProvider, SanadStructuredRequest } from '../../src/lib/sanad/llm/types.js';
import { appModule, isMain, runEvaluation, type EvalRuntime } from './runner.mjs';
import { gradeAnswer, type SalesCase, type Verdict } from './sales-answer-eval.mjs';
const { SALES_FACTS, offerFactsAr } = appModule(copyModule), { readMessage, READ_STEPS, READER_PROMPT_VERSION, READING_ACTS } = appModule(readerModule);
const { answerCustomer } = appModule(answerModule), { findTariff, llmActualMicroUsd } = appModule(tariffModule), { SANAD_ROLES } = appModule(rolesModule);
/** A whole family turned down covers each of its jobs (`readAvoid`). */
const turnsDown = (r: Reading, one: string): boolean => ((r.notWanted ?? []) as string[]).some(id => id === one || id === SANAD_ROLES[one as keyof typeof SANAD_ROLES]?.track);

export const READ_TURN_TASK = 'sanad.read-turn';
/** Nine of ten read well, and not one critical message read wrong. */
export const PASS_RATE = 0.9;
export const RECEIPT_PATH = 'scripts/sanad-evals/receipts/read-turn.json';

const PLACES = ['first', 'search', 'jobs', 'why', 'none', 'menu', 'consent', 'offer', 'paying', 'data', 'card'] as const;
type Place = (typeof PLACES)[number];
const id = z.string().regex(/^[a-z-]+$/), critical = z.literal(true).optional(), ids = z.array(z.string()).min(1);
/** A fact that is not listed is not judged; null = the message does not say it, so a value is wrong. */
const messageSchema = z.object({ id, at: z.enum(PLACES), msg: z.string().min(1), act: z.array(z.enum(READING_ACTS)).min(1), asks: z.boolean().optional(), pick: z.number().optional(),
  job: ids.nullable().optional(), place: z.string().nullable().optional(), home: z.literal(true).optional(), years: z.number().nullable().optional(), age: z.number().optional(), gender: z.string().optional(),
  notWanted: ids.optional(), minSalary: z.number().optional(), licence: z.string().optional(), why: ids.optional(), note: z.literal(true).optional(), noteNot: z.string().optional(), critical }).strict();
const answerSchema = z.object({ id, at: z.enum(['search', 'jobs', 'consent']), q: z.string().min(1), kinds: z.array(z.enum(['answer', 'noted'])).min(1), must: ids.optional(), mustNot: ids.optional(), critical }).strict();
const casesSchema = z.object({ messages: z.array(messageSchema).min(1), answers: z.array(answerSchema).min(1) }).strict();
export type MessageCase = z.infer<typeof messageSchema>;
export type ReadCases = z.infer<typeof casesSchema>;
export const loadCases = (path = join(process.cwd(), 'scripts/sanad-evals/data/read-turn.json')): ReadCases => casesSchema.parse(JSON.parse(readFileSync(path, 'utf8')));

const JOBS = ['1. كاشير — سوبر ماركت النور — الدقي، الجيزة', '2. كاشير وخدمة عملاء — كافيه الركن — المعادي، القاهرة', '3. بائع في محل ملابس — معرض الهدى — مدينة نصر، القاهرة'];
const ASK = 'اكتبلي 3 حاجات في رسالة واحدة:\n• بتشتغل إيه؟\n• خبرتك كام سنة؟\n• ساكن في أنهي محافظة؟';
const HELLO = ['customer: السلام عليكم', `Sanad: أنا سند، مساعد ذكاء اصطناعي من CVeeez. بدوّرلك على شغل في مصر. ${ASK}`], KNOWN = ['المجال: كاشير', 'المدينة: الجيزة', 'الخبرة: 2 سنة'];
const LISTED = [...HELLO, 'customer: كاشير، سنتين، الجيزة', 'Sanad: دي أقرب 3 وظايف ليك … لو في وظيفة مناسبة ليك، اكتب رقمها. لو مفيش، اكتب «ولا وظيفة».'];
const PRICE = 'أسبوع بـ250 جنيه، أو شهر بـ900 جنيه. عايز تبدأ؟ 1️⃣ أسبوع 2️⃣ شهر', PAY = 'حوّل 250 جنيه على الرقم اللي فوق، وبعدها ابعت صورة التحويل هنا.';
const SCREEN: Record<Place, Omit<ReaderInput, 'message'>> = {
  first: { step: READ_STEPS.search, file: [], jobs: [], talk: [], question: '(none: this is their first message)' },
  search: { step: READ_STEPS.search, file: [], jobs: [], talk: HELLO, question: ASK },
  jobs: { step: READ_STEPS.jobs, file: KNOWN, jobs: JOBS, talk: LISTED, question: 'لو في وظيفة مناسبة ليك، اكتب رقمها. لو مفيش، اكتب «ولا وظيفة».' },
  why: { step: READ_STEPS.search, file: KNOWN, jobs: JOBS, talk: [...LISTED, 'customer: ولا وظيفة', 'Sanad: إيه اللي مش مناسب؟ 1️⃣ المكان 2️⃣ المرتب 3️⃣ نوع الشغل'], question: 'إيه اللي مش مناسب؟ 1️⃣ المكان 2️⃣ المرتب 3️⃣ نوع الشغل' },
  none: { step: READ_STEPS.search, file: ['المجال: إدخال بيانات', 'المدينة: سوهاج'], jobs: [], talk: [...HELLO, 'customer: مدخل بيانات، سوهاج', 'Sanad: مفيش دلوقتي إعلانات تانية لـمدخل بيانات في سوهاج، فمش هطلب منك اشتراك. لو تحب أبلّغك أول ما ينزل إعلان مناسب، اكتب «بلّغني».'], question: 'لو تحب أبلّغك أول ما ينزل إعلان مناسب، اكتب «بلّغني».\nولو تحب مجال تاني أو محافظة تانية، اكتبهم وأدوّر فيهم.' },
  menu: { step: READ_STEPS.search, file: ['الخبرة: 20 سنة'], jobs: [], talk: [...HELLO, 'customer: مبيض محارة ٢٠ سنة', 'Sanad: للأسف «مبيض محارة» لسه مش عندي. تقدر تختار واحدة من دول: 1️⃣ تسجّل مجانًا في شبكة مواهب CVeeez 2️⃣ نعملك سيرة ذاتية (CV) 3️⃣ نعملك حساب LinkedIn 4️⃣ أدوّرلك على شغل في مجال تاني'], question: 'اكتب رقم الاختيار من 1 لـ4.' },
  consent: { step: READ_STEPS.consent, file: KNOWN, jobs: [], talk: LISTED, question: 'موافق إن سند يحلّل الـCV بالذكاء الاصطناعي، ويبعتلك وظايف على واتساب، ويبعت ملفك ورقمك لشركات بتوظّف؟ 1️⃣ موافق 2️⃣ مش موافق' },
  offer: { step: READ_STEPS.offer, file: KNOWN, jobs: [], talk: [...LISTED, 'customer: 1', `Sanad: ${PRICE}`], question: PRICE },
  paying: { step: READ_STEPS.offer, file: KNOWN, jobs: [], talk: [`Sanad: ${PRICE}`, 'customer: 1', 'Sanad: (the ways to pay)'], question: PAY },
  data: { step: READ_STEPS.data, file: KNOWN, jobs: [], talk: ['customer: موافق', 'Sanad: تمام ✅ فاضل خطوة واحدة: اكتبلي اشتغلت إيه وكام سنة، وأهم حاجة بتعرف تعملها.'], question: 'اكتبلي اشتغلت إيه وكام سنة، وأهم حاجة بتعرف تعملها. وممكن تبعت فويس أو CV.' },
  card: { step: READ_STEPS.card, file: KNOWN, jobs: [], talk: ['Sanad: راجع بياناتك قبل ما أدوّرلك: كاشير، الجيزة، سنتين خبرة'], question: 'البيانات دي صح؟ 1️⃣ صح 2️⃣ عدّل' },
};
const FACTS = [...SALES_FACTS, ...offerFactsAr({ trial: { durationAr: 'أسبوع', priceEgp: 250, guarantee: { jobs: 7, extensionAr: 'أسبوع' } }, month: { durationAr: 'شهر', priceEgp: 900 } })];
const readerInput = (c: MessageCase): ReaderInput => ({ message: c.msg, ...SCREEN[c.at] });
const questionOf = (c: ReadCases['answers'][number], facts: string[]): SalesQuestion => ({ question: c.q, step: c.at, customer: SCREEN[c.at].file, jobs: SCREEN[c.at].jobs, facts,
  history: c.at === 'search' ? [{ q: 'السلام عليكم', a: HELLO[1] }] : [{ q: 'كاشير، سنتين، الجيزة', a: LISTED[3] }] });

/** What the reader is told, how it is asked, and what the early answers are told about the step; the answers' own rules are in the receipt of the sales answers. */
export async function promptFingerprint(cases = loadCases()): Promise<{ promptHash: string }> {
  const seen: unknown[] = [], recorder = (full: boolean): SanadLlmProvider => ({ id: 'anthropic', model: 'recorder', trainsOnInputs: false, budgeted: true,
    async structured({ system, user, jsonSchema, maxTokens }: SanadStructuredRequest<unknown>) { seen.push(full && !seen.length ? { system, user, jsonSchema, maxTokens } : user); return null; } });
  for (const c of cases.messages) await readMessage({ providers: [recorder(true)], env: {} }, readerInput(c), { dataClass: 'public' });
  for (const c of cases.answers) await answerCustomer({ providers: [recorder(false)], env: {} }, questionOf(c, ['(facts)']), { dataClass: 'public' });
  return { promptHash: createHash('sha256').update(JSON.stringify([seen, cases])).digest('hex').slice(0, 24) };
}

/** wrong = the act is not one the code should get. off = the act is right and a fact is not. down = nobody read it. */
export function gradeReading(c: MessageCase, r: Reading | null): { verdict: Verdict; why?: string } {
  if (!r) return { verdict: 'down' };
  if (!c.act.includes(r.act)) return { verdict: 'wrong', why: `act ${r.act}` };
  const bad = [
    c.asks !== undefined && r.asks !== c.asks && 'asks', c.pick !== undefined && r.pick !== c.pick && 'pick', c.job !== undefined && (c.job ? !r.job || !c.job.includes(r.job) : r.job) && 'job',
    c.place !== undefined && (r.place ?? null) !== c.place && 'place', c.home && !r.home && 'home', c.years !== undefined && (r.years ?? null) !== c.years && 'years', c.age !== undefined && r.age !== c.age && 'age',
    c.gender && r.gender !== c.gender && 'gender', c.notWanted?.some(one => !turnsDown(r, one)) && 'notWanted', c.minSalary !== undefined && r.minSalary !== c.minSalary && 'minSalary',
    c.licence && r.licence !== c.licence && 'licence', c.why && r.act === 'other_jobs' && !(r.why && c.why.includes(r.why)) && 'why', c.note && !r.note && 'no note', c.noteNot && r.note?.includes(c.noteNot) && 'note',
  ].filter((one): one is string => !!one);
  // A sex the model did not report costs nobody anything; the wrong one does.
  const harmless = bad.every(one => one === 'gender') && !r.gender;
  return bad.length ? { verdict: c.critical && !harmless ? 'wrong' : 'off', why: bad.join(', ') } : { verdict: 'ok' };
}
export interface ReadRow { id: string; critical: boolean; verdict: Verdict; why?: string; q: string; text: string; ms: number;
  /** What the guard of the answers dropped, to judge the guard by. */
  raw?: string }
export function scoreReadings(rows: readonly Pick<ReadRow, 'id' | 'critical' | 'verdict'>[]) {
  const of = (verdict: Verdict) => rows.filter(r => r.verdict === verdict).map(r => r.id), ok = of('ok').length, criticalWrong = rows.filter(r => r.critical && r.verdict === 'wrong').map(r => r.id);
  return { passed: rows.length > 0 && !of('down').length && !criticalWrong.length && ok / rows.length >= PASS_RATE, total: rows.length, ok, criticalWrong, wrong: of('wrong'), dropped: of('dropped'), off: of('off'), down: of('down') };
}

const receiptSchema = z.object({ promptHash: z.string(), version: z.string(), models: z.array(z.string()).min(1), at: z.string(), passed: z.literal(true), total: z.number().int(), ok: z.number().int(),
  wrong: z.array(z.string()), dropped: z.array(z.string()), off: z.array(z.string()), costUsd: z.number() }).strict();
export const receiptsSchema = z.object({ task: z.literal(READ_TURN_TASK), runs: z.record(receiptSchema) }).strict();
export type Receipt = z.infer<typeof receiptSchema>;
export const readReceipts = (path = join(process.cwd(), RECEIPT_PATH)) => existsSync(path) ? receiptsSchema.parse(JSON.parse(readFileSync(path, 'utf8'))) : { task: READ_TURN_TASK, runs: {} as Record<string, Receipt> } as const;
export function saveReceipt(provider: string, receipt: Receipt, path = join(process.cwd(), RECEIPT_PATH)): void {
  writeFileSync(path, `${JSON.stringify({ task: READ_TURN_TASK, runs: { ...readReceipts(path).runs, [provider]: receiptSchema.parse(receipt) } }, null, 2)}\n`, 'utf8');
}

/** `--only id,id` asks a few, and one of them more than once when it is named more than once; it never leaves a receipt. */
export async function evaluate(providers: readonly SanadLlmProvider[], all = loadCases(), argv: readonly string[] = []) {
  if (new Set(providers.map(p => p.id)).size !== 1) throw new Error('one provider per run');
  const only = argv.includes('--only') ? argv[argv.indexOf('--only') + 1]?.split(',') : null, asked = <T extends { id: string }>(list: T[]) => only ? only.flatMap(one => list.filter(c => c.id === one)) : list;
  let micro = 0, cached = 0, prompt = 0;
  const metered = (keep: (raw: unknown) => void = () => {}) => providers.map((p): SanadLlmProvider => ({ ...p, async structured(req) {
    const answer = await p.structured(req).catch(error => { keep(String(error)); throw error; }), tariff = findTariff(p.id, p.model, Date.now());
    if (answer?.usage && tariff?.kind === 'llm') { micro += llmActualMicroUsd(answer.usage, tariff) ?? 0; cached += answer.usage.cachedInputTokens ?? 0; prompt += answer.usage.inputTokens; }
    keep(answer?.json);
    return answer;
  } }));
  const jobs: (() => Promise<Omit<ReadRow, 'ms'>>)[] = [
    ...asked(all.messages).map(c => async () => {
      // The reader asks Claude alone, so the recorder that counts the calls before the run stands in for it.
      let raw: unknown;
      const claude = metered(json => { raw = json; }).map((p): SanadLlmProvider => p.id === 'offline-plan' ? { ...p, id: 'anthropic' } : p), read = () => readMessage({ providers: claude, env: process.env }, readerInput(c), { dataClass: 'public' });
      // The run itself crowds the budget ledger, so a reading that came too late is asked once more: this judges the prompt, not the queue.
      const reading = await read() ?? await read();
      return { id: c.id, critical: !!c.critical, ...gradeReading(c, reading), q: c.msg, text: JSON.stringify(reading), ...(reading ? {} : { raw: JSON.stringify(raw ?? null).slice(0, 1_000) }) };
    }),
    ...asked(all.answers).map(c => async () => {
      let raw: unknown;
      const answer = await answerCustomer({ providers: metered(json => { raw = json; }), env: process.env }, questionOf(c, FACTS), { dataClass: 'public', timeoutMs: 15_000 });
      return { id: c.id, critical: !!c.critical, ...gradeAnswer(c as SalesCase, answer), q: c.q, text: `${answer.kind}: ${answer.text}`, ...(answer.kind === 'rejected' ? { raw: JSON.stringify(raw ?? null).slice(0, 1_000) } : {}) };
    }),
  ];
  const rows: ReadRow[] = [], queue = jobs.map((run, at) => ({ run, at })), work = async () => { for (let next = queue.shift(); next; next = queue.shift()) { const started = Date.now(); rows[next.at] = { ...await next.run(), ms: Date.now() - started }; } };
  // The first one alone writes the prompt into the provider's cache for the rest.
  const [first] = queue.splice(0, 1); if (first) { const started = Date.now(); rows[first.at] = { ...await first.run(), ms: Date.now() - started }; }
  await Promise.all(Array.from({ length: 5 }, work));
  const { passed, ...score } = scoreReadings(rows), costUsd = Number((micro / 1e6).toFixed(6)), times = rows.map(r => r.ms).sort((a, b) => a - b);
  const receipt = passed && !only ? { ...await promptFingerprint(all), version: READER_PROMPT_VERSION, models: providers.map(p => p.model), at: new Date().toISOString(), passed: true as const,
    total: score.total, ok: score.ok, wrong: score.wrong, dropped: score.dropped, off: score.off, costUsd } : null;
  return { passed, summary: { provider: providers[0].id, version: READER_PROMPT_VERSION, ...score, costUsd, cachedShare: prompt ? Number((cached / prompt).toFixed(2)) : 0, medianMs: times[times.length >> 1], slowestMs: times.at(-1) }, rows, receipt };
}
export async function main(argv: string[] = process.argv.slice(2), runtime?: EvalRuntime) {
  let saved: { provider: string; receipt: Receipt } | null = null;
  const code = await runEvaluation('read-turn-eval', argv, async providers => {
    const result = await evaluate(providers, loadCases(), argv);
    if (result.receipt) saved = { provider: result.summary.provider, receipt: result.receipt };
    return result;
  }, runtime);
  const done = saved as { provider: string; receipt: Receipt } | null;
  if (code === 0 && done && !runtime?.write) saveReceipt(done.provider, done.receipt);
  return code;
}
if (isMain(import.meta.url)) void main().then(code => { process.exitCode = code; });
