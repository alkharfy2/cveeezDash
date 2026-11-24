'use client';

// Arabic-only internal admin tool, like Sanad's supply and simulator pages.
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { PageHeader } from '@/components/ds';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { apiFetch } from '@/lib/api-client';
import type { GatewayInventory } from '@/lib/sanad/gateway/inventory';
import type { GatewayMode } from '@/lib/sanad/gateway/action-rules';

interface Session {
  session: string; label: string; mode: GatewayMode; goLiveAtMs: number | null; inventory: GatewayInventory | null;
  liveDisabledReason: string | null; health: { consecutiveFailures: number; haltedUntilMs: number | null };
  counts: Record<'sanadOwned' | 'outboxQueued' | 'outboxNeedsReview' | 'outboxFailed' | 'handoffsPending' | 'workPending', number>;
}
const MODE: Record<GatewayMode, string> = { off: 'موقوف', transfer_only: 'تحويل يدوي بس', live: 'تشغيل مباشر' };
const PHASE: Record<GatewayInventory['phase'], string> = {
  waha_chats: 'محادثات واتساب', waha_lids: 'ربط معرّفات واتساب', firestore: 'محادثات الداشبورد', done: 'اكتمل الجرد',
};
const ERRORS: Record<string, string> = {
  forbidden: 'الصفحة دي للأدمن بس.', inventory_incomplete: 'لازم الجرد يكتمل الأول.',
  runtime_dry: 'سند لسه في وضع التجربة على السيرفر.', inventory_live: 'أوقف التشغيل المباشر قبل ما تعيد الجرد.',
  inventory_busy: 'فيه خطوة جرد شغالة؛ حاول تاني بعد شوية.', inventory_retry: 'الخطوة محتاجة إعادة؛ اضغط كمّل.',
  gateway_session_failed: 'تعذر قراءة أو حفظ الجلسة. حاول تاني.',
};
const COUNTS: Record<keyof Session['counts'], string> = {
  sanadOwned: 'مع سند', outboxQueued: 'ردود في الانتظار', outboxNeedsReview: 'ردود محتاجة مراجعة',
  outboxFailed: 'ردود فشلت', handoffsPending: 'تحويلات للفريق معلّقة', workPending: 'رسائل مستنية المعالجة',
};
const date = (ms: number) => new Date(ms).toLocaleString('ar-EG-u-nu-latn');
export default function SanadGatewayPage() {
  const [sessions, setSessions] = useState<Session[]>([]), [loading, setLoading] = useState(true);
  const [error, setError] = useState(''), [busy, setBusy] = useState<string | null>(null);
  const alive = useRef(true), working = useRef(false);
  const load = useCallback(async () => {
    const response = await apiFetch('/api/sanad/gateway/session', { cache: 'no-store' });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error);
    if (alive.current) setSessions(body.sessions);
  }, []);
  useEffect(() => {
    alive.current = true;
    void load().catch(e => setError(ERRORS[e.message] ?? e.message)).finally(() => setLoading(false));
    return () => { alive.current = false; };
  }, [load]);
  async function change(session: string, action: 'set_mode' | 'inventory_step', mode?: GatewayMode, restart = false) {
    if (working.current) return;
    working.current = true; setBusy(session); setError('');
    try {
      let again = true, first = true;
      while (again && alive.current) {
        const response = await apiFetch('/api/sanad/gateway/session', { method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ session, action, mode, restart: first && restart }) });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error);
        if (body.inventory && alive.current) setSessions(rows => rows.map(row => row.session === session
          ? { ...row, inventory: body.inventory, liveDisabledReason: body.inventory.status === 'complete' ? row.liveDisabledReason : 'inventory_incomplete' } : row));
        again = action === 'inventory_step' && body.inventory.status !== 'complete';
        first = false;
      }
      if (alive.current) await load();
    } catch (e) {
      if (alive.current) setError(ERRORS[e instanceof Error ? e.message : ''] ?? 'تعذر الاتصال بالخادم.');
    } finally { working.current = false; if (alive.current) setBusy(null); }
  }
  return <div dir="rtl" className="mx-auto max-w-5xl space-y-5 p-4 md:p-6">
    <PageHeader title="سند — رقم البوابة" description="جرد المحادثات القديمة والتحكم في وضع سند لكل جلسة مسموحة." />
    <nav className="flex flex-wrap gap-4 text-sm text-primary underline">
      <Link href="/dashboard/sanad/supply">الوظايف المتاحة</Link><Link href="/dashboard/sanad/sim">محاكي سند</Link><Link href="/dashboard/sanad/plans">باقات سند</Link>
      <Link href="/dashboard/sanad/tailor">تفصيل السيرة</Link><Link href="/dashboard/sanad/daily">متابعة اليوم</Link><Link href="/dashboard/sanad/allocations">توزيع الوظائف</Link>
    </nav>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {loading ? <p className="text-sm text-muted-foreground">بيحمّل…</p> : sessions.length === 0 &&
      <p className="text-sm text-muted-foreground">مفيش جلسات مسموحة لسند على السيرفر.</p>}
    {sessions.map(s => <Card key={s.session} className="min-w-0">
      <CardHeader><CardTitle className="flex flex-wrap items-center gap-3 text-lg">{s.label}<Badge variant="secondary">{MODE[s.mode]}</Badge></CardTitle></CardHeader>
      <CardContent className="space-y-5">
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">{(Object.keys(MODE) as GatewayMode[]).map(mode =>
            <Button key={mode} size="sm" variant={s.mode === mode ? 'default' : 'outline'}
              disabled={busy !== null || s.mode === mode || (mode === 'live' && !!s.liveDisabledReason)}
              onClick={() => void change(s.session, 'set_mode', mode)}>{MODE[mode]}</Button>)}</div>
          {s.liveDisabledReason && <p className="text-xs text-muted-foreground">التشغيل المباشر: {ERRORS[s.liveDisabledReason]}</p>}
          {s.goLiveAtMs && <p className="text-xs text-muted-foreground">بداية التشغيل المباشر: {date(s.goLiveAtMs)}</p>}
        </div>
        <div className="space-y-2 border-t pt-4">
          <p className="text-sm font-medium">جرد ما قبل التشغيل</p>
          <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
            {s.inventory ? `${PHASE[s.inventory.phase]} · ${s.inventory.chats} محادثة · ${s.inventory.aliases} معرّف محفوظ`
              : 'الجرد لسه مبدأش.'}{busy === s.session && ' · جاري التنفيذ…'}
          </p>
          {s.inventory?.notes.includes('lids_unavailable') && <p className="text-xs text-muted-foreground">ربط معرّفات واتساب مش متاح؛ اتكمل الجرد من المحادثات والداشبورد.</p>}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={busy !== null || s.mode === 'live'}
              onClick={() => void change(s.session, 'inventory_step', undefined, true)}>ابدأ الجرد</Button>
            {s.inventory?.status === 'running' && <Button size="sm" disabled={busy !== null || s.mode === 'live'}
              onClick={() => void change(s.session, 'inventory_step')}>كمّل</Button>}
          </div>
        </div>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 border-t pt-4 text-sm sm:grid-cols-3">
          {(Object.keys(COUNTS) as (keyof Session['counts'])[]).map(key => <div key={key}>
            <dt className="text-muted-foreground">{COUNTS[key]}</dt><dd className="font-medium">{s.counts[key]}</dd>
          </div>)}
        </dl>
        <p className="text-sm text-muted-foreground">صحة الرقم: {s.health.consecutiveFailures} إخفاقات متتالية
          {s.health.haltedUntilMs && s.health.haltedUntilMs > Date.now() ? ` · متوقف لحد ${date(s.health.haltedUntilMs)}` : ' · مفيش إيقاف مؤقت'}</p>
      </CardContent>
    </Card>)}
  </div>;
}
