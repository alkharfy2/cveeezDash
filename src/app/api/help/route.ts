import { NextResponse } from 'next/server';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { requireCapability } from '@/lib/api-auth';
import { can } from '@/lib/access/capabilities';
import { visibleGuideSections } from '@/lib/dashboard-guide';
export async function GET(request: Request) {
  const actor = await requireCapability(request, 'dashboard.view');
  if (actor instanceof NextResponse) return actor;
  if (actor.role === 'client') return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  const markdown = await readFile(join(process.cwd(), 'docs/dashboard-v2/user-guide.md'), 'utf8');
  const sections = visibleGuideSections(markdown, capability => can(actor.access, capability));
  return NextResponse.json({ sections }, { headers: { 'Cache-Control': 'no-store' } });
}
