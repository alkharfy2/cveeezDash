import type { TailoredRecord } from './application';
import type { Allocation } from '../alloc/types';
import { inboxKeyFor } from '../alloc/keys';
import { parseMailbox } from '../jobs/verify';
import { hasPlaceholder } from './requested';

export function preparedMailbox(record: Pick<TailoredRecord, 'channel' | 'email' | 'cv'>,
  allocation: Pick<Allocation, 'channel' | 'applyInbox' | 'inboxKey'>): string | null {
  const subject = record.email?.subject?.text, body = record.email?.body?.text;
  if (allocation.channel !== 'email' || record.channel !== 'email' || !record.cv
    || typeof subject !== 'string' || !subject.trim() || subject.length > 300 || /[\r\n\0]/u.test(subject)
    || typeof body !== 'string' || !body.trim() || body.length > 20_000 || hasPlaceholder(subject) || hasPlaceholder(body)) return null;
  const mailbox = allocation.applyInbox && parseMailbox(allocation.applyInbox);
  return mailbox && allocation.inboxKey === inboxKeyFor(mailbox) ? mailbox : null;
}
