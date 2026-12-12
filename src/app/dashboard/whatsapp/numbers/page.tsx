'use client';
import { apiFetch } from '@/lib/api-client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useUser } from '@/firebase';
import { useRouter } from 'next/navigation';
import { Loader2, Plus, Trash2, RefreshCw, Link2, Tag, ArrowLeft, Power, RotateCw, QrCode } from 'lucide-react';
import { PageHeader, StatusBadge } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import Link from 'next/link';

interface GwBrand { id: string; label: string; color?: string; aiEnabled?: boolean }
interface GwSession {
  name: string; status?: string; engine?: string | null; me?: string | null;
  pushName?: string | null; brandId?: string; label?: string | null;
}

const STATUS_VARIANT: Record<string, 'success' | 'warning' | 'info' | 'danger' | 'default'> = {
  WORKING: 'success',
  SCAN_QR_CODE: 'warning',
  STARTING: 'info',
  FAILED: 'danger',
  STOPPED: 'default',
};

export default function GatewayNumbersPage() {
  const { user, loading: userLoading } = useUser();
  const router = useRouter();
  const userRole = (user as { role?: string })?.role;

  const [tab, setTab] = useState<'numbers' | 'brands'>('numbers');
  const [sessions, setSessions] = useState<GwSession[]>([]);
  const [brands, setBrands] = useState<GwBrand[]>([]);
  const [loading, setLoading] = useState(true);
  const [restarting, setRestarting] = useState(false);
  const [busy, setBusy] = useState<string | null>(null); // session name mid-action (per-row spinner)
  const [msg, setMsg] = useState<string | null>(null);

  // add-number flow
  const [adding, setAdding] = useState(false);
  const [newBrandId, setNewBrandId] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [pending, setPending] = useState<string | null>(null); // session name awaiting scan
  const [qr, setQr] = useState<string | null>(null);
  // true = `qr` is a screenshot of the WhatsApp Web login page (WAHA can't read the new page's QR,
  // Nov-2026), shown cropped to the QR; fullShot shows the whole page in case the crop misses.
  const [qrShot, setQrShot] = useState(false);
  const [fullShot, setFullShot] = useState(false);
  const [pairPhone, setPairPhone] = useState('');
  const [pairCode, setPairCode] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const aliveRef = useRef(true); // an in-flight poll iteration bails before setState after unmount

  // add-brand flow
  const [nbLabel, setNbLabel] = useState('');
  const [nbColor, setNbColor] = useState('#06b6d4');

  useEffect(() => {
    if (!userLoading && (!user || userRole !== 'admin')) router.push('/dashboard');
  }, [user, userLoading, userRole, router]);

  const load = useCallback(async () => {
    setLoading(true); setMsg(null);
    try {
      const [sRes, bRes] = await Promise.all([apiFetch('/api/waha/sessions'), apiFetch('/api/waha/brands')]);
      const s = await sRes.json().catch(() => ({}));
      const b = await bRes.json().catch(() => ({}));
      if (!sRes.ok) {
        setMsg(s.error === 'waha unreachable'
          ? 'تعذّر الاتصال بالبوابة (WAHA) — تأكد من تشغيل السيرفر وإعداداته.'
          : (s.error || 'تعذّر تحميل الأرقام.'));
      }
      setSessions(Array.isArray(s.sessions) ? s.sessions : []);
      setBrands(Array.isArray(b.brands) ? b.brands : []);
      // functional update → load does NOT depend on newBrandId (no reload loop on <select> change)
      setNewBrandId((cur) => cur || b.brands?.[0]?.id || '');
    } catch {
      setMsg('تعذّر الاتصال بالبوابة (WAHA). تأكد من إعدادات الخادم.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (userRole === 'admin') load();
  }, [userRole, load]);

  const stopPolling = () => {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
  };
  useEffect(() => () => { aliveRef.current = false; stopPolling(); }, []);

  // Poll QR + status while a session awaits scanning.
  const startScanPolling = useCallback((name: string) => {
    stopPolling();
    pollRef.current = setInterval(async () => {
      try {
        const list = await apiFetch('/api/waha/sessions').then((r) => r.json());
        if (!aliveRef.current) { stopPolling(); return; }
        const s: GwSession | undefined = (list.sessions || []).find((x: GwSession) => x.name === name);
        if (s?.status === 'WORKING') {
          setMsg(`✅ اتربط الرقم ${s.me || ''}`);
          setPending(null); setQr(null); setPairCode(null); stopPolling(); load();
          return;
        }
        const q = await apiFetch(`/api/waha/sessions/qr?name=${encodeURIComponent(name)}`);
        if (!aliveRef.current) { stopPolling(); return; }
        if (q.ok) {
          const d = await q.json();
          if (d?.data) { setQr(`data:${d.mimetype || 'image/png'};base64,${d.data}`); setQrShot(d.source === 'screenshot'); }
        } else {
          setQr(null); // the browser is relaunching — an old code is dead, don't leave it up to be scanned
        }
      } catch { /* keep polling */ }
    }, 3500);
  }, [load]);

  const addNumber = async () => {
    if (!newBrandId) { setMsg('اختر البراند أولاً'); return; }
    setAdding(true); setMsg(null); setQr(null); setPairCode(null);
    try {
      const res = await apiFetch('/api/waha/sessions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ brandId: newBrandId, label: newLabel.trim() || undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setMsg(data.error || 'فشل إنشاء الرقم'); return; }
      setPending(data.name);
      startScanPolling(data.name);
    } catch {
      setMsg('تعذّر الاتصال بالخادم.');
    } finally {
      setAdding(false);
    }
  };

  const getPairing = async () => {
    if (!pending || !pairPhone.replace(/\D/g, '')) return;
    setPairCode(null);
    const res = await apiFetch('/api/waha/sessions/pairing', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: pending, phoneNumber: pairPhone.replace(/\D/g, '') }),
    });
    const d = await res.json();
    setPairCode(res.ok ? d.code : (d.error || 'تعذّر توليد الكود'));
  };

  const cancelAdd = () => { setPending(null); setQr(null); setPairCode(null); stopPolling(); };

  // Recover a dropped number WITHOUT changing its session name. «حذف + إضافة» was the only path
  // before this, and it mints a new random session name — which orphans every conversation the
  // number owns (it cost number 63 its 325 threads). restart keeps the login; logout re-scans a QR.
  const reconnect = async (name: string, mode: 'restart' | 'logout') => {
    if (mode === 'logout' && !confirm(
      'إعادة ربط الرقم؟\n\nهتحتاج تمسح QR من موبايل الرقم نفسه.\nكل المحادثات والتاريخ هيفضلوا مربوطين بالرقم زي ما هم.',
    )) return;
    setBusy(name);
    setMsg(mode === 'restart' ? '🔄 جارٍ إعادة تشغيل الرقم…' : '🔄 جارٍ تجهيز إعادة الربط…');
    try {
      const res = await apiFetch('/api/waha/sessions/reconnect', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, mode }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setMsg(d.error || 'فشلت العملية'); return; }
      if (d.needsScan) {
        setPending(name); setQr(null); setPairCode(null);
        startScanPolling(name);
        setMsg('امسح الـ QR من موبايل الرقم — المحادثات هتفضل مربوطة زي ما هي.');
      } else {
        setMsg('✅ اتعمل إعادة تشغيل للرقم — استنى ثواني لحد ما يرجع WORKING.');
        setTimeout(load, 6000);
      }
    } catch {
      setMsg('تعذّر الاتصال بالخادم.');
    } finally {
      setBusy(null);
    }
  };

  // Delete = retire the number for good. The server refuses (409) while conversations still point at
  // it and reports how many, so the real cost is shown before anything is destroyed.
  const removeNumber = async (name: string) => {
    if (!confirm(`حذف الرقم ${name}؟`)) return;
    setBusy(name);
    try {
      let res = await apiFetch(`/api/waha/sessions?name=${encodeURIComponent(name)}`, { method: 'DELETE' });
      if (res.status === 409) {
        const d = await res.json().catch(() => ({}));
        if (!confirm(`⚠️ ${d.error}\n\nمتأكد إنك عايز تكمل الحذف نهائيًا؟`)) { setMsg('تم إلغاء الحذف.'); return; }
        res = await apiFetch(`/api/waha/sessions?name=${encodeURIComponent(name)}&force=1`, { method: 'DELETE' });
      }
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setMsg(d.error || 'فشل حذف الرقم');
        return;
      }
      load();
    } catch {
      setMsg('تعذّر الاتصال بالخادم.');
    } finally {
      setBusy(null);
    }
  };

  const addBrand = async () => {
    const label = nbLabel.trim();
    if (!label) return;
    // Arabic labels produce an all-dash ASCII slug → fall back to a generated id (server 400s on empty).
    let id = label.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '');
    if (!id) id = 'brand-' + Math.random().toString(36).slice(2, 8);
    try {
      const res = await apiFetch('/api/waha/brands', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, label, color: nbColor }),
      });
      if (res.ok) { setNbLabel(''); load(); }
      else { const d = await res.json().catch(() => ({})); setMsg(d.error || 'فشل إضافة البراند'); }
    } catch { setMsg('تعذّر الاتصال بالخادم.'); }
  };

  const [webhookSession, setWebhookSession] = useState('');

  // Re-push webhook config to existing sessions (adds message.any → captures phone-sent replies).
  const refreshWebhook = async (name: string) => {
    setMsg('جارٍ تحديث الويبهوك…');
    try {
      const res = await apiFetch('/api/waha/sessions/refresh-webhook', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
      const d = await res.json().catch(() => ({}));
      setMsg(res.ok
        ? (d.results?.[name] === 'unchanged' ? 'الويبهوك مضبوط بالفعل — مفيش إعادة تشغيل.' : 'تم تحديث ويبهوك الرقم المختار ✅')
        : (d.error || 'فشل تحديث الويبهوك'));
    } catch { setMsg('تعذّر الاتصال بالخادم.'); }
  };

  // Full gateway (WAHA process) restart — for when messages stop appearing / sending fails and a
  // per-number reconnect isn't enough (wedged engine / stuck webhook delivery). The server bounces
  // via `restart: always` and numbers auto-restore from disk — NO QR re-scan.
  const restartServer = async () => {
    if (!confirm('⚠️ إعادة تشغيل البوابة بالكامل؟\n\nكل الأرقام هتقفل مؤقتًا حوالي دقيقة وترجع لوحدها من غير مسح QR.\nاستخدمها لو الرسايل وقفت تظهر على الداشبورد أو الإرسال بيفشل.')) return;
    setRestarting(true);
    setMsg('🔄 جارٍ إعادة تشغيل البوابة… استنى حوالي دقيقة، الأرقام هترجع لوحدها.');
    try {
      const res = await apiFetch('/api/waha/server/restart', { method: 'POST' });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setMsg(d.error || 'فشل إعادة تشغيل البوابة'); setRestarting(false); return; }
      // The server takes ~30-60s to come back + relaunch each number. Poll until they're WORKING.
      let backCount = 0;
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 5000));
        try {
          const s = await apiFetch('/api/waha/sessions').then((r) => r.json());
          const list: GwSession[] = Array.isArray(s.sessions) ? s.sessions : [];
          const working = list.filter((x) => x.status === 'WORKING').length;
          if (list.length > 0 && working === list.length) { backCount = working; break; }
          setMsg(`🔄 البوابة بترجع… (${working}/${list.length || '؟'} رقم جاهز)`);
        } catch { /* server still bouncing — keep polling */ }
      }
      setMsg(backCount
        ? `✅ البوابة رجعت — ${backCount} رقم شغّال. جرّب الإرسال دلوقتي.`
        : '⚠️ البوابة أخدت وقت أطول من المتوقع — دوس زر التحديث بعد شوية للتأكد.');
      load();
    } catch {
      setMsg('تعذّر الاتصال بالخادم.');
    } finally {
      setRestarting(false);
    }
  };

  if (userLoading || !user || userRole !== 'admin') return null;

  return (
    <div className="max-w-3xl mx-auto p-4 sm:p-6 space-y-5 text-text">
      <div className="flex flex-wrap items-start gap-2">
        <Link href="/dashboard/whatsapp"><Button variant="ghost" size="icon"><ArrowLeft className="h-4 w-4" /></Button></Link>
        <div className="relative min-w-0 flex-1 [&_h1]:ps-7">
          <Link2 className="absolute start-0 top-1 h-5 w-5" />
          <PageHeader title="أرقام وبراندات البوابة" actions={
            <div className="flex flex-wrap items-center gap-1">
              <Button
                variant="outline"
                size="sm"
                onClick={restartServer}
                disabled={loading || restarting}
                title="أعِد تشغيل البوابة بالكامل لو الرسايل وقفت تظهر أو الإرسال بيفشل (بدون مسح QR)"
                className="bg-surface border-warning text-warning hover:bg-warning/10"
              >
                {restarting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Power className="h-4 w-4 ms-1" />}
                إعادة تشغيل البوابة
              </Button>
              <select aria-label="رقم تحديث الويبهوك" className="rounded-md border bg-surface p-1 text-sm" value={webhookSession}
                onChange={e => setWebhookSession(e.target.value)} disabled={loading || restarting}>
                <option value="">اختار رقم لتحديث الويبهوك</option>
                {sessions.map(s => <option key={s.name} value={s.name}>{s.label || s.name}</option>)}
              </select>
              <Button className="border-border bg-surface text-text" variant="outline" size="sm" onClick={() => void refreshWebhook(webhookSession)} disabled={!webhookSession || loading || restarting} title="لالتقاط الرسايل اللي بتتبعت من التليفون مباشرة">
                تحديث الويبهوك
              </Button>
              <Button className="border-border bg-surface text-text" variant="outline" size="sm" onClick={load} disabled={loading || restarting}>
                <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
              </Button>
            </div>
          } />
        </div>
      </div>

      {msg && <div className="text-sm rounded-md bg-surface px-3 py-2">{msg}</div>}

      <div className="flex gap-1 border-b border-border">
        {(['numbers', 'brands'] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)}
            className={`px-4 py-2 text-sm border-b-2 transition-colors ${tab === t ? 'border-primary text-primary font-semibold' : 'border-transparent text-text-muted hover:text-text'}`}>
            {t === 'numbers' ? 'الأرقام' : 'البراندات'}
          </button>
        ))}
      </div>

      {tab === 'numbers' && (
        <div className="space-y-3">
          {/* Add number */}
          {!pending ? (
            <div className="rounded-2xl border border-border bg-surface p-5 space-y-2">
              <div className="text-sm font-medium flex items-center gap-1"><Plus className="h-4 w-4" /> إضافة رقم</div>
              <div className="flex flex-wrap gap-2 items-center">
                <select value={newBrandId} onChange={(e) => setNewBrandId(e.target.value)}
                  className="h-9 rounded-md border border-border bg-surface px-2 text-sm">
                  {brands.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
                </select>
                <Input value={newLabel} onChange={(e) => setNewLabel(e.target.value)}
                  placeholder="اسم الرقم (اختياري)" className="min-w-0 border-border bg-surface text-text h-9 w-40" />
                <Button className="bg-primary text-primary-foreground hover:bg-primary/90" size="sm" onClick={addNumber} disabled={adding || !newBrandId}>
                  {adding ? <Loader2 className="h-4 w-4 animate-spin" /> : 'إنشاء + QR'}
                </Button>
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border border-border bg-surface p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-medium">امسح الـ QR بموبايل الرقم — أو استخدم كود الإقران</div>
                <Button variant="ghost" size="sm" onClick={cancelAdd}>إلغاء</Button>
              </div>
              <div className="flex flex-col sm:flex-row flex-wrap gap-4 items-start">
                <div className="flex flex-col items-center gap-1">
                  {qr && qrShot ? (
                    fullShot ? (
                      <img src={qr} alt="WhatsApp Web" style={{ width: 'min(640px, 100%)', height: 'auto' }} className="rounded border border-border bg-white" />
                    ) : (
                      // The page is a fixed 1280×633 viewport; this window frames its QR (~228px + quiet zone) 1:1.
                      <div className="relative overflow-hidden rounded bg-white" style={{ width: 272, height: 272 }}>
                        <img src={qr} alt="QR" style={{ position: 'absolute', left: -777, top: -121, width: 1280, height: 633, maxWidth: 'none' }} />
                      </div>
                    )
                  ) : qr ? <img src={qr} alt="QR" width={200} height={200} className="rounded bg-white p-1" />
                    : <div className="w-[200px] h-[200px] flex items-center justify-center border border-border rounded"><Loader2 className="h-5 w-5 animate-spin" /></div>}
                  {qr && qrShot ? (
                    <>
                      <span className="text-[11px] text-text-muted max-w-[272px] text-center">
                        الكود ده من صفحة واتساب نفسها — امسحه من: واتساب ← الأجهزة المرتبطة ← ربط جهاز. بيتجدد كل ~30 ثانية؛ لو اختفى استنى الجديد وامسحه أول ما يظهر.
                      </span>
                      <button type="button" className="text-[11px] text-info underline" onClick={() => setFullShot((v) => !v)}>
                        {fullShot ? 'عرض الكود بس' : 'الكود مش باين؟ اعرض الصفحة كاملة'}
                      </button>
                    </>
                  ) : <span className="text-[11px] text-text-muted">بيتحدّث تلقائيًا — امسح بسرعة</span>}
                </div>
                <div className="space-y-2 text-sm">
                  <div className="text-text-muted">أو الربط برقم الهاتف:</div>
                  <div className="flex flex-wrap gap-2">
                    <Input value={pairPhone} onChange={(e) => setPairPhone(e.target.value)}
                      placeholder="201xxxxxxxxx" className="min-w-0 border-border bg-surface text-text h-9 w-40" />
                    <Button className="border-border bg-surface text-text" size="sm" variant="outline" onClick={getPairing}>كود إقران</Button>
                  </div>
                  {pairCode && <div className="font-mono text-lg tracking-widest bg-surface rounded px-3 py-1 inline-block">{pairCode}</div>}
                  <div className="text-[11px] text-text-muted">اكتب الكود في: واتساب → الأجهزة المرتبطة → ربط جهاز → الربط برقم الهاتف</div>
                </div>
              </div>
            </div>
          )}

          {/* Numbers list */}
          {loading ? <div className="flex justify-center p-6"><Loader2 className="h-5 w-5 animate-spin" /></div> : (
            <div className="space-y-2">
              {sessions.length === 0 && <div className="text-sm text-text-muted text-center p-4">لا توجد أرقام بعد.</div>}
              {sessions.map((s) => {
                const brand = brands.find((b) => b.id === s.brandId);
                return (
                  <div key={s.name} className="rounded-xl border border-border bg-surface p-4 flex flex-wrap items-center justify-between gap-4 transition-all hover:border-border/80">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-medium text-sm">{s.label || brand?.label || s.name}</span>
                        {brand && <Badge variant="outline" className="text-[10px]" style={{ borderColor: brand.color, color: brand.color }}>{brand.label}</Badge>}
                        <StatusBadge label={s.status || '—'} variant={STATUS_VARIANT[s.status || ''] || 'default'} />
                      </div>
                      <div className="text-[11px] text-text-muted">{s.me || 'لم يُربط بعد'} · {s.engine || 'WEBJS'}</div>
                    </div>
                    {/* Recovery ladder, cheapest first: restart (no QR) → re-link (QR, same name) →
                        delete (retire for good). Only the last one loses the number's history. */}
                    <div className="flex items-center gap-0.5 shrink-0">
                      {busy === s.name && <Loader2 className="h-4 w-4 animate-spin text-text-muted" />}
                      <Button
                        variant="ghost" size="icon" disabled={busy === s.name || restarting}
                        className="text-warning hover:bg-warning/10"
                        onClick={() => reconnect(s.name, 'restart')}
                        title="إعادة تشغيل الرقم — لو وقع أو الرسايل وقفت. من غير QR، والمحادثات متتأثرش."
                      >
                        <RotateCw className="h-4 w-4 text-warning" />
                      </Button>
                      <Button
                        variant="ghost" size="icon" disabled={busy === s.name || restarting}
                        className="text-info hover:bg-info/10"
                        onClick={() => reconnect(s.name, 'logout')}
                        title="إعادة ربط الرقم بمسح QR — بيحافظ على كل المحادثات. استخدمها بدل الحذف والإضافة."
                      >
                        <QrCode className="h-4 w-4 text-info" />
                      </Button>
                      <Button
                        variant="ghost" size="icon" disabled={busy === s.name || restarting}
                        className="text-danger hover:bg-danger/10"
                        onClick={() => removeNumber(s.name)}
                        title="حذف الرقم نهائيًا — بيفصل كل محادثاته. للتقاعد النهائي فقط."
                      >
                        <Trash2 className="h-4 w-4 text-danger" />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {tab === 'brands' && (
        <div className="space-y-3">
          <div className="rounded-2xl border border-border bg-surface p-5 space-y-2">
            <div className="text-sm font-medium flex items-center gap-1"><Plus className="h-4 w-4" /> إضافة براند</div>
            <div className="flex flex-wrap gap-2 items-center">
              <Input value={nbLabel} onChange={(e) => setNbLabel(e.target.value)} placeholder="اسم البراند" className="min-w-0 border-border bg-surface text-text h-9 w-44" />
              <input type="color" value={nbColor} onChange={(e) => setNbColor(e.target.value)} className="h-9 w-12 rounded border border-border bg-surface" />
              <Button className="bg-primary text-primary-foreground hover:bg-primary/90" size="sm" onClick={addBrand} disabled={!nbLabel.trim()}>إضافة</Button>
            </div>
          </div>
          <div className="space-y-2">
            {brands.map((b) => (
              <div key={b.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface p-4">
                <Tag className="h-4 w-4" style={{ color: b.color }} />
                <span className="font-medium text-sm">{b.label}</span>
                <span className="text-[11px] text-text-muted">{b.id}</span>
                {b.aiEnabled && <Badge className="text-[10px] bg-primary/20 text-primary">AI</Badge>}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
