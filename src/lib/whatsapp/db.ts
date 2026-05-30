import { initializeApp, getApps, cert, App } from 'firebase-admin/app';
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

export function getDb() {
  if (db) return db;

  if (getApps().length > 0) {
    app = getApps()[0];
    db = getFirestore(app);
    return db;
  }

  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (serviceAccountJson) {
    try {
      const serviceAccount = JSON.parse(serviceAccountJson);
      app = initializeApp({ credential: cert(serviceAccount) });
      db = getFirestore(app);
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
  db = getFirestore(app);
  return db;
}

// ====== Phone Helpers ======

export function normalizePhone(phone: string): string {
  return phone.startsWith('+') ? phone : `+${phone}`;
}

export function stripPlus(phone: string): string {
  return phone.replace('+', '');
}

export { Timestamp, FieldValue };
