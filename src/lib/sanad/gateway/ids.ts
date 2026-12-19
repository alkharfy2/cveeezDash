import { hmacId, sanadIdKey } from '../funnel/ids';
import { providerMessageKey } from '../../gateway/quote';
type Env = Record<string, string | undefined>;
export function gatewayInboundId(session: string, providerMessageId: string, env?: Env): string {
  return hmacId(sanadIdKey(env), 'msg', session + '|' + providerMessageId);
}
/** WAHA quotes may contain just the key or its true/false_<chat>_<key> wrapper. */
export function gatewayMessageRef(session: string, providerMessageId: string, env?: Env): string {
  return gatewayInboundId(session, providerMessageKey(providerMessageId), env);
}
export function gatewayAliasDocId(session: string, kind: 'phone' | 'lid', digits: string, env?: Env): string {
  return hmacId(sanadIdKey(env), 'alias', session + '|' + kind + '|' + digits);
}
// Diagnostics must also work when Sanad is disabled or the pepper is unavailable.
export function gatewayLogRef(id: string): string {
  try { return gatewayInboundId('diagnostic', id).slice(0, 16); }
  catch { return '[redacted]'; }
}
export function gatewayWorkId(inboundId: string): string { return 'w_' + inboundId; }
