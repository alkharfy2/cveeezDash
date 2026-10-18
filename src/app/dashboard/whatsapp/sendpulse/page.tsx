'use client';
import { apiFetch } from '@/lib/api-client';

import { useState, useEffect, useCallback } from 'react';
import { useUser } from '@/firebase';
import { useRouter } from 'next/navigation';
import { Loader2, RefreshCw, ArrowLeft, MessageCircle, KeyRound, Eraser, Copy } from 'lucide-react';
import { PageHeader } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import Link from 'next/link';

interface Account { plan: string; maxContacts: number | null; contacts: number | null; exceeded: boolean; expired: boolean; expiredAt: string | null }
interface Bot { id: string; pageId: string; name: string }
interface Cleanup { enabled: boolean; keepUnder: number; minIdleHours: number }
interface LastCleanup {
  at: string | null; manual?: boolean; ran: boolean; reason?: string; contactsBefore?: number | null;
  target?: number; eligible?: number; deleted: number; failed: number;
}
interface SettingsData {
  source: 'dashboard' | 'env' | 'none'; keyHint: string; cleanup: Cleanup; lastCleanup: LastCleanup | null;
  updatedAt: string | null; webhookUrl: string | null; account: Account | null; bots: Bot[]; accountError?: string;
}

const SOURCE_LABEL: Record<SettingsData['source'], string> = {
  dashboard: 'من الداشبورد',
  env: 'من إعدادات السيرفر',
  none: 'مش متوصّل',
};

const REASON_LABEL: Record<string, string> = {
  under_target: 'العدد تحت الحد — مفيش حاجة تتمسح',
  disabled: 'التنضيف التلقائي مقفول',
  not_configured: 'مفيش أكاونت متوصّل',
};

