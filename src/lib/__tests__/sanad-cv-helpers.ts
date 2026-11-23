import assert from 'node:assert/strict';
import { fakeProvider } from '../sanad/llm/fake';
import { extractMasterCv } from '../sanad/cv/extract-master';
import { MASTER_CV_FIXTURES } from '../sanad/cv/fixtures';
import type { CvPart } from '../sanad/funnel/types';
import type { MasterCv } from '../sanad/cv/types';

export function textPart(text: string, patch: Partial<CvPart> = {}): CvPart {
  return { kind: 'text', text, fileId: null, mimeType: null, bytes: text.length, pages: null, inboundId: 'synthetic', atMs: 0, ...patch };
}
export async function fixtureMaster(index = 0): Promise<MasterCv> {
  const fixture = MASTER_CV_FIXTURES[index];
  const result = await extractMasterCv({ providers: [fakeProvider(fixture.golden)], readFile: async () => null },
    [textPart(fixture.text)], { dataClass: 'public' });
  assert(result.ok, JSON.stringify(result));
  return result.master;
}
