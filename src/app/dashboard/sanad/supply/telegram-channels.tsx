'use client';

import { useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { apiFetch } from '@/lib/api-client';
import type { TelegramChannel, TelegramChannelKind } from '@/lib/sanad/sources/telegram';
import type { TelegramChannelStats } from '@/lib/sanad/jobs/collect';

const KINDS: Record<TelegramChannelKind, string> = { engineering: 'هندسة', accounting: 'محاسبة', general: 'عام' };
const kindOptions = Object.entries(KINDS).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>);

export function TelegramChannels({ refreshKey }: { refreshKey?: number }) {
  const [channels, setChannels] = useState<TelegramChannel[] | null>(null);
  const [stats, setStats] = useState<TelegramChannelStats[]>([]);
  const [atMs, setAtMs] = useState<number | null>(null);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<TelegramChannelKind>('general');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const res = await apiFetch('/api/sanad/telegram');
        const body = await res.json();
        if (!res.ok) throw new Error(res.status === 403 ? 'الجزء ده للأدمن بس.' : 'مقدرناش نحمّل القنوات. جرّب تحديث الصفحة.');
        if (active) {
          // Refresh counts after a run without replacing edits that have not been saved yet.
          setChannels(current => current ?? body.config.channels);
          setStats(body.lastRun?.perChannel ?? []);
          setAtMs(body.lastRun?.atMs ?? null);
          if (body.lastRun?.error) setError('آخر تجميع لتليجرام فشل. جرّب تاني.');
        }
      } catch (e) { if (active) setError(e instanceof Error ? e.message : 'حصلت مشكلة في تحميل القنوات.'); }
    })();
    return () => { active = false; };
  }, [refreshKey]);
  const edit = (next: TelegramChannel[]) => { setChannels(next); setDirty(true); setError(null); setNote(null); };
  const add = () => {
    const value = name.trim();
    if (!/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(value)) { setError('اكتب اسم القناة بس: من 4 لـ32 حرف إنجليزي أو رقم أو شرطة سفلية، ويبدأ بحرف.'); return; }
    if (channels?.some(c => c.name.toLowerCase() === value.toLowerCase())) { setError('القناة دي موجودة بالفعل.'); return; }
    if ((channels?.length ?? 0) >= 60) { setError('وصلنا للحد الأقصى: 60 قناة.'); return; }
    edit([...(channels ?? []), { name: value, kind, enabled: true }]);
    setName('');
  };
  const save = async () => {
    setSaving(true); setError(null); setNote(null);
    try {
      const res = await apiFetch('/api/sanad/telegram', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ channels }) });
      const body = await res.json();
      if (!res.ok) throw new Error(res.status === 403 ? 'الجزء ده للأدمن بس.' : 'مقدرناش نحفظ. راجع أسماء القنوات وجرّب تاني.');
      setChannels(body.config.channels); setDirty(false); setNote('اتحفظت. التغييرات هتشتغل مع التجميع الجاي.');
    } catch (e) { setError(e instanceof Error ? e.message : 'حصلت مشكلة في الحفظ.'); }
    finally { setSaving(false); }
  };
  return <Card>
    <CardHeader className="pb-2"><CardTitle className="text-base">قنوات تليجرام</CardTitle></CardHeader>
    <CardContent className="space-y-2">
      <p className="text-xs text-muted-foreground">القنوات العامة بيتاخد منها وظايف التخصصات اللي سند بيخدمها بس. {atMs ? `آخر تشغيل: ${new Date(atMs).toLocaleString('ar-EG-u-nu-latn')}` : 'لسه مفيش تشغيل متسجل.'}</p>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {channels === null ? <p className="text-sm">بيحمّل القنوات…</p> : <>
        <div className="max-h-72 overflow-auto">
          <table className="w-full text-xs">
            <thead><tr className="text-muted-foreground"><th className="text-start">القناة</th><th>المجال</th><th>شغالة</th><th>اتاخد / اتقرا</th><th><span className="sr-only">إزالة</span></th></tr></thead>
            <tbody>{channels.map((c, index) => {
              const stat = stats.find(s => s.name.toLowerCase() === c.name.toLowerCase());
              return <tr key={c.name} className="border-t">
                <td className="py-1"><a href={`https://t.me/s/${c.name}`} target="_blank" rel="noreferrer" dir="ltr" className="text-primary underline">{c.name}</a></td>
                <td className="text-center"><select aria-label={`مجال ${c.name}`} className="rounded border bg-background p-1" value={c.kind} disabled={saving} onChange={e => edit(channels.map((item, i) => i === index ? { ...item, kind: e.target.value as TelegramChannelKind } : item))}>{kindOptions}</select></td>
                <td className="text-center"><Switch aria-label={`تشغيل ${c.name}`} dir="ltr" checked={c.enabled} disabled={saving} onCheckedChange={enabled => edit(channels.map((item, i) => i === index ? { ...item, enabled } : item))} /></td>
                <td className="text-center">{stat ? `${stat.kept} / ${stat.messages}` : '—'}{stat?.error && <span className="block text-destructive" dir="ltr">{stat.error}</span>}</td>
                <td><Button size="sm" variant="ghost" disabled={saving} aria-label={`شيل ${c.name}`} onClick={() => edit(channels.filter((_, i) => i !== index))}>شيل</Button></td>
              </tr>;
            })}</tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input className="h-8 w-44" dir="ltr" aria-label="اسم القناة الجديدة" placeholder="Channel_name" value={name} disabled={saving} maxLength={32} onChange={e => setName(e.target.value)} />
          <select aria-label="مجال القناة الجديدة" className="h-8 rounded border bg-background text-xs" value={kind} disabled={saving} onChange={e => setKind(e.target.value as TelegramChannelKind)}>{kindOptions}</select>
          <Button size="sm" variant="outline" disabled={saving || channels.length >= 60} onClick={add}>ضيف قناة</Button>
          <Button size="sm" disabled={saving || !dirty} onClick={() => void save()}>{saving ? 'بيحفظ…' : 'احفظ القنوات'}</Button>
          <span className="text-xs text-muted-foreground">{channels.length}/60 {dirty ? '· فيه تعديلات لسه متحفظتش' : ''}</span>
        </div>
      </>}
      {note && <p role="status" className="text-xs text-muted-foreground">{note}</p>}
    </CardContent>
  </Card>;
}
