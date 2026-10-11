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
import { Textarea } from '@/components/ui/textarea';
import { resolveRegistryBrand } from '@/lib/brands/registry';
import { useBrandRegistry } from '@/lib/brands/use-brand-registry';
import { DEFAULT_STAGE_FOLLOW_UP, NAME_PLACEHOLDER, renderFollowUpText, type StageFollowUpConfig } from '@/lib/whatsapp/stage-follow-up';

const fieldClass = 'h-10 rounded-lg border border-border bg-surface px-3 text-sm text-text';
type Unit = 'h' | 'd';
const unitOf = (hours: number): Unit => hours >= 24 && hours % 24 === 0 ? 'd' : 'h';

export default function BrandFollowUpPage() {
  const { brandId } = useParams<{ brandId: string }>();
  const registry = useBrandRegistry();
  const { user } = useUser();
  const [cfg, setCfg] = useState<StageFollowUpConfig>(DEFAULT_STAGE_FOLLOW_UP);
  const [units, setUnits] = useState<Unit[]>(DEFAULT_STAGE_FOLLOW_UP.steps.map(s => unitOf(s.afterHours)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const label = resolveRegistryBrand(brandId, registry)?.label || brandId;

  async function call(payload?: unknown) {
    const r = await apiFetch('/api/brands/' + encodeURIComponent(brandId) + '/follow-up', payload === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    // An empty or non-JSON body (proxy error, restart) must read as a connection problem, not a JS parse error.
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'تعذر الاتصال بالسيرفر — جرّب تاني');
    return d;
  }
  function load(next: StageFollowUpConfig) { setCfg(next); setUnits(next.steps.map(s => unitOf(s.afterHours))); }
  async function run(work: () => Promise<void>, done?: string) {
    setBusy(true); setError(''); setNotice('');
    try { await work(); if (done) setNotice(done); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  useEffect(() => {
    if (user?.role !== 'admin') return;
    void run(async () => load((await call()).followUp));
  }, [brandId, user?.role]); // eslint-disable-line react-hooks/exhaustive-deps

  if (user && user.role !== 'admin') return <Unauthorized />;
  const setStep = (i: number, patch: Partial<StageFollowUpConfig['steps'][number]>) => setCfg(c => ({ ...c, steps: c.steps.map((s, j) => j === i ? { ...s, ...patch } : s) }));
  const setNum = (key: 'startHour' | 'endHour' | 'dailyCapPerNumber' | 'minGapMinutes', v: string) => setCfg(c => ({ ...c, [key]: Number(v) }));

  return <main dir="rtl" className="mx-auto max-w-4xl space-y-5 p-4 text-start text-text sm:p-6">
    <PageHeader title={'متابعة «بيفكر» — ' + label} description="العميل اللي المودريتور صنّفته «بيفكر» بيوصله تذكير جاهز في المواعيد دي، لحد ما يرد أو يشتري. على أرقام البوابة بس." actions={<Link className="underline" href="/dashboard/brands">رجوع للبراندات</Link>} />
    <StateViews error={error} />
    {notice && <p role="status" className="rounded-lg border border-success/40 bg-success/10 p-3 text-sm text-success">{notice}</p>}

    <Section title="التشغيل">
      <div className="space-y-2">
        <label className="flex min-h-10 flex-wrap items-center gap-2 text-sm font-semibold">
          <input type="checkbox" className="accent-primary" checked={cfg.enabled} onChange={e => setCfg(c => ({ ...c, enabled: e.target.checked }))} />
          التذكيرات شغالة للبراند ده
          <StatusBadge label={cfg.enabled ? 'شغالة' : 'متوقفة'} variant={cfg.enabled ? 'success' : 'warning'} />
        </label>
        <p className="text-sm text-text-muted">اقرا النصوص الأول وعدّل اللي محتاجه، وبعدين شغّلها واحفظ. التغيير بيبدأ من أول دورة (كل 5 دقايق).</p>
      </div>
    </Section>

    <Section title="الخطوات">
      <div className="space-y-3">
        <p className="text-sm text-text-muted">المدة بتتحسب من آخر رسالة في المحادثة. لو العميل أو المودريتور كتب حاجة، العدّ بيبدأ من الأول من الخطوة 1. اكتب <bdi className="rounded bg-muted px-1 font-semibold text-text">{NAME_PLACEHOLDER}</bdi> مكان اسم العميل.</p>
        <ol className="space-y-3">
          {cfg.steps.map((s, i) => { const unit = units[i] ?? 'h'; const shown = unit === 'd' ? s.afterHours / 24 : s.afterHours; return <li key={i} className="space-y-2 rounded-lg border border-border p-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-semibold">الخطوة {i + 1}</span>
              <span>بعد</span>
              <Input aria-label={'مدة الخطوة ' + (i + 1)} type="number" min={1} className="w-20 tabular-nums" value={shown} onChange={e => setStep(i, { afterHours: Math.round(Number(e.target.value) * (unit === 'd' ? 24 : 1)) })} />
              <select aria-label={'وحدة الخطوة ' + (i + 1)} className={fieldClass} value={unit} onChange={e => { const u = e.target.value as Unit; setUnits(us => us.map((x, j) => j === i ? u : x)); setStep(i, { afterHours: u === 'd' ? Math.max(1, Math.round(s.afterHours / 24)) * 24 : s.afterHours }); }}>
                <option value="h">ساعة</option><option value="d">يوم</option>
              </select>
              <Button variant="ghost" size="sm" className="ms-auto" disabled={busy || cfg.steps.length <= 1} onClick={() => { setCfg(c => ({ ...c, steps: c.steps.filter((_, j) => j !== i) })); setUnits(us => us.filter((_, j) => j !== i)); }}>شيل الخطوة</Button>
            </div>
            <Textarea aria-label={'نص الخطوة ' + (i + 1)} rows={2} value={s.text} onChange={e => setStep(i, { text: e.target.value })} />
            <p className="text-xs text-text-muted">هتوصل كده: <span className="text-text">{renderFollowUpText(s.text, 'أحمد محمد') || '—'}</span></p>
          </li>; })}
        </ol>
        <Button variant="outline" size="sm" disabled={busy || cfg.steps.length >= 12} onClick={() => { const last = cfg.steps[cfg.steps.length - 1]?.afterHours ?? 0; setCfg(c => ({ ...c, steps: [...c.steps, { afterHours: last + 24, text: '' }] })); setUnits(us => [...us, 'd']); }}>إضافة خطوة</Button>
      </div>
    </Section>

    <Section title="الأمان">
      <div className="space-y-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          الإرسال من الساعة
          <Input aria-label="ساعة البداية" type="number" min={0} max={23} className="w-20 tabular-nums" value={cfg.startHour} onChange={e => setNum('startHour', e.target.value)} />
          لحد الساعة
          <Input aria-label="ساعة النهاية" type="number" min={1} max={24} className="w-20 tabular-nums" value={cfg.endHour} onChange={e => setNum('endHour', e.target.value)} />
          بتوقيت القاهرة
        </div>
        <div className="flex flex-wrap items-center gap-2">
          أقصى عدد في اليوم لكل رقم
          <Input aria-label="أقصى عدد في اليوم لكل رقم" type="number" min={1} max={80} className="w-20 tabular-nums" value={cfg.dailyCapPerNumber} onChange={e => setNum('dailyCapPerNumber', e.target.value)} />
          رسالة
        </div>
        <div className="flex flex-wrap items-center gap-2">
          أقل فاصل بين رسالتين
          <Input aria-label="أقل فاصل بالدقايق" type="number" min={1} max={120} className="w-20 tabular-nums" value={cfg.minGapMinutes} onChange={e => setNum('minGapMinutes', e.target.value)} />
          دقيقة
        </div>
        <ul className="list-disc space-y-1 ps-5 text-text-muted">
          <li>عدّاد الرقم مشترك مع الذكاء الاصطناعي والحملات، وأقصاه 80 رسالة في اليوم مهما كان الرقم اللي هنا.</li>
          <li>التذكير مابيتبعتش لو آخر رسالة من العميل لسه مااتردش عليها — ده شغل المودريتور.</li>
          <li>بيقف نهائياً لو العميل طلب إيقاف الرسايل، أو اشترى، أو اتصنّف حاجة غير «بيفكر»، أو فشل الإرسال له مرتين (غالباً عامل بلوك).</li>
          <li>الرسايل دي مابتتحسبش رد من المودريتور في التقييم، ومابتغيّرش صاحب المحادثة.</li>
        </ul>
      </div>
    </Section>

    <div className="flex flex-wrap gap-2">
      <Button disabled={busy} onClick={() => run(async () => load((await call({ action: 'save', followUp: { ...cfg, steps: cfg.steps.map(s => ({ ...s, text: s.text.trim() })) } })).followUp), 'الإعدادات اتحفظت')}>حفظ الإعدادات</Button>
      <Button variant="outline" disabled={busy} onClick={() => load({ ...DEFAULT_STAGE_FOLLOW_UP, enabled: cfg.enabled })}>رجّع النصوص المقترحة</Button>
    </div>
  </main>;
}
