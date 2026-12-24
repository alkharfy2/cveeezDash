/**
 * Where a tapped notification opens.
 *
 * `link` wins: it names the exact page, and for a chat it carries `&channel=` too. The app used to read
 * `conversationId` only, so an alert that sent just a link (every Sanad, task and attendance alert)
 * opened the app and went nowhere. Only a page of this dashboard is accepted.
 */
export function pushTapUrl(data: Record<string, unknown> | null | undefined): string | null {
  const link = data?.link;
  if (typeof link === 'string' && /^\/dashboard(?:[/?#]|$)/.test(link)) return link;
  const conversationId = data?.conversationId;
  return typeof conversationId === 'string' && conversationId
    ? `/dashboard/whatsapp?conversation=${encodeURIComponent(conversationId)}` : null;
}
