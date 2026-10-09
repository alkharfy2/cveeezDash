'use client';
import { PageHeader, Section, FilterBar, StatusBadge, EmptyState } from '@/components/ds';
import { Inbox } from 'lucide-react';
import { contactDateBounds, validContactDate, CONTACT_DATE_ERROR } from '@/lib/pr/logic';
import { useCallback, useEffect, useState } from 'react';
import { can } from '@/lib/access/capabilities';
import { Unauthorized } from '@/components/ds/unauthorized';
import { useUser } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
type Contact = {
  id: string;
  entityName: string;
  entityKey: string;
  entityType: string;
  contactPerson?: string;
  phone?: string;
  channel: string;
  contactedAt: string;
  notes?: string;
  createdBy: string;
  createdByName: string;
  agreement?: {
    status: string;
    details: string;
    accountData?: string;
    decidedAt?: string;
    reason?: string;
  };
};
const entityTypes = {
  company: 'شركة',
  school: 'مدرسة',
  university: 'جامعة',
  training_center: 'مركز تدريب',
  page: 'صفحة',
  influencer: 'مؤثر',
  other: 'أخرى'
};
const channels = {
  whatsapp: 'واتساب',
  call: 'مكالمة',
  visit: 'زيارة',
  email: 'بريد',
  social: 'سوشيال'
};
export default function PrPage() {
  const { user } = useUser();
  const [rows, setRows] = useState<Contact[]>([]);
  const [queue, setQueue] = useState<Contact[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [queueCursor, setQueueCursor] = useState<string | null>(null);
  const [mine, setMine] = useState(true);
  const [cycle, setCycle] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [request, setRequest] = useState<Contact | null>(null);
  const [details, setDetails] = useState('');
  const [accountData, setAccount] = useState('');
  const [reason, setReason] = useState('');
  const [form, setForm] = useState({
    entityName: '',
    entityType: 'company',
    contactPerson: '',
    phone: '',
    channel: 'whatsapp',
    contactedAt: '',
    notes: ''
  });
  const load = useCallback(async (next?: string, queueNext?: string) => {
    try {
      const params = new URLSearchParams({
        mine: mine ? '1' : '0',
        cycle
      });
      if (next) {
        params.set('cursor', next);
      }
      const r = await apiFetch('/api/pr?' + params);
      const data = await r.json();
      if (!r.ok) {
        throw new Error(data.error);
      }
      setRows(list => next ? [
        ...list, ...data.contacts
      ] : data.contacts);
      setCursor(data.nextCursor);
      if (can(user, 'pr.approve')) {
        const qp = new URLSearchParams({
          pending: '1'
        });
        if (queueNext) {
          qp.set('cursor', queueNext);
        }
        const qr = await apiFetch('/api/pr?' + qp);
        const q = await qr.json();
        if (!qr.ok) {
          throw new Error(q.error);
        }
        setQueue(list => queueNext ? [
          ...list, ...q.contacts
        ] : q.contacts);
        setQueueCursor(q.nextCursor);
      }
    }
    catch (e) {
      setError((e as Error).message);
    }
  }, [
    mine, cycle, user
  ]);
  useEffect(() => {
    if (user) {
      setError('');
      void load();
    }
  }, [
    load, user?.uid
  ]);
  async function send(url: string, body: unknown, method: string) {
    setBusy(true);
    setError('');
    try {
      const r = await apiFetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body)
      });
      const data = await r.json();
      if (!r.ok) {
        throw new Error(data.error);
      }
      setOpen(false);
      setRequest(null);
      await load();
    }
    catch (e) {
      setError((e as Error).message);
    }
    finally {
      setBusy(false);
    }
  }
  const dateBounds = contactDateBounds();
  const localDateInput = (ms: number) => new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const list = (contacts: Contact[], pending = false) => contacts.map(c => <Section key={c.id} title={c.entityName}>
    <p>
      {entityTypes[c.entityType as keyof typeof entityTypes]}
      —
      {channels[c.channel as keyof typeof channels]}
      —
      {new Date(c.contactedAt).toLocaleString('ar-EG-u-nu-latn')}
    </p>
    <p>
      {c.createdByName}
      —
      {c.contactPerson}
      —
      {c.phone}
    </p>
    <p>
      {c.notes}
    </p>
    {c.agreement && <div>
      <p>
        الاتفاق:
        <StatusBadge label={({ pending: 'مستني', approved: 'معتمد', rejected: 'مرفوض' } as Record<string, string>)[c.agreement.status]} variant={c.agreement.status === 'approved' ? 'success' : c.agreement.status === 'rejected' ? 'danger' : 'warning'} />
      </p>
      <p>
        {c.agreement.details}
      </p>
      <p>
        {c.agreement.accountData}
      </p>
      <p>
        {c.agreement.reason}
      </p>
      {c.agreement.decidedAt && <p>
        تاريخ القرار:
        {new Date(c.agreement.decidedAt).toLocaleString('ar-EG-u-nu-latn')}
      </p>}
    </div>}
    {!pending && c.createdBy === user?.uid && (!c.agreement || c.agreement.status === 'rejected') && <Button disabled={busy} onClick={() => {
      setDetails('');
      setAccount('');
      setRequest(c);
    }}>
      طلب اتفاق
    </Button>}
    {pending && <div className="flex gap-3">
      <Button
        disabled={busy}
        onClick={() => send('/api/pr/' + c.id, {
          action: 'decide',
          decision: 'approved'
        }, 'PATCH')}>
        موافقة
      </Button>
      <Button
        variant="destructive"
        disabled={busy}
        onClick={() => send('/api/pr/' + c.id, {
          action: 'decide',
          decision: 'rejected',
          reason
        }, 'PATCH')}>
        رفض
      </Button>
    </div>}
  </Section>);
  if (!can(user, 'pr.log')) return <Unauthorized />;
  return <main dir="rtl" className="p-6 space-y-5 text-text tabular-nums">
    <PageHeader title="العلاقات العامة" actions={
      <Button
        onClick={() => {
          setForm({
            entityName: '',
            entityType: 'company',
            contactPerson: '',
            phone: '',
            channel: 'whatsapp',
            contactedAt: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16),
            notes: ''
          });
          setOpen(true);
        }}>
        سجّل تواصل
      </Button>} />
    {error && <p role="alert" className="text-danger">
      {error}
    </p>}
    <FilterBar>
      <label>
        الدورة
        <Input type="month" value={cycle} onChange={e => setCycle(e.target.value)} />
      </label>
      {can(user, 'pr.approve') && <label className="flex gap-2 items-center">
        <input type="checkbox" checked={mine} onChange={e => setMine(e.target.checked)} />
        تواصلي فقط
      </label>}
    </FilterBar>
    <h2 className="font-bold">
      سجل التواصل
    </h2>
    <div className="grid gap-3 md:grid-cols-2">
      {list(rows)}
    </div>
    {!rows.length && <EmptyState icon={Inbox} title="لا يوجد تواصل مسجل" description="سجّل تواصلًا جديدًا من الزر أعلى الصفحة." />}
    {cursor && <Button disabled={busy} onClick={() => load(cursor)}>
      المزيد
    </Button>}
    {can(user, 'pr.approve') && <Section title="اتفاقيات مستنية">
      <label>
        سبب الرفض (اختياري)
        <Input value={reason} onChange={e => setReason(e.target.value)} />
      </label>
      {list(queue, true)}
      {!queue.length && <p>
        لا توجد اتفاقيات مستنية
      </p>}
      {queueCursor && <Button disabled={busy} onClick={() => load(undefined, queueCursor)}>
        المزيد من الاتفاقيات
      </Button>}
    </Section>}
    <Dialog open={open} onOpenChange={v => {
      if (!busy) {
        setOpen(v);
      }
    }}>
      <DialogContent dir="rtl" className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            سجّل تواصل
          </DialogTitle>
        </DialogHeader>
        {error && <p role="alert" className="text-danger">
          {error}
        </p>}
        {([
          'entityName', 'contactPerson', 'phone', 'contactedAt'
        ] as const).map(key => <label key={key}>
          {{
            entityName: 'اسم الجهة',
            contactPerson: 'الشخص المسؤول',
            phone: 'الهاتف',
            contactedAt: 'وقت التواصل'
          }[key]}
          <Input
            type={key === 'contactedAt' ? 'datetime-local' : 'text'}
            min={key === 'contactedAt' ? localDateInput(Math.ceil(dateBounds.min / 60_000) * 60_000) : undefined}
            max={key === 'contactedAt' ? localDateInput(dateBounds.max) : undefined}
            value={form[key]}
            onChange={e => setForm(f => ({
              ...f,
              [key]: e.target.value
            }))} />
        </label>)}
        <label>
          نوع الجهة
          <select
            className="block border border-border bg-surface p-2 text-text"
            value={form.entityType}
            onChange={e => setForm(f => ({
              ...f,
              entityType: e.target.value
            }))}>
            {Object.entries(entityTypes).map(([k, v]) => <option key={k} value={k}>
              {v}
            </option>)}
          </select>
        </label>
        <label>
          القناة
          <select
            className="block border border-border bg-surface p-2 text-text"
            value={form.channel}
            onChange={e => setForm(f => ({
              ...f,
              channel: e.target.value
            }))}>
            {Object.entries(channels).map(([k, v]) => <option key={k} value={k}>
              {v}
            </option>)}
          </select>
        </label>
        <label>
          ملاحظات
          <Textarea value={form.notes} onChange={e => setForm(f => ({
            ...f,
            notes: e.target.value
          }))} />
        </label>
        <Button
          disabled={busy || !form.entityName.trim() || !form.contactedAt}
          onClick={() => {
            const date = new Date(form.contactedAt);
            if (!validContactDate(date.getTime())) {
              setError(CONTACT_DATE_ERROR);
              return;
            }
            void send('/api/pr', {
              ...form,
              contactedAt: date.toISOString()
            }, 'POST');
          }}>
          تسجيل
        </Button>
      </DialogContent>
    </Dialog>
    <Dialog open={!!request} onOpenChange={v => {
      if (!v && !busy) {
        setRequest(null);
      }
    }}>
      <DialogContent dir="rtl">
        <DialogHeader>
          <DialogTitle>
            طلب اتفاق —
            {request?.entityName}
          </DialogTitle>
        </DialogHeader>
        {error && <p role="alert" className="text-danger">
          {error}
        </p>}
        <label>
          تفاصيل الاتفاق
          <Textarea value={details} onChange={e => setDetails(e.target.value)} />
        </label>
        <label>
          بيانات الحساب
          <Textarea value={accountData} onChange={e => setAccount(e.target.value)} />
        </label>
        <Button
          disabled={busy || !details.trim()}
          onClick={() => send('/api/pr/' + request!.id, {
            action: 'request-agreement',
            details,
            accountData
          }, 'PATCH')}>
          طلب الموافقة
        </Button>
      </DialogContent>
    </Dialog>
  </main>;
}
