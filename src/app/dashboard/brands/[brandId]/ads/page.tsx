'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useUser } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { PageHeader, Section, StatusBadge, StateViews } from '@/components/ds';
import { Unauthorized } from '@/components/ds/unauthorized';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { resolveRegistryBrand } from '@/lib/brands/registry';
import { useBrandRegistry } from '@/lib/brands/use-brand-registry';
import { AD_EVENT_KEYS, AD_EVENT_LABELS, DEFAULT_BRAND_ADS, META_EVENT_NAMES, type BrandAds, type TokenStatus } from '@/lib/brands/ads-config';

type Check = { kind: 'account' | 'pixel'; id: string; ok: boolean; name?: string; detail?: string; error?: string };
const fieldClass = 'h-10 rounded-lg border border-border bg-surface px-3 text-sm text-text';

export default function BrandAdsPage() {
  const { brandId } = useParams<{ brandId: string }>();
  const registry = useBrandRegistry();
  const { user } = useUser();
  const [ads, setAds] = useState<BrandAds>(DEFAULT_BRAND_ADS);
  const [token, setToken] = useState<TokenStatus | null>(null);
  const [newToken, setNewToken] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [testCode, setTestCode] = useState('');
  const [testEvent, setTestEvent] = useState<'qualifiedLead' | 'purchase'>('qualifiedLead');
  const [testResult, setTestResult] = useState<{ ok: boolean; eventName: string; pixelId: string; error?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const label = resolveRegistryBrand(brandId, registry)?.label || brandId;

  async function call(payload?: unknown) {
    const r = await apiFetch('/api/brands/' + encodeURIComponent(brandId) + '/ads', payload === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    // An empty or non-JSON body (proxy error, restart) must read as a connection problem, not a JS parse error.
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'تعذر الاتصال بالسيرفر — جرّب تاني');
    return d;
  }
  async function run(work: () => Promise<void>, done?: string) {
    setBusy(true); setError(''); setNotice('');
    try { await work(); if (done) setNotice(done); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  useEffect(() => {
    if (user?.role !== 'admin') return;
    void run(async () => { const d = await call(); setAds(d.ads); setToken(d.token); });
  }, [brandId, user?.role]); // eslint-disable-line react-hooks/exhaustive-deps

  if (user && user.role !== 'admin') return <Unauthorized />;
  const setEvent = (key: typeof AD_EVENT_KEYS[number], patch: Partial<BrandAds['events'][typeof key]>) => setAds(a => ({ ...a, events: { ...a.events, [key]: { ...a.events[key], ...patch } } }));
  const accounts = ads.meta.adAccountIds;

  return <main dir="rtl" className="mx-auto max-w-4xl space-y-5 p-4 text-start text-text sm:p-6">
    <PageHeader title={'الإعلانات والتتبع — ' + label} description="حساب الإعلانات والبيكسل والتوكن والأحداث بتاعة البراند ده بس. أي براند جديد بيتظبط من هنا من غير كود." actions={<Link className="underline" href="/dashboard/brands">رجوع للبراندات</Link>} />
    <StateViews error={error} />
    {notice && <p role="status" className="rounded-lg border border-success/40 bg-success/10 p-3 text-sm text-success">{notice}</p>}

    <Section title="ميتا (فيسبوك وإنستجرام)">
      <div className="space-y-4">
        <div className="space-y-2">
          <p className="text-sm font-semibold">أرقام حسابات الإعلانات</p>
          {accounts.length === 0 && <p className="text-sm text-text-muted">مفيش حساب متسجل. ضيف رقم الحساب اللي بتصرف منه على البراند ده.</p>}
          {accounts.map((id, i) => <div key={i} className="flex flex-wrap items-center gap-2">
            <Input aria-label={'رقم حساب الإعلانات ' + (i + 1)} className="max-w-xs tabular-nums" dir="ltr" inputMode="numeric" value={id} placeholder="مثال: 1234567890123456" onChange={e => setAds(a => ({ ...a, meta: { ...a.meta, adAccountIds: a.meta.adAccountIds.map((v, j) => j === i ? e.target.value : v) } }))} />
            <Button variant="outline" size="sm" disabled={busy} onClick={() => setAds(a => ({ ...a, meta: { ...a.meta, adAccountIds: a.meta.adAccountIds.filter((_, j) => j !== i) } }))}>شيل</Button>
          </div>)}
          <Button variant="outline" size="sm" disabled={busy || accounts.length >= 10} onClick={() => setAds(a => ({ ...a, meta: { ...a.meta, adAccountIds: [...a.meta.adAccountIds, ''] } }))}>إضافة حساب إعلانات</Button>
        </div>
        <label className="block space-y-1">
          <span className="text-sm font-semibold">رقم البيكسل (Dataset)</span>
          <Input className="max-w-xs tabular-nums" dir="ltr" inputMode="numeric" value={ads.meta.pixelId} placeholder="مثال: 123456789012345" onChange={e => setAds(a => ({ ...a, meta: { ...a.meta, pixelId: e.target.value } }))} />
        </label>
      </div>
    </Section>

    <Section title="توكن ميتا">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {token?.set
            ? <><StatusBadge label="محفوظ" variant="success" /><span className="text-sm">بيخلص بـ <bdi dir="ltr" className="font-mono">…{token.last4}</bdi>{token.updatedAt && ' · آخر تحديث ' + new Date(token.updatedAt).toLocaleString('ar-EG-u-nu-latn')}</span></>
            : <StatusBadge label="مفيش توكن متسجل" variant="warning" />}
        </div>
        <p className="text-sm text-text-muted">التوكن بيتحفظ على السيرفر بس. بعد الحفظ محدش يقدر يشوفه تاني، ولا حتى إنت. لو عايز تغيّره، الصق الجديد.</p>
        <div className="flex flex-wrap items-center gap-2">
          <Input aria-label="توكن ميتا الجديد" type="password" autoComplete="off" dir="ltr" className="max-w-md" value={newToken} placeholder="الصق التوكن هنا" onChange={e => setNewToken(e.target.value)} />
          <Button disabled={busy || !newToken.trim()} onClick={() => run(async () => { const d = await call({ action: 'setToken', token: newToken }); setToken(d.token); setNewToken(''); }, 'التوكن اتحفظ')}>حفظ التوكن</Button>
          {token?.set && !confirmClear && <Button variant="outline" disabled={busy} onClick={() => setConfirmClear(true)}>مسح التوكن</Button>}
          {confirmClear && <span className="flex flex-wrap items-center gap-2 text-sm">متأكد؟ الأحداث هتقف لحد ما تحط توكن جديد.
            <Button variant="outline" size="sm" disabled={busy} onClick={() => run(async () => { const d = await call({ action: 'clearToken' }); setToken(d.token); setConfirmClear(false); }, 'التوكن اتمسح')}>أيوه امسحه</Button>
            <Button variant="ghost" size="sm" onClick={() => setConfirmClear(false)}>لأ</Button></span>}
        </div>
        <div className="space-y-2 border-t border-border pt-3">
          <Button variant="outline" disabled={busy || !token?.set} onClick={() => run(async () => { const d = await call({ action: 'test' }); setChecks(d.checks); })}>اختبار الاتصال بميتا</Button>
          <p className="text-xs text-text-muted">بيسأل ميتا عن اسم كل حساب واسم البيكسل بالتوكن ده. احفظ الأرقام الأول.</p>
          {checks && (checks.length === 0
            ? <p className="text-sm text-warning">مفيش أرقام محفوظة تتختبر. ضيف رقم الحساب أو البيكسل واحفظ.</p>
            : <ul className="space-y-1 text-sm">{checks.map(c => <li key={c.kind + c.id} className="flex flex-wrap items-center gap-2">
              <StatusBadge label={c.ok ? 'تمام' : 'مشكلة'} variant={c.ok ? 'success' : 'danger'} />
              <span>{c.kind === 'account' ? 'حساب إعلانات' : 'بيكسل'} <bdi dir="ltr" className="tabular-nums">{c.id}</bdi>{c.ok ? ' — ' + (c.name || '') + (c.detail ? ' (' + c.detail + ')' : '') : ' — ' + c.error}</span>
            </li>)}</ul>)}
        </div>
        <div className="space-y-2 border-t border-border pt-3">
          <p className="text-sm font-semibold">إرسال حدث تجريبي</p>
          <p className="text-xs text-text-muted">بيثبت إن التوكن ده بيقدر <b>يبعت</b> أحداث (الاختبار اللي فوق بيقرا الأسماء بس). من مدير الأحداث ← البيكسل ← «اختبار الأحداث» (Test events) انسخ الكود اللي شكله TEST12345 والصقه هنا. الحدث بيظهر هناك بس، ومابيتحسبش في الأرقام ولا الإعلانات.</p>
          <div className="flex flex-wrap items-center gap-2">
            <Input aria-label="كود الاختبار" dir="ltr" className="w-40" value={testCode} placeholder="TEST12345" onChange={e => setTestCode(e.target.value)} />
            <select aria-label="الحدث التجريبي" className={fieldClass} value={testEvent} onChange={e => setTestEvent(e.target.value as 'qualifiedLead' | 'purchase')}>
              <option value="qualifiedLead">عميل مهم ({ads.events.qualifiedLead.name})</option>
              <option value="purchase">شراء ({ads.events.purchase.name} بـ 1 ج)</option>
            </select>
            <Button variant="outline" disabled={busy || !token?.set || !testCode.trim()} onClick={() => run(async () => { setTestResult(await call({ action: 'testEvent', code: testCode.trim(), event: testEvent })); })}>إرسال حدث تجريبي</Button>
          </div>
          {testResult && <p className={'flex flex-wrap items-center gap-2 text-sm ' + (testResult.ok ? '' : 'text-danger')}>
            <StatusBadge label={testResult.ok ? 'وصل' : 'اترفض'} variant={testResult.ok ? 'success' : 'danger'} />
            {testResult.ok
              ? <>ميتا استلمت «<bdi dir="ltr">{testResult.eventName}</bdi>» على البيكسل <bdi dir="ltr" className="tabular-nums">{testResult.pixelId}</bdi>. افتح «اختبار الأحداث» هتلاقيه خلال ثواني.</>
              : <>ميتا رفضت «<bdi dir="ltr">{testResult.eventName}</bdi>»: {testResult.error}</>}
          </p>}
        </div>
      </div>
    </Section>

    <Section title="الأحداث اللي تتبعت لميتا">
      <div className="space-y-3">
        <ul className="divide-y divide-border rounded-lg border border-border">
          {AD_EVENT_KEYS.map(key => { const e = ads.events[key]; const names = [...new Set([...META_EVENT_NAMES, e.name])]; return <li key={key} className="grid gap-2 p-3 sm:grid-cols-[minmax(0,1fr)_7rem_12rem] sm:items-center">
            <div className="min-w-0"><p className="font-semibold">{AD_EVENT_LABELS[key].title}</p><p className="text-xs text-text-muted">{AD_EVENT_LABELS[key].hint}</p></div>
            <label className="flex min-h-10 items-center gap-2 text-sm"><input type="checkbox" className="accent-primary" checked={e.send} onChange={ev => setEvent(key, { send: ev.target.checked })} /> {e.send ? 'يتبعت' : 'مايتبعتش'}</label>
            <select aria-label={'اسم حدث ' + AD_EVENT_LABELS[key].title} className={fieldClass + ' w-full'} dir="ltr" value={e.name} disabled={!e.send} onChange={ev => setEvent(key, { name: ev.target.value })}>{names.map(n => <option key={n} value={n}>{n}</option>)}</select>
          </li>; })}
        </ul>
        <label className="flex flex-wrap items-center gap-2 text-sm">
          لو المودريتور ماحددتش العميل مهم ولا لأ خلال
          <Input type="number" min={1} max={720} className="w-24 tabular-nums" value={ads.aiDecidesAfterHours} onChange={e => setAds(a => ({ ...a, aiDecidesAfterHours: Number(e.target.value) }))} />
          ساعة، الذكاء الاصطناعي يحدد.
        </label>
        <p className="text-xs text-text-muted">«عميل مهم» و«شراء» شغالين: بيروحوا على بيكسل البراند ده أول ما تحفظ البيكسل والتوكن. لحد كده بيروحوا زي الأول (cveeez كله على البيكسل العام، وباقي البراندات الشراء بس). «أول رسالة من إعلان» و«الاشتراك» لسه مش متربطين. لو المدة دي عدّت والمودريتور ماصنّفتش العميل (أرقام البوابة): الذكاء الاصطناعي بيحكم كل ساعة — «مهم» يبقى «بيفكر» (عميل مهم لميتا + التذكيرات لو شغالة)، و«غير مهم» مايتبعتش ويتضاف لجمهور الاستبعاد. تصنيف المودريتور دايماً بيغلب.</p>
      </div>
    </Section>

    <div className="flex flex-wrap gap-2">
      <Button disabled={busy} onClick={() => run(async () => { const d = await call({ action: 'save', ads: { ...ads, meta: { ...ads.meta, adAccountIds: ads.meta.adAccountIds.map(v => v.trim()).filter(Boolean) } } }); setAds(d.ads); }, 'الإعدادات اتحفظت')}>حفظ الإعدادات</Button>
    </div>

    <Section title="إزاي تجيب البيانات دي؟">
      <div className="space-y-3 text-sm leading-7">
        <details className="rounded-lg border border-border p-3" open>
          <summary className="cursor-pointer font-semibold">1. رقم حساب الإعلانات</summary>
          <ol className="mt-2 list-decimal space-y-1 ps-5">
            <li>افتح مدير الإعلانات (Ads Manager) على الحساب اللي بتصرف منه للبراند ده.</li>
            <li>الرقم موجود في رابط الصفحة بعد <bdi dir="ltr" className="font-mono">act=</bdi>، أو في قائمة الحسابات فوق على الشمال.</li>
            <li>أو من إعدادات النشاط التجاري (Business Settings) ← الحسابات ← حسابات الإعلانات ← الرقم تحت الاسم.</li>
            <li>اكتب الأرقام بس، من غير <bdi dir="ltr" className="font-mono">act_</bdi>.</li>
          </ol>
        </details>
        <details className="rounded-lg border border-border p-3">
          <summary className="cursor-pointer font-semibold">2. رقم البيكسل</summary>
          <ol className="mt-2 list-decimal space-y-1 ps-5">
            <li>افتح مدير الأحداث (Events Manager).</li>
            <li>من «مصادر البيانات» اختار البيكسل (أو الـ Dataset) بتاع البراند ده.</li>
            <li>الرقم مكتوب تحت اسم البيكسل. لو مفيش بيكسل، اعمل واحد جديد من «ربط مصدر بيانات».</li>
          </ol>
        </details>
        <details className="rounded-lg border border-border p-3">
          <summary className="cursor-pointer font-semibold">3. التوكن (الأفضل: مستخدم نظام)</summary>
          <ol className="mt-2 list-decimal space-y-1 ps-5">
            <li>من إعدادات النشاط التجاري ← المستخدمون ← مستخدمو النظام ← إضافة (صلاحية مسؤول).</li>
            <li>«إضافة أصول»: اختار حساب الإعلانات (عرض الأداء وإدارة) والبيكسل (إدارة).</li>
            <li>«إنشاء رمز جديد»: اختار التطبيق، والصلاحيات <bdi dir="ltr" className="font-mono">ads_read</bdi> و<bdi dir="ltr" className="font-mono">ads_management</bdi> و<bdi dir="ltr" className="font-mono">business_management</bdi>، ومدة الصلاحية «أبداً».</li>
            <li>انسخ الرمز والصقه فوق في «توكن ميتا»، وبعدين دوس «اختبار الاتصال بميتا»، وبعده «إرسال حدث تجريبي» عشان تتأكد إن الأحداث بتوصل.</li>
          </ol>
          <p className="mt-2 text-text-muted">بديل أسرع لإرسال الأحداث بس: مدير الأحداث ← البيكسل ← الإعدادات ← Conversions API ← «إنشاء رمز وصول». الرمز ده بيبعت الأحداث، بس مابيقراش صرف الإعلانات.</p>
        </details>
      </div>
    </Section>
  </main>;
}
