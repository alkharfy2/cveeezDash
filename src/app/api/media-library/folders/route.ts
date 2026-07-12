import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { listMediaFolders, createMediaFolder, deleteMediaFolder } from '@/lib/gateway/media-folders';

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
  const folder = await createMediaFolder({ scope, name, createdBy: auth.uid });
  return NextResponse.json({ ok: true, folder });
}

// DELETE /api/media-library/folders?id=<folderId> — admin only (wipes the folder + all its items).
export async function DELETE(request: NextRequest) {
  const auth = await requireOperator(request);
  if (auth instanceof NextResponse) return auth;
  if (auth.role !== 'admin') return NextResponse.json({ error: 'admin only' }, { status: 403 });
  const id = request.nextUrl.searchParams.get('id') || '';
  if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });
  const deleted = await deleteMediaFolder(id);
  return NextResponse.json({ ok: true, deletedItems: deleted });
}
