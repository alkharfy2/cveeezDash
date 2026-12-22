export interface GatewayTurnContext {
  gatewayConversationId: string;
  session: string;
  workId: string | null;
  messageDocId: string | null;
  storedFileId: string | null;
  /** Earlier pieces of the same request read together with this turn's message: completed with it. */
  merged?: { workId: string; inboundId: string }[];
}
