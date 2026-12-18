import { assertRecipientNotSuppressed, type SuppressionInput } from './suppression';
import { sendWahaTextGuarded, sendWahaMedia, type WahaTextOptions } from './waha-client';
export async function sendCustomerWahaText(input: SuppressionInput, session: string, address: string, text: string,
  options?: WahaTextOptions) {
  const result = await sendWahaTextGuarded(session, address, text, async () => {
    await assertRecipientNotSuppressed(input); return true;
  }, 'shared', options);
  if (typeof result === 'object' && result !== null) throw new Error('send_aborted');
  return result;
}
export async function sendCustomerWahaMedia(input: SuppressionInput, session: string, address: string,
  type: 'image' | 'video' | 'audio' | 'document', url: string, filename: string, mimetype: string, caption?: string, data?: string) {
  return sendWahaMedia(session, address, type, url, filename, mimetype, caption, { data, beforeSend: async () => {
    await assertRecipientNotSuppressed(input);
  } });
}
