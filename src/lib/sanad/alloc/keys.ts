import { createHash } from 'node:crypto';
import type { AllocScope } from './types';
const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 32);
export const allocationIdFor = (scope: AllocScope, convId: string, vacancyId: string) => `al_${hash(`${scope}|${convId}|${vacancyId}`)}`;
export const inboxKeyFor = (applyInbox: string) => hash(applyInbox.trim().toLowerCase());
export const scopedKey = (scope: AllocScope, id: string) => `${scope}__${id}`;
/** A live bounce stops the inbox for every scope; a staff test bounce (test scope) only for test allocations. */
export const suppressionWriteId = (scope: AllocScope, inboxKey: string) => scope === 'live' ? inboxKey : scopedKey('test', inboxKey);
export const suppressionReadIds = (scope: AllocScope, inboxKey: string) => scope === 'live' ? [inboxKey] : [inboxKey, scopedKey('test', inboxKey)];
export const customerDayKey = (scope: AllocScope, convId: string, ymd: string) => `${scope}__${convId}__${ymd}`;
export const appliedKey = (convId: string, roleId: string) => `${convId}__${roleId}`;
