'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { PageHeader } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api-client';
import type { TailorDemoResult, PieceDecision } from '@/lib/sanad/cv/tailor-demo';
import type { ComposedText, Segment } from '@/lib/sanad/cv/segments';
import type { ModelLayerResult } from '@/lib/sanad/cv/model-layer';
import type { TailoredRecordDetail, TailoredRecordsResponse, PendingTranslationsResponse, TranslationDetail } from '@/lib/sanad/cv/tailor-review';

const LABELS: Record<string, string> = {
  ready: 'جاهز', blocked: 'محجوب', needs_answer: 'يحتاج إجابة', needs_translation: 'يحتاج ترجمة معتمدة', needs_review: 'يحتاج مراجعة', stale: 'نسخة قديمة',
  forbidden: 'هذه الصفحة متاحة للأدمن فقط.', unauthorized: 'سجّل الدخول مجددًا.', invalid_input: 'راجع بيانات الطلب.', not_found: 'العنصر غير موجود.',
  sanad_tailor_failed: 'تعذّر تجهيز البيانات. حاول مجددًا.', stale_hash: 'تغيّرت السيرة. افتح الترجمة مجددًا.',
  translation_checks_failed: 'لم تنجح فحوص الترجمة.', translation_not_found: 'الترجمة غير موجودة.', subject_revoked: 'بيانات العميل محذوفة.',
  concat_mismatch: 'المقاطع لا تطابق النص', unknown_template: 'قالب غير معروف', template_altered: 'تغيّر نص القالب', unknown_clause: 'عبارة مصدر غير معروفة',
  clause_altered: 'تغيّرت عبارة المصدر', clause_not_selected: 'عبارة خارج الاختيار', job_field_mismatch: 'بيانات الوظيفة غير مطابقة', answer_mismatch: 'الإجابة غير مطابقة',
  derived_mismatch: 'قيمة محسوبة غير مطابقة', model_uncited: 'نص نموذج بلا مصدر', model_cite_unknown: 'مصدر النموذج غير معروف', invisible_chars: 'محارف مخفية',
  foreign_script: 'أبجدية غير مسموحة', uncovered_claim: 'ادعاء بلا سند', model_new_content: 'معلومة جديدة من النموذج', unexpected_field: 'حقل غير متوقع',
  stale_master: 'السيرة تغيّرت', validator_error: 'تعذّر التحقق', model_instruction: 'تعليمات داخل النص', model_wrong_language: 'لغة نص النموذج غير مطابقة',
  model_empty: 'نص نموذج فارغ', model_too_long: 'نص النموذج طويل', model_sentence_count: 'عدد الجمل زائد', model_sentence_provenance: 'مصادر الجمل غير مطابقة',
  model_bullet_ineligible: 'نقطة غير مؤهلة لإعادة الصياغة', model_bullet_self_cite: 'النقطة لا تستشهد بمصدرها', model_bullet_limit: 'نقاط أكثر من الحد',
  model_duplicate_bullet: 'إعادة صياغة مكررة', model_layer_off: 'الذكاء الاصطناعي متوقف', not_proposed: 'لم يقترح النموذج نصًا', no_provider: 'لا يوجد مزوّد متاح',
  unavailable: 'المزوّد غير متاح', budget_exhausted: 'الميزانية غير متاحة', invalid_output: 'إجابة النموذج غير صالحة', model_layer_error: 'تعذّر تشغيل النموذج',
  public_master_refused: 'السيرة ليست من البيانات الوهمية المسموحة', first_three: 'مراجعة أول ثلاثة طلبات', master_unverified: 'السيرة غير موثقة', translation: 'مراجعة الترجمة',
  too_many_pages: 'تجاوز حد الصفحات', page_limit: 'تجاوز حد الصفحات', missing_text: 'نص ناقص في الملف', extra_text: 'نص زائد في الملف',
  replacement_char: 'محارف تالفة', font_too_small: 'حجم خط صغير', clipped: 'نص مقصوص', unreadable: 'تعذّرت قراءة الملف', presentation_forms: 'طبقة عربية غير سليمة',
  poppler_unavailable: 'محرك فحص النص غير متاح', poppler_error: 'تعذّر فحص النص', engine_disagreement: 'محركا الفحص مختلفان', page_count_mismatch: 'عدد الصفحات مختلف بين المحركين',
  arabic_visual_text_layer: 'طبقة النص العربي تحتاج مراجعة', pdf_render_failed: 'تعذّر إنشاء الملف أو فحصه', pdf_too_large: 'الملف أكبر من حد المعاينة',
  lang_mismatch: 'الاسم يحتاج ترجمة معتمدة', kit_language_unavailable: 'خطاب التقديم يحتاج ترجمة معتمدة', too_long: 'النص طويل', no_name: 'الاسم غير موجود',
  empty_translation: 'ترجمة فارغة', unsafe_text: 'محارف غير مسموحة', wrong_language: 'لغة الترجمة غير مطابقة', digits_changed: 'أرقام تغيّرت', contacts_changed: 'بيانات تواصل تغيّرت',
  invalid_master: 'السيرة المصدر غير صالحة', engine_error: 'تعذّر تشغيل محرك فحص النص',
  translation_clause_mismatch: 'عبارات الترجمة لا تطابق عبارات السيرة؛ تحتاج إعادة إنشاء',
  latin_token_missing: 'مصطلح لاتيني مفقود', new_skill: 'مهارة جديدة', new_certificate: 'شهادة جديدة', degree_upgrade: 'ترقية مؤهل', seniority_upgrade: 'ترقية مستوى وظيفي',
  subject_not_verbatim: 'تعليمات عنوان غير موجودة بالنص', field_not_verbatim: 'حقل مطلوب غير موجود بالنص', parse_failed: 'تعذّر تحليل الإعلان', truncated: 'نص الإعلان طويل وتم اختصاره',
};
const label = (code: string) => LABELS[code.replace(/^(pdfjs|poppler):/, '')] ?? `يحتاج مراجعة (${code})`;
const panel = 'min-w-0 rounded-xl border bg-card p-4 space-y-4';
const field = 'w-full min-w-0 rounded-md border bg-background p-2 text-sm';
const KINDS: Record<Segment['kind'], { label: string; color: string }> = {
  template: { label: 'قالب', color: '#f1f5f9' }, clause: { label: 'من السيرة', color: '#dcfce7' }, job: { label: 'من الإعلان', color: '#dbeafe' },
  answer: { label: 'إجابة التعارف', color: '#fef3c7' }, model: { label: 'نص النموذج', color: '#f3e8ff' }, derived: { label: 'محسوب من البيانات', color: '#ffedd5' },
};
type FixtureOptions = { fixtures: { id: string; label: string }[]; posts: { id: string; kind: 'fixture' | 'posting'; title: string; employer: string | null; language: string }[] };
async function readJson<T>(response: Response): Promise<T> {
  const data = await response.json();
  if (!response.ok) throw new Error(response.status === 403 ? 'forbidden' : data.error ?? 'sanad_tailor_failed');
  return data as T;
}
function Codes({ values }: { values: string[] }) {
  return values.length ? <ul className="list-disc space-y-1 pr-5 text-sm text-red-700">{[...new Set(values)].map(v => <li key={v}>{label(v)}</li>)}</ul> : null;
}
function Legend() {
  return <div className="flex flex-wrap gap-2 text-xs">{Object.entries(KINDS).map(([kind, entry]) =>
    <span key={kind} className="rounded px-2 py-1 text-slate-900" style={{ backgroundColor: entry.color }}>{entry.label}</span>)}</div>;
}
function TextSegments({ value }: { value: ComposedText | null | undefined }) {
  if (!value) return <p className="text-sm text-muted-foreground">النص غير متاح لهذه الحالة.</p>;
  return <div dir="auto" className="whitespace-pre-wrap break-words text-sm leading-8">{value.segments.map((s, index) =>
    <span key={index} title={KINDS[s.kind].label} className="rounded-sm text-slate-900" style={{ backgroundColor: KINDS[s.kind].color }}>{s.text}</span>)}</div>;
}
function coverageValue(value: unknown, key: string) {
  return value && typeof value === 'object' && key in value ? String((value as Record<string, unknown>)[key]) : '—';
}
function Coverage({ value }: { value: { before: unknown; after: unknown } }) {
  return <div className="flex flex-wrap gap-4 text-sm"><p>تغطية الكلمات: <b dir="ltr">{coverageValue(value.before, 'pct')}% → {coverageValue(value.after, 'pct')}%</b></p>
    <p>درجة ATS: <b dir="ltr">{coverageValue(value.before, 'ats')} → {coverageValue(value.after, 'ats')}</b></p></div>;
}
function Decisions({ value, pieces }: { value: Record<string, PieceDecision> | undefined; pieces?: ModelLayerResult }) {
  if (!value) return <p className="text-sm text-muted-foreground">لا توجد محاولة نموذج مسجلة.</p>;
  return <div className="max-h-80 space-y-2 overflow-y-auto text-sm">{Object.entries(value).map(([id, piece]) => {
    const proposed = id === 'summary' ? pieces?.summary : id === 'whyMe' ? pieces?.whyMe : pieces?.bullets[id.slice(7)];
    return <div key={id} className="space-y-2 rounded border p-2"><span>{id === 'summary' ? 'الملخص' : id === 'whyMe' ? 'جملة لماذا أنا' : `النقطة ${id.split(':')[1]}`} — </span>
      <b className={piece.status === 'used' ? 'text-green-700' : 'text-amber-700'}>{piece.status === 'used' ? 'استُخدم' : 'رجع للأصل'}</b><Codes values={piece.violations} />
      {proposed && <><p className="text-xs text-muted-foreground">النص المقترح · مصادره: {proposed.cites.join('، ')}</p><p dir="auto" className="whitespace-pre-wrap break-words leading-7">{proposed.text}</p></>}
    </div>;
  })}</div>;
}
function PdfPreview({ base64 }: { base64: string | null }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!base64) { setUrl(''); return; }
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    const next = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    setUrl(next); return () => URL.revokeObjectURL(next);
  }, [base64]);
  return url ? <iframe title="السيرة المفصلة — معاينة للمراجعة" src={url} className="h-[720px] w-full rounded-lg border bg-white" />
    : <p className="p-6 text-sm text-muted-foreground">معاينة الملف غير متاحة. راجع أسباب الفحص.</p>;
}
function DemoOutput({ value }: { value: TailorDemoResult }) {
  return <div className="space-y-4 pt-4">
    <div className="flex flex-wrap items-center gap-4"><b className={value.ok ? 'text-green-700' : 'text-red-700'}>{value.ok ? 'سليم' : 'يحتاج مراجعة'}</b>
      <span className="text-sm">الصفحات: {value.pageCount ?? '—'}</span><Coverage value={value.coverage} /></div>
    <Codes values={[...value.warnings, ...(value.gate?.problems ?? []), ...Object.values(value.validation).flatMap(v => v.violations.map(x => x.code))]} />
    <div className="grid min-w-0 gap-4 xl:grid-cols-2">
      <div className={panel}><h3 className="font-semibold">السيرة المفصلة</h3><PdfPreview base64={value.pdfBase64} />
        <details><summary className="cursor-pointer text-sm">عبارات السيرة الأصلية</summary><div className="max-h-80 overflow-y-auto space-y-2 pt-3">{value.master.clauses.map(c =>
          <p key={c.id} dir="auto" className="break-words border-b pb-2 text-sm"><b>{c.id}</b> · {c.text}</p>)}</div></details></div>
      <div className={panel}><Legend /><h3 className="font-semibold">الإيميل</h3><p className="text-xs text-muted-foreground">العنوان</p><TextSegments value={value.email?.subject} />
        <p className="text-xs text-muted-foreground">الرسالة</p><TextSegments value={value.email?.body} />
        <h3 className="border-t pt-4 font-semibold">خطاب ملف التقديم</h3><TextSegments value={value.kit?.cover} />
        {value.needsAnswer.length > 0 && <p className="text-sm text-amber-700">إجابات مطلوبة: {value.needsAnswer.map(a => a.label).join('، ')}</p>}
        <h3 className="border-t pt-4 font-semibold">اختيارات الذكاء الاصطناعي</h3><Decisions value={value.model.decisions} pieces={value.model} /></div>
    </div>
  </div>;
}
function BatchPair({ value, index }: { value: TailorDemoResult; index: number }) {
  const [open, setOpen] = useState(false);
  return <details className={panel} onToggle={e => setOpen(e.currentTarget.open)}><summary className="cursor-pointer font-medium">
    {index + 1}. {value.fixtureLabel} ← {value.postTitle} <span className={value.ok ? 'text-green-700' : 'text-amber-700'}> · {value.ok ? 'سليم' : 'يحتاج مراجعة'}</span>
  </summary>{open && <DemoOutput value={value} />}</details>;
}
function customerName(customer: TailoredRecordDetail['customer']) {
  return customer?.kind === 'sim' ? customer.label : customer ? `محادثة بوابة ${customer.gatewayConversationId ?? ''}` : 'عميل سند';
}
function recordCodes(values: unknown[]) {
  return values.map(v => v && typeof v === 'object' && 'code' in v ? String(v.code) : String(v));
}

