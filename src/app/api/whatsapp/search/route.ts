import { NextRequest, NextResponse } from 'next/server';
import { getFirestore } from 'firebase-admin/firestore';
import { requireOperator } from '@/lib/api-auth';
import { getAdminApp } from '@/lib/firebase-admin';

/**
 * Cross-inbox conversation search.
 *
 * Exists because moderators now stream an OWNERSHIP-SCOPED slice of
 * `whatsapp_conversations` (their own + AI-owned + a small unassigned tail) instead of
 * the newest 1,000 documents. That is what made the inbox fast, but it also means the
 * client-side search box can only ever match what was downloaded. A moderator must
 * still be able to find a customer who calls in, or one a colleague asks about — so
 * search goes through the server, which reads with the Admin SDK across every channel.
 *
 * Deliberately read-only and lightweight: it returns just enough to render a result row
 * and open the conversation. Opening it is still subject to the normal per-brand guard.
 */

const COLLECTIONS: Array<{ col: string; channel: string }> = [
  { col: 'whatsapp_conversations', channel: 'cveeez' },
  { col: 'sales_whatsapp_conversations', channel: 'promptmaster' },
  { col: 'gateway_conversations', channel: 'gateway' },
  { col: 'messenger_conversations', channel: 'messenger' },
];

// Only the fields the conversation row actually renders.
const FIELDS = [
  'clientName', 'clientPhone', 'lastMessage', 'lastMessageAt', 'lastMessageDirection',
  'unreadCount', 'status', 'tags', 'assignedModerator', 'assignedModeratorName',
  'assignedModeratorId', 'clientClassification', 'brandId', 'escalated', 'aiPaused',
  'serviceWindowExpiresAt',
  // حقول الملكية. من غيرها نتيجة البحث بتوصل بلا `ownerLocked`/`coveredBy`، يعني
  // `ownerOf` بترجع للتعيين الجاري بدل المالك المقفول، والمودريتور اللي **بيغطّي**
  // محادثة كان بيلاقيها مخفية في نتايج البحث رغم إنها ظاهرة له في القايمة.
  'ownerModerator', 'ownerModeratorName', 'ownerLocked', 'needsCoverage', 'coveredBy',
];

const PER_COLLECTION_LIMIT = 15;

/**
 * Upper bound for a Firestore "starts with" range: the highest code point that can
 * appear in a stored string, so [q, q+PREFIX_END) is every value beginning with q.
 * Built with fromCharCode rather than a literal so the escape can't be mangled.
 */
const PREFIX_END = String.fromCharCode(0xf8ff);

/** Timestamp fields on a conversation that the inbox UI reads as `{ seconds }`. */
const TIMESTAMP_FIELDS = ['lastMessageAt', 'serviceWindowExpiresAt'] as const;

/**
 * Reshape Admin-SDK Timestamps into the CLIENT SDK's wire shape.
 *
 * An admin Timestamp JSON-serialises to `{_seconds, _nanoseconds}` (no toJSON), but
 * every consumer here reads `.seconds` — the client SDK's field. Left unconverted,
 * `serviceWindowExpiresAt.seconds` is undefined, chat-panel.tsx:267 treats that as
 * "no expiry data = expired", and the composer plus every send button is disabled on
 * a conversation whose 24h window is actually wide open. Since a searched-for thread
 * is outside the moderator's listener scope, no snapshot ever arrives to correct it.
 * `lastMessageAt` matters too: without it the row sorts to the bottom and renders no time.
 */
function normalizeTimestamps(data: FirebaseFirestore.DocumentData): FirebaseFirestore.DocumentData {
  const out: FirebaseFirestore.DocumentData = { ...data };
  for (const key of TIMESTAMP_FIELDS) {
    const v = out[key] as { _seconds?: number; _nanoseconds?: number } | undefined;
    if (v && typeof v._seconds === 'number') {
      out[key] = { seconds: v._seconds, nanoseconds: v._nanoseconds ?? 0 };
    }
  }
  return out;
}

