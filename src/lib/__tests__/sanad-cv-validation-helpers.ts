import { MASTER_CV_FIXTURES } from '../sanad/cv/fixtures';
import { JOB_POST_FIXTURES } from '../sanad/cv/fixtures-posts';
import { masterFromRaw, MASTER_PROMPT_VERSION } from '../sanad/cv/extract-master';
import { jobKeywords, jobTextHash, postVerbatimSpan, type JobBrief } from '../sanad/cv/job-brief';

/** Pure fixture construction: no providers, even fake model invocations, storage or transport. */
export function validationMaster(index = 0) {
  const f = MASTER_CV_FIXTURES[index];
  const r = masterFromRaw(f.golden, { kinds: ['text'], textLayer: true, promptVersion: MASTER_PROMPT_VERSION }, f.text, true);
  if (!r.ok) throw new Error('Invalid synthetic fixture');
  return r.master;
}
export function validationBrief(index = 0): JobBrief {
  const p = JOB_POST_FIXTURES[index];
  return { postingId: p.id, textHash: jobTextHash(p.description), briefVersion: 'brief-v1', parseVersion: null,
    language: p.golden.language, title: p.title, employerName: p.employerName, confidential: p.confidential,
    roleIds: p.roleId ? [p.roleId] : [], track: p.track,
    subjectInstruction: p.golden.subjectInstruction ? postVerbatimSpan(p.description, p.golden.subjectInstruction) : null,
    requestedFields: p.golden.requestedFields.filter(f => postVerbatimSpan(p.description, f.label) && (!f.value || p.description.includes(f.value))),
    keywords: jobKeywords(p.title, p.description, p.roleId ? [p.roleId] : []), parseOk: true, flags: [] };
}
