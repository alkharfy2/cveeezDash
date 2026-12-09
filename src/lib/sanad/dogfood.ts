import { aliasesFromConversation } from './gateway/action-rules';
import { liveDeliveryEnabled } from './config';

type Env = Record<string, string | undefined>;
/** Phone and LID digits share one explicit staff allowlist. Never persist or log these ids. */
export function parseDogfoodIds(value: string | undefined): Set<string> {
  return new Set((value ?? '').split(',').map(s => s.trim().replace(/\D/g, '')).filter(s => s.length >= 8));
}
export function dogfoodMode(env: Env = process.env): boolean {
  return parseDogfoodIds(env.SANAD_DOGFOOD_IDS).size > 0;
}
export function isDogfoodConversation(conversation: { clientPhone?: unknown; clientLid?: unknown }, env: Env = process.env): boolean {
  const ids = parseDogfoodIds(env.SANAD_DOGFOOD_IDS);
  return aliasesFromConversation(conversation).some(a => ids.has(a.digits));
}
/** Test subscriptions keep receiving test lists after the staff-only lock is lifted. */
export function isStaffTester(conversation: { clientPhone?: unknown; clientLid?: unknown }, env: Env = process.env): boolean {
  const ids = parseDogfoodIds(env.SANAD_STAFF_TESTER_IDS);
  return (liveDeliveryEnabled(env) && aliasesFromConversation(conversation).some(a => ids.has(a.digits)))
    || (dogfoodMode(env) && isDogfoodConversation(conversation, env));
}
export function staffTesterSummary(env: Env = process.env): { count: number } {
  return { count: parseDogfoodIds(env.SANAD_STAFF_TESTER_IDS).size };
}
/** Admin view: whether dogfood mode is on and how many ids are listed (never the ids). */
export function dogfoodSummary(env: Env = process.env): { enabled: boolean; count: number } {
  const count = parseDogfoodIds(env.SANAD_DOGFOOD_IDS).size;
  return { enabled: count > 0, count };
}
