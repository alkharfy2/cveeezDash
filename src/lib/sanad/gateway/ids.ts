import { hmacId, sanadIdKey } from '../funnel/ids';
type Env = Record<string, string | undefined>;
export function gatewayInboundId(session: string, providerMessageId: string, env?: Env): string {
  return hmacId(sanadIdKey(env), 'msg', session + '|' + providerMessageId);
}
export function gatewayAliasDocId(session: string, kind: 'phone' | 'lid', digits: string, env?: Env): string {
  return hmacId(sanadIdKey(env), 'alias', session + '|' + kind + '|' + digits);
}
export function gatewayWorkId(inboundId: string): string { return 'w_' + inboundId; }
