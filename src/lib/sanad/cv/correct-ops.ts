import { z } from 'zod';
import { CLAUSE_KINDS, type MasterCv, type ClauseKind } from './types';
import { clauseSlots } from './structure';
import { makeClause } from './master';
import { verbatimChecker } from './verbatim';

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
/** Atomic on a detached master: callers discard it on any invalid operation. */
export function applyCorrectionOps(master: MasterCv, ops: CorrectionOp[], correction: string): boolean {
  let serial = Math.max(0, ...master.clauses.map(c => Number(c.id.slice(1))));
  const check = verbatimChecker(correction, !!correction.trim());
  for (const op of ops) {
    if (op.op === 'delete') {
      if (!master.clauses.some(c => c.id === op.clauseId)) return false;
      deleteClause(master, op.clauseId); continue;
    }
    if (op.op === 'replace') {
      const index = master.clauses.findIndex(c => c.id === op.clauseId);
      if (index < 0) return false;
      const clause = makeClause(op.clauseId, master.clauses[index].kind, op.text, 'customer_edit', check);
      if (!clause) return false; master.clauses[index] = clause; continue;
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
    const clause = makeClause(`c${++serial}`, op.kind, op.text, 'customer_edit', check);
    if (!clause) return false;
    const ids = [...slot.ids]; ids.splice(afterIndex + 1, 0, clause.id); slot.set(ids); master.clauses.push(clause);
  }
  return true;
}
