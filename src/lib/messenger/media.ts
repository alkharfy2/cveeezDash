// Customer media on Messenger → our R2, like every WhatsApp line (Oct-2026).
//
// Messenger hands us Meta-CDN links (scontent…fbcdn.net / cdn.fbsbx.com) that are signed and
// expire, so a customer's photo or file used to vanish from the thread after a while, and the
// poll path didn't keep attachments at all (just «[مرفق]»). Same shape as the gateway's
// downloadWahaMediaToR2: size cap, never throws, null = keep whatever link we had.

const MEDIA_MAX_BYTES = 30 * 1024 * 1024;

// Only Meta's own CDNs — the URL comes from a payload, so never fetch an arbitrary host (SSRF).
const META_MEDIA_HOST = /(^|\.)(fbcdn\.net|fbsbx\.com|facebook\.com|fb\.com|cdninstagram\.com)$/i;

const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp',
  'video/mp4': 'mp4', 'video/quicktime': 'mov', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3',
  'audio/aac': 'aac', 'audio/ogg': 'ogg', 'application/pdf': 'pdf',
};

function extFor(url: string, mime: string): string {
  if (EXT_BY_MIME[mime]) return EXT_BY_MIME[mime];
  const fromPath = new URL(url).pathname.match(/\.([a-z0-9]{2,5})$/i)?.[1];
  return fromPath ? fromPath.toLowerCase() : 'bin';
}

export async function rehostMessengerMedia(url: string, mid: string, mimeHint?: string): Promise<string | null> {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return null;
  }
  if (!META_MEDIA_HOST.test(host)) return null;
  let buf: Buffer;
  let mime: string;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(25_000) });
    if (!res.ok) return null;
    const len = Number(res.headers.get('content-length') || '0');
    if (len > MEDIA_MAX_BYTES) return null;
    const ab = await res.arrayBuffer();
    if (ab.byteLength > MEDIA_MAX_BYTES) return null;
    buf = Buffer.from(ab);
    mime = (res.headers.get('content-type') || mimeHint || 'application/octet-stream').split(';')[0].trim();
  } catch (e) {
    console.error('[messenger-media] fetch failed', mid, e);
    return null;
  }
  try {
    const { PutObjectCommand } = await import('@aws-sdk/client-s3');
    const { r2Client, R2_BUCKET, R2_PUBLIC_URL } = await import('@/lib/r2');
    const key = `messenger-media/${Date.now()}-${mid.replace(/[^a-zA-Z0-9_-]/g, '').slice(-40)}.${extFor(url, mime)}`;
    await r2Client.send(new PutObjectCommand({
      Bucket: R2_BUCKET,
      Key: key,
      Body: buf,
      ContentType: mime,
      CacheControl: 'public, max-age=31536000',
    }));
    return `${R2_PUBLIC_URL}/${key}`;
  } catch (e) {
    console.error('[messenger-media] R2 upload failed', mid, e);
    return null;
  }
}

/** A Graph Message attachment (poll path) → our message type + the best download link. */
export function graphAttachmentMedia(a: {
  mime_type?: string;
  name?: string;
  file_url?: string;
  image_data?: { url?: string };
  video_data?: { url?: string };
}): { type: 'image' | 'video' | 'audio' | 'document'; url: string; mime?: string; fileName?: string } | null {
  const mime = a.mime_type || '';
  if (a.image_data?.url) return { type: 'image', url: a.image_data.url, mime, fileName: a.name };
  if (a.video_data?.url) return { type: 'video', url: a.video_data.url, mime, fileName: a.name };
  if (!a.file_url) return null;
  const type = mime.startsWith('audio/') ? 'audio' : mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : 'document';
  return { type, url: a.file_url, mime, fileName: a.name };
}
