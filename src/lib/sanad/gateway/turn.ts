export interface GatewayTurnContext {
  gatewayConversationId: string;
  session: string;
  workId: string | null;
  messageDocId: string | null;
  storedFileId: string | null;
}
