import type { SanadRuntime } from '../config';
import { dogfoodMode, isDogfoodConversation } from '../dogfood';

export type GatewayMode = 'off' | 'transfer_only' | 'live';
export type ModeratorAction = 'transfer' | 'return';
export interface ActionConversation {
  clientPhone?: unknown; clientLid?: unknown;
  channel?: unknown; channelNumberId?: unknown; optedOut?: unknown; lastInboundAt?: unknown;
  sanad?: { owner?: unknown; stopped?: unknown; protected?: unknown; stage?: unknown } | null;
}
/** When the customer wrote last, if nothing went out after it. */
export const waitingSince = (c: { lastInboundAt?: unknown; lastMessageDirection?: unknown }): number | null =>
  c.lastMessageDirection === 'outbound' ? null : timestampMs(c.lastInboundAt);
export function timestampMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) return value.getTime();
  if (value && typeof value === 'object') {
    const ts = value as { toMillis?: () => number; seconds?: number; _seconds?: number };
    if (typeof ts.toMillis === 'function') return ts.toMillis();
    const seconds = ts.seconds ?? ts._seconds;
    if (typeof seconds === 'number' && Number.isFinite(seconds)) return seconds * 1000;
  }
  return null;
}
export function actionEligibility(input: { conversation: ActionConversation; action: ModeratorAction;
  allowlisted: boolean; mode: unknown; runtime: SanadRuntime; nowMs: number; role: string;
  env?: Record<string, string | undefined> }): { eligible: boolean; reasonIfNot?: string } {
  const { conversation: c, action, mode, runtime, nowMs } = input;
  const no = (reasonIfNot: string) => ({ eligible: false, reasonIfNot });
  if (!c.channelNumberId || (c.channel && c.channel !== 'gateway')) return no('not_gateway');
  if (!input.allowlisted) return no('session_not_allowed');
  if (mode !== 'transfer_only' && mode !== 'live') return no('session_off');
  if (!runtime.enabled) return no('runtime_disabled');
  if (dogfoodMode(input.env)) {
    if (input.role !== 'admin') return no('dogfood_admin_only');
    if (!isDogfoodConversation(c, input.env)) return no('dogfood_not_staff');
  }
  // While Sanad is dry its replies are only recorded, so a transferred customer would hear nothing: staff testing only.
  if (runtime.dryRun && input.role !== 'admin') return no('dry_admin_only');
  if (c.optedOut === true) return no('opted_out');
  if (c.sanad?.stopped === true) return no('sanad_stopped');
  if (action === 'return') return c.sanad?.owner === 'human' && c.sanad.protected === true
    ? { eligible: true } : no('not_handed_off');
  if (c.sanad && c.sanad.owner !== 'human') return no('already_sanad');
  const last = timestampMs(c.lastInboundAt);
  if (last === null || last > nowMs || nowMs - last > 24 * 60 * 60 * 1000) return no('inbound_too_old');
  return { eligible: true };
}
export function liveModeReason(inventory: { status?: unknown; notes?: unknown } | null | undefined, runtime: SanadRuntime): string | null {
  if (inventory?.status !== 'complete') return 'inventory_incomplete';
  if (Array.isArray(inventory.notes) && inventory.notes.includes('lids_unavailable')) return 'inventory_lids_unavailable';
  if (runtime.dryRun !== false) return 'runtime_dry';
  return null;
}

/** Paying customers may have messaged within seven days, independently of transfer ownership. */
export function activationEligibility(input: Omit<Parameters<typeof actionEligibility>[0], 'action'>): { eligible: boolean; reasonIfNot?: string } {
  const { conversation: c, runtime, nowMs, mode } = input;
  const no = (reasonIfNot: string) => ({ eligible: false, reasonIfNot });
  if (!c.channelNumberId || (c.channel && c.channel !== 'gateway')) return no('not_gateway');
  if (!input.allowlisted) return no('session_not_allowed');
  if (mode !== 'transfer_only' && mode !== 'live') return no('session_off');
  if (!runtime.enabled) return no('runtime_disabled');
  if (dogfoodMode(input.env)) {
    if (input.role !== 'admin') return no('dogfood_admin_only');
    if (!isDogfoodConversation(c, input.env)) return no('dogfood_not_staff');
  }
  if (runtime.dryRun && input.role !== 'admin') return no('dry_admin_only');
  if (c.optedOut === true) return no('opted_out');
  if (c.sanad?.stopped === true) return no('sanad_stopped');
  if (c.sanad?.stage === 'erased') return no('erased');
  const last = timestampMs(c.lastInboundAt);
  if (last === null || last > nowMs || nowMs - last > 7 * 86_400_000) return no('inbound_too_old');
  return { eligible: true };
}

export interface InventoryAlias { kind: 'phone' | 'lid'; digits: string }
function alias(value: unknown, kind: InventoryAlias['kind']): InventoryAlias[] {
  if (typeof value !== 'string' || !value) return [];
  const digits = value.split('@')[0].replace(/\D/g, '');
  return digits ? [{ kind, digits }] : [];
}
export function aliasesFromChatId(id: unknown): InventoryAlias[] {
  const value = typeof id === 'string' ? id : (id as { _serialized?: unknown } | null)?._serialized;
  if (typeof value !== 'string' || !/^\d+@(c\.us|lid)$/.test(value)) return [];
  return alias(value, value.endsWith('@lid') ? 'lid' : 'phone');
}
export function aliasesFromLidPair(pair: { lid?: unknown; pn?: unknown }): InventoryAlias[] {
  return [...alias(pair.lid, 'lid'), ...alias(pair.pn, 'phone')];
}
export function aliasesFromConversation(c: { clientPhone?: unknown; clientLid?: unknown }): InventoryAlias[] {
  return [...alias(c.clientPhone, 'phone'), ...alias(c.clientLid, 'lid')];
}
