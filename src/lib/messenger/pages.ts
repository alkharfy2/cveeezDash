// Registry of the Facebook Pages whose Messenger inbox lands in the dashboard.
//
// The original page (Cveeez) is configured by env (MESSENGER_PAGE_ID +
// MESSENGER_PAGE_ACCESS_TOKEN) and is the `primary` page — SendPulse and every
// legacy conversation doc without a `pageId` belong to it.
//
// Extra pages (e.g. مكة ستور) live in Firestore `messenger_meta/pages`
// ({ extra: [{ pageId, brandId, name }] }), written by
// `npx tsx scripts/messenger-pages.mts add <pageId> <brandId>` — no redeploy and no
// server env edit. No token is stored there: an extra page's token is derived at
// runtime from the System User token (the same /me/accounts trick that produced the
// primary page token), so the only Meta-side requirement is that the System User
// `cveez-api` has the page assigned in Business Settings. A page outside the business
// portfolio can still be wired with an explicit MESSENGER_PAGE_TOKEN_<pageId> env.
//
// Both lookups are cached in-module: the VPS runs one long-lived container, so this is
// one Firestore read per 5 minutes, not one per webhook.

import { getBrandRegistry } from '../brands/server';
import { getDb } from '../whatsapp/db';

export interface MessengerPage {
  pageId: string;
  /** Brand this page's conversations roll up to (src/lib/whatsapp/brand-access.ts). */
  brandId: string;
  name?: string;
  primary: boolean;
}

const env = (k: string) => (process.env[k] || '').trim();
const GRAPH = () => `https://graph.facebook.com/${process.env.WHATSAPP_API_VERSION || 'v22.0'}`;

const REGISTRY_TTL_MS = 5 * 60 * 1000;
const TOKEN_TTL_MS = 6 * 60 * 60 * 1000;
const TOKEN_FAIL_TTL_MS = 10 * 60 * 1000;

export function primaryMessengerPage(): MessengerPage | null {
  const pageId = env('MESSENGER_PAGE_ID');
  return pageId ? { pageId, brandId: 'cveeez', name: 'Cveeez', primary: true } : null;
}

let registryCache: { at: number; pages: MessengerPage[] } | null = null;

/** Every connected page, primary first. Never throws — a registry read failure keeps the primary page working. */
export async function getMessengerPages(): Promise<MessengerPage[]> {
  if (registryCache && Date.now() - registryCache.at < REGISTRY_TTL_MS) return registryCache.pages;

  const primary = primaryMessengerPage();
  const pages: MessengerPage[] = primary ? [primary] : [];
  try {
    const snap = await getDb().collection('messenger_meta').doc('pages').get();
    const extra = (snap.data()?.extra || []) as Array<{ pageId?: unknown; brandId?: unknown; name?: unknown }>;
    for (const p of extra) {
      const pageId = String(p.pageId || '').trim();
      const brandId = String(p.brandId || '').trim();
      if (!/^\d{5,25}$/.test(pageId) || !brandId) continue;
      if (pages.some((x) => x.pageId === pageId)) continue;
      pages.push({ pageId, brandId, name: typeof p.name === 'string' ? p.name : undefined, primary: false });
    }
  } catch (e) {
    console.error('[messenger-pages] registry read failed (primary page only):', e);
    // Short cache so a transient failure is retried soon, not after 5 minutes.
    registryCache = { at: Date.now() - REGISTRY_TTL_MS + 30_000, pages };
    return pages;
  }
  const brands = await getBrandRegistry().catch(() => []);
  for (const page of pages) {
    const owner = brands.find(b => b.channels.some(c => c.type === 'messenger' && c.id === page.pageId));
    if (owner) { page.brandId = owner.id; page.name = owner.label; }
  }
  registryCache = { at: Date.now(), pages };
  return pages;
}

export async function findMessengerPage(pageId: string | null | undefined): Promise<MessengerPage | null> {
  if (!pageId) return primaryMessengerPage();
  return (await getMessengerPages()).find((p) => p.pageId === pageId) || null;
}

/**
 * The page a conversation belongs to. Docs written before multi-page support have no
 * `pageId` — they are all the primary page's.
 */
export async function pageForConversation(conv: { pageId?: unknown } | undefined | null): Promise<MessengerPage | null> {
  const pageId = typeof conv?.pageId === 'string' && conv.pageId ? conv.pageId : null;
  return findMessengerPage(pageId);
}

const tokenCache = new Map<string, { at: number; token: string }>();

/** Page access token for Send/Graph calls. Empty string = this page can't be reached right now. */
export async function getMessengerPageToken(page: MessengerPage): Promise<string> {
  if (page.primary) return env('MESSENGER_PAGE_ACCESS_TOKEN');

  const explicit = env(`MESSENGER_PAGE_TOKEN_${page.pageId}`);
  if (explicit) return explicit;

  const cached = tokenCache.get(page.pageId);
  if (cached && Date.now() - cached.at < (cached.token ? TOKEN_TTL_MS : TOKEN_FAIL_TTL_MS)) return cached.token;

  const systemUserToken = env('FACEBOOK_ACCESS_TOKEN') || env('WHATSAPP_ACCESS_TOKEN');
  let token = '';
  if (systemUserToken) {
    try {
      const res = await fetch(
        `${GRAPH()}/${page.pageId}?fields=access_token&access_token=${encodeURIComponent(systemUserToken)}`,
      );
      const json = await res.json();
      token = typeof json?.access_token === 'string' ? json.access_token : '';
      if (!token) {
        console.error(
          `[messenger-pages] no token for page ${page.pageId} — is it assigned to the System User in Business Settings?`,
          json?.error?.message || '',
        );
      }
    } catch (e) {
      console.error(`[messenger-pages] token fetch failed for page ${page.pageId}:`, e);
    }
  }
  tokenCache.set(page.pageId, { at: Date.now(), token });
  return token;
}

export function invalidateMessengerPages() { registryCache = null; }
