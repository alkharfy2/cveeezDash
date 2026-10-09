'use client';

import { useState, useEffect } from 'react';
import { can } from '@/lib/access/capabilities';
import { Unauthorized } from '@/components/ds/unauthorized';
import { useUser, useFirestore } from '@/firebase';
import { collection, getDocs, query, where } from 'firebase/firestore';
import { useRouter } from 'next/navigation';
import { Loader2, Download, FileSpreadsheet } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { isActiveUser } from '@/lib/users';
import { apiFetch } from '@/lib/api-client';

function todayStr(): string {
  const d = new Date();
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(d); // YYYY-MM-DD
}

export default function ConversationsExportPage() {
  const { user, loading: userLoading } = useUser();
  const firestore = useFirestore();
  const router = useRouter();
  const uid = (user as { uid?: string })?.uid;

  const [from, setFrom] = useState(todayStr());
  const [to, setTo] = useState(todayStr());
  const [channelId, setChannelId] = useState('cveeez');
  const [mode, setMode] = useState('messages');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [moderators, setModerators] = useState<{ id: string; name: string }[]>([]);
  const [selectedMods, setSelectedMods] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (userLoading) return;
    if (!user) router.push('/login');
    else if (!can(user, 'export.conversations')) router.push('/dashboard');
  }, [user, userLoading, router]);

  // Load staff who reply on WhatsApp (one-time read).
  useEffect(() => {
    if (!firestore || !can(user, 'export.conversations')) return;
    let cancelled = false;
    (async () => {
      try {
        const snap = await getDocs(query(
          collection(firestore, 'users'),
          where('role', 'in', ['moderator', 'team_leader', 'moderator_manager', 'admin']),
        ));
        if (cancelled) return;
        setModerators(
          snap.docs
            .map(d => ({ id: d.id, name: (d.data().name as string) || d.id, isActive: d.data().isActive as boolean | undefined }))
            .filter(isActiveUser)
            .map(({ id, name }) => ({ id, name }))
            .sort((a, b) => a.name.localeCompare(b.name, 'ar')),
        );
      } catch { /* non-fatal — empty list just means "all" */ }
    })();
    return () => { cancelled = true; };
  }, [firestore, user]);

  const toggleMod = (id: string) => setSelectedMods(prev => {
    const n = new Set(prev);
    n.has(id) ? n.delete(id) : n.add(id);
    return n;
  });

  const exportCsv = async () => {
    if (!uid) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await apiFetch('/api/admin/conversations-export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to, channelId, mode, moderatorIds: [...selectedMods] }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || `HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `conversations_${from}_to_${to}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setMsg('✅ تم تصدير الرسائل');
    } catch (e) {
      setMsg(`❌ ${e instanceof Error ? e.message : 'فشل التصدير'}`);
    } finally {
      setBusy(false);
    }
  };

  if (userLoading) {
    return <div className="flex items-center justify-center min-h-[60vh]"><Loader2 className="h-8 w-8 animate-spin" /></div>;
  }
  if (!user || !can(user, 'export.conversations')) return <Unauthorized />;

  return (
    <div className="max-w-2xl mx-auto p-4 space-y-4" dir="rtl">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <FileSpreadsheet className="h-5 w-5" /> تصدير المحادثات (CSV)
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            تصدير كل رسائل المحادثات في الفترة المحددة (التاريخ/الوقت، رقم العميل، اسمه، الاتجاه،
            اسم المُرسِل/المودريتور، نوع الرسالة، نص الرسالة) كملف CSV لمراجعتها يدوياً.
          </p>
          <div className="grid grid-cols-2 gap-3">
            <label className="text-sm">القناة
              <select value={channelId} onChange={e => setChannelId(e.target.value)} className="mt-1 w-full rounded border bg-background px-2 py-1.5">
                <option value="cveeez">سيفيز الرسمي</option><option value="promptmaster">برومبت ماستر الرسمي</option>
                <option value="gateway">البوابة</option><option value="messenger">ماسنجر</option>
              </select>
            </label>
            <label className="text-sm">نطاق الرسائل
              <select value={mode} onChange={e => setMode(e.target.value)} className="mt-1 w-full rounded border bg-background px-2 py-1.5">
                <option value="messages">رسايلها بس</option><option value="episodes">الحلقات اللي ردت فيها</option>
              </select>
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="text-sm">
              من تاريخ
              <input type="date" value={from} max={to} onChange={e => setFrom(e.target.value)}
                className="mt-1 w-full rounded border bg-transparent px-2 py-1.5 text-sm" />
            </label>
            <label className="text-sm">
              إلى تاريخ
              <input type="date" value={to} min={from} max={todayStr()} onChange={e => setTo(e.target.value)}
                className="mt-1 w-full rounded border bg-transparent px-2 py-1.5 text-sm" />
            </label>
          </div>
          <div className="flex gap-2">
            <Button onClick={() => { setFrom(todayStr()); setTo(todayStr()); }} variant="outline" size="sm" disabled={busy}>
              اليوم
            </Button>
            <Button onClick={() => {
              const y = new Date(); y.setDate(y.getDate() - 1);
              const s = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(y);
              setFrom(s); setTo(s);
            }} variant="outline" size="sm" disabled={busy}>أمس</Button>
          </div>

          {moderators.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">فلتر المودريتور (اختياري)</span>
                {selectedMods.size > 0 && (
                  <button onClick={() => setSelectedMods(new Set())}
                    className="text-[11px] text-muted-foreground underline">مسح الكل</button>
                )}
              </div>
              <p className="text-[11px] text-muted-foreground">
                سيب الكل فاضي لتصدير كل الرسائل. الحلقات بتحتاج اختيار مودريتور وبتشمل سياق العميل لحد ردها.
              </p>
              <div className="max-h-44 overflow-y-auto rounded border p-2 grid grid-cols-2 gap-1">
                {moderators.map(m => (
                  <label key={m.id} className="flex items-center gap-1.5 text-xs cursor-pointer py-0.5">
                    <input type="checkbox" checked={selectedMods.has(m.id)} onChange={() => toggleMod(m.id)} disabled={busy} />
                    <span className="truncate">{m.name}</span>
                  </label>
                ))}
              </div>
              <p className="text-[11px] text-muted-foreground">
                {selectedMods.size === 0 ? 'كل المودريتورز' : `محدد: ${selectedMods.size}`}
              </p>
            </div>
          )}

          <Button onClick={exportCsv} disabled={busy || (mode === 'episodes' && selectedMods.size === 0)} className="w-full">
            {busy ? <Loader2 className="h-4 w-4 animate-spin me-2" /> : <Download className="h-4 w-4 me-2" />}
            تصدير CSV
          </Button>
          {msg && <p className="text-sm text-center">{msg}</p>}
          <p className="text-[11px] text-muted-foreground text-center">
            التصدير يشمل كل الرسائل المطابقة للفترة والقناة المختارة.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
