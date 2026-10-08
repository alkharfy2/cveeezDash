// §5.2: agreements use decision time; contacts use contact time.
export function prEvidence(contacts: {
  entityKey: string;
  createdBy: string;
  contactedAt: string;
  agreement?: {
    status: string;
    decidedAt?: string;
  };
}[], uid: string, start: string, end: string) {
  const inCycle = (date: string) => Date.parse(date) >= Date.parse(start) && Date.parse(date) < Date.parse(end);
  const own = contacts.filter(c => c.createdBy === uid);
  return {
    agreements: own.filter(c => c.agreement?.status === 'approved' && c.agreement.decidedAt && inCycle(c.agreement.decidedAt)).length,
    entitiesContacted: new Set(own.filter(c => inCycle(c.contactedAt)).map(c => c.entityKey)).size,
  };
}
