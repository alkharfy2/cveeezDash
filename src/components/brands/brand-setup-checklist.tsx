'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { apiFetch } from '@/lib/api-client';
import { Section, StateViews, StatusBadge } from '@/components/ds';

type SetupStatus = {
  basics: { ok: boolean; label: string; kind: string };
  channels: { ok: boolean; gateway: { id: string; label: string; status: string }[]; messenger: number };
  team: { ok: boolean; primary: number; assistant: number; allBrands: number };
  catalog: { ok: boolean; items: number }; inventory: { tracks: boolean; ok: boolean; stockDocs: number };
  ai: { ok: boolean; builtIn: boolean; mode: 'off' | 'suggest' | 'auto_night'; memoryFilled: boolean };
  followUp: { ok: boolean; enabled: boolean }; offers: { ok: boolean; live: number }; campaigns: { ok: boolean; count: number };
};
export function BrandSetupChecklist({ brandId }: { brandId: string }) {
  const [data, setData] = useState<SetupStatus | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true; setData(null); setError('');
    apiFetch('/api/brands/' + encodeURIComponent(brandId) + '/setup-status').then(async r => { const d = await r.json(); if (!r.ok) throw new Error(d.error); if (active) setData(d); }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [brandId]);
  const cards = data ? [
    { title: 'الأساسيات', tab: 'settings', ok: data.basics.ok, line: data.basics.label + ' · ' + (data.basics.kind === 'product' ? 'منتج' : 'خدمة') },
    { title: 'الأرقام', tab: 'channels', ok: data.channels.ok, line: `${data.channels.gateway.length} رقم بوابة · ${data.channels.messenger} صفحة ماسنجر${data.channels.ok && !data.channels.gateway.length && !data.channels.messenger ? ' · خط رسمي' : ''}` },
    { title: 'الفريق', tab: 'channels', ok: data.team.ok, line: `${data.team.primary} أساسي · ${data.team.assistant} مساعد · ${data.team.allBrands} لكل البراندات` },
    { title: 'الكتالوج', tab: 'catalog', ok: data.catalog.ok, line: `${data.catalog.items} صنف نشط` },
    ...(data.inventory.tracks ? [{ title: 'المخزون', tab: 'catalog', ok: data.inventory.ok, line: `${data.inventory.stockDocs} رصيد مخزون` }] : []),
    { title: 'الذكاء الاصطناعي', tab: 'ai', ok: data.ai.ok, line: data.ai.builtIn ? 'مساعد جاهز للبراند' : ({ off: 'مقفول', suggest: 'اقتراحات', auto_night: 'إرسال تلقائي بالليل' }[data.ai.mode]) + (data.ai.memoryFilled ? ' · الذاكرة جاهزة' : ' · الذاكرة محتاجة تتكمّل') },
    { title: 'المتابعة', tab: 'follow-up', ok: data.followUp.ok, line: data.followUp.enabled ? 'المتابعة شغالة' : 'المتابعة مقفولة' },
    { title: 'العروض', tab: 'follow-up', ok: data.offers.ok, line: `${data.offers.live} عرض ساري` },
    { title: 'الحملات', tab: 'campaigns', ok: data.campaigns.ok, line: `${data.campaigns.count} حملة` },
  ] : [];
  return <Section title="إعداد البراند"><StateViews loading={!data && !error} error={error} /><div className="grid keep-grid-2 grid-cols-2 gap-3 lg:grid-cols-3">
    {cards.map(c => <div key={c.title} className="min-w-0 space-y-2 rounded-xl border border-border bg-surface p-3"><div className="flex items-center gap-2"><StatusBadge label={c.ok ? '✓' : '!'} variant={c.ok ? 'success' : 'warning'} /><h3 className="font-semibold">{c.title}</h3></div><p className="text-sm text-text-muted">{c.line}</p><Link className="inline-block text-sm text-primary underline" href={'/dashboard/brands/' + encodeURIComponent(brandId) + '/' + c.tab}>افتح</Link></div>)}
  </div></Section>;
}
