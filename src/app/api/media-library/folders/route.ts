import { NextRequest, NextResponse } from 'next/server';
import { requireOperator, requireCapability } from '@/lib/api-auth';
import { listMediaFolders, createMediaFolder, archiveMediaFolder } from '@/lib/gateway/media-folders';
import { recordAudit } from '@/lib/audit/audit-log';
import { apiError, ApiError } from '@/lib/orders/server/common';

export const dynamic = 'force-dynamic';

function cleanScope(raw: string | null | undefined): string {
  return (String(raw || 'global')).replace(/[^a-z0-9-]/gi, '').slice(0, 40) || 'global';
}

// GET /api/media-library/folders?scope=<brand> — folders for that scope.
export async function GET(request: NextRequest) {
  const auth = await requireOperator(request);
  if (auth instanceof NextResponse) return auth;
  const scope = cleanScope(request.nextUrl.searchParams.get('scope'));
  const folders = await listMediaFolders(scope);
  return NextResponse.json({ folders });
}

// POST /api/media-library/folders — create a folder { scope, name }.
export async function POST(request: NextRequest) {
  const auth = await requireOperator(request);
  if (auth instanceof NextResponse) return auth;
  let body: { scope?: string; name?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'bad json' }, { status: 400 });
  }
  const scope = cleanScope(body.scope);
  const name = String(body.name || '').trim().slice(0, 80);
  if (!name) return NextResponse.json({ error: 'اسم الفولدر مطلوب' }, { status: 400 });
  try {
    const folder = await createMediaFolder({ scope, name, createdBy: auth.uid });
    return NextResponse.json({ ok: true, folder });
  } catch (e) { return apiError(new ApiError((e as Error).message)); }
}

// DELETE /api/media-library/folders?id=<folderId> — admin only. ARCHIVES the folder and its items
// (never deletes — owner rule, Oct 2026); they leave every list but their R2 files stay.
export async function DELETE(request: NextRequest) {
  const auth = await requireCapability(request, 'media.manage');
  if (auth instanceof NextResponse) return auth;
  const id = request.nextUrl.searchParams.get('id') || '';
  if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });
  let archived: number;
  try { archived = await archiveMediaFolder(id, auth.uid); }
  catch (e) { return apiError(new ApiError((e as Error).message)); }
  await recordAudit({
    action: 'media_folder.archive',
    actorUid: auth.uid,
    actorName: auth.name,
    target: { collection: 'gateway_media_folders', id },
    after: { archivedItems: archived },
  });
  // `deletedItems` kept for existing clients; nothing is deleted.
  return NextResponse.json({ ok: true, archivedItems: archived, deletedItems: archived });
}
