import { getLivePresenceStatus } from '../moderator-presence-utils';

export type TodayPresenceStatus = 'online' | 'idle' | 'away' | 'absent' | 'offline';
export interface TodayPresenceRow {
  lastHeartbeatMs: number;
  tabVisible: boolean;
  isOnWhatsappPage: boolean;
  isOnScheduledShift: boolean;
}

export function classifyTodayPresence(row: TodayPresenceRow, now: number): TodayPresenceStatus {
  const status = getLivePresenceStatus({ lastHeartbeatAt: row.lastHeartbeatMs, tabVisible: row.tabVisible }, now);
  if (status === 'offline') return row.isOnScheduledShift ? 'absent' : 'offline';
  return status === 'online' && !row.isOnWhatsappPage ? 'idle' : status;
}
