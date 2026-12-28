/** A guided conversation (#171) against the real engine: what the customer writes in, what Sanad says out. Invented people and jobs only. */
import { deliverTestQuestions } from './sanad-question-transport';
import { initialFunnelState, step } from '../sanad/funnel/engine';
import { cairoAt } from '../sanad/alloc/config';
import * as copy from '../sanad/funnel/copy';
import type { ExtractedProfile, FunnelInput, FunnelServices, FunnelState, InboundKind, JobSuggestion, StepResult } from '../sanad/funnel/types';
import type { PaymentMethod } from '../sanad/plans/types';
import { personFits } from '../sanad/funnel/ad-details';
import type { JobGuide } from '../sanad/funnel/guided-state';
import type { Reading, ReaderInput } from '../sanad/funnel/reader';
import type { SalesAnswer } from '../sanad/funnel/sales-answer';

export const TERMS = { trial: { durationAr: 'أسبوع', priceEgp: 250, guarantee: { jobs: 7, extensionAr: 'أسبوع' } }, month: { durationAr: 'شهر', priceEgp: 900 } };
/** Shape of the owner's account text; the number is invented. */
const account = (labelAr: string): string => `حوّل {amount} ${labelAr} على:\n01000000000\nهيظهرلك اسم: Test Name`;
export const METHODS: PaymentMethod[] = [
  { id: 'vodafone_cash', labelAr: 'فودافون كاش', textAr: account('فودافون كاش') },
  { id: 'instapay', labelAr: 'إنستاباي', textAr: account('إنستاباي') },
] as PaymentMethod[];
export const job = (n: number, over: Partial<JobSuggestion> = {}, ad: NonNullable<JobSuggestion['found']>['ad'] = {}): JobSuggestion => ({
  titleAr: ['عمال نظافة', 'عامل نظافة مكاتب', 'مشرف نظافة'][n - 1] ?? `وظيفة ${n}`, employerAr: ['سيتي مول', 'شركة النور', null][n - 1] ?? null, placeAr: 'القاهرة',
  found: { vacancyId: `v${n}`, track: 'operations', roleId: null, ad: { ...(n === 1 ? { salaryAr: '7000 جنيه', degreeAr: 'متوسط' } : {}), ...ad } }, ...over,
} as JobSuggestion);

export interface ChatConfig { jobs?: (JobSuggestion[] | null)[]; duties?: string[] | null; profile?: ExtractedProfile; staff?: boolean; claim?: 'used' | 'attempts'; terms?: typeof TERMS | null; phone?: string | null;
  /** #176: the classic chat, whether the reading is on, what the reader says of each message, and what the model answers. */
  style?: FunnelState['style']; reads?: true; reader?: (input: ReaderInput) => Partial<Reading> | null; answer?: (question: string) => string | SalesAnswer | null;
  /** #177: what is heard in the next voice note; null = it cannot be heard. */
  voice?: () => string | null }
