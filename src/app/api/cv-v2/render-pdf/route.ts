/**
 * POST /api/cv-v2/render-pdf — the editor's PDF export.
 *
 * ── Why this is 100 lines instead of the site's 363 ────────────────────────
 *
 * The upstream route is the paid consumer export path, and most of it is that
 * product's commerce: load the tier, verify a 50 EGP per-CV unlock, block paid
 * templates for free users, consume a lifetime download quota, refund it if the
 * render throws. None of that exists here — the client already paid a human
 * before the task was created, and the person exporting is an employee.
 *
 * Vendored as-is, it returned 500 in production while the DOCX export beside it
 * returned 200, because its first act is to read `users/{uid}/cv-v2-unlocks`
 * and `.../cv-v2-entitlements` — collections this project's Firestore does not
 * have.
 *
 * So it delegates to the renderer that already works. That path was gated in
 * phase 0 against a deliberately hostile Arabic fixture and verified twice: the
 * PDF carries embedded CID fonts and a real text layer (an ATS can read it),
 * and Arabic shapes correctly because the fonts are inlined as data: URIs
 * rather than fetched over HTTP — which is CORS-blocked under `setContent` and
 * silently degrades to tofu.
 *
 * ONE renderer for the preview page and the editor. Two would eventually
 * disagree, and the disagreement would ship to a client.
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireStaff } from '@/lib/api-auth';
import { rateLimit, getClientIp } from '@/lib/rate-limiter';
import { ProfileSchema, DocumentSchema } from '@/lib/cv-v2/schema';
import { renderCvPdf } from '@/lib/cv-v2/render/render-cv-pdf';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const limited = rateLimit(getClientIp(req), { maxRequests: 20, windowMs: 60_000 });
  if (limited) return limited;

  // Staff-only. There is no per-document check here on purpose: the editor
  // posts the document it already holds in memory, so this route renders what
  // it is given rather than reading anything it could leak.
  const op = await requireStaff(req);
  if (op instanceof NextResponse) return op;

  let body: { profile?: unknown; document?: unknown; language?: unknown; atsMode?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'bad_json' }, { status: 400 });
  }

  const profileParsed = ProfileSchema.safeParse(body.profile);
  if (!profileParsed.success) {
    return NextResponse.json({ error: 'invalid_profile' }, { status: 400 });
  }
  const docParsed = DocumentSchema.safeParse(body.document);
  if (!docParsed.success) {
    return NextResponse.json({ error: 'invalid_document' }, { status: 400 });
  }

  const profile = profileParsed.data;
  const cvDoc = docParsed.data;
  const docLang: 'ar' | 'en' = cvDoc.language === 'bilingual' ? 'ar' : cvDoc.language;
  const language: 'ar' | 'en' =
    body.language === 'ar' || body.language === 'en' ? body.language : docLang || 'ar';

  try {
    const { pdf, pages, squeezed } = await renderCvPdf({
      profile,
      document: cvDoc,
      language,
      // Never. A moderator's export is a paid deliverable; an "upgrade for a
      // clean PDF" footer on it would be the company defacing its own product.
      watermark: false,
      // Honour the editor's ATS Mode pill, so the printed file matches the
      // preview the moderator approved.
      atsMode: body.atsMode === true,
      origin: req.nextUrl.origin,
    });

    /**
     * AN HTTP HEADER CANNOT HOLD ARABIC.
     *
     * The previous line kept Arabic letters on purpose (`[^\w؀-ۿ-]`) and put
     * them straight into Content-Disposition. Header values are ByteStrings, so
     * the first Arabic character throws:
     *
     *   Cannot convert argument to a ByteString because the character at
     *   index 22 has a value of 1585 which is greater than 255
     *
     * 1585 is «ر». The whole response then failed, and since most clients here
     * have an Arabic name and no English side, PDF download was broken for
     * almost every real CV — while Word kept working, because export-docx had
     * already solved this and this route did not copy it.
     *
     * RFC 6266/5987: a plain `filename` for old clients, ASCII only, and
     * `filename*` carrying the real UTF-8 name percent-encoded. Browsers prefer
     * `filename*`, so the client still gets «سارة أحمد.pdf».
     */
    const rawName = (profile.fullName?.en || profile.fullName?.ar || 'cv').trim();
    const base = `${rawName}-${cvDoc.preset}-${language}`;
    const asciiBase =
      base
        .replace(/[^\w-]+/g, '-')
        .replace(/-{2,}/g, '-')
        .replace(/^-+|-+$/g, '') || `cv-${cvDoc.preset}-${language}`;
    const utf8Name = encodeURIComponent(`${base}.pdf`);
    return new NextResponse(new Uint8Array(pdf), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Length': String(pdf.length),
        'Cache-Control': 'private, no-store',
        // The fit pass's own numbers. Without them a page that did not collapse
        // is indistinguishable from a fit pass that never ran.
        'X-Cv-Fit': `pages=${pages.toFixed(2)};squeezed=${squeezed}`,
        'Content-Disposition': `attachment; filename="${asciiBase}.pdf"; filename*=UTF-8''${utf8Name}`,
      },
    });
  } catch (e) {
    console.error('[cv-v2 render-pdf] failed', e);
    return NextResponse.json(
      { error: 'render_failed', detail: e instanceof Error ? e.message.slice(0, 300) : 'unknown' },
      { status: 500 },
    );
  }
}
