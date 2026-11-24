import { z } from 'zod';
import { CLAUSE_KINDS, type MasterCv, type ClauseKind } from './types';
import { clauseSlots } from './structure';
import { makeClause } from './master';
import { verbatimChecker, normalizeVerbatim } from './verbatim';

/** Add destinations: top-level slots, contact.<field>, or <section>.<itemId>.<field>.
 * Adding to an item section itself creates an item, starting with its required name/title.
 * `after` inserts after an existing clause in that exact list; it cannot target another item.
 */
export const CorrectionOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('replace'), clauseId: z.string(), text: z.string().max(100_000) }).strict(),
  z.object({ op: z.literal('delete'), clauseId: z.string() }).strict(),
  z.object({ op: z.literal('add'), section: z.string(), after: z.string().optional(), kind: z.enum(CLAUSE_KINDS), text: z.string().max(100_000) }).strict(),
]);
export type CorrectionOp = z.infer<typeof CorrectionOpSchema>;
function newItem(master: MasterCv, section: string, kind: ClauseKind): string | null {
  const s = master.sections;
  const next = (items: { id: string }[], prefix: string) => `${prefix}${Math.max(0, ...items.map(x => Number(x.id.slice(1)))) + 1}`;
  if (section === 'experiences' && kind === 'exp_title') {
    const id = next(s.experiences, 'x'); s.experiences.push({ id, title: '', company: null, location: null, dates: null, start: null, end: null, bullets: [] }); return `${section}.${id}.title`;
  }
  if (section === 'education' && ['edu_degree', 'edu_field', 'edu_institution', 'edu_dates'].includes(kind)) {
    const id = next(s.education, 'e'); s.education.push({ id, degree: null, field: null, institution: null, dates: null, end: null, notes: [] });
    return `${section}.${id}.${kind.slice(4)}`;
  }
  if (section === 'certifications' && kind === 'cert_name') {
    const id = next(s.certifications, 't'); s.certifications.push({ id, name: '', issuer: null, date: null }); return `${section}.${id}.name`;
  }
  if (section === 'courses' && kind === 'course_name') {
    const id = next(s.courses, 'r'); s.courses.push({ id, name: '', provider: null, date: null }); return `${section}.${id}.name`;
  }
  if (section === 'languages' && kind === 'language_name') {
    const id = next(s.languages, 'l'); s.languages.push({ id, name: '', level: null }); return `${section}.${id}.name`;
  }
  if (section === 'projects' && kind === 'project_name') {
    const id = next(s.projects, 'p'); s.projects.push({ id, name: '', description: null }); return `${section}.${id}.name`;
  }
  return null;
}
function deleteClause(master: MasterCv, id: string): void {
  const s = master.sections;
  s.experiences = s.experiences.filter(x => x.title !== id);
  s.certifications = s.certifications.filter(x => x.name !== id);
  s.courses = s.courses.filter(x => x.name !== id);
  s.languages = s.languages.filter(x => x.name !== id);
  s.projects = s.projects.filter(x => x.name !== id);
  for (const slot of clauseSlots(s)) slot.set(slot.ids.filter(ref => ref !== id));
  s.education = s.education.filter(x => x.degree || x.field || x.institution || x.dates || x.notes.length);
  const used = new Set(clauseSlots(s).flatMap(slot => slot.ids));
  master.clauses = master.clauses.filter(c => used.has(c.id));
}
export function correctionTargetsBound(master: MasterCv, ops: CorrectionOp[], correction: string): boolean {
  const message = ` ${normalizeVerbatim(correction)} `;
  return ops.every(op => {
    if (op.op === 'add') return true;
    const target = master.clauses.find(c => c.id === op.clauseId);
    if (!target) return true; // Invalid ids are rejected by the operation validator.
    const text = normalizeVerbatim(target.text);
    const sameKind = master.clauses.filter(c => c.kind === target.kind);
    return sameKind.length === 1
      || message.includes(` ${text} `)
      || text.split(' ').some(word => /^\p{L}{3,}$/u.test(word) && message.includes(` ${word} `)
        && !sameKind.some(c => c.id !== target.id && normalizeVerbatim(c.text).split(' ').includes(word)));
  });
}
export function renderCorrectionChanges(changes: string[]): string {
  return [...changes.slice(0, 5), ...(changes.length > 5 ? [`و ${changes.length - 5} تعديلات تانية`] : [])].join('\n');
}
/** Atomic on a detached master: callers discard it on any invalid operation. */
export function applyCorrectionOps(master: MasterCv, ops: CorrectionOp[], correction: string, changes: string[] = []): boolean {
  if (!correctionTargetsBound(master, ops, correction)) return false;
  let serial = Math.max(0, ...master.clauses.map(c => Number(c.id.slice(1))));
  const check = verbatimChecker(correction, !!correction.trim());
  for (const op of ops) {
    if (op.op === 'delete') {
      const old = master.clauses.find(c => c.id === op.clauseId);
      if (!old) return false;
      changes.push(`− ${old.text}`);
      deleteClause(master, op.clauseId); continue;
    }
    if (op.op === 'replace') {
      const index = master.clauses.findIndex(c => c.id === op.clauseId);
      if (index < 0) return false;
      const old = master.clauses[index];
      const clause = makeClause(op.clauseId, old.kind, op.text, 'customer_edit', text => check(text, old.kind));
      if (!clause) return false;
      changes.push(`${old.text} → ${clause.text}`); master.clauses[index] = clause; continue;
    }
    let slot = clauseSlots(master.sections).find(s => s.section === op.section);
    if (!slot) {
      if (op.after) return false;
      const path = newItem(master, op.section, op.kind);
      if (!path) return false; slot = clauseSlots(master.sections).find(s => s.section === path);
    }
    if (!slot || slot.kind !== op.kind || (!slot.list && slot.ids.length) || (op.after && !slot.list)) return false;
    const afterIndex = op.after ? slot.ids.indexOf(op.after) : slot.ids.length - 1;
    if (op.after && afterIndex < 0) return false;
    const clause = makeClause(`c${++serial}`, op.kind, op.text, 'customer_edit', text => check(text, op.kind));
    if (!clause) return false;
    changes.push(`+ ${clause.text}`);
    const ids = [...slot.ids]; ids.splice(afterIndex + 1, 0, clause.id); slot.set(ids); master.clauses.push(clause);
  }
  return true;
}