export default function SanadTailorPage() {
  const [tab, setTab] = useState<'demo' | 'records' | 'translations'>('demo');
  const [options, setOptions] = useState<FixtureOptions | null>(null), [fixtureId, setFixtureId] = useState(''), [postKey, setPostKey] = useState('');
  const [modelLayer, setModelLayer] = useState(false), [demo, setDemo] = useState<TailorDemoResult | null>(null), [pairs, setPairs] = useState<TailorDemoResult[]>([]);
  const [records, setRecords] = useState<TailoredRecordsResponse | null>(null), [status, setStatus] = useState(''), [record, setRecord] = useState<TailoredRecordDetail | null>(null);
  const [translations, setTranslations] = useState<PendingTranslationsResponse | null>(null), [translation, setTranslation] = useState<TranslationDetail | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({}), [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState(''), [forbidden, setForbidden] = useState(false);
  const working = useRef(false), generation = useRef(0);
  async function work(action: () => Promise<void>) {
    if (working.current) return;
    working.current = true; setBusy(true); setError(''); setNotice('');
    try { await action(); } catch (e) { const code = e instanceof Error ? e.message : 'sanad_tailor_failed'; setError(label(code)); if (code === 'forbidden') setForbidden(true); }
    finally { working.current = false; setBusy(false); }
  }
  useEffect(() => { void work(async () => {
    const data = await readJson<FixtureOptions>(await apiFetch('/api/sanad/tailor?view=fixtures', { cache: 'no-store' }));
    setOptions(data); setFixtureId(data.fixtures[0]?.id ?? ''); setPostKey(data.posts[0] ? `${data.posts[0].kind}:${data.posts[0].id}` : '');
  }); }, []);
  async function loadRecords(filter: string) {
    const token = ++generation.current;
    const data = await readJson<TailoredRecordsResponse>(await apiFetch(`/api/sanad/tailor?view=records&limit=30&status=${encodeURIComponent(filter)}`, { cache: 'no-store' }));
    if (token === generation.current) setRecords(data);
  }
  async function loadTranslations() {
    setTranslations(await readJson<PendingTranslationsResponse>(await apiFetch('/api/sanad/tailor?view=translations', { cache: 'no-store' })));
  }
  function switchTab(next: typeof tab) {
    if (busy) return;
    setTab(next); setError(''); setNotice('');
    if (next === 'records') void work(() => loadRecords(status));
    if (next === 'translations') void work(loadTranslations);
  }
  async function runDemo() {
    const post = options?.posts.find(p => `${p.kind}:${p.id}` === postKey); if (!post) return;
    setDemo(await readJson<TailorDemoResult>(await apiFetch('/api/sanad/tailor', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'demo', fixtureId, post: { kind: post.kind, id: post.id }, modelLayer }) })));
  }
  async function openTranslation(convId: string, lang: string) {
    const detail = await readJson<TranslationDetail>(await apiFetch(`/api/sanad/tailor?view=translation&convId=${encodeURIComponent(convId)}&lang=${encodeURIComponent(lang)}`, { cache: 'no-store' }));
    setTranslation(detail); setEdits(Object.fromEntries(detail.clauses.map(c => [c.id, c.text]))); setDirty(false);
  }
  async function translationAction(action: 'check_translation' | 'review_translation', decision?: 'approve' | 'reject') {
    if (!translation) return;
    const response = await apiFetch('/api/sanad/tailor', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action,
      convId: translation.convId, lang: translation.lang, masterHash: translation.masterHash, edits, ...(decision ? { decision } : {}) }) });
    if (action === 'check_translation') { setTranslation(await readJson<TranslationDetail>(response)); setDirty(false); }
    else { await readJson(response); setTranslation(null); setEdits({}); setNotice(decision === 'approve' ? 'تم اعتماد الترجمة.' : 'تم رفض الترجمة.'); await loadTranslations(); }
  }
  return <div dir="rtl" className="mx-auto w-full max-w-[1700px] space-y-6 p-4 md:p-6">
    <PageHeader title="تفصيل السيرة" description="اقرأ السيرة والإيميل وخطاب التقديم، وراجع مصادر كل عبارة قبل الاعتماد." />
    <nav className="flex flex-wrap gap-x-5 gap-y-2 text-sm text-primary"><Link href="/dashboard/sanad/supply">الوظايف المتاحة</Link><Link href="/dashboard/sanad/daily">متابعة اليوم</Link><Link href="/dashboard/sanad/allocations">توزيع الوظائف</Link>
      <Link href="/dashboard/sanad/plans">باقات سند</Link><Link href="/dashboard/sanad/gateway">رقم بوابة سند</Link><Link href="/dashboard/sanad/sim">محاكي سند</Link><Link href="/dashboard/sanad/tailor" aria-current="page">تفصيل السيرة</Link></nav>
    {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-red-800">{error}</div>}
    {notice && <p role="status" className="rounded-lg bg-green-50 p-3 text-green-800">{notice}</p>}
    {!forbidden && <><div role="tablist" aria-label="أقسام تفصيل السيرة" className="flex flex-wrap gap-2 border-b pb-3">{([['demo', 'تجربة'], ['records', 'الطلبات'], ['translations', 'الترجمات']] as const).map(([key, text]) =>
      <Button key={key} id={`tab-${key}`} role="tab" aria-selected={tab === key} aria-controls={`panel-${key}`} disabled={busy} variant={tab === key ? 'default' : 'outline'} onClick={() => switchTab(key)}>{text}</Button>)}</div>
      {busy && <p role="status" className="text-sm text-muted-foreground">جارٍ التجهيز… مراجعة 10 أزواج قد تستغرق دقيقتين.</p>}
      {tab === 'demo' && <section id="panel-demo" role="tabpanel" aria-labelledby="tab-demo" className="space-y-5">
        <div className={panel}><p className="text-sm text-muted-foreground">السير هنا وهمية بالكامل. إجابات الراتب وفترة الإخطار تجريبية. النتائج المعروضة للمراجعة فقط.</p>
          <div className="grid items-end gap-4 md:grid-cols-2"><label className="space-y-2 text-sm"><span>السيرة الوهمية</span><select className={field} value={fixtureId} disabled={busy} onChange={e => setFixtureId(e.target.value)}>{options?.fixtures.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}</select></label>
            <label className="space-y-2 text-sm"><span>الوظيفة</span><select className={field} value={postKey} disabled={busy} onChange={e => setPostKey(e.target.value)}>{options?.posts.map(p => <option key={`${p.kind}:${p.id}`} value={`${p.kind}:${p.id}`}>{p.kind === 'fixture' ? 'تجريبية' : 'من الوظائف الحديثة'} · {p.title} · {p.employer ?? 'جهة سرية'} · {p.language}</option>)}</select></label></div>
          <div className="flex flex-wrap items-center gap-4"><label className="flex items-center gap-2 text-sm"><input type="checkbox" role="switch" checked={modelLayer} disabled={busy} onChange={e => setModelLayer(e.target.checked)} />استخدم الذكاء الاصطناعي</label>
            <Button disabled={busy || !fixtureId || !postKey} onClick={() => void work(runDemo)}>جهّز</Button>
            <Button variant="outline" disabled={busy || !options} onClick={() => void work(async () => { const data = await readJson<{ pairs: TailorDemoResult[] }>(await apiFetch('/api/sanad/tailor', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'demo_batch' }) })); setPairs(data.pairs); })}>جهّز 10 أزواج للمراجعة</Button></div>
          <p className="text-xs text-muted-foreground">مراجعة الأزواج العشرة تشغّل طبقة الذكاء الاصطناعي، وتعرض الرجوع للأصل إذا تعذّرت.</p>
        </div>
        {demo && <div className={panel}><h2 className="font-semibold">{demo.fixtureLabel} ← {demo.postTitle}</h2><DemoOutput value={demo} /></div>}
        {pairs.length > 0 && <div className="space-y-3"><h2 className="font-semibold">مراجعة بوابة الخروج · {pairs.length} أزواج</h2>{pairs.map((pair, i) => <BatchPair key={`${pair.fixtureId}:${pair.postId}`} value={pair} index={i} />)}</div>}
      </section>}
      {tab === 'records' && <section id="panel-records" role="tabpanel" aria-labelledby="tab-records" className="space-y-4">
        <div className="flex flex-wrap items-end gap-3"><label className="w-full space-y-2 text-sm sm:w-64"><span>حالة الطلب</span><select className={field} value={status} disabled={busy} onChange={e => { setStatus(e.target.value); setRecord(null); void work(() => loadRecords(e.target.value)); }}><option value="">كل الحالات</option>{['ready', 'blocked', 'needs_answer', 'needs_translation', 'needs_review', 'stale'].map(s => <option key={s} value={s}>{label(s)}</option>)}</select></label><Button variant="outline" disabled={busy} onClick={() => void work(() => loadRecords(status))}>تحديث</Button></div>
        <div className="grid gap-4 xl:grid-cols-[minmax(280px,0.8fr)_minmax(0,1.5fr)]"><div className={`${panel} max-h-[900px] overflow-y-auto`}>
          {!records?.items.length && !busy && <p className="text-sm text-muted-foreground">لا توجد طلبات بهذه الحالة.</p>}
          {records?.items.map(r => <button key={r.id} disabled={busy} aria-pressed={record?.id === r.id} className="w-full space-y-2 rounded-lg border p-3 text-right text-sm hover:bg-muted disabled:opacity-50" onClick={() => void work(async () => setRecord(await readJson<TailoredRecordDetail>(await apiFetch(`/api/sanad/tailor?view=record&id=${encodeURIComponent(r.id)}`, { cache: 'no-store' }))))}>
            <p className="font-medium">{customerName(r.customer)}</p><p>{label(r.status)} · {r.channel === 'email' ? 'إيميل' : 'ملف تقديم'}</p><p className="text-xs text-muted-foreground">{new Date(r.createdAtMs).toLocaleString('ar-EG-u-nu-latn', { timeZone: 'Africa/Cairo' })}</p>
            <p>التحقق: {r.validation?.ok ? 'سليم' : 'يحتاج مراجعة'}</p><p>{[...r.reasons, ...r.reviewReasons, ...(r.validation?.codes ?? [])].map(label).join('، ')}</p>
            {!!r.needsAnswer.length && <p>إجابات مطلوبة: {r.needsAnswer.map(a => a.label).join('، ')}</p>}<Coverage value={r.coverage} />
          </button>)}{records?.hasMore && <p className="text-xs text-muted-foreground">تظهر أحدث 30 نتيجة. استخدم فلتر الحالة لتضييق القائمة.</p>}</div>
          <div className={panel}>{record ? <><h2 className="font-semibold">{customerName(record.customer)} · {label(record.status)}</h2>
            {record.pdfUrl && <a href={record.pdfUrl} target="_blank" rel="noreferrer" className="text-primary underline">افتح ملف PDF · الرابط صالح لخمس دقائق</a>}
            <Coverage value={record.coverage} /><Codes values={[...record.reasons, ...record.reviewReasons, ...recordCodes(record.validation?.violations ?? []), ...(record.gate?.problems ?? [])]} />
            <Legend /><h3 className="font-medium">الإيميل</h3><TextSegments value={record.email?.subject} /><TextSegments value={record.email?.body} /><h3 className="font-medium">خطاب التقديم</h3><TextSegments value={record.kit?.cover} />
            {!!record.needsAnswer.length && <p>إجابات مطلوبة: {record.needsAnswer.map(a => a.label).join('، ')}</p>}
            <h3 className="font-medium">اختيارات النموذج</h3><Decisions value={record.model?.decisions} pieces={record.model ?? undefined} /></> : <p className="text-muted-foreground">اختر طلبًا لقراءة ملفه ونصوصه وأسباب المراجعة.</p>}</div></div>
      </section>}
      {tab === 'translations' && <section id="panel-translations" role="tabpanel" aria-labelledby="tab-translations" className="space-y-4">
        <div className="flex items-center justify-between gap-3"><p className="text-sm">ترجمات تنتظر مراجعة بشرية ثنائية اللغة.</p><Button variant="outline" disabled={busy} onClick={() => void work(loadTranslations)}>تحديث</Button></div>
        <div className="flex flex-wrap gap-3">{translations?.items.map(t => <button className="rounded-lg border p-3 text-right text-sm hover:bg-muted" key={`${t.convId}:${t.lang}`} disabled={busy} onClick={() => void work(() => openTranslation(t.convId, t.lang))}>
          <b>{customerName(t.customer)}</b><p>{t.lang === 'ar' ? 'العربية' : 'الإنجليزية'} · {t.clauseCount} عبارة</p><Codes values={t.failedChecks} /></button>)}
          {!translations?.items.length && !busy && <p className="text-muted-foreground">لا توجد ترجمات معلقة.</p>}</div>
        {translations?.hasMore && <p className="text-sm text-muted-foreground">تظهر أحدث 50 ترجمة لكل لغة.</p>}
        {translation && <div className={panel}><h2 className="font-semibold">مراجعة العبارات · {translation.lang === 'en' ? 'الإنجليزية' : 'العربية'}</h2>
          <div className="max-h-[850px] space-y-4 overflow-y-auto">{translation.clauses.map(c => <div key={c.id} className={c.checks.length ? 'rounded-lg border border-red-300 bg-red-50 p-3' : 'rounded-lg border p-3'}>
            <p className="mb-2 text-xs text-muted-foreground">{c.id}</p><div className="grid gap-3 md:grid-cols-2"><div><p className="mb-2 text-xs">الأصل</p><p dir="auto" className="whitespace-pre-wrap break-words text-sm leading-7">{c.source}</p></div>
              <label className="text-xs">الترجمة<textarea dir={translation.lang === 'ar' ? 'rtl' : 'ltr'} className={`${field} mt-2 min-h-24`} maxLength={2000} disabled={busy} value={edits[c.id] ?? c.text} onChange={e => { setEdits(old => ({ ...old, [c.id]: e.target.value })); setDirty(true); }} /></label></div><Codes values={c.checks} />
          </div>)}</div>
          {dirty && <p className="text-sm text-amber-700">التعديلات تحتاج فحصًا قبل الاعتماد.</p>}
          <div className="flex flex-wrap gap-3"><Button variant="outline" disabled={busy || !dirty} onClick={() => void work(() => translationAction('check_translation'))}>افحص التعديلات</Button>
            <Button disabled={busy || dirty || translation.status !== 'pending_review' || translation.clauses.some(c => c.checks.length > 0)} onClick={() => void work(() => translationAction('review_translation', 'approve'))}>اعتمد</Button>
            <Button variant="destructive" disabled={busy || translation.status !== 'pending_review'} onClick={() => void work(() => translationAction('review_translation', 'reject'))}>ارفض</Button></div>
        </div>}
      </section>}
    </>}
  </div>;
}
