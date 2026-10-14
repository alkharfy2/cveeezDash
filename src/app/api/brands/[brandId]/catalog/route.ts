import { NextRequest, NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { apiError, parseVia } from '@/lib/orders/server/common';
import { listCatalog, saveCatalogItem, archiveCatalogItem } from '@/lib/orders/server/catalog-store';
import { loadBrandAttributes, saveBrandAttributes } from '@/lib/orders/server/attributes-store';
type Context = { params: Promise<{ brandId: string }> };
export async function GET(request: NextRequest, context: Context) {
  const op = await requireCapability(request, 'catalog.view');
  if (op instanceof NextResponse) return op;
  try {
    const { brandId } = await context.params;
    // listCatalog checks brand access first; the template is the same brand's (one extra read).
    const items = await listCatalog(brandId, op, request.nextUrl.searchParams.get('all') === '1', parseVia(request.nextUrl.searchParams.get('conversation')));
    return NextResponse.json({ items, attributes: await loadBrandAttributes(brandId) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch(e) { return apiError(e); }
}
export async function POST(request: NextRequest, context: Context) {
  const op = await requireCapability(request, 'catalog.manage');
  if (op instanceof NextResponse) return op;
  try {
    const { brandId } = await context.params;
    const data = await request.json();
    if (data.action === 'attributes') return NextResponse.json(await saveBrandAttributes(brandId, data.attributes, op));
    return NextResponse.json(data.action === 'archive' ? await archiveCatalogItem(brandId, data.id, op) : await saveCatalogItem(brandId, data.id, data, op));
  } catch(e) { return apiError(e); }
}
