'use client';
import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Check, ClipboardList, Copy, History, PanelLeftOpen, ShoppingBag, StickyNote, Users, Wallet } from 'lucide-react';
import { apiFetch } from '@/lib/api-client';
import { fmtDate, fmtNumber, MoneyText, StatusBadge } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { InternalNotes } from '@/components/whatsapp/internal-notes';
import type { WhatsAppChannel } from '@/lib/channel-config';
import type { Customer360Data } from '@/lib/inbox/customer-360';

const CHANNEL_LABEL: Record<string, string> = { cveeez: 'سيفيز', promptmaster: 'برومبت ماستر', messenger: 'ماسنجر', gateway: 'بوابة' };
const STATUS_LABEL: Record<string, string> = { pending: 'مستنية', new: 'جديدة', in_progress: 'شغالة', review: 'مراجعة', revision: 'تعديل', completed: 'خلصت', done: 'خلصت', delivered: 'اتسلّمت', cancelled: 'ملغية', confirmed: 'اتأكد', shipped: 'اتشحن', returned: 'مرتجع' };
const DONE = new Set(['completed', 'done', 'delivered']);

export interface Customer360BodyProps {
  conversationId: string;
  channel: WhatsAppChannel;
  currentOwner: string;
  userId?: string;
  onClose?: () => void;
  embedded?: boolean;
}

export function Customer360Body({ conversationId, channel, currentOwner, userId, embedded }: Customer360BodyProps) {
  const [data, setData] = useState<Customer360Data | null>(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!conversationId) return;
    const controller = new AbortController();
    setData(null); setError('');
    apiFetch(`/api/inbox/customer-360?conversationId=${encodeURIComponent(conversationId)}&channel=${channel}`, { signal: controller.signal })
      .then(async r => { if (!r.ok) throw new Error('تعذر عرض بيانات العميل'); return r.json(); })
      .then(d => { if (!controller.signal.aborted) setData(d); })
      .catch(() => { if (!controller.signal.aborted) setError('تعذر عرض بيانات العميل'); });
    return () => controller.abort();
  }, [conversationId, channel]);
  const state = (available: boolean, count: number, noPhone = false) => !available ? 'البيانات غير متاحة حالياً' : count ? null : noPhone ? 'لا يوجد رقم هاتف مرتبط' : 'لا توجد بيانات';
  const notes = userId ? <InternalNotes conversationId={conversationId} channel={channel} userId={userId} /> : undefined;
  const card = 'rounded-2xl border border-border bg-background p-3 space-y-2';
  const title = (icon: ReactNode, text: ReactNode, extra?: ReactNode) => <div className="flex items-center justify-between gap-2"><h3 className="flex items-center gap-2 text-sm font-bold">{icon}{text}</h3>{extra}</div>;
  const muted = (text: string | null) => text && <p className="text-xs text-text-muted">{text}</p>;
  const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('') || '؟';
  return <div dir="rtl" data-ds-redesign className={`${embedded ? '' : 'flex-1 overflow-y-auto '}space-y-3 p-3 text-foreground tabular-nums`}>
      {error ? <p role="alert" className="text-sm text-text-muted">{error}</p> : !data ? <div role="status" aria-label="جاري التحميل" className="space-y-3">{[1, 2, 3, 4].map(n => <div key={n} className="h-24 animate-pulse rounded-2xl bg-primary/10" />)}</div> : <>
        <section className="flex flex-col items-center gap-1 rounded-2xl bg-primary/5 p-4 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-full bg-primary text-lg font-bold text-primary-foreground">{initials(data.identity.name)}</span>
          <h3 className="mt-1 font-bold">{data.identity.name}</h3>
          <div className="flex items-center gap-1 text-sm text-text-muted"><bdi dir="ltr">{data.identity.phone || 'بدون رقم هاتف'}</bdi>{data.identity.phone && <Button variant="ghost" size="icon" className="h-7 w-7" aria-label="نسخ رقم الهاتف" onClick={() => navigator.clipboard.writeText(data.identity.phone).then(() => setCopied(true)).catch(() => setCopied(false))}>{copied ? <Check size={14} /> : <Copy size={14} />}</Button>}</div>
          <div className="flex flex-wrap justify-center gap-1">
            <StatusBadge label={CHANNEL_LABEL[data.identity.channel] ?? data.identity.channel} variant="info" />
            {data.identity.brand !== data.identity.channel && <StatusBadge label={data.identity.brand} variant="default" />}
            {data.identity.vip && <StatusBadge label="VIP" variant="warning" />}
            {data.identity.campaignName && <StatusBadge label="من إعلان" variant="success" />}
          </div>
          {data.identity.firstContactAt && <p className="text-xs text-text-muted">أول تواصل {fmtDate(data.identity.firstContactAt)}</p>}
          {data.identity.campaignName && <p className="text-xs text-text-muted">الحملة: {data.identity.campaignName}</p>}
          {!data.identity.available && <p className="text-xs text-text-muted">الملف المرتبط غير متاح</p>}
        </section>
        <div className="grid grid-cols-2 gap-2 text-xs">
          {data.identity.linkedTaskId && <Button asChild variant="outline" size="sm"><Link href={`/dashboard/tasks/${encodeURIComponent(data.identity.linkedTaskId)}`}><ClipboardList size={14} />فتح المهمة</Link></Button>}
          <Button asChild variant="outline" size="sm"><Link href="/dashboard/orders"><ShoppingBag size={14} />الطلبات</Link></Button>
        </div>
        <section className={card}>
          {title(<Wallet size={16} className="text-primary" />, 'اشترى إيه')}
          <div className="flex items-end justify-between rounded-xl bg-success/10 p-3"><span className="text-xs text-text-muted">إجمالي المدفوع</span><span className="text-lg font-bold"><MoneyText amount={data.purchases.totalPaid} /></span></div>
          {muted(state(data.purchases.available, data.purchases.items.length, data.purchases.reason === 'no_phone'))}
          {data.purchases.items.map(i => <Link key={i.type + i.id} href={i.type === 'task' ? `/dashboard/tasks/${encodeURIComponent(i.id)}` : '/dashboard/orders'} className="block rounded-xl border border-border p-2 text-sm hover:border-primary">
            <div className="flex justify-between gap-2"><span className="line-clamp-1 font-medium">{i.title}</span><span className="shrink-0 font-bold"><MoneyText amount={i.paid} /></span></div>
            <div className="mt-1 flex items-center justify-between gap-2"><StatusBadge label={STATUS_LABEL[i.status] ?? i.status} variant={i.status === 'cancelled' ? 'danger' : DONE.has(i.status) ? 'success' : 'info'} /><span className="text-xs text-text-muted">{i.moderatorName} · {i.date ? fmtDate(i.date) : '—'}</span></div>
          </Link>)}
        </section>
        <section className={card}>
          {title(<History size={16} className="text-primary" />, 'كلّمه قبل كده')}
          {muted(state(data.history.available, data.history.conversations.length, data.history.reason === 'no_phone'))}
          {data.history.conversations.map(c => <div key={c.channel + c.id} className="flex items-center justify-between gap-2 rounded-xl border border-border p-2 text-sm"><StatusBadge label={CHANNEL_LABEL[c.channel] ?? c.channel} variant="default" /><span className="text-xs text-text-muted">{c.assignedModeratorName} · {c.lastMessageAt ? fmtDate(c.lastMessageAt) : '—'}</span></div>)}
        </section>
        <section className={card}>
          {title(<Users size={16} className="text-primary" />, 'المودريتورز اللي ردّوا', <span className="rounded-full bg-primary/10 px-2 text-xs font-bold text-primary">{fmtNumber(data.moderators.count)}</span>)}
          <p className="text-xs text-text-muted">المسؤول دلوقتي: <span className="font-medium text-text">{currentOwner}</span></p>
          {muted(state(data.moderators.available, data.moderators.count))}
          <div className="flex flex-wrap gap-1">{data.moderators.list.map((n, i) => <span key={i} className="flex items-center gap-1 rounded-full bg-primary/10 py-0.5 pe-2 ps-0.5 text-xs"><span className="flex h-5 w-5 items-center justify-center rounded-full bg-primary text-[10px] text-primary-foreground">{initials(n)}</span>{n}</span>)}</div>
          {data.moderators.truncated && <p className="text-xs text-text-muted">حسب آخر الرسائل</p>}
        </section>
        <section className={card}>
          {title(<StickyNote size={16} className="text-primary" />, <>ملاحظات داخلية <span className="text-text-muted">({fmtNumber(data.notes.totalCount)}{data.notes.truncated ? '+' : ''})</span></>, notes)}
          {muted(state(data.notes.available, data.notes.recent.length))}
          {data.notes.recent.map(n => <div key={n.id} className="rounded-xl bg-warning/10 p-2"><p className="line-clamp-3 whitespace-pre-wrap break-words text-sm">{n.text}</p><p className="mt-1 text-xs text-text-muted">{n.author} · {n.createdAt ? fmtDate(n.createdAt) : '—'}</p></div>)}
        </section>
      </>}
  </div>;
}

