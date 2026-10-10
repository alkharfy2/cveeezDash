'use client';
import { useEffect, useState } from 'react';
import { useUser } from '@/firebase';
import { can } from '@/lib/access/capabilities';
import { apiFetch } from '@/lib/api-client';
import { businessYmd, businessStartOfDayMsForYmd } from '@/lib/tz';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
type Refund = { id: string; amount: number; at: string; reason: string; voided: boolean; voidReason?: string };
export function RefundPanel({ targetId, targetType, verified, status, onRecorded }: {
  targetId: string; targetType: 'task' | 'order'; verified: number;
  status?: 'returned' | 'refunded'; onRecorded?: () => void;
}) {
  const { user } = useUser();
  const allowed = user?.role === 'admin' && can(user, 'kpi.refund');
  const [rows, setRows] = useState<Refund[]>([]);
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(businessYmd(Date.now()));
  const [reason, setReason] = useState('');
  const [method, setMethod] = useState('cash');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function load() {
    const r = await apiFetch('/api/kpi/refund?' + new URLSearchParams({ targetId, targetType }));
    const data = await r.json();
    if (!r.ok) throw new Error(data.error);
    setRows(data.refunds);
  }
  useEffect(() => { if (allowed) void load().catch(e => setError(e.message)); }, [allowed, targetId, targetType]);
  async function send(path: string, body: Record<string, unknown>) {
    setBusy(true);
    setError('');
    try {
      const r = await apiFetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error);
      await load();
      setAmount('');
      setReason('');
      onRecorded?.();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  if (!allowed) return null;
  const remaining = verified - rows.filter(r => !r.voided).reduce((s, r) => s + r.amount, 0);
  return <section className="space-y-2 border rounded p-3" dir="rtl">
    <h3 className="font-bold">تسجيل استرداد{status ? ' — ' + (status === 'returned' ? 'مرتجع' : 'مسترد') : ''}</h3>
    <p>المتاح للاسترداد من التحصيل المؤكد: {remaining} ج</p>
    <label>المبلغ<Input type="number" min="0.01" step="0.01" max={remaining} value={amount} onChange={e => setAmount(e.target.value)} /></label>
    <label>التاريخ<Input type="date" max={businessYmd(Date.now())} value={date} onChange={e => setDate(e.target.value)} /></label>
    <label>الطريقة<Input value={method} onChange={e => setMethod(e.target.value)} /></label>
    <Textarea aria-label="سبب الاسترداد أو إلغائه" placeholder="سبب الاسترداد (أو سبب إلغاء استرداد خاطئ)" value={reason} onChange={e => setReason(e.target.value)} />
    <Button disabled={busy || !reason.trim() || !method.trim() || !date || Number(amount) <= 0 || Number(amount) > remaining} onClick={() => void send('/api/kpi/refund', { targetId, targetType, amount: Number(amount), date: new Date(businessStartOfDayMsForYmd(date)).toISOString(), reason, method, ...(status ? { status } : {}) })}>تسجيل استرداد</Button>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {rows.map(r => <div key={r.id} className="border-t pt-2"><p>{r.amount} ج — {new Date(r.at).toLocaleDateString('ar-EG-u-nu-latn')} — {r.reason}</p>
      {r.voided ? <p>ملغي: {r.voidReason}</p> : <Button variant="outline" disabled={busy || !reason.trim()} onClick={() => void send('/api/kpi/void-refund', { id: r.id, reason })}>إلغاء استرداد خاطئ بالسبب</Button>}
    </div>)}
  </section>;
}
