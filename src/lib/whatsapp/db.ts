import { initializeApp, getApps, cert, App } from 'firebase-admin/app';
import { isBsuid } from './identity';
import { getFirestore, Timestamp, FieldValue } from 'firebase-admin/firestore';

// Local content type matching WhatsAppMessage['content'] to avoid
// client/admin Timestamp type conflicts
export interface MessageContent {
  text?: string;
  mediaId?: string;
  mediaUrl?: string;
  storedMediaUrl?: string;
  mimeType?: string;
  fileName?: string;
  caption?: string;
  latitude?: number;
  longitude?: number;
  templateName?: string;
  buttonReplyId?: string;
  buttonReplyTitle?: string;
  buttonReplyDescription?: string;
  transcription?: string;
  reactionEmoji?: string;
  reactionMessageId?: string;
  replyToMessageId?: string;
  replyToKey?: string;
  replyToPreview?: string;
  replyToDirection?: string;
  isNote?: boolean;
  noteBy?: string;
  // Interactive list (sent as outbound from AI/moderator via list-templates)
  listTemplate?: string;
  sections?: unknown[];
}

// ====== Firebase Admin Initialization ======

let app: App | undefined;
let db: ReturnType<typeof getFirestore> | null = null;

/**
 * Prefer REST over gRPC for the Admin SDK.
 *
 * On a cold serverless invocation the gRPC transport pays a full HTTP/2 + TLS handshake
 * before the first query; REST reuses the connection pool and skips it — worth roughly
 * 100-250ms per cold start, and more from Cairo than the measurement suggests. Every
 * Firestore-touching route pays this, including the message send path.
 *
 * Safe here because `preferRest` only falls back to gRPC for real-time listeners, and
 * most server paths use one-shot reads, writes and transactions. Shared dashboard
 * query caches use real-time listeners and automatically fall back to gRPC.
 *
 * `settings()` throws if the instance has already been used (or configured), and the
 * same Firestore instance is shared with getAdminDb(), so this is both guarded by a
 * flag and wrapped: failing to apply it is a missed optimisation, never an outage.
 */
let restPreferenceApplied = false;
function preferRest(instance: ReturnType<typeof getFirestore>) {
  if (restPreferenceApplied) return instance;
  restPreferenceApplied = true;
  try {
    instance.settings({ preferRest: true });
  } catch {
    /* already initialised elsewhere — harmless */
  }
  return instance;
}

export function getDb() {
  if (db) return db;

  if (getApps().length > 0) {
    app = getApps()[0];
    db = preferRest(getFirestore(app));
    return db;
  }

  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (serviceAccountJson) {
    try {
      const serviceAccount = JSON.parse(serviceAccountJson);
      app = initializeApp({ credential: cert(serviceAccount) });
      db = preferRest(getFirestore(app));
      return db;
    } catch (error) {
      console.error('Failed to parse FIREBASE_SERVICE_ACCOUNT:', error);
    }
  }

  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  let privateKey = process.env.FIREBASE_PRIVATE_KEY;

  if (!projectId || !clientEmail || !privateKey) {
    throw new Error('Firebase Admin credentials not configured');
  }

  if (privateKey.includes('\\n')) {
    privateKey = privateKey.replace(/\\n/g, '\n');
  }
  privateKey = privateKey.replace(/^["']|["']$/g, '');

  app = initializeApp({
    credential: cert({ projectId, clientEmail, privateKey }),
  });
  db = preferRest(getFirestore(app));
  return db;
}

// ====== Phone Helpers ======
// Both pass a business-scoped user ID (`EG.163…`) through untouched: it is an
// address, not a phone, and `+EG.…` / stripping its digits would corrupt it.
// See src/lib/whatsapp/identity.ts.

export function normalizePhone(phone: string): string {
  if (isBsuid(phone)) return phone;
  return phone.startsWith('+') ? phone : `+${phone}`;
}

export function stripPlus(phone: string): string {
  if (isBsuid(phone)) return phone;
  return phone.replace('+', '');
}

export { Timestamp, FieldValue };
