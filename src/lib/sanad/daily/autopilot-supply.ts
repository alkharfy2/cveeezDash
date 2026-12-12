/** No production intake supplies curatedKnown. Synthetic flows may exercise autopilot. */
export function autopilotSupplyAvailable(conversation: { transport?: string; state?: { synthetic?: boolean } } | undefined): boolean {
  return conversation?.transport === 'sim' || conversation?.state?.synthetic === true;
}
