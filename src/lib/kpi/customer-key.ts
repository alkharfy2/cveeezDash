/** Accepts collection/id pairs and legacy kpi_daily keys without a backfill. */
export function canonicalCustomerKey(collectionOrKey: string, conversationId?: string): string {
  const separator = collectionOrKey.indexOf('__');
  const collection = conversationId === undefined && separator >= 0 ? collectionOrKey.slice(0, separator) : collectionOrKey;
  const id = conversationId ?? (separator >= 0 ? collectionOrKey.slice(separator + 2) : undefined);
  return id === undefined ? collectionOrKey : collection.replace(/_(messages|conversations)$/, '') + '__' + id;
}