export function chat(config: ChatConfig = {}, startMs = cairoAt('2026-12-27', '18:00')) {
  let state: FunnelState = initialFunnelState({ nowMs: startMs, style: config.style ?? 'guided', reads: config.reads }), clock = startMs, id = 0, shown: number | undefined;
  const calls: { name: string; args: unknown[] }[] = [], events: string[] = [];
  const note = (name: string, ...args: unknown[]): void => { calls.push({ name, args: structuredClone(args) }); };
  const lists = [...config.jobs ?? []];
  const services = {
    paymentMethods: async () => ({ methods: METHODS, priceAr: '250 جنيه' }),
    offerTerms: async (track: unknown) => { note('offerTerms', track); return config.terms === undefined ? TERMS : config.terms; },
    suggestJobs: async (...args: unknown[]) => { note('suggestJobs', ...args); const found = lists.length ? lists.shift()! : [job(1), job(2), job(3)], guide = args[2] as JobGuide | undefined;
      return found && guide ? found.filter(({ found: one }) => !one || personFits(one.ad, guide)) : found; }, // as the real search does
    customerPhone: async () => config.phone === undefined ? '01000000001' : config.phone,
    writeDuties: async (...args: unknown[]) => { note('writeDuties', ...args); return config.duties === undefined ? ['استقبال العملاء', 'ترتيب الأوراق', 'الرد على التليفون'] : config.duties; },
    applyRoute: async () => ({ url: 'https://example.test/apply', email: null }),
    staffAnswers: async () => config.staff ?? false,
    moderatorActive: async () => false,
    previewAvailability: async () => 'available',
    claimExtraction: async () => config.claim ? { ok: false, reason: config.claim } : { ok: true },
    releaseExtraction: async () => undefined,
    extractCv: async (...args: unknown[]) => { note('extractCv', ...args); return config.profile ? { ok: true, profile: structuredClone(config.profile) } : { ok: false, error: 'not_cv' }; },
    transcribe: async (...args: unknown[]) => { note('transcribe', ...args); const said = config.voice ? config.voice() : 'كاشير، سنتين، الجيزة'; return said === null ? { ok: false, error: 'unavailable' } : { ok: true, text: said }; },
    transferSeen: async () => false,
    nextListTime: async () => cairoAt('2026-12-28', '10:00'),
    masterApproved: async () => ({ hash: 'h1', version: 1 }),
    approveMaster: async () => ({ ok: true }),
    buildMaster: async () => ({ ok: true, hash: 'h1', version: 1, missingContact: ['email'], document: { fileId: 'f1', fileName: 'CV.pdf', mimeType: 'application/pdf', caption: '' } }),
    gmailAvailable: () => true, gmailConnected: async () => false,
    gmailCommand: async (...args: unknown[]) => { note('gmailCommand', ...args); return 'https://sanad.test/connect/x'; },
    priceTextAr: async () => null, paymentInstructionsAr: async () => null, profileId: () => 'p1',
    controlQuestionDelivered: async () => true,
    ...(config.reader ? { readTurn: async (input: ReaderInput, opts: unknown) => { note('readTurn', input, opts); const said = config.reader!(input); return said && { act: 'unclear', asks: said.act === 'ask', ...said }; } } : {}),
    ...(config.answer ? { answerQuestion: async (...args: unknown[]) => { note('answerQuestion', ...args); const said = config.answer!((args[0] as { question: string }).question);
      return typeof said === 'string' ? { kind: 'answer', text: said, invite: false } : said; } } : {}),
  } as unknown as FunnelServices;
  async function run(input: FunnelInput, deliver = true): Promise<{ text: string; texts: string[]; result: StepResult }> {
    const result = await step(state, input, services);
    if (deliver) deliverTestQuestions(result, input);
    if (deliver && result.replies.length) shown = clock + 1;
    for (const reply of deliver ? result.replies : []) if (reply.kind === 'document' && reply.masterReview && result.state.master) result.state.master.offered = { ...reply.masterReview, sentAtMs: clock };
    state = result.state; events.push(...result.events.map(event => event.name));
    const texts = result.replies.map(reply => reply.kind === 'text' ? reply.text : `[${reply.fileName}]`);
    return { text: texts.join('\n---\n'), texts, result };
  }
  const message = (kind: InboundKind, text: string, over: object = {}): FunnelInput => ({ kind: 'inbound', adLead: false,
    message: { id: `in${++id}`, atMs: clock, ...(shown === undefined ? {} : { lastShownAtMs: shown }), kind, text, file: kind === 'text' ? null : { fileId: `file${id}`, mimeType: kind === 'pdf' ? 'application/pdf' : kind === 'voice' ? 'audio/ogg' : 'image/jpeg', bytes: 1000, pages: 1, durationBoundSec: 10 }, ...over } } as FunnelInput);
  return {
    calls, events, services,
    get state() { return state; },
    set state(next: FunnelState) { state = next; },
    get now() { return clock; },
    wait(ms: number) { clock += ms; },
    /** One message a minute; the answer arrives at once. */
    async say(text: string, over: object = {}) { clock += 60_000; return (await run(message('text', text, over))).text; },
    async send(kind: InboundKind, text = '', over: object = {}) { clock += 60_000; return (await run(message(kind, text, over))).text; },
    /** Typed before the last question reached them. */
    async sayUndelivered(text: string) { clock += 60_000; return (await run(message('text', text), false)).text; },
    async input(input: FunnelInput, deliver = true) { return run(input, deliver); },
    async activate() { clock += 60_000; return (await run({ kind: 'activated', activationId: `a${++id}`, atMs: clock, by: 'staff', endsAtMs: null, startsWithFirstList: true } as FunnelInput)).text; },
    async tick() { return (await run({ kind: 'retry_due', retryId: `r${++id}`, atMs: clock })).text; },
    message, copy,
  };
}
export type Chat = ReturnType<typeof chat>;
