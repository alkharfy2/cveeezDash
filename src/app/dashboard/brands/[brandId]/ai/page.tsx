'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useUser } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import { Section } from '@/components/ds';
import { Unauthorized } from '@/components/ds/unauthorized';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { Brand } from '@/lib/brands/registry';
import { toBrandEditPayload } from '@/lib/brands/mutations';
import { EMPTY_BRAND_MEMORY, hasBuiltInBrain, memoryIsFilled, type BrandMemory } from '@/lib/brands/knowledge';
import type { BrandAiResult } from '@/lib/brands/brand-ai';

type Preview = { ready?: boolean; catalogText?: string; offersText?: string; catalogCount?: number; liveOfferCount?: number };
type Turn = { from: 'client' | 'brand'; text: string; result?: BrandAiResult };
const intents: Record<string, string> = { greeting: 'ترحيب', inquiry: 'استفسار', pricing: 'سعر', buying: 'عايز يشتري', objection: 'اعتراض', support: 'مساعدة', other: 'تاني' };
const reasons: Record<string, string> = { price_negotiation: 'طلب خصم أو فصال', not_in_catalog: 'الصنف مش في الكتالوج', unknown_info: 'معلومة محتاجة تأكيد', wants_to_order: 'تأكيد الطلب', human_request: 'طلب يكلم حد', complaint: 'شكوى' };
const failure: Record<string, string> = { memory_empty: 'اكتب نبذة البراند الأول', guard_blocked: 'الرد اتمنع لأنه فيه سعر/رقم مش موجود في الكتالوج أو الذاكرة', ai_failed: 'الـAI مش متاح دلوقتي — جرّب تاني', disabled: 'الذكاء الاصطناعي متوقف من إعدادات السيرفر', built_in_brain: 'البراند ده ليه مخ جاهز' };
async function call(url: string, payload?: unknown) {
  const response = await apiFetch(url, payload === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'تعذر الاتصال بالسيرفر — جرّب تاني');
  return data;
}
export default function BrandAiPage() {
  const { brandId } = useParams<{ brandId: string }>();
  const { user } = useUser();
  const [brand, setBrand] = useState<Brand>();
  const [memory, setMemory] = useState<BrandMemory>(EMPTY_BRAND_MEMORY);
  const [preview, setPreview] = useState<Preview>({});
  const [mode, setMode] = useState('off');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [message, setMessage] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [testNotice, setTestNotice] = useState('');
  const base = '/api/brands/' + encodeURIComponent(brandId);
  const builtIn = hasBuiltInBrain(brandId);
  async function run(work: () => Promise<void>, success?: string) {
    setBusy(true); setError(''); setNotice('');
    try { await work(); if (success) setNotice(success); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  useEffect(() => {
    if (user?.role !== 'admin') return;
    let cancelled = false;
    setBrand(undefined); setTurns([]); setTestNotice('');
    void run(async () => {
      const [registry, knowledge, nextPreview] = await Promise.all([call('/api/brands'), call(base + '/knowledge'), call(base + '/ai-preview')]);
      if (cancelled) return;
      const found = (registry.brands as Brand[]).find(b => b.id === brandId);
      if (!found) throw new Error('البراند غير موجود');
      setBrand(found); setMemory(knowledge.memory); setPreview(nextPreview);
      setMode(!found.aiEnabled ? 'off' : found.autoSendEnabled ? 'night' : 'suggest');
    });
    return () => { cancelled = true; };
  }, [brandId, user?.role]); // eslint-disable-line react-hooks/exhaustive-deps
  if (user && user.role !== 'admin') return <Unauthorized />;
  const patchMemory = (patch: Partial<BrandMemory>) => setMemory(m => ({ ...m, ...patch }));
  return <div className="space-y-5">
    {error && <p role="alert" className="break-words rounded-lg border p-3 text-sm text-danger">{error}</p>}
    {notice && <p role="status" className="rounded-lg border p-3 text-sm">{notice}</p>}
    {!brand ? <p>جاري تحميل إعدادات الذكاء الاصطناعي…</p> : <>
      <Section title="الذكاء الاصطناعي يعمل إيه؟">
        <div role="radiogroup" aria-label="وضع تشغيل الذكاء الاصطناعي" className="grid gap-3 md:grid-cols-3">
          {[
            { id: 'off', title: 'مايردش', text: 'الذكاء الاصطناعي متوقف' },
            { id: 'suggest', title: 'يكتب اقتراحات بس', text: 'المودريتور يراجع ويبعت' },
            { id: 'night', title: 'يرد لوحده بالليل', text: 'من 12 بالليل لـ 9 الصبح ولما مفيش مودريتور للبراند أونلاين، وباقي الوقت اقتراحات' },
          ].map(option => <label key={option.id} className={'flex min-w-0 cursor-pointer items-start gap-2 rounded-xl border p-4 ' + (mode === option.id ? 'border-primary bg-primary/5' : 'border-border')}>
            <input type="radio" name="ai-mode" className="mt-1 accent-primary" value={option.id} checked={mode === option.id} onChange={() => setMode(option.id)} disabled={busy} />
            <span><b>{option.title}</b><span className="mt-1 block text-sm text-text-muted">{option.text}</span>{option.id === 'night' && <span className="mt-2 block text-xs text-text-muted">الأرقام دي واتساب شخصي على بوابة غير رسمية — الرد الأوتوماتيك ليه حد يومي وحراس، بس ابدأ بالاقتراحات الأول.</span>}</span>
          </label>)}
        </div>
        {mode !== 'off' && !builtIn && !memoryIsFilled(memory) && <p role="status" className="mt-3 text-sm text-warning">الـAI هيفضل ساكت لحد ما «نبذة عن البراند» يبقى فيها 20 حرف على الأقل.</p>}
        <Button className="mt-3" disabled={busy} onClick={() => void run(async () => {
          const aiEnabled = mode !== 'off'; const autoSendEnabled = mode === 'night';
          await call('/api/brands', { id: brandId, action: 'edit', data: toBrandEditPayload(brand, { aiEnabled, autoSendEnabled, features: { ...brand.features, aiSuggestions: aiEnabled } }) });
          setBrand({ ...brand, aiEnabled, autoSendEnabled, features: { ...brand.features, aiSuggestions: aiEnabled } });
        }, 'اتحفظ وضع التشغيل')}>حفظ التشغيل</Button>
      </Section>
      {builtIn ? <Section title="مخ البراند"><p className="text-sm">البراند ده مخّه جاهز بأسعاره وباقاته. تعليماته الإضافية موجودة في <Link className="underline" href="/dashboard/whatsapp/settings">إعدادات الواتساب</Link>.</p></Section> : <>
        <Section title="ذاكرة البراند">
          <div className="space-y-4">
            <label className="block space-y-1 text-sm"><span>نبذة عن البراند وبيبيع إيه — مطلوبة للـAI</span><Textarea required minLength={20} maxLength={2000} value={memory.about} onChange={e => patchMemory({ about: e.target.value })} /><span className="block text-xs text-text-muted">{memory.about.length} / 2000 حرف — 20 حرف على الأقل للتشغيل</span></label>
            <label className="block space-y-1 text-sm"><span>أسلوب الكلام</span><Textarea maxLength={1000} value={memory.tone} onChange={e => patchMemory({ tone: e.target.value })} /></label>
            <label className="block space-y-1 text-sm"><span>الشحن والتوصيل والدفع وخطوات الطلب</span><Textarea maxLength={2000} value={memory.shippingPayment} onChange={e => patchMemory({ shippingPayment: e.target.value })} /></label>
            <div className="space-y-2"><p className="text-sm font-semibold">أسئلة متكررة ({memory.faqs.length} / 30)</p>
              {memory.faqs.map((faq, i) => <div key={i} className="min-w-0 space-y-2 rounded-lg border p-3">
                <Input aria-label={'سؤال ' + (i + 1)} placeholder="السؤال" maxLength={300} value={faq.q} onChange={e => patchMemory({ faqs: memory.faqs.map((f, j) => j === i ? { ...f, q: e.target.value } : f) })} />
                <Textarea aria-label={'إجابة ' + (i + 1)} placeholder="الإجابة" maxLength={1000} value={faq.a} onChange={e => patchMemory({ faqs: memory.faqs.map((f, j) => j === i ? { ...f, a: e.target.value } : f) })} />
                <Button variant="outline" className="min-h-0" onClick={() => patchMemory({ faqs: memory.faqs.filter((_, j) => j !== i) })}>شيل السؤال</Button>
              </div>)}
              <Button variant="outline" disabled={memory.faqs.length >= 30} onClick={() => patchMemory({ faqs: [...memory.faqs, { q: '', a: '' }] })}>ضيف سؤال</Button>
            </div>
            <label className="block space-y-1 text-sm"><span>ممنوعات (حاجات الـAI مايقولهاش أبدًا)</span><Textarea maxLength={1000} value={memory.forbidden} onChange={e => patchMemory({ forbidden: e.target.value })} /></label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-primary" checked={memory.useCatalog} onChange={e => patchMemory({ useCatalog: e.target.checked })} />الـAI يقرا الكتالوج بأسعاره والمخزون</label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-primary" checked={memory.mentionOffers} onChange={e => patchMemory({ mentionOffers: e.target.checked })} />الـAI يقدر يذكر العروض الشغالة</label>
            <Button disabled={busy} onClick={() => void run(async () => { const saved = await call(base + '/knowledge', { action: 'memory', memory }); setMemory(saved.memory); setPreview(await call(base + '/ai-preview')); }, 'اتحفظت ذاكرة البراند')}>حفظ الذاكرة</Button>
          </div>
        </Section>
        <Section title="اللي الـAI شايفه">
          <div className="space-y-3 text-sm">
            <p>الكتالوج: {preview.catalogCount ?? 0} صنف — <Link className="underline" href={`/dashboard/brands/${brandId}/catalog`}>افتح الكتالوج</Link></p>
            <div className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg border p-3">{preview.catalogText || 'مفيش كتالوج متاح للـAI'}</div>
            <p>العروض الشغالة: {preview.liveOfferCount ?? 0} — <Link className="underline" href={`/dashboard/brands/${brandId}/follow-up`}>إدارة العروض والمتابعة</Link></p>
            <div className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg border p-3">{preview.offersText || 'مفيش عروض شغالة متاحة للـAI'}</div>
          </div>
        </Section>
        <Section title="جرّب الـAI">
          <div className="space-y-3">
            <p className="text-sm text-text-muted">دي تجربة بس — مفيش حاجة بتتبعت للعملاء أو بتتسجل في محادثاتهم.</p>
            <div aria-live="polite" className="max-h-96 space-y-3 overflow-auto">
              {turns.map((turn, i) => <div key={i} className={'min-w-0 whitespace-pre-wrap break-words rounded-lg border p-3 text-sm ' + (turn.from === 'brand' ? 'bg-primary/5' : 'bg-muted/30')}>
                <b>{turn.from === 'client' ? 'العميل' : brand.label}: </b>{turn.text}
                {turn.result && <div className="mt-2 flex flex-wrap gap-2 text-xs text-text-muted"><span>النية: {intents[turn.result.intent] || turn.result.intent}</span><span>الثقة: {Math.round(turn.result.confidence * 100)}%</span>{turn.result.suggestedAction === 'escalate' && <span className="rounded bg-warning/15 px-2 py-1 text-warning">هيحوّل للمودريتور — {reasons[turn.result.escalateReason || 'unknown_info']}</span>}</div>}
              </div>)}
            </div>
            {testNotice && <p role="status" className="break-words text-sm">{testNotice}</p>}
            <Textarea aria-label="رسالة تجربة للـAI" maxLength={1000} value={message} onChange={e => setMessage(e.target.value)} placeholder="اكتب كأنك عميل…" />
            <div className="flex flex-wrap gap-2">
              <Button disabled={busy || !message.trim()} onClick={() => void run(async () => {
                const text = message.trim(); setTestNotice('');
                const data = await call(base + '/ai-test', { message: text, history: turns.slice(-10).map(t => ({ from: t.from, text: t.text.slice(0, 1000) })) });
                setTurns(current => [...current, { from: 'client', text }, ...(data.result ? [{ from: 'brand' as const, text: data.result.reply, result: data.result }] : [])]);
                setMessage('');
                if (!data.result) setTestNotice((failure[data.reason] || 'تعذر توليد الرد') + (data.guard?.flagged ? ': ' + data.guard.flagged : ''));
              })}>جرّب</Button>
              <Button variant="outline" disabled={busy} onClick={() => { setTurns([]); setTestNotice(''); setMessage(''); }}>ابدأ من جديد</Button>
            </div>
          </div>
        </Section>
      </>}
    </>}
  </div>;
}
