/**
 * /api/cv-v2/template-meta
 *
 *  GET                       (public) → merged gallery catalog (visible only)
 *  GET ?all=1                (ADMIN)  → includes hidden entries
 *  POST { action:'save', ... }   (ADMIN) → upsert a template's metadata
 *  POST { action:'delete', id }  (ADMIN) → delete a custom one / reset a builtin
 *
 * Read is public on purpose — it's just gallery copy (names, tags, prices,
 * descriptions). Writes are admin-only via verifyAdminAuth, same pattern as
 * /api/cv-v2/promo.
 */

import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminAuth } from '@/lib/admin-utils';
import {
  getMergedCatalog,
  saveTemplateMeta,
  deleteTemplateMeta,
  listTemplateVersions,
  restoreTemplateVersion,
} from '@/services/cv-v2-template-meta-server';
import { logger } from '@/lib/utils/logger';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const wantAll = url.searchParams.get('all') === '1';
  const versionsOf = url.searchParams.get('versions');

  // GET ?versions=<templateId> — admin-only history listing.
  if (versionsOf) {
    const admin = await verifyAdminAuth(req);
    if (!admin.ok) return admin.res;
    try {
      const versions = await listTemplateVersions(versionsOf);
      return NextResponse.json({ versions }, { headers: { 'Cache-Control': 'no-store' } });
    } catch (e) {
      logger.error('[cv-v2 template-meta] versions GET failed', e);
      return NextResponse.json({ error: 'read_failed' }, { status: 500 });
    }
  }

  let includeHidden = false;
  if (wantAll) {
    const admin = await verifyAdminAuth(req);
    if (!admin.ok) return admin.res;
    includeHidden = true;
  }
  try {
    const catalog = await getMergedCatalog({ includeHidden });
    return NextResponse.json(
      { catalog },
      { headers: { 'Cache-Control': includeHidden ? 'no-store' : 'public, max-age=60' } },
    );
  } catch (e) {
    logger.error('[cv-v2 template-meta] GET failed', e);
    return NextResponse.json({ error: 'read_failed' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const admin = await verifyAdminAuth(req);
  if (!admin.ok) return admin.res;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'bad_json' }, { status: 400 });
  }

  const action = String(body.action || 'save');

  try {
    if (action === 'delete') {
      await deleteTemplateMeta(String(body.id || ''));
      return NextResponse.json({ success: true });
    }
    if (action === 'save') {
      const saved = await saveTemplateMeta(body, admin.uid);
      return NextResponse.json({ success: true, template: saved });
    }
    if (action === 'restore_version') {
      const tplId = String(body.id || '');
      const versionId = String(body.versionId || '');
      if (!tplId || !versionId) {
        return NextResponse.json({ error: 'MISSING_ID' }, { status: 400 });
      }
      const restored = await restoreTemplateVersion(tplId, versionId, admin.uid);
      return NextResponse.json({ success: true, template: restored });
    }
    return NextResponse.json({ error: 'unknown_action' }, { status: 400 });
  } catch (e) {
    const m = e instanceof Error ? e.message : 'error';
    logger.warn('[cv-v2 template-meta] write failed', { action, m });
    return NextResponse.json({ error: m }, { status: 400 });
  }
}
