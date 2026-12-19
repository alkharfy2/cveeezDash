import { assertRecipientNotSuppressed, type SuppressionInput } from './suppression';
import { sendWahaTextGuarded, sendWahaMedia, type WahaTextOptions } from './waha-client';
export interface CustomerTextOptions extends WahaTextOptions {
  /** Runs right before the POST; returning false aborts the send (thrown as `send_aborted`). */
  beforeSend?: () => Promise<boolean>;
}
export async function sendCustomerWahaText(input: SuppressionInput, session: string, address: string, text: string,
  options: CustomerTextOptions = {}) {
  const { beforeSend, ...wahaOptions } = options;
  const result = await sendWahaTextGuarded(session, address, text, async () => {
    if (beforeSend && !await beforeSend()) return false;
    await assertRecipientNotSuppressed(input); return true;
  }, 'shared', wahaOptions);
  if (typeof result === 'object' && result !== null) throw new Error('send_aborted');
  return result;
}
export async function sendCustomerWahaMedia(input: SuppressionInput, session: string, address: string,
  type: 'image' | 'video' | 'audio' | 'document', url: string, filename: string, mimetype: string, caption?: string, data?: string) {
  return sendWahaMedia(session, address, type, url, filename, mimetype, caption, { data, beforeSend: async () => {
    await assertRecipientNotSuppressed(input);
  } });
}
