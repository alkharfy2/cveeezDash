import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { isCronAuthorized } from '@/lib/server/cron-auth';
import { CORRECTION_CORPUS } from './correction-corpus';
import { archiveTaskHash, redactArchiveMeasurement, type ArchiveError } from './archive-privacy';
import { sanadLog } from '../redact';

export const QA_RESULTS_COLLECTION = 'sanad_qa_results';
const idSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
export const QaPostSchema = z.object({ kind: z.enum(['correction', 'archive']), ids: z.array(idSchema).min(1).max(2),
  debug: z.boolean().optional() }).strict().superRefine((value, ctx) => {
  if (new Set(value.ids).size !== value.ids.length) ctx.addIssue({ code: 'custom', message: 'duplicate_ids' });
  if (value.debug && (value.kind !== 'archive' || value.ids.length !== 1)) ctx.addIssue({ code: 'custom', message: 'debug_single_archive_only' });
});
type Result = Record<string, unknown>;
export interface QaApiDeps {
  env: Record<string, string | undefined>;
  operator(request: Request): Promise<{ role: string } | Response>;
  candidates(): Promise<string[]>;
  correction(id: string): Promise<Result>;
  archive(id: string, salt: string): Promise<{ result: Result; debug: unknown }>;
  persist(id: string, doc: Result): Promise<void>;
  readRun(runId: string): Promise<Result[]>;
}
function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store, max-age=0' } });
}
export async function authorizeQa(request: Request, deps: Pick<QaApiDeps, 'env' | 'operator'>) {
  if (isCronAuthorized(request.headers.get('authorization'), deps.env.CRON_SECRET)) return { secret: true };
  const operator = await deps.operator(request);
  if (operator instanceof Response) {
    operator.headers.set('Cache-Control', 'no-store, max-age=0');
    return operator;
  }
  return operator.role === 'admin' ? { secret: false } : json({ error: 'forbidden' }, 403);
}
async function boundedJson(request: Request): Promise<unknown> {
  const max = 16 * 1024;
  if (Number(request.headers.get('content-length')) > max || !request.body) throw new Error('invalid_input');
  const reader = request.body.getReader(); let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const next = await reader.read(); if (next.done) break;
      size += next.value.byteLength;
      if (size > max) { await reader.cancel(); throw new Error('invalid_input'); }
      chunks.push(next.value);
    }
  } finally { reader.releaseLock(); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function archiveFailure(id: string, salt: string, error: ArchiveError) {
  return redactArchiveMeasurement(archiveTaskHash(id, salt), { fileKind: 'unknown', sourcePages: 0, error,
    extraction: 'not_run', models: [], variants: [], timings: { downloadMs: 0, extractMs: 0, renderMs: 0, gateMs: 0, totalMs: 0 } });
}
/** Dependency seams exercise the actual HTTP/auth/storage boundary without Firebase or models. */
export function createQaHandlers(deps: QaApiDeps) {
  return {
    async GET(request: Request) {
      const auth = await authorizeQa(request, deps); if (auth instanceof Response) return auth;
      try {
        const runId = new URL(request.url).searchParams.get('runId');
        if (runId !== null) {
          if (!z.string().uuid().safeParse(runId).success) return json({ error: 'invalid_run_id' }, 400);
          return json({ runId, results: await deps.readRun(runId) });
        }
        return json({ correctionIds: CORRECTION_CORPUS.map(c => c.id), archiveIds: await deps.candidates() });
      } catch { sanadLog.error('qa', 'read_failed'); return json({ error: 'qa_failed' }, 500); }
    },
    async POST(request: Request) {
      const auth = await authorizeQa(request, deps); if (auth instanceof Response) return auth;
      let input: z.infer<typeof QaPostSchema>;
      try {
        const parsed = QaPostSchema.safeParse(await boundedJson(request));
        if (!parsed.success) return json({ error: 'invalid_input' }, 400);
        input = parsed.data;
      } catch { return json({ error: 'invalid_input' }, 400); }
      if (input.debug && !auth.secret) return json({ error: 'debug_requires_secret' }, 403);
      if (input.kind === 'correction' && input.ids.some(id => !CORRECTION_CORPUS.some(c => c.id === id))) return json({ error: 'unknown_case' }, 400);
      // A server-held salt, never returned. The existing identity pepper is preferred; no new env file needed.
      const salt = deps.env.SANAD_ID_PEPPER?.trim() || deps.env.CRON_SECRET?.trim();
      if (input.kind === 'archive' && !salt) return json({ error: 'qa_salt_missing' }, 503);
      const runId = randomUUID(), results: Result[] = [];
      try {
        for (const id of input.ids) {
          let result: Result, debug: unknown;
          try {
            if (input.kind === 'correction') result = await deps.correction(id);
            else { const measured = await deps.archive(id, salt!); result = measured.result; debug = measured.debug; }
          } catch {
            sanadLog.error('qa', 'case_failed');
            result = input.kind === 'archive' ? archiveFailure(id, salt!, 'archive_failed')
              : { kind: 'correction', id, pass: false, reasons: ['error:correction_failed'] };
          }
          // Archive document ids contain ONLY a salted task hash, never the task id.
          const itemId = input.kind === 'archive' ? archiveTaskHash(id, salt!) : id;
          const stored = { ...result, runId, atMs: Date.now() };
          await deps.persist(`${runId}_${itemId}`, stored);
          results.push(input.debug && auth.secret && debug !== undefined ? { ...stored, debug } : stored);
        }
        return json({ runId, results });
      } catch { sanadLog.error('qa', 'persist_failed'); return json({ error: 'qa_failed', runId }, 500); }
    },
  };
}
