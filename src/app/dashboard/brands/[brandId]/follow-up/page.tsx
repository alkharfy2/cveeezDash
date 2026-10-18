'use client';
import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { useUser } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { Section, StatusBadge, StateViews } from '@/components/ds';
import { Unauthorized } from '@/components/ds/unauthorized';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { isOfferLive, newOfferId, type BrandOffer } from '@/lib/brands/knowledge';
import { BrandImagePicker, loadBrandImageFolders, type BrandImageFolder } from '@/components/brands/brand-image-picker';
import { DEFAULT_STAGE_FOLLOW_UP, NAME_PLACEHOLDER, renderFollowUpText, type StageFollowUpConfig } from '@/lib/whatsapp/stage-follow-up';

const fieldClass = 'h-10 rounded-lg border border-border bg-surface px-3 text-sm text-text';
type Unit = 'h' | 'd';
const unitOf = (hours: number): Unit => hours >= 24 && hours % 24 === 0 ? 'd' : 'h';

export default function BrandFollowUpPage() {
  const { brandId } = useParams<{ brandId: string }>();
  const { user } = useUser();
  const [cfg, setCfg] = useState<StageFollowUpConfig>(DEFAULT_STAGE_FOLLOW_UP);
  const [units, setUnits] = useState<Unit[]>(DEFAULT_STAGE_FOLLOW_UP.steps.map(s => unitOf(s.afterHours)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [offers, setOffers] = useState<BrandOffer[]>([]);
  const [folders, setFolders] = useState<BrandImageFolder[]>([]);
  const [draft, setDraft] = useState<BrandOffer | null>(null);
  const [archiveId, setArchiveId] = useState<string | null>(null);
  async function knowledge(payload?: unknown) {
    const r = await apiFetch('/api/brands/' + encodeURIComponent(brandId) + '/knowledge', payload === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'تعذر حفظ العروض');
    setOffers(d.offers); return d;
  }
  const patchOffer = (patch: Partial<BrandOffer>) => setDraft(d => d ? { ...d, ...patch } : d);
  const visibleOffers = offers.filter(o => !o.archived);
  const archivedOffers = offers.filter(o => o.archived);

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
    setDraft(null); setArchiveId(null);
    void run(async () => { await Promise.all([call().then(d => load(d.followUp)), knowledge(), loadBrandImageFolders(brandId).then(setFolders)]); });
  }, [brandId, user?.role]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!user) return null;
  if (user.role !== 'admin') return <Unauthorized />;
  const setStep = (i: number, patch: Partial<StageFollowUpConfig['steps'][number]>) => setCfg(c => ({ ...c, steps: c.steps.map((s, j) => j === i ? { ...s, ...patch } : s) }));
  const setNum = (key: 'startHour' | 'endHour' | 'dailyCapPerNumber' | 'minGapMinutes', v: string) => setCfg(c => ({ ...c, [key]: Number(v) }));

  function renderOfferForm() {
    if (!draft) return null;
    return <div className="min-w-0 space-y-3 rounded-lg border border-border p-3">
      <label className="block text-sm">العنوان<Input maxLength={120} value={draft.title} onChange={e => patchOffer({ title: e.target.value })} /></label>
      <label className="block text-sm">نص العرض اللي هيوصل للعميل<Textarea rows={3} maxLength={1000} value={draft.text} onChange={e => patchOffer({ text: e.target.value })} /></label>
      <p className="text-xs text-text-muted">اكتب {NAME_PLACEHOLDER} مكان اسم العميل.</p>
      <label className="block text-sm">سعر العرض (اختياري)<Input type="number" min={0} step="any" value={draft.price ?? ''} onChange={e => patchOffer({ price: e.target.value === '' ? null : Number(e.target.value) })} /></label>
      <p className="text-xs text-text-muted">الـAI مش هيقول غير الأسعار المكتوبة هنا وفي الكتالوج</p>
      <p className="text-sm">صورة</p><BrandImagePicker brandId={brandId} value={draft.imageUrl} onChange={imageUrl => patchOffer({ imageUrl })} />
      <label className="block text-sm">آخر يوم للعرض (اختياري)<Input type="date" className="min-w-0 w-full" value={draft.validUntil ?? ''} onChange={e => patchOffer({ validUntil: e.target.value || null })} /></label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-primary" checked={draft.active} onChange={e => patchOffer({ active: e.target.checked })} />شغال</label>
      <div className="flex flex-wrap gap-2"><Button disabled={busy} onClick={() => run(async () => { await knowledge({ action: 'offer', offer: draft }); setDraft(null); }, 'العرض اتحفظ')}>حفظ العرض</Button><Button variant="ghost" disabled={busy} onClick={() => setDraft(null)}>إلغاء</Button></div>
    </div>;
  }

  return <div className="space-y-5">
    <StateViews error={error} />
    {notice && <p role="status" className="rounded-lg border border-success/40 bg-success/10 p-3 text-sm text-success">{notice}</p>}

    <Section title="التشغيل">
      <div className="space-y-2">
        <label className="flex min-h-10 flex-wrap items-center gap-2 text-sm font-semibold">
          <input type="checkbox" className="accent-primary" checked={cfg.enabled} onChange={e => setCfg(c => ({ ...c, enabled: e.target.checked }))} />
          التذكيرات شغالة للبراند ده
          <StatusBadge label={cfg.enabled ? 'شغالة' : 'متوقفة'} variant={cfg.enabled ? 'success' : 'warning'} />
        </label>
        <p className="text-sm text-text-muted">التذكيرات بتروح بس للعملاء المتصنّفين «بيفكر» على أرقام واتساب البراند ده، وكل عميل من نفس الرقم اللي كلمه. اقرا النصوص وبعدين شغّل واحفظ؛ التغيير بيبدأ من أول دورة (كل 5 دقايق).</p>
      </div>
    </Section>

    <Section title="العروض">
      <div className="min-w-0 space-y-3">
        {visibleOffers.map(o => <div key={o.id} className="space-y-2 rounded-lg border border-border p-3 min-w-0">
          {o.imageUrl && <img loading="lazy" src={o.imageUrl} alt={o.title} className="h-16 w-16 rounded object-cover" />}
          <div className="flex flex-wrap items-center gap-2"><strong className="break-words">{o.title}</strong><StatusBadge label={isOfferLive(o, Date.now()) ? 'شغال' : !o.active ? 'متوقف' : 'منتهي'} variant={isOfferLive(o, Date.now()) ? 'success' : 'warning'} /></div>
          <p className="break-words whitespace-pre-wrap text-sm line-clamp-3">{o.text}</p>
          {o.price !== null && <p className="text-sm">{o.price} ج.م</p>}
          <p className="text-xs text-text-muted">{o.validUntil ? 'لحد ' + o.validUntil : 'من غير تاريخ انتهاء'}</p>
          <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" disabled={busy} onClick={() => setDraft({ ...o })}>تعديل</Button>
          {archiveId === o.id ? <><span className="text-sm">تأكّد أرشفة العرض؟</span><Button size="sm" disabled={busy} onClick={() => run(async () => { await knowledge({ action: 'archiveOffer', id: o.id }); setArchiveId(null); if (draft?.id === o.id) setDraft(null); }, 'العرض اتأرشف')}>أيوه، أرشفة</Button><Button size="sm" variant="ghost" onClick={() => setArchiveId(null)}>إلغاء</Button></> : <Button size="sm" variant="ghost" disabled={busy} onClick={() => setArchiveId(o.id)}>أرشفة</Button>}</div>
          {draft?.id === o.id && renderOfferForm()}
        </div>)}
        <Button size="sm" variant="outline" disabled={busy} onClick={() => setDraft({ id: newOfferId(), title: '', text: '', price: null, imageUrl: null, validUntil: null, active: true, archived: false })}>+ عرض جديد</Button>
        {draft && !offers.some(o => o.id === draft.id) && renderOfferForm()}
        <details><summary className="cursor-pointer text-sm">المؤرشفة ({archivedOffers.length})</summary><div className="space-y-2 pt-2">{archivedOffers.map(o => <div key={o.id} className="rounded border border-border p-3 text-sm"><strong>{o.title}</strong><p className="whitespace-pre-wrap break-words">{o.text}</p>{o.price !== null && <p>{o.price} ج.م</p>}<p>{o.validUntil ? 'لحد ' + o.validUntil : 'من غير تاريخ انتهاء'}</p></div>)}</div></details>
      </div>
    </Section>

    <Section title="الخطوات">
      <div className="space-y-3">
        <p className="text-sm text-text-muted">المدة بتتحسب من آخر رسالة في المحادثة. لو المودريتور كتب حاجة، العدّ بيبدأ من الأول. رد العميل حسب اختيارك تحت. اكتب <bdi className="rounded bg-muted px-1 font-semibold text-text">{NAME_PLACEHOLDER}</bdi> مكان اسم العميل.</p>
        <ol className="space-y-3">
          {cfg.steps.map((s, i) => { const unit = units[i] ?? 'h'; const shown = unit === 'd' ? s.afterHours / 24 : s.afterHours; return <li key={i} className="space-y-2 rounded-lg border border-border p-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-semibold">الخطوة {i + 1}</span>
              <span>بعد</span>
              <Input aria-label={'مدة الخطوة ' + (i + 1)} type="number" min={1} className="w-20 tabular-nums" value={shown} onChange={e => setStep(i, { afterHours: Math.round(Number(e.target.value) * (unit === 'd' ? 24 : 1)) })} />
              <select aria-label={'وحدة الخطوة ' + (i + 1)} className={fieldClass} value={unit} onChange={e => { const u = e.target.value as Unit; setUnits(us => us.map((x, j) => j === i ? u : x)); setStep(i, { afterHours: u === 'd' ? Math.max(1, Math.round(s.afterHours / 24)) * 24 : s.afterHours }); }}>
                <option value="h">ساعة</option><option value="d">يوم</option>
              </select>
              <Button variant="ghost" size="sm" className="ms-auto min-h-0" disabled={busy || cfg.steps.length <= 1} onClick={() => { setCfg(c => ({ ...c, steps: c.steps.filter((_, j) => j !== i) })); setUnits(us => us.filter((_, j) => j !== i)); }}>شيل الخطوة</Button>
            </div>
            <label className="block text-sm">نوع الرسالة<select className={fieldClass + ' block w-full min-w-0'} value={s.attach} onChange={e => setStep(i, { attach: e.target.value as typeof s.attach })}><option value="none">نص بس</option><option value="folder">نص + صورة من فولدر</option><option value="offer">عرض</option></select></label>
            {s.attach === 'folder' && <div className="space-y-2"><label className="block text-sm">فولدر الصور<select className={fieldClass + ' block w-full min-w-0'} value={s.folderId ?? ''} onChange={e => setStep(i, { folderId: e.target.value || undefined })}><option value="">اختار فولدر الصور</option>{folders.map(f => <option key={f.id} value={f.id}>{f.name} ({f.itemCount})</option>)}</select></label><label className="block text-sm">أي صورة؟<select className={fieldClass + ' block w-full min-w-0'} value={s.pick} onChange={e => setStep(i, { pick: e.target.value as typeof s.pick })}><option value="random">صورة عشوائية من الفولدر</option><option value="latest">أحدث صورة</option></select></label></div>}
            {s.attach === 'offer' && <div><label className="block text-sm">العرض<select className={fieldClass + ' block w-full min-w-0'} value={s.offerId ?? ''} onChange={e => setStep(i, { offerId: e.target.value || undefined })}><option value="">اختار العرض</option>{visibleOffers.map(o => <option key={o.id} value={o.id}>{o.title}</option>)}</select></label>{!offers.some(o => o.id === s.offerId && isOfferLive(o, Date.now())) && <p className="text-xs text-warning">العرض ده متوقف أو منتهي — الخطوة هتتبعت نصها بس، ولو مفيش نص هتتخطى</p>}</div>}
            <label className="block text-sm" htmlFor={'step-text-' + i}>{s.attach === 'offer' ? 'نص قبل العرض (اختياري)' : 'نص الرسالة'}</label>
            <Textarea id={'step-text-' + i} maxLength={1000} aria-label={'نص الخطوة ' + (i + 1)} rows={2} value={s.text} onChange={e => setStep(i, { text: e.target.value })} />
            <p className="break-words text-xs text-text-muted">هتوصل كده: <span className="text-text">{renderFollowUpText(s.text, 'أحمد محمد') || '—'}{s.attach === 'folder' && ' 📷 صورة من فولدر ' + (folders.find(f => f.id === s.folderId)?.name ?? '—')}{s.attach === 'offer' && ' ' + renderFollowUpText(offers.find(o => o.id === s.offerId)?.text ?? '', 'أحمد محمد')}</span></p>
          </li>; })}
        </ol>
        <Button variant="outline" size="sm" disabled={busy || cfg.steps.length >= 12} onClick={() => { const last = cfg.steps[cfg.steps.length - 1]?.afterHours ?? 0; setCfg(c => ({ ...c, steps: [...c.steps, { afterHours: last + 24, text: '', attach: 'none', pick: 'random' }] })); setUnits(us => [...us, 'd']); }}>إضافة خطوة</Button>
      </div>
    </Section>

    <Section title="إمتى المتابعة تقف">
      <div className="space-y-3 text-sm">
        <label className="flex items-start gap-2"><input type="radio" name="onReply" className="accent-primary mt-1" checked={cfg.onReply === 'restart'} onChange={() => setCfg(c => ({ ...c, onReply: 'restart' }))} />لو العميل رد: العدّ يبدأ من الأول لما يسكت تاني</label>
        <label className="flex items-start gap-2"><input type="radio" name="onReply" className="accent-primary mt-1" checked={cfg.onReply === 'stop'} onChange={() => setCfg(c => ({ ...c, onReply: 'stop' }))} />لو العميل رد: المتابعة تقف خالص</label>
        <ul className="list-disc ps-5 space-y-1 text-text-muted">{['طلب إيقاف الرسايل', 'اشترى', 'اتصنّف حاجة غير «بيفكر»', 'الإرسال فشل مرتين', 'الخطوات خلصت'].map(t => <li key={t}>{t}</li>)}</ul>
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
  </div>;
}
