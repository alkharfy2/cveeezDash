import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { sanadConversationAccess } from '@/lib/gateway/sanad-conversation-access';
import { suppressionMillis } from '@/lib/gateway/suppression-policy';
import { fetchWahaMediaBytes } from '@/lib/gateway/waha-client';
import { conversationIdFor } from '@/lib/sanad/funnel/ids';
import { GatewayActionError } from '@/lib/sanad/gateway/actions';
import { sanadLog } from '@/lib/sanad/redact';
import { readFileForSubject, SANAD_FILES_COLLECTION, validFileId } from '@/lib/sanad/storage/files';
import { privateR2Store } from '@/lib/sanad/storage/r2-private';

// Admin-only view of a customer file in a Sanad-owned gateway chat (owner request, Dec 21).
// Those messages never get a public R2 link (save.ts drops mediaPending), so moderators keep
// seeing «ملف خاص بسند». The admin can open the file from Sanad's private bucket, or, for files
// Sanad did not store (docx, oversize, not yet processed), from WAHA's host copy (kept 72h).
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

const MAX_BYTES = 30 * 1024 * 1024; // same cap as the public gateway download
// Served on our origin: anything that could run script (html, svg, xml) goes out as a download.
const SAFE_TYPES = /^(image\/(jpeg|png|webp|gif)|audio\/[a-z0-9.+-]+|video\/(mp4|3gpp|webm)|application\/pdf|application\/msword|application\/vnd\.openxmlformats-officedocument\.[a-z.]+)$/;
const HEADERS = {
  'Cache-Control': 'private, no-store, max-age=0',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
};

const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: HEADERS });

export async function GET(request: NextRequest) {
  const op = await requireOperator(request, { checkRevoked: true });
  if (op instanceof NextResponse) return op;
  if (op.role !== 'admin') return fail('للأدمن فقط', 403);
  const messageId = request.nextUrl.searchParams.get('messageId') ?? '';
  if (!messageId || messageId.includes('/') || messageId.length > 512) return fail('invalid_message_id', 400);
  try {
    const db = getAdminDb();
    const m = (await db.collection('gateway_messages').doc(messageId).get()).data();
    if (!m || m.privacy !== 'sanad') return fail('not_found', 404);
    // An erasure request purges the message: its file must stay gone for everyone.
    if (m.content?.purged === true) return fail('الملف اتمسح بطلب العميل', 410);
    const { conversation: g } = await sanadConversationAccess(op, m.conversationId);
    // Same erasure fence as handoff-media.ts: before the purge cron reaches it, a message sent
    // before the customer's erasure request is already gone.
    const c = (await db.collection('sanad_conversations')
      .doc(g?.sanad?.convId ?? conversationIdFor('gateway', m.conversationId)).get()).data();
    const erased = Math.max(g?.sanad?.erasureInboundAtMs ?? 0, g?.sanad?.erasureRequestedAtMs ?? 0,
      c?.state?.erasureRequestedAtMs ?? 0, c?.purge?.dueAtMs ?? 0);
    if (erased && (suppressionMillis(m.timestamp) ?? 0) <= erased) return fail('الملف اتمسح بطلب العميل', 410);

    let file: { bytes: Uint8Array; contentType: string } | null = null;
    let source: 'sanad' | 'waha' = 'sanad';
    const fileId = typeof m.sanadFileId === 'string' ? m.sanadFileId : '';
    if (fileId) {
      // Sanad stored it: the private bucket is the only source, so a revoked/purged file stays gone.
      const meta = validFileId(fileId) ? (await db.collection(SANAD_FILES_COLLECTION).doc(fileId).get()).data() : undefined;
      if (typeof meta?.subjectKey === 'string') {
        file = await readFileForSubject({ db, store: privateR2Store() }, fileId, meta.subjectKey);
      }
      if (!file) return fail('الملف اتمسح أو مش متاح', 410);
    } else {
      source = 'waha';
      if (typeof m.channelNumberId !== 'string' || typeof m.providerMessageId !== 'string') return fail('الملف مش متاح', 404);
      const bytes = await fetchWahaMediaBytes(m.channelNumberId, m.providerMessageId,
        m.content?.fileName ?? null, m.content?.mimeType ?? null, MAX_BYTES);
      if (!bytes) return fail('الملف مش متاح على البوابة (بيتمسح بعد 72 ساعة)', 404);
      file = { bytes, contentType: String(m.content?.mimeType ?? '') };
    }
    const type = file.contentType.split(';', 1)[0].trim().toLowerCase();
    // Same audit trail as staff handoff reads (handoff-media.ts), never the raw conversation id.
    await db.collection('sanad_file_access').add({ ...(fileId ? { fileId } : {}), actorUid: op.uid,
      action: 'admin_read', source, atMs: Date.now(),
      conversationKey: createHash('sha256').update(String(m.conversationId)).digest('hex') });
    sanadLog.info('private-file', 'admin opened a private Sanad file', { source });
    return new Response(Buffer.from(file.bytes), {
      status: 200,
      headers: {
        ...HEADERS,
        'Content-Type': SAFE_TYPES.test(type) ? type : 'application/octet-stream',
        'Content-Disposition': 'inline',
        'Content-Length': String(file.bytes.byteLength),
      },
    });
  } catch (error) {
    if (error instanceof GatewayActionError) return fail(error.message, error.status);
    sanadLog.error('private-file', 'read failed', { error: error instanceof Error ? error.name : 'UnknownError' });
    return fail('تعذّر فتح الملف — جرّب تاني', 500);
  }
}
