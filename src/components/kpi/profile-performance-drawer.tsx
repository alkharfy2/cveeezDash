'use client';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useUser } from '@/firebase';
import { can } from '@/lib/access/capabilities';
import { apiFetch } from '@/lib/api-client';
import { EntityDrawer, StateViews } from '@/components/ds';
import type { TeamMember } from '@/lib/kpi/performance';
import { PerformanceDetails } from './performance-details';
export function ProfilePerformanceDrawer({ uid }: { uid: string }) {
  const cycle = useSearchParams().get('kpiCycle');
  const { user } = useUser();
  const allowed = can(user, 'kpi.viewTeam');
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<TeamMember | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setData(null);
    setError('');
    setOpen(!!cycle && allowed);
    if (!cycle || !allowed) return;
    let live = true;
    apiFetch('/api/kpi/team?cycle=' + encodeURIComponent(cycle)).then(async r => {
      if (!r.ok) throw new Error('تعذر تحميل المؤشرات');
      const report = await r.json();
      if (live) setData(report.moderators.find((m: TeamMember) => m.uid === uid) ?? null);
    }).catch(e => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [cycle, allowed, uid]);
  return <EntityDrawer open={open && allowed} onOpenChange={setOpen} title={'مؤشرات ' + (data?.name ?? 'الموظفة')}>
    <StateViews error={error} />
    {data ? <PerformanceDetails data={data} /> : !error && <p role="status">جاري التحميل…</p>}
  </EntityDrawer>;
}
