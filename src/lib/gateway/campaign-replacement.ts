import { claimNumberSendSlot } from './gateway-autosend';
import { claimFirstContactSlot } from './campaign-first-contact';

/** A replacement is a different sending number/session for every cap and halt check. */
export async function sendCampaignReplacement(input: {
  session: string; dailyCap: number; minGapMs: number; firstContact: boolean; firstContactCap: number;
  beforeSend(): Promise<boolean>; send(session: string): Promise<string | null>;
}, deps = { claimNumberSendSlot, claimFirstContactSlot }): Promise<
  { sent: true; messageId: string | null } | { sent: false; reason: string; skipped?: boolean }
> {
  const slot = await deps.claimNumberSendSlot({ session: input.session, dailyCap: input.dailyCap, minGapMs: input.minGapMs, kind: 'campaign' });
  if (!slot.allowed) return { sent: false, reason: `slot_denied_${slot.reason}` };
  if (input.firstContact) {
    const first = await deps.claimFirstContactSlot({ session: input.session, configuredCap: input.firstContactCap });
    if (!first.allowed) return { sent: false, reason: `fc_${first.reason}` };
  }
  if (!await input.beforeSend()) return { sent: false, reason: 'recipient_changed', skipped: true };
  return { sent: true, messageId: await input.send(input.session) };
}
