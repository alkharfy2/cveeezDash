import { createHmac, randomBytes } from 'node:crypto';
type Env = Record<string, string | undefined>;

export class SanadIdKeyMissing extends Error {
  constructor() { super('SanadIdKeyMissing'); this.name = 'SanadIdKeyMissing'; }
}
export function sanadIdKey(env: Env = process.env): Buffer {
  const pepper = env.SANAD_ID_PEPPER?.trim();
  if (pepper && pepper.length >= 32) return Buffer.from(pepper);
  if (env.NODE_ENV === 'production' || process.env.NODE_ENV === 'production') throw new SanadIdKeyMissing();
  return Buffer.from('sanad-dev-id-pepper-not-for-production-only');
}
export function hmacId(key: Buffer, purpose: 'conv' | 'num' | 'msg' | 'alias' | 'gmail', value: string): string {
  return createHmac('sha256', key).update(`${purpose}|${value}`).digest('base64url').slice(0, 32);
}
export function conversationIdFor(transport: string, chatKey: string, env?: Env): string {
  return `${transport}_${hmacId(sanadIdKey(env), 'conv', `${transport}|${chatKey}`)}`;
}
export function numberHashFor(numberKey: string, env?: Env): string { return hmacId(sanadIdKey(env), 'num', numberKey); }
export function simChatKey(staffUid: string, label: string): string { return `${staffUid}:${label}`; }
export function simNumberKey(staffUid: string, label: string): string { return `sim:${staffUid}:${label}`; }
export function newSubjectId(): string { return 's' + randomBytes(16).toString('base64url'); }
