'use client';

/**
 * Lightweight module-level signal for the currently-open conversation.
 * The presence heartbeat reads this on each ping and sends it to the server,
 * so the wallboard (and AI-observed detection) can tell which conversation a
 * moderator is currently looking at.
 */
let current: string | null = null;

export function setActiveConversation(id: string | null) {
  current = id || null;
}

export function getActiveConversation(): string | null {
  return current;
}
