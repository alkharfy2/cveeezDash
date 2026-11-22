/** Shared gateway identity rules; never use a LID as a phone number. */
export function gatewayIdentity(gatewayConversationId: string, g: { clientPhone?: unknown; clientLid?: unknown }) {
  const phone = String(g.clientPhone ?? '').replace(/\D/g, '');
  const lid = String(g.clientLid ?? '').split('@')[0].replace(/\D/g, '');
  return { chatKey: gatewayConversationId, numberKey: phone ? `gw:${phone}` : `gw-lid:${lid}`, phone, lid };
}
