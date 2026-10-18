'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useUser } from '@/firebase';
import { can } from '@/lib/access/capabilities';
import { apiFetch } from '@/lib/api-client';
import { DataTable, EmptyState, Section, StateViews, StatusBadge } from '@/components/ds';
import { Unauthorized } from '@/components/ds/unauthorized';
import { Inbox } from 'lucide-react';

type Campaign = { id: string; brandId?: string; name: string; status: string; stats?: { sent: number; replied: number } };
const labels: Record<string, string> = { draft: 'مسودة', ready: 'جاهزة', running: 'شغالة', paused: 'متوقفة', halted: 'وقفت أوتوماتيك', completed: 'خلصت', cancelled: 'ملغية' };
export default function BrandCampaignsPage() {
  const { brandId } = useParams<{ brandId: string }>(); const { user } = useUser();
  const allowed = can(user, 'inbox.broadcast');
  const [campaigns, setCampaigns] = useState<Campaign[]>([]); const [loading, setLoading] = useState(true); const [error, setError] = useState('');
  useEffect(() => {
    if (!allowed) return;
    let active = true; setCampaigns([]); setLoading(true); setError('');
    apiFetch('/api/waha/campaigns').then(async r => { const d = await r.json(); if (!r.ok) throw new Error(d.error); if (active) setCampaigns((d.campaigns || []).filter((c: Campaign) => c.brandId === brandId)); }).catch(e => { if (active) setError(e.message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [allowed, brandId]);
  if (!allowed) return <Unauthorized />;
  return <div className="space-y-5"><Section title="الحملات">
    <div className="mb-4 space-y-3"><p className="text-sm text-text-muted">كل رقم بيبعت لعملاءه هو بس — اللي كلّموا الرقم ده</p><div className="flex flex-wrap gap-4 text-sm text-primary underline"><Link href={'/dashboard/whatsapp/campaigns?brand=' + encodeURIComponent(brandId) + '&new=1'}>حملة جديدة للبراند</Link><Link href="/dashboard/whatsapp/campaigns">كل الحملات</Link></div></div>
    <StateViews error={error} /><DataTable loading={loading} emptyState={<EmptyState icon={Inbox} title="مفيش حملات للبراند" description="ابدأ حملة جديدة من هنا." />} data={campaigns} rowKey={c => c.id} columns={[
      { header: 'الاسم', cell: c => c.name }, { header: 'الحالة', cell: c => <StatusBadge label={labels[c.status] || c.status} variant={c.status === 'running' || c.status === 'completed' ? 'success' : 'default'} /> },
      { header: 'اتبعت', cell: c => c.stats?.sent ?? 0 }, { header: 'ردود', cell: c => c.stats?.replied ?? 0 },
    ]} mobileCardFallback={c => <div className="space-y-2 rounded-lg border border-border p-3"><p className="font-semibold">{c.name}</p><p>{labels[c.status] || c.status}</p><p className="text-sm text-text-muted">اتبعت: {c.stats?.sent ?? 0} · ردود: {c.stats?.replied ?? 0}</p></div>} />
  </Section></div>;
}
