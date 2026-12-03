import { initialFunnelState, step } from '../sanad/funnel/engine';
import { applyMasterCorrection } from '../sanad/cv/correct-master';
import { applyCorrectionOps, correctionTargetsBound, type CorrectionOp } from '../sanad/cv/correct-ops';
import { finishMaster, validateMaster } from '../sanad/cv/master';
import { fakeProvider } from '../sanad/llm/fake';
import { CORRECTION_CORPUS, startingMaster } from '../sanad/qa/correction-corpus';
import type { FunnelServices, FunnelState, MasterReplyOutcome } from '../sanad/funnel/types';
import recordings from './fixtures/sanad-correction-production-ops.json';

export const productionCases = recordings.map(record => ({
  ...CORRECTION_CORPUS.find(test => test.id === record.id)!, ops: record.ops as CorrectionOp[][],
}));
let clock = 100;
export const inbound = (text: string) => ({ kind: 'inbound' as const, adLead: false,
  message: { id: `replay-${++clock}`, atMs: clock, kind: 'text' as const, text, file: null } });
export function reviewState(): FunnelState {
  const state = initialFunnelState({ nowMs: 0 });
  state.stage = 'cv_review';
  state.consent = { version: 'consent-v2', atMs: 1, inboundId: 'seed', reply: 'موافق' };
  state.paid = { activationId: 'seed', atMs: 1, by: 'qa' };
  state.applyConsent = { version: 'apply-v1', atMs: 1, inboundId: 'seed', reply: 'موافق', decision: 'granted' };
  state.master = { status: 'editing', hash: 'seed', version: 1, editRounds: 0, failures: 0 };
  return state;
}
export function correctionServices(correctMaster: FunnelServices['correctMaster']): FunnelServices {
  return { correctMaster, masterApproved: async () => null, gmailConnected: async () => false,
    moderatorActive: async () => true } as FunnelServices;
}
export async function replay(test: typeof productionCases[number]) {
  const before = startingMaster(test.cv), detached = structuredClone(before), changes: string[] = [], asks: { text: string; lang: 'ar' | 'en' }[] = [];
  const bound = correctionTargetsBound(before, test.ops[0] ?? [], test.request);
  const applied = applyCorrectionOps(detached, test.ops[0] ?? [], test.request, changes, asks);
  finishMaster(detached);
  const providers = (test.ops.length ? test.ops : [[]]).map(ops => fakeProvider({ ops }));
  let after = before, outcome: MasterReplyOutcome | undefined;
  const services = correctionServices(async ({ text }) => {
    const corrected = await applyMasterCorrection({ providers, readFile: async () => null }, before, text, { dataClass: 'customer' });
    if (!corrected.ok) return outcome = { ok: false, error: corrected.error === 'ambiguous_target' || corrected.error === 'missing_item' ? corrected.error : 'invalid_output' };
    after = corrected.master;
    if (after.hash === before.hash && corrected.languageAsk) return outcome = { ok: false, error: 'language_mismatch', languageAsk: corrected.languageAsk };
    return outcome = { ok: true, version: after.version, hash: after.hash, changes: corrected.changes,
      ...(corrected.languageAsk ? { languageAsk: corrected.languageAsk } : {}),
      document: { fileId: 'synthetic', fileName: 'CV.pdf', mimeType: 'application/pdf', caption: 'CV' } };
  });
  const turn = await step(reviewState(), inbound(test.request), services);
  return { before, after, detached, bound, applied, changes, asks, problems: validateMaster(detached), outcome, turn,
    calls: providers.flatMap(p => p.calls) };
}
