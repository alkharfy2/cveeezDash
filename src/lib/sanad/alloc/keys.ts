import { createHash } from 'node:crypto';
import type { AllocScope } from './types';
const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 32);
export const allocationIdFor = (scope: AllocScope, convId: string, vacancyId: string) => `al_${hash(`${scope}|${convId}|${vacancyId}`)}`;
export const inboxKeyFor = (applyInbox: string) => hash(applyInbox.trim().toLowerCase());
export const scopedKey = (scope: AllocScope, id: string) => `${scope}__${id}`;
/** Confirmed live blocks cover both scopes; staff simulations only cover test allocations. */
export const suppressionWriteId = (scope: AllocScope, inboxKey: string) => scope === 'live' ? inboxKey : scopedKey('test', inboxKey);
export const suppressionReadIds = (scope: AllocScope, inboxKey: string) => scope === 'live' ? [inboxKey] : [inboxKey, scopedKey('test', inboxKey)];
export const suppressionCustomerKey = (scope: AllocScope, convId: string) => hash(`${scope}|${convId}`);
/** Missing/legacy confirmation never grants a global block. Customer keys contain no raw customer identifiers. */
export const suppressionApplies = (data: { status?: string; customerKeys?: string[] } | undefined, scope: AllocScope, convId: string) =>
  data?.status === 'confirmed' || (data?.status === 'pending' && Array.isArray(data.customerKeys)
    && data.customerKeys.includes(suppressionCustomerKey(scope, convId)));
export const customerDayKey = (scope: AllocScope, convId: string, ymd: string) => `${scope}__${convId}__${ymd}`;
export const appliedKey = (convId: string, roleId: string) => `${convId}__${roleId}`;
