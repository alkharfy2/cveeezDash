import { NextResponse } from 'next/server';
import { R2_PUBLIC_URL } from '@/lib/r2';

export const runtime = 'nodejs';

// GET /api/whatsapp/media-proxy?url=<r2 public url>
//
// Same-origin relay for WhatsApp media stored in our public R2 bucket. Used only
// by the "download conversation" PDF export: html2canvas taints the canvas when
// it draws cross-origin images, which blocks reading the pixels back out. Serving
// the same already-public bytes from our own origin avoids the taint entirely.
//
// Security: NO new data is exposed — every reachable object is already public via
// its R2 URL. The route is hard-locked to the exact R2_PUBLIC_URL prefix, so it
// cannot be used as an SSRF pivot to other hosts/internal IPs. If R2_PUBLIC_URL is
// unset we reject everything (an empty prefix would otherwise match any url). No
// auth guard on purpose: it relays public bytes and is hit once per image, so
// requiring an operator here would add a Firestore user-read per image.
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const url = (searchParams.get('url') || '').trim();

  if (!R2_PUBLIC_URL || !url.startsWith(R2_PUBLIC_URL)) {
    return NextResponse.json({ error: 'invalid_url' }, { status: 400 });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const upstream = await fetch(url, { cache: 'no-store', signal: controller.signal });
    if (!upstream.ok) {
      return NextResponse.json({ error: 'fetch_failed', status: upstream.status }, { status: 502 });
    }

    // Guard against relaying anything huge (media here is small images/docs).
    const len = Number(upstream.headers.get('content-length') || 0);
    if (len > 25 * 1024 * 1024) {
      return NextResponse.json({ error: 'too_large' }, { status: 413 });
    }

    const buf = await upstream.arrayBuffer();
    return new NextResponse(buf, {
      status: 200,
      headers: {
        'Content-Type': upstream.headers.get('content-type') || 'application/octet-stream',
        // Cache so re-exporting the same conversation doesn't re-fetch every image.
        'Cache-Control': 'private, max-age=3600',
      },
    });
  } catch {
    return NextResponse.json({ error: 'proxy_error' }, { status: 502 });
  } finally {
    clearTimeout(timeout);
  }
}