const fmtTime = (iso: string | null) => {
  if (!iso) return '—';
  try { return new Date(iso).toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' }); } catch { return iso; }
};

function describeCleanup(r: LastCleanup): string {
  if (!r.ran) return REASON_LABEL[r.reason || ''] || 'متشغّلش';
  if (r.reason) return `${REASON_LABEL[r.reason] || r.reason} (${r.contactsBefore ?? '؟'} من ${r.target ?? '؟'})`;
  const fail = r.failed ? ` — ${r.failed} فشلوا` : '';
  return `اتمسح ${r.deleted} مشترك (كانوا ${r.contactsBefore ?? '؟'}، الهدف ${r.target ?? '؟'})${fail}`;
}

export default function SendpulseSettingsPage() {
  const { user, loading: userLoading } = useUser();
  const router = useRouter();
  const userRole = (user as { role?: string })?.role;

  const [data, setData] = useState<SettingsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const [newKey, setNewKey] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const [cleanup, setCleanup] = useState<Cleanup | null>(null);
  const [savingCleanup, setSavingCleanup] = useState(false);
  const [cleaning, setCleaning] = useState(false);

  useEffect(() => {
    if (!userLoading && (!user || userRole !== 'admin')) router.push('/dashboard');
  }, [user, userLoading, userRole, router]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch('/api/messenger/sendpulse-settings');
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setMsg(d.error || 'تعذّر تحميل الإعدادات'); return; }
      setData(d);
      setCleanup(d.cleanup);
    } catch {
      setMsg('تعذّر الاتصال بالخادم.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { if (userRole === 'admin') load(); }, [userRole, load]);

  const put = async (body: Record<string, unknown>) => {
    const res = await apiFetch('/api/messenger/sendpulse-settings', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const d = await res.json().catch(() => ({}));
    return { ok: res.ok, d };
  };

  const saveKey = async () => {
    if (!newKey.trim()) return;
    setSavingKey(true); setMsg(null);
    try {
      const { ok, d } = await put({ apiKey: newKey.trim() });
      if (!ok) { setMsg(d.error || 'فشل حفظ المفتاح'); return; }
      setNewKey('');
      setMsg('✅ الأكاونت الجديد اشتغل — الردود هتطلع منه من دلوقتي');
      load();
    } catch { setMsg('تعذّر الاتصال بالخادم.'); } finally { setSavingKey(false); }
  };

  const useEnvKey = async () => {
    if (!confirm('ترجع لمفتاح السيرفر الأصلي وتشيل المفتاح اللي متسجّل من الداشبورد؟')) return;
    setSavingKey(true); setMsg(null);
    try {
      const { ok, d } = await put({ useEnv: true });
      setMsg(ok ? '✅ رجعنا لمفتاح السيرفر' : (d.error || 'فشل'));
      load();
    } catch { setMsg('تعذّر الاتصال بالخادم.'); } finally { setSavingKey(false); }
  };

  const saveCleanup = async () => {
    if (!cleanup) return;
    setSavingCleanup(true); setMsg(null);
    try {
      const { ok, d } = await put({ cleanup });
      setMsg(ok ? '✅ اتحفظت إعدادات التنضيف' : (d.error || 'فشل الحفظ'));
      if (ok) load();
    } catch { setMsg('تعذّر الاتصال بالخادم.'); } finally { setSavingCleanup(false); }
  };

  const cleanNow = async () => {
    if (!confirm('تمسح المشتركين القدام من SendPulse دلوقتي؟\n\nالمحادثات كلها هتفضل محفوظة في الداشبورد، والعميل لو بعت تاني بيرجع لوحده.')) return;
    setCleaning(true); setMsg('🧹 جاري التنضيف… ممكن ياخد دقيقة');
    try {
      const res = await apiFetch('/api/messenger/sendpulse-settings', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'cleanup' }),
      });
      const d = await res.json().catch(() => ({}));
      setMsg(res.ok ? `✅ ${describeCleanup(d.result)}` : (d.error || 'فشل التنضيف'));
      load();
    } catch { setMsg('تعذّر الاتصال بالخادم.'); } finally { setCleaning(false); }
  };

  if (userLoading || !user || userRole !== 'admin') return null;

  const acc = data?.account;
  const pct = acc?.contacts != null && acc?.maxContacts ? Math.round((acc.contacts / acc.maxContacts) * 100) : null;
  const cleanupDirty = !!(cleanup && data && JSON.stringify(cleanup) !== JSON.stringify(data.cleanup));

  return (
    <div className="max-w-3xl mx-auto p-4 sm:p-6 space-y-5 text-text">
      <div className="flex flex-wrap items-start gap-2">
        <Link href="/dashboard/whatsapp"><Button variant="ghost" size="icon"><ArrowLeft className="h-4 w-4" /></Button></Link>
        <div className="relative min-w-0 flex-1 [&_h1]:ps-7">
          <MessageCircle className="absolute start-0 top-1 h-5 w-5" />
          <PageHeader
            title="ماسنجر — SendPulse"
            description="الأكاونت اللي بيبعت ردود ماسنجر + تنضيف المشتركين عشان الليمت ميخلصش"
            actions={
              <Button className="border-border bg-surface text-text" variant="outline" size="sm" onClick={load} disabled={loading}>
                <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
              </Button>
            }
          />
        </div>
      </div>

      {msg && <div className="text-sm rounded-md bg-surface border border-border px-3 py-2">{msg}</div>}

      {loading && !data ? (
        <div className="flex justify-center p-6"><Loader2 className="h-5 w-5 animate-spin" /></div>
      ) : data && (
        <>
          {/* Account status */}
          <section className="rounded-2xl border border-border bg-surface p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold">الأكاونت الحالي</h2>
              <span className="text-xs text-text-muted">
                {SOURCE_LABEL[data.source]}{data.keyHint ? ` · ${data.keyHint}` : ''}
              </span>
            </div>
            {data.accountError && <div className="text-sm text-danger">SendPulse مش بيرد على المفتاح ده: {data.accountError}</div>}
            {acc && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                  <span>المشتركين: <bdi className="font-semibold tabular-nums">{acc.contacts ?? '؟'}</bdi> من <bdi className="tabular-nums">{acc.maxContacts ?? '؟'}</bdi></span>
                  <span className="text-xs text-text-muted">الخطة: <bdi>{acc.plan || '—'}</bdi>{acc.expiredAt ? ` · تنتهي ${fmtTime(acc.expiredAt)}` : ''}</span>
                </div>
                {pct !== null && (
                  <div className="h-2 rounded-full bg-border overflow-hidden">
                    <div className={`h-full ${pct >= 100 ? 'bg-danger' : pct >= 90 ? 'bg-warning' : 'bg-success'}`} style={{ width: `${Math.min(100, pct)}%` }} />
                  </div>
                )}
                {(acc.exceeded || acc.expired) && (
                  <div className="text-sm text-danger">
                    {acc.expired ? 'الخطة منتهية — ' : ''}{acc.exceeded ? 'الأكاونت عدّى الليمت — دوس «نضّف دلوقتي» تحت' : ''}
                  </div>
                )}
              </div>
            )}
            {data.bots.length > 0 && (
              <div className="text-sm space-y-1">
                <div className="text-text-muted text-xs">الصفحات المتوصّلة:</div>
                {data.bots.map((b) => (
                  <div key={b.id} className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{b.name || 'صفحة'}</span>
                    <bdi className="text-xs text-text-muted tabular-nums">{b.pageId}</bdi>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Switch account */}
          <section className="rounded-2xl border border-border bg-surface p-5 space-y-3">
            <h2 className="font-semibold flex items-center gap-1.5"><KeyRound className="h-4 w-4" /> تغيير الأكاونت</h2>
            <p className="text-xs text-text-muted leading-relaxed">
              من SendPulse: Settings ← API ← API keys ← اعمل مفتاح وانسخه هنا. لازم تكون وصّلت صفحة الفيسبوك في الأكاونت ده الأول.
              المفتاح بيتجرّب قبل ما يتحفظ، ولو اشتغل الردود بتطلع منه على طول.
            </p>
            <div className="flex flex-wrap gap-2">
              <Input
                type="password" autoComplete="off" value={newKey} onChange={(e) => setNewKey(e.target.value)}
                placeholder="الصق API key الجديد" className="min-w-0 flex-1 border-border bg-surface text-text h-9"
              />
              <Button className="bg-primary text-primary-foreground hover:bg-primary/90" size="sm" onClick={saveKey} disabled={savingKey || !newKey.trim()}>
                {savingKey ? <Loader2 className="h-4 w-4 animate-spin" /> : 'جرّب واحفظ'}
              </Button>
            </div>
            {data.source === 'dashboard' && (
              <button type="button" onClick={useEnvKey} disabled={savingKey} className="text-xs text-text-muted underline hover:text-text">
                ارجع لمفتاح السيرفر الأصلي
              </button>
            )}
            {data.webhookUrl && (
              <div className="text-xs text-text-muted space-y-1">
                <div>لو الأكاونت الجديد Pro، حط اللينك ده في SendPulse ← Bot settings ← Webhooks (incoming message):</div>
                <div className="flex items-center gap-1">
                  <code className="min-w-0 flex-1 truncate rounded bg-border/50 px-2 py-1" dir="ltr">{data.webhookUrl}</code>
                  <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" title="نسخ"
                    onClick={() => { navigator.clipboard?.writeText(data.webhookUrl || '').then(() => setMsg('✅ اتنسخ اللينك')).catch(() => {}); }}>
                    <Copy className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            )}
          </section>

          {/* Cleanup */}
          {cleanup && (
            <section className="rounded-2xl border border-border bg-surface p-5 space-y-3">
              <h2 className="font-semibold flex items-center gap-1.5"><Eraser className="h-4 w-4" /> تنضيف المشتركين القدام</h2>
              <p className="text-xs text-text-muted leading-relaxed">
                كل ساعة الداشبورد بيمسح من SendPulse أقدم المشتركين اللي بقالهم فترة ساكتين، لحد ما العدد يرجع تحت الحد.
                المحادثات كلها بتفضل محفوظة هنا في الداشبورد، والعميل لو بعت تاني بيرجع مشترك لوحده والرد بيوصله عادي.
              </p>
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <input type="checkbox" className="h-4 w-4 accent-primary" checked={cleanup.enabled}
                  onChange={(e) => setCleanup({ ...cleanup, enabled: e.target.checked })} />
                التنضيف التلقائي شغّال
              </label>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-sm">
                  <span className="text-text-muted text-xs">خلّي العدد تحت</span>
                  <Input type="number" min={50} value={cleanup.keepUnder} className="border-border bg-surface text-text h-9"
                    onChange={(e) => setCleanup({ ...cleanup, keepUnder: Number(e.target.value) })} />
                </label>
                <label className="space-y-1 text-sm">
                  <span className="text-text-muted text-xs">ماتمسحش حد كلّم من أقل من (ساعة)</span>
                  <Input type="number" min={6} value={cleanup.minIdleHours} className="border-border bg-surface text-text h-9"
                    onChange={(e) => setCleanup({ ...cleanup, minIdleHours: Number(e.target.value) })} />
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" className="bg-primary text-primary-foreground hover:bg-primary/90" onClick={saveCleanup} disabled={savingCleanup || !cleanupDirty}>
                  {savingCleanup ? <Loader2 className="h-4 w-4 animate-spin" /> : 'احفظ'}
                </Button>
                <Button size="sm" variant="outline" className="border-border bg-surface text-text" onClick={cleanNow} disabled={cleaning || data.source === 'none'}>
                  {cleaning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eraser className="h-4 w-4 ms-1" />}
                  نضّف دلوقتي
                </Button>
              </div>
              <div className="text-xs text-text-muted">
                آخر تنضيف: {data.lastCleanup ? `${fmtTime(data.lastCleanup.at)}${data.lastCleanup.manual ? ' (يدوي)' : ''} — ${describeCleanup(data.lastCleanup)}` : 'لسه ماحصلش'}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
