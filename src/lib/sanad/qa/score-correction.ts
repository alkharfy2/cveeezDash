import { withoutBasis, type MasterCv } from '../cv/types';
import { clauseSlots } from '../cv/structure';
import { EDIT_FAILED, MASTER_EDIT_ASK, MASTER_ADD_GUIDES } from '../funnel/copy';
import type { OutboundReply } from '../funnel/types';
import type { CorrectionCase, Section } from './correction-corpus';

export interface CorrectionObservation {
  before: MasterCv; after: MasterCv; replies: OutboundReply[]; handoff: boolean;
  gateProblems: string[]; error?: string; events: { name: string; meta?: Record<string, unknown> }[];
}
/** Include both the section's structure and its referenced clauses: comparing ids alone misses replacements. */
export function sectionSnapshot(master: MasterCv, section: Section): string {
  const ids = new Set(clauseSlots(structuredClone(master.sections))
    .filter(s => s.section.split('.')[0] === section).flatMap(s => s.ids));
  return JSON.stringify({ structure: master.sections[section], clauses: master.clauses.filter(c => ids.has(c.id)).map(withoutBasis) });
}
function sectionText(master: MasterCv, section: Section): string {
  return clauseSlots(structuredClone(master.sections)).filter(s => s.section.split('.')[0] === section)
    .flatMap(s => s.ids).map(id => master.clauses.find(c => c.id === id)?.text ?? '').join('\n');
}
export function changedItems(before: MasterCv, after: MasterCv, section: Section): string[] {
  const value = after.sections[section];
  if (!Array.isArray(value) || ['summary', 'skills'].includes(section)) return [sectionText(after, section)];
  return value.flatMap(item => {
    if (!item || typeof item !== 'object' || !('id' in item)) return [];
    const prefix = `${section}.${item.id}.`;
    const view = (m: MasterCv) => clauseSlots(structuredClone(m.sections)).filter(s => s.section.startsWith(prefix))
      .flatMap(s => s.ids).map(id => m.clauses.find(c => c.id === id)?.text ?? '').join('\n');
    const text = view(after);
    return view(before) === text ? [] : [text];
  });
}
export function observedOutcome(o: CorrectionObservation): CorrectionCase['expect']['outcome'] {
  const changed = o.before.hash !== o.after.hash;
  if (changed && o.replies.some(r => r.kind === 'document') && o.events.some(e => e.name === 'master_edited')) return 'applied';
  const texts = o.replies.flatMap(r => r.kind === 'text' ? [r.text] : []);
  const asks = [EDIT_FAILED, MASTER_EDIT_ASK, ...Object.values(MASTER_ADD_GUIDES)];
  if (!changed && texts.some(t => asks.includes(t) || /[؟?]|ابعت|اكتبلي|قولي|وضح|حدد|تفاصيل|please.*(?:provide|specify)/iu.test(t))) return 'asked';
  return 'rejected';
}
export function scoreCorrection(test: CorrectionCase, o: CorrectionObservation) {
  const reasons = new Set<string>();
  const outcome = observedOutcome(o);
  if (outcome !== test.expect.outcome) reasons.add('wrong_outcome');
  if (!o.replies.some(r => r.kind === 'document' || r.text.trim())) reasons.add('no_reply');
  if (o.handoff) reasons.add('handoff');
  if (o.error) reasons.add(`error:${o.error}`);
  if (o.gateProblems.length) reasons.add(`gate_failed:${[...new Set(o.gateProblems)].sort().join(',')}`);
  const expect = test.expect;
  const unchanged = expect.outcome === 'applied' ? expect.unchanged : Object.keys(o.before.sections) as Section[];
  if (unchanged.some(s => sectionSnapshot(o.before, s) !== sectionSnapshot(o.after, s))) reasons.add('collateral_change');
  if (expect.outcome === 'applied') {
    for (const item of [expect, ...expect.also ?? []]) {
      const changed = changedItems(o.before, o.after, item.section);
      if (item.present.length && !changed.some(text => item.present.every(s => text.includes(s)))) reasons.add('missing_text');
      const all = sectionText(o.after, item.section);
      if (item.absent.some(s => all.includes(s))) reasons.add('forbidden_text');
    }
  }
  // Intent-only and invention requests must never add placeholder prose anywhere.
  if (o.after.clauses.some(c => ['خبرة جديدة', 'New experience'].some(s => c.text.includes(s)))) reasons.add('forbidden_text');
  return { pass: reasons.size === 0, outcome, reasons: [...reasons] };
}
