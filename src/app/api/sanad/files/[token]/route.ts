import { getAdminDb } from '@/lib/firebase-admin';
import { getSanadRuntime } from '@/lib/sanad/config';
import { privateR2Store, SanadStorageMisconfigured } from '@/lib/sanad/storage/r2-private';
import { handleSanadFileRequest, sanadFileNotFound, type SanadFileResponse } from '@/lib/sanad/storage/serve';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function response(result: SanadFileResponse): Response {
  return new Response(result.body ? Buffer.from(result.body) : null, { status: result.status, headers: result.headers });
}

export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  try {
    const runtime = await getSanadRuntime();
    if (!runtime.enabled) return response(sanadFileNotFound('file request disabled'));
    const store = privateR2Store();
    const { token } = await params;
    return response(await handleSanadFileRequest(token, {
      db: getAdminDb(), store, runtime, env: process.env, nowMs: Date.now(),
    }));
  } catch (error) {
    return response(sanadFileNotFound(error instanceof SanadStorageMisconfigured
      ? 'private file storage misconfigured' : 'file request unavailable'));
  }
}
