import { NextRequest } from 'next/server';
import { PATCH as officialPatch } from '../conversations/route';

/**
 * PATCH /api/whatsapp/conversations-sales — PromptMaster's official line.
 *
 * Forwards to the Cveeez route with `channel: 'promptmaster'`, so both numbers run the SAME
 * actions and guards (assign/transfer for managers only, unlock, stage, AI hand-back…).
 *
 * This used to be its own weaker copy: assign/transfer wrote `assignedModeratorId` — a field
 * nothing reads, so a transferred thread still looked unassigned — had no manager guard, and
 * had no unlock/stage at all. The URL stays because the chat panel reaches it through
 * channel-config (`conversationsEndpoint`).
 */
export async function PATCH(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  const headers = new Headers(request.headers);
  headers.delete('content-length'); // the forwarded body is re-serialised
  return officialPatch(
    new NextRequest(request.url, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ ...body, channel: 'promptmaster' }),
    }),
  );
}
