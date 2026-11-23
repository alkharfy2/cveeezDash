import { storeFile, revokeFile, type SanadFileDeps } from '../storage/files';
import { attachMasterPdf, readMaster } from './store';

/** Inert private-storage boundary for rendered bytes. Stale attachments revoke the unreferenced upload. */
export async function storeMasterPdf(deps: SanadFileDeps, convId: string,
  input: { masterHash: string; pdf: Uint8Array; pages: number; lang: 'ar' | 'en'; nowMs: number }) {
  const bytes = Uint8Array.from(input.pdf);
  const master = await readMaster(deps.db, convId);
  if (!master || master.current.hash !== input.masterHash) return { ok: false as const, error: 'stale_hash' as const };
  const stored = await storeFile(deps, { kind: 'pdf', subjectKey: master.subjectId, bytes, contentType: 'application/pdf' });
  if (stored.error) return { ok: false as const, error: stored.error };
  const { createHash } = await import('node:crypto');
  const attached = await attachMasterPdf(deps.db, convId, { masterHash: input.masterHash, fileId: stored.fileId,
    sha256: createHash('sha256').update(bytes).digest('hex'), pages: input.pages, lang: input.lang, nowMs: input.nowMs });
  if (!attached.ok) await revokeFile(deps.db, stored.fileId, 'stale_master_pdf');
  return attached;
}
