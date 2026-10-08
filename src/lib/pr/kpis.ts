type Instant = string | number | { toMillis(): number };
function instantMs(value: Instant): number {
  return typeof value === 'string' ? Date.parse(value) : typeof value === 'number' ? value : value.toMillis();
}
// §5.2: agreements use decision time; contacts use contact time.
export function prEvidence(contacts: {
  entityKey: string;
  createdBy: string;
  contactedAt: Instant;
  agreement?: {
    status: string;
    decidedAt?: Instant;
  };
}[], uid: string, start: Instant, end: Instant) {
  const inCycle = (date: Instant) => instantMs(date) >= instantMs(start) && instantMs(date) < instantMs(end);
  const own = contacts.filter(c => c.createdBy === uid);
  return {
    agreements: own.filter(c => c.agreement?.status === 'approved' && c.agreement.decidedAt && inCycle(c.agreement.decidedAt)).length,
    entitiesContacted: new Set(own.filter(c => inCycle(c.contactedAt)).map(c => c.entityKey)).size,
  };
}
