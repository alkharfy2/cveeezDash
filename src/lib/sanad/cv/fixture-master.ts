import { MASTER_CV_FIXTURES, ARABIC_EVAL_FIXTURES } from './fixtures';
import { masterFromRaw } from './extract-master';
import { masterHash, validateMaster } from './master';
import type { MasterCv } from './types';

export function fixtureMaster(fixture: (typeof MASTER_CV_FIXTURES)[number]): MasterCv {
  const result = masterFromRaw(fixture.golden, { kinds: ['text'], textLayer: true, promptVersion: 'fixture-golden-v1' }, fixture.text, true);
  if (!result.ok) throw new Error('invalid_fixture');
  return result.master;
}
const hashes = new Set([...MASTER_CV_FIXTURES, ...ARABIC_EVAL_FIXTURES].map(f => fixtureMaster(f).hash));
/** Recompute AND validate: a caller cannot attach a fixture hash to customer clauses. */
export function isFixtureMaster(master: MasterCv): boolean {
  return validateMaster(master).length === 0 && masterHash(master) === master.hash && hashes.has(master.hash);
}
