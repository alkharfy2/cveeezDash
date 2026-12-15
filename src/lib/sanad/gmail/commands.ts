/**
 * The customer's two Gmail commands on WhatsApp: «اربط الإيميل» (a fresh connect link) and «افصل الإيميل»
 * (revoke at Google + delete). Both are replies to the customer's own message.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { readGmailConfig, type GmailConfig } from './config';
import { issueConnectLink, OAUTH, revokeGmail, type ApplyConsentTurn } from './oauth';

type Env = Record<string, string | undefined>;
export const GMAIL_UNAVAILABLE = 'ربط Gmail مش متاح لسه. هنبلغك أول ما يبقى جاهز.';
export const GMAIL_NOT_ALLOWED = 'الربط بيبقى متاح بعد الاشتراك والموافقة على التقديم باسمك.';
export const gmailLinkAr = (url: string) =>
  `ده لينك ربط Gmail (شغّال 24 ساعة ولمرة واحدة):\n${url}\nافتحه في Chrome أو Safari، وفي صفحة Google علّم على صلاحية «إرسال الإيميل». سند مش بيقدر يقرا إيميلاتك.`;
export const GMAIL_DISCONNECTED = 'تمام، فصلنا Gmail ✅ مش هيتبعت أي إيميل باسمك. الإيميلات اللي اتبعتت قبل كده بتفضل عندك في «المرسل».';
export const GMAIL_NOT_CONNECTED = 'مفيش Gmail مربوط دلوقتي.';
export const gmailAvailable = (env: Env = process.env) => readGmailConfig(env) !== null;

export async function gmailCommandReply(db: Firestore, convId: string, kind: 'connect' | 'disconnect',
  opts: { nowMs: number; env?: Env; config?: GmailConfig | null; applyConsentTurn?: ApplyConsentTurn }): Promise<string> {
  const config = opts.config === undefined ? readGmailConfig(opts.env) : opts.config;
  if (kind === 'disconnect') {
    // Disable locally before network I/O, including voice requests and temporary config outages.
    const connected = await db.runTransaction(async tx => {
      const [grant, conversation] = await tx.getAll(db.doc(OAUTH.tokens + '/' + convId), db.doc('sanad_conversations/' + convId));
      const active = grant.exists && grant.data()?.status !== 'revoked';
      if (active) tx.update(grant.ref, { status: 'revoke_pending', reason: 'customer', updatedAtMs: opts.nowMs });
      if (conversation.data()?.gmailDisconnectPending) tx.update(conversation.ref, { gmailDisconnectPending: false });
      return active;
    });
    if (!connected) return GMAIL_NOT_CONNECTED;
    if (!config) return GMAIL_DISCONNECTED;
    // 'pending' (KMS or Google unreachable) leaves the token `revoke_pending`: no send can use it, and the purge
    // cron finishes the revocation.
    await revokeGmail(db, convId, { config, nowMs: opts.nowMs, reason: 'customer' });
    return GMAIL_DISCONNECTED;
  }
  if (!config) return GMAIL_UNAVAILABLE;
  const url = await issueConnectLink(db, convId, { env: opts.env, nowMs: opts.nowMs, config, applyConsentTurn: opts.applyConsentTurn });
  return url ? gmailLinkAr(url) : GMAIL_NOT_ALLOWED;
}
