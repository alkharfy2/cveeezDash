// Rules for skipping AI when not needed — saves cost + feels more natural

const TRIVIAL_ACKNOWLEDGEMENTS = [
  'شكرا', 'شكراً', 'شكرا جزيلا', 'شكرا ليك', 'شكرا لك',
  'تمام', 'تمام جدا', 'تمام كده', 'تمام تمام',
  'ماشي', 'حسنا', 'حسناً', 'موافق',
  'ok', 'okay', 'thanks', 'thank you', 'thx',
  'يا ريت', 'ربنا يكرمك',
];

const EMOJI_ONLY_REGEX = /^[\s\p{Emoji_Presentation}\p{Extended_Pictographic}❤️🙏👍✅👌🙏🏻🌹💐👋]+$/u;

/**
 * Detects if message should skip AI reply (just an ack/emoji).
 * Returns either:
 * - { skip: false } → normal AI flow
 * - { skip: true, autoReply: string|null } → skip AI; optionally send a fixed reply
 */
export function shouldSkipAi(message: string): { skip: boolean; autoReply?: string | null } {
  const trimmed = (message || '').trim().toLowerCase();
  if (!trimmed) return { skip: true, autoReply: null };

  // Single emoji or emoji-only
  if (EMOJI_ONLY_REGEX.test(message.trim())) {
    return { skip: true, autoReply: null }; // no reply needed
  }

  // Short trivial acknowledgement
  const normalized = trimmed.replace(/[^؀-ۿa-z\s]/gi, '').trim();
  if (normalized.length < 25) {
    for (const ack of TRIVIAL_ACKNOWLEDGEMENTS) {
      if (normalized === ack || normalized.startsWith(ack + ' ') || normalized.endsWith(' ' + ack)) {
        // Trivial ack — no AI reply needed
        return { skip: true, autoReply: null };
      }
    }
  }

  return { skip: false };
}
