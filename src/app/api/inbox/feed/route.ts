import { NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { inboxFeed, isFeedChannel } from '@/lib/server/inbox-feed';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Inbox list from the shared server feed (see src/lib/server/inbox-feed.ts) — the same
 * documents the page's own Firestore listener returned, served from memory.
 * `since` (ms) = compact clients' «today + yesterday» window. Kill-switch: INBOX_FEED=off
 * (the page then falls back to its direct Firestore listeners).
 */
export async function GET(req: Request) {
  if (process.env.INBOX_FEED === 'off') return NextResponse.json({ error: 'feed_off' }, { status: 503 });
  const op = await requireOperator(req);
  if (op instanceof NextResponse) return op;
  const params = new URL(req.url).searchParams;
  const channels = (params.get('channels') ?? '').split(',').filter(isFeedChannel);
  const sinceMs = params.has('since') ? Number(params.get('since')) : undefined;
  if (!channels.length || (sinceMs !== undefined && !Number.isFinite(sinceMs))) {
    return NextResponse.json({ error: 'bad_request' }, { status: 400 });
  }
  const feeds = Object.fromEntries(await Promise.all(channels.map(async (channel) => {
    try {
      return [channel, await inboxFeed(getAdminDb, channel).full(sinceMs)] as const;
    } catch (error) {
      console.error('[inbox/feed] ' + channel, error);
      return [channel, { error: 'unavailable' }] as const;
    }
  })));
  return NextResponse.json({ feeds }, { headers: { 'Cache-Control': 'private, no-store' } });
}
