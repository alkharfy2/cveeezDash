// Canonical evidence classification shared by quality reviews and staff statistics.
// No Firebase/AI imports: unknown senders never become a named employee by guessing.
export interface ReviewStaff { role?: string; name?: string; isActive?: boolean }
export interface EvidenceMessage {
  privacy?: string;
  id: string;
  direction?: string;
  sentBy?: string;
  sentByName?: string;
  automated?: boolean;
  type?: string;
  status?: string;
  timestamp?: unknown;
  content?: { text?: string; caption?: string; transcription?: string; templateName?: string };
  metadata?: { campaignName?: string };
}

const MODERATOR_ROLES = new Set(['admin', 'moderator', 'team_leader', 'moderator_manager']);
const AUTOMATED = new Set(['smart-follow-up', 'cross-sell', 'broadcast', 'scheduled', 'auto-follow-up', 'system']);

export function evidenceTimeMs(value: unknown): number {
  if (typeof value === 'string') { const parsed = Date.parse(value); return Number.isFinite(parsed) ? parsed : 0; }
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (value instanceof Date) return value.getTime();
  const timestamp = value as { toMillis?: () => number; seconds?: number; _seconds?: number; nanoseconds?: number; _nanoseconds?: number } | null;
  return timestamp?.toMillis?.() ?? ((timestamp?.seconds ?? timestamp?._seconds ?? 0) * 1000 + (timestamp?.nanoseconds ?? timestamp?._nanoseconds ?? 0) / 1e6);
}

export function evidenceText(message: EvidenceMessage): string {
  return String(message.content?.text || message.content?.transcription || message.content?.caption || '').trim();
}

export function isAutomatedEvidence(message: EvidenceMessage): boolean {
  const sender = String(message.sentBy || '');
  return message.automated === true || !!message.metadata?.campaignName || AUTOMATED.has(sender) ||
    sender === 'AI' || sender.startsWith('ai-') || sender.startsWith('safety-') || sender.endsWith('-system');
}

export function isGenuineModeratorMessage(message: EvidenceMessage, staff: ReadonlyMap<string, ReviewStaff>): boolean {
  return message.direction === 'outbound' && !isAutomatedEvidence(message) &&
    message.status !== 'failed' &&
    MODERATOR_ROLES.has(staff.get(String(message.sentBy || ''))?.role || '');
}

export interface ModeratorEvidence {
  moderatorId: string | null;
  moderatorName: string;
  status: 'scored' | 'unanswered' | 'insufficient' | 'unattributed' | 'automated';
  attribution: 'message_sender' | 'assigned_owner' | 'unknown';
  transcript: string;
  targetMessages: EvidenceMessage[];
  messageCount: number;
  medianReplyMinutes: number | null;
  reason: string | null;
}

function medianReplyMinutes(messages: EvidenceMessage[], moderatorId: string, staff: ReadonlyMap<string, ReviewStaff>): number | null {
  const delays: number[] = [];
  let pendingClientAt: number | null = null;
  for (const message of messages) {
    const at = evidenceTimeMs(message.timestamp);
    if (!at) continue;
    if (message.direction === 'inbound') pendingClientAt ??= at;
    else if (isGenuineModeratorMessage(message, staff)) {
      if (message.sentBy === moderatorId && pendingClientAt !== null) {
        // Keep long waits: removing waits >6h rewarded the slowest conversations.
        delays.push(Math.max(0, (at - pendingClientAt) / 60_000));
      }
      pendingClientAt = null;
    }
  }
  if (!delays.length) return null;
  delays.sort((a, b) => a - b);
  const middle = Math.floor(delays.length / 2);
  return Math.round((delays.length % 2 ? delays[middle] : (delays[middle - 1] + delays[middle]) / 2) * 10) / 10;
}