export function Customer360Panel({ conversationId, channel, currentOwner, userId }: Customer360BodyProps) {
  const [collapsed, setCollapsed] = useState(true);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    try { setCollapsed(localStorage.getItem('inbox_c360_collapsed') === 'true'); } catch { setCollapsed(false); }
    setReady(true);
  }, []);
  const toggle = () => setCollapsed(v => { try { localStorage.setItem('inbox_c360_collapsed', String(!v)); } catch { /* Storage unavailable. */ } return !v; });
  return <aside dir="rtl" data-ds-redesign aria-label="ملف العميل" className={`${collapsed ? 'w-12' : 'w-[320px]'} hidden xl:flex h-full shrink-0 border-s border-border bg-surface flex-col text-foreground tabular-nums transition-all`}>
    <header className="flex h-14 items-center justify-between border-b border-border px-3">
      {!collapsed && <h2 className="text-sm font-bold">ملف العميل</h2>}
      <Button variant="ghost" size="icon" onClick={toggle} aria-expanded={!collapsed} aria-label={collapsed ? 'عرض ملف العميل' : 'طي ملف العميل'}><PanelLeftOpen size={18} className={collapsed ? '' : 'rotate-180'} /></Button>
    </header>
    {ready && !collapsed && <Customer360Body conversationId={conversationId} channel={channel} currentOwner={currentOwner} userId={userId} />}
  </aside>;
}
