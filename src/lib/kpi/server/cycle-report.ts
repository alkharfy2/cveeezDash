import { can } from '@/lib/access/capabilities';
import { getAdminDb } from '../../firebase-admin';
import { cycleBounds } from '../cycle';
import { aggregateDaily } from '../aggregate';
import type { Daily, ReplyEvent, TeamCounters } from './processor';

export async function cycleReport(cycle: string, viewer: {
  uid: string;
  role: string;
  access?: import('@/lib/access/capabilities').AccessConfig;
}, detailUid?: string) {
  cycleBounds(cycle);
  const db = getAdminDb();
  const users = can(viewer.access ?? viewer, 'kpi.viewTeam') ? (await db.collection('users').where('role', '==', 'moderator').get()).docs : [];
  const cycleRows = db.collection('kpi_daily').where('cycleKey', '==', cycle);
  const snapshot = await (can(viewer.access ?? viewer, 'kpi.viewTeam') ? cycleRows : cycleRows.where('uid', '==', viewer.uid)).get();
  const withData = new Set(snapshot.docs.map(d => d.data().uid as string));
  // Active moderators, plus anyone deactivated/archived who still has numbers in this cycle.
  const roster = can(viewer.access ?? viewer, 'kpi.viewTeam')
    ? users
      .filter(d => (d.data().isActive !== false && !d.data().archivedAt) || withData.has(d.id))
      .map(d => ({ uid: d.id, name: d.data().name || d.id }))
    : [{ uid: viewer.uid, name: viewer.uid }];
  const allowed = new Set(roster.map(u => u.uid));
  const daily = snapshot.docs.map(d => d.data() as Daily).filter(d => allowed.has(d.uid));
  const moderators = roster.map(u => aggregateDaily(daily.filter(d => d.uid === u.uid), u.uid, u.name));
  let events: ReplyEvent[] = [];
  if (detailUid) {
    if (!allowed.has(detailUid)) {
      throw new Error('Forbidden detail uid');
    }
    const rows = await db.collection('reply_events').where('cycleKey', '==', cycle)
      .where('uids', 'array-contains', detailUid).get();
    events
      = rows.docs
        .map(d => d.data() as ReplyEvent)
        .filter(e => e.superseded !== true)
        .sort((a, b) => b.startMs - a.startMs);
  }
  const teamCounters: TeamCounters = {
    episodes: 0,
    answered: 0,
    unanswered: 0,
    unattributed: 0,
    aiFirstExcluded: 0,
    placeholders: 0,
  };
  if (can(viewer.access ?? viewer, 'kpi.viewTeam')) {
    for (const doc of snapshot.docs) {
      const row = doc.data();
      if (row.uid !== '_team') {
        continue;
      }
      for (const key of Object.keys(teamCounters) as (keyof TeamCounters)[]) {
        teamCounters[key] += row[key] ?? 0;
      }
    }
  }
  return {
    cycle,
    teamCounters,
    moderators,
    team: aggregateDaily(daily, 'team', 'الفريق'),
    events,
    medianApproximate: true
  };
}

