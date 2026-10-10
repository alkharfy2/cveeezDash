'use client';

import { AttendanceNav } from '@/components/attendance/attendance-nav';
import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { PageHeader, Section, StatusBadge } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { Swap } from '@/lib/attendance/swaps';
const SHIFT_LABELS_AR: Record<string, string> = {
  morning: 'صباحي',
  evening: 'مسائي',
  night: 'ليلي',
};

export default function Swaps() {
  const [data, setData] = useState<{ uid: string; swaps: (Swap & { id: string })[]; colleagues: { uid: string; name: string }[] }>({ uid: '', swaps: [], colleagues: [] });
  const [error, setError] = useState(''), [open, setOpen] = useState(false);
  const [colleagueUid, setColleague] = useState(''), [ymd, setYmd] = useState(''), [requesterShift, setRequesterShift] = useState('morning'), [colleagueShift, setColleagueShift] = useState('evening');
  async function load() { try { const r = await apiFetch('/api/attendance/swaps'); const d = await r.json(); if (!r.ok) throw Error(d.error); setData(d); } catch (e) { setError(String(e)); } }
  useEffect(() => { void load(); }, []);
  async function send(body: object) { setError(''); try { const r = await apiFetch('/api/attendance/swaps', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); const d = await r.json(); if (!r.ok) throw Error(d.error); setOpen(false); await load(); } catch (e) { setError(String(e)); } }
  const names: Record<string, string> = { pending: 'معلق', accepted: 'مقبول', declined: 'مرفوض', cancelled: 'ملغي' };
  return (
    <div className="min-w-0 max-w-full space-y-4 text-text">
      <AttendanceNav />
      <PageHeader title="طلبات التبديل" actions={<Button onClick={() => setOpen(true)}>طلب جديد</Button>} />
      {error && <p role="alert">{error}</p>}
      {data.swaps.map(s => (
        <Section
          key={s.id}
          title={<><bdi className="tabular-nums">{s.ymd}</bdi>{s.requesterUid === data.uid ? ' — صادر' : ' — وارد'}</>}
          className="rounded-xl"
        >
          <p className="font-medium text-text">
            {SHIFT_LABELS_AR[s.requesterShift] || s.requesterShift} ↔ {SHIFT_LABELS_AR[s.colleagueShift] || s.colleagueShift}
          </p>
          <span className={s.status === 'pending' ? '[&>span]:bg-warning/10' : s.status === 'accepted' ? '[&>span]:bg-success/10' : s.status === 'declined' ? '[&>span]:bg-danger/10' : ''}>
            <StatusBadge
              variant={s.status === 'pending' ? 'warning' : s.status === 'accepted' ? 'success' : s.status === 'declined' ? 'danger' : 'default'}
              label={names[s.status]}
            />
          </span>
          {s.status === 'pending' && (
            <div className="flex flex-wrap gap-2">
              {s.colleagueUid === data.uid && <>
                <Button variant="outline" className="border-success/40 bg-success/15 text-success hover:bg-success/25" onClick={() => send({ id: s.id, action: 'accepted' })}>قبول</Button>
                <Button variant="outline" className="border-danger text-danger hover:bg-danger/10" onClick={() => send({ id: s.id, action: 'declined' })}>رفض</Button>
              </>}
              {s.requesterUid === data.uid && <Button variant="outline" className="border-border text-text-muted" onClick={() => send({ id: s.id, action: 'cancelled' })}>إلغاء الطلب</Button>}
            </div>
          )}
        </Section>
      ))}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="border-border bg-surface text-text">
          <DialogHeader><DialogTitle>طلب تبديل شيفت</DialogTitle></DialogHeader>
          <form className="space-y-3" onSubmit={e => { e.preventDefault(); void send({ action: 'request', colleagueUid, ymd, requesterShift, colleagueShift }); }}>
            <select aria-label="الزميلة" required value={colleagueUid} onChange={e => setColleague(e.target.value)} className="w-full border border-border bg-surface px-3 text-text rounded-lg h-9">
              <option value="">اختيار الزميلة</option>
              {data.colleagues.map(u => <option key={u.uid} value={u.uid}>{u.name}</option>)}
            </select>
            <Input aria-label="اليوم" type="date" required value={ymd} onChange={e => setYmd(e.target.value)} className="w-full border-border bg-surface text-text rounded-lg h-9 tabular-nums" />
            {[[requesterShift, setRequesterShift, 'شيفتي'], [colleagueShift, setColleagueShift, 'شيفت الزميلة']].map(([value, setter, label], i) => (
              <label key={i} className="block space-y-1 text-sm text-text-muted">
                {label as string}
                <select value={value as string} onChange={e => (setter as (s: string) => void)(e.target.value)} className="w-full border border-border bg-surface px-3 text-text rounded-lg h-9">
                  <option value="morning">صباحي</option>
                  <option value="evening">مسائي</option>
                  <option value="night">ليلي</option>
                </select>
              </label>
            ))}
            <Button type="submit">إرسال الطلب</Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