/**
 * Candidate prefixes to match `clientPhone` against.
 *
 * Phones are stored E.164 ("+201200013832") but a moderator types what the customer
 * reads out ("01200013832") or pastes any of a dozen formats. `normalizePhoneNumberToE164`
 * can't be reused here: it throws below 8 digits, and search has to work on a partial
 * prefix. Same Egyptian 0→+20 rule, applied to a fragment.
 */
function phonePrefixVariants(raw: string): string[] {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return [];
  const out = new Set<string>([raw, digits]);
  if (digits.startsWith('00')) out.add('+' + digits.slice(2));
  if (digits.startsWith('20')) out.add('+' + digits);
  // Local Egyptian mobile: 01xxxxxxxxx -> +201xxxxxxxxx
  if (digits.startsWith('0')) out.add('+20' + digits.slice(1));
  // Bare national number typed without the leading zero.
  if (digits.startsWith('1')) out.add('+20' + digits);
  return Array.from(out).filter((v) => v.length >= 4);
}

export async function GET(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;

  const raw = (request.nextUrl.searchParams.get('q') || '').trim();
  // Below 3 characters a prefix scan matches most of the collection for no benefit.
  if (raw.length < 3) return NextResponse.json({ results: [] });

  try {
    getAdminApp();
    const db = getFirestore();
    const phoneVariants = raw.replace(/\D/g, '').length >= 5 ? phonePrefixVariants(raw) : [];
    // as-typed / all-lower / Capitalised — deduped, so an Arabic query stays one query.
    const nameVariants = Array.from(new Set([
      raw,
      raw.toLowerCase(),
      raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase(),
    ]));

    const perCollection = await Promise.all(
      COLLECTIONS.map(async ({ col, channel }) => {
        const found = new Map<string, Record<string, unknown>>();

        const take = (snap: FirebaseFirestore.QuerySnapshot) => {
          for (const doc of snap.docs) {
            if (!found.has(doc.id)) {
              found.set(doc.id, { id: doc.id, channel, ...normalizeTimestamps(doc.data()) });
            }
          }
        };

        try {
          for (const variant of phoneVariants) {
            take(await db.collection(col)
              .where('clientPhone', '>=', variant).where('clientPhone', '<', variant + PREFIX_END)
              .select(...FIELDS).limit(PER_COLLECTION_LIMIT).get());
          }

          // Name prefix (served by the automatic single-field index).
          // Firestore ranges are byte-ordered, so they are case-SENSITIVE: "ahmed" would
          // never reach "Ahmed Taha". Rather than add a normalised field and backfill
          // 8,768 documents, try the few casings a person actually types. Arabic has no
          // letter case, so this only matters for Latin-script names.
          for (const variant of nameVariants) {
            take(await db.collection(col)
              .where('clientName', '>=', variant).where('clientName', '<', variant + PREFIX_END)
              .select(...FIELDS).limit(PER_COLLECTION_LIMIT).get());
          }
        } catch (err) {
          // One channel failing (e.g. a field that does not exist there) must not
          // take the whole search down.
          console.warn(`[whatsapp/search] ${col} failed:`, err);
        }

        return Array.from(found.values());
      }),
    );

    const results = perCollection
      .flat()
      .sort((a, b) => {
        // Already normalised to the client shape by normalizeTimestamps().
        const at = (a.lastMessageAt as { seconds?: number } | undefined)?.seconds ?? 0;
        const bt = (b.lastMessageAt as { seconds?: number } | undefined)?.seconds ?? 0;
        return bt - at;
      })
      .slice(0, 40);

    return NextResponse.json({ results });
  } catch (error) {
    console.error('[whatsapp/search] failed:', error);
    return NextResponse.json({ error: 'فشل البحث' }, { status: 500 });
  }
}
