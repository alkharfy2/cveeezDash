import type { ShiftName } from '../shift-types';

export type PresenceStatus = 'online' | 'away' | 'offline';

/**
 * Per-moderator presence document at `moderator_presence/{uid}`.
 * Overwritten each heartbeat (~every 30s while tab is visible).
 */
export interface ModeratorPresence {
  uid: string;
  name: string;
  email?: string;
  role: string;
  status: PresenceStatus;
  /** Last heartbeat received from the client. */
  lastHeartbeatAt: unknown; // Firestore Timestamp
  /** True when document.visibilityState === 'visible' at last heartbeat. */
  tabVisible: boolean;
  /** Pathname the moderator was on at last heartbeat, e.g. '/dashboard/whatsapp'. */
  currentPage: string;
  /** Derived: currentPage starts with '/dashboard/whatsapp'. */
  isOnWhatsappPage: boolean;
  /** Shift the moderator is scheduled for right now (null if not scheduled). */
  scheduledShift: ShiftName | null;
  /** True when scheduledShift !== null and the moderator's WeekSchedule has it. */
  isOnScheduledShift: boolean;
  /** Timestamp of the first heartbeat in the current online session. */
  sessionStartedAt: unknown; // Firestore Timestamp
  /** Active conversation (if any) — set by chat-panel when opened. */
  activeConversationId?: string | null;
  /** Last time the moderator opened any conversation. */
  lastConversationOpenedAt?: unknown;
  /** Last time the moderator sent a reply. */
  lastReplySentAt?: unknown;
  updatedAt: unknown;
}