export function prepareModeratorEvidence(
  messages: EvidenceMessage[],
  conversation: Record<string, unknown>,
  staff: ReadonlyMap<string, ReviewStaff>,
  truncated = false,
): ModeratorEvidence[] {
  const ordered = [...messages].sort((a, b) => evidenceTimeMs(a.timestamp) - evidenceTimeMs(b.timestamp) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const speakers = [...new Set(ordered.filter((m) => isGenuineModeratorMessage(m, staff)).map((m) => m.sentBy!))];
  const clientLines = ordered.filter((m) => m.direction === 'inbound' && evidenceText(m));
  const unknownHuman = ordered.some((m) => m.direction === 'outbound' && m.status !== 'failed' && !isAutomatedEvidence(m) && !isGenuineModeratorMessage(m, staff));
  const owner = String(conversation.ownerLocked && conversation.ownerModerator ? conversation.ownerModerator : conversation.assignedModerator || '');
  const ownerKnown = MODERATOR_ROLES.has(staff.get(owner)?.role || '');
  const targets: Array<string | null> = speakers.length ? speakers : ownerKnown ? [owner] : [null];
  // A colleague's previous replies must not make the current employee's unanswered
  // work disappear. Keep a distinct, non-numeric record for this attribution.
  if (speakers.length && ownerKnown && !speakers.includes(owner) && ordered.at(-1)?.direction === 'inbound') targets.push(owner);

  const format = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', dateStyle: 'short', timeStyle: 'medium' });
  return targets.map((moderatorId) => {
    const mine = ordered.filter((m) => m.sentBy === moderatorId && isGenuineModeratorMessage(m, staff));
    const textMine = mine.filter((m) => evidenceText(m));
    const transcript = ordered.map((message) => {
      if (message.direction === 'outbound' && message.status === 'failed') return `[id=${message.id}] إرسال فاشل — لم يثبت وصوله للعميل ولا يحتسب ردًا: ${evidenceText(message)}`;
      const label = message.direction === 'inbound' ? 'العميل' : isAutomatedEvidence(message) ? 'رد آلي — لا يُنسب للموظف' :
        isGenuineModeratorMessage(message, staff) ? message.sentBy === moderatorId ? 'الموظف محل التقييم' : `موظف آخر (${message.sentByName || staff.get(message.sentBy!)?.name || message.sentBy}) — سياق فقط` : 'مرسل غير موثق — سياق فقط';
      const at = evidenceTimeMs(message.timestamp);
      return `[id=${message.id}; ${at ? format.format(new Date(at)) : 'وقت غير موثق'}] ${label}: ${evidenceText(message) || `[مرفق ${message.type || 'غير نصي'} بلا نص موثق]`}`;
    }).join('\n');
    let status: ModeratorEvidence['status'] = 'scored';
    let reason: string | null = null;
    if (truncated) { status = 'insufficient'; reason = 'transcript_truncated'; }
    else if (!moderatorId) { status = unknownHuman ? 'unattributed' : ordered.some((m) => isAutomatedEvidence(m)) ? 'automated' : 'unattributed'; reason = 'no_verified_moderator'; }
    else if (!mine.length && unknownHuman) { status = 'unattributed'; reason = 'unknown_reply_sender'; }
    else if (!mine.length && clientLines.length) { status = 'unanswered'; reason = 'no_verified_reply_by_this_moderator'; }
    else if (!textMine.length || !clientLines.length) { status = 'insufficient'; reason = 'no_textual_two_way_evidence'; }
    return {
      moderatorId,
      moderatorName: moderatorId ? staff.get(moderatorId)?.name || String(conversation.assignedModeratorName || moderatorId) : 'غير منسوب',
      status,
      attribution: moderatorId ? mine.length ? 'message_sender' : 'assigned_owner' : 'unknown',
      transcript,
      targetMessages: textMine,
      messageCount: textMine.length + clientLines.length,
      medianReplyMinutes: moderatorId ? medianReplyMinutes(ordered, moderatorId, staff) : null,
      reason,
    };
  });
}

export function validateReviewEvidence(
  criteria: Record<string, { score: number | null; evidence: string; evidenceMessageIds?: string[]; applicable?: boolean }>,
  targetMessages: EvidenceMessage[],
): boolean {
  // A quoted line must be present in the source. A model cannot fabricate proof,
  // and missing proof cannot be silently converted into a genuine numeric score.
  const normalized = (value: string) => value.replace(/\s+/g, ' ').trim();
  const targets = new Map(targetMessages.map((m) => [m.id, normalized(evidenceText(m))]));
  return Object.values(criteria).every((criterion) => {
    if (criterion.score === null) return criterion.applicable === false;
    if (!Number.isFinite(criterion.score) || criterion.score < 0 || criterion.score > 20 || criterion.applicable === false) return false;
    const ids = criterion.evidenceMessageIds || [];
    const quote = normalized(criterion.evidence || '');
    return quote !== '—' && !!quote && ids.length > 0 && ids.every((id) => targets.has(id)) &&
      ids.some((id) => targets.get(id)!.includes(quote));
  });
}
