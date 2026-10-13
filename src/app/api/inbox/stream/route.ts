import { NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { inboxFeed, isFeedChannel, type FeedChange } from '@/lib/server/inbox-feed';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Streams are capped so tokens are re-checked and clients move to the new container after a
// deploy; the client reconnects at once from the last version it saw (no reload).
const MAX_STREAM_MS = 5 * 60_000;
const PING_MS = 20_000;

/**
 * Live inbox list changes (Server-Sent Events) after the versions in `from`
 * ("cveeez:<epoch>:<version>,gateway:<epoch>:<version>"). Events:
 *   changes {channel, version, changes}  — apply in order
 *   stale   {channel}                    — version too old / server restarted: reload /api/inbox/feed
 *   failed  {channel}                    — the feed broke: reconnect later or fall back
 */
export async function GET(req: Request) {
  if (process.env.INBOX_FEED === 'off') return NextResponse.json({ error: 'feed_off' }, { status: 503 });
  const op = await requireOperator(req);
  if (op instanceof NextResponse) return op;
  const from = (new URL(req.url).searchParams.get('from') ?? '').split(',').map((part) => {
    const [channel, epoch, version] = part.split(':');
    return { channel, epoch, version: Number(version) };
  }).filter((f): f is { channel: Parameters<typeof inboxFeed>[1]; epoch: string; version: number } =>
    isFeedChannel(f.channel) && !!f.epoch && Number.isInteger(f.version) && f.version >= 0);
  if (!from.length) return NextResponse.json({ error: 'bad_request' }, { status: 400 });

  const encoder = new TextEncoder();
  const stops: Array<() => void> = [];
  let closed = false;
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
  const close = () => {
    if (closed) return;
    closed = true;
    for (const stop of stops) stop();
    try { controllerRef?.close(); } catch { /* already closed */ }
  };
  const write = (chunk: string) => {
    if (closed || !controllerRef) return;
    try { controllerRef.enqueue(encoder.encode(chunk)); } catch { close(); }
  };
  const send = (event: string, payload: unknown) => write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      controllerRef = controller;
      req.signal.addEventListener('abort', close);
      write(': open\n\n');
      for (const { channel, epoch, version } of from) {
        if (closed) return;
        try {
          const followed = await inboxFeed(getAdminDb, channel).follow(epoch, version, {
            onChanges: (next: number, changes: FeedChange[]) => send('changes', { channel, version: next, changes }),
            onError: () => send('failed', { channel }),
          });
          if (!followed) { send('stale', { channel }); continue; }
          stops.push(followed.stop);
          if (followed.changes.length) send('changes', { channel, version: followed.version, changes: followed.changes });
        } catch (error) {
          console.error('[inbox/stream] ' + channel, error);
          send('failed', { channel });
        }
      }
      const ping = setInterval(() => write(': ping\n\n'), PING_MS);
      const cap = setTimeout(close, MAX_STREAM_MS);
      stops.push(() => clearInterval(ping), () => clearTimeout(cap));
    },
    cancel() { close(); },
  });
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      // no-transform: Next's compression skips it, so events are not held back in a gzip buffer.
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}
