'use client';
import { cycleBounds } from '@/lib/kpi/cycle';
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from '@/components/ui/alert-dialog';
import { Unauthorized } from '@/components/ds/unauthorized';
import { can } from '@/lib/access/capabilities';
import { PageHeader, Section, FilterBar, DataTable, StatusBadge, fmtNumber, fmtMoney } from '@/components/ds';
import { useEffect, useState } from 'react';
import { useUser } from '@/firebase';
import { apiFetch } from '@/lib/api-client';
import type { statementSources } from '@/lib/kpi/server/scorecard-sources';
import type { ManualInput } from '@/lib/kpi/manual';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ProvenanceLabel } from '@/components/kpi/provenance-label';
import { AssessmentHistory } from '@/components/kpi/assessment-history';
type Statement = Awaited<ReturnType<typeof statementSources>>;
const fields: [keyof ManualInput, string][] = [
  ['baseSalary', 'الأساسي (افتراضي 3000)'],
  ['pmTargetPerDay', 'هدف برومبت ماستر اليومي (2 أو 4، افتراضي 2)'],
  ['approvedLeaveDays', 'أيام الإجازة المعتمدة (فارغ = الحضور)'],
  ['quality', 'الجودة (0–1)'],
  ['courses', 'الكورسات الناجحة'],
  ['english', 'الإنجليزي (0–100)'],
  ['typing', 'كلمات الكتابة في الدقيقة'],
  ['platformTests', 'اختبارات المنصات (0–1)'],
];
export default function StatementPage() {
  const { user } = useUser();
  const [cycleState, setCycleState] = useState('loading');
  const [versions, setVersions] = useState<{ id: string; effectiveFrom: string; reason: string; dictionary: { missingInputs: string } }[]>([]);
  const [lockDialog, setLockDialog] = useState(false);
  const [reopenReason, setReopenReason] = useState('');
  const [cycle, setCycle] = useState('2026-10');
  const [uid, setUid] = useState('');
  const [roster, setRoster] = useState<{ uid: string; name: string; payrollPolicyVersion: number | null; isActive?: boolean }[]>([]);
  const [statements, setStatements] = useState<Statement[]>([]);
  const [data, setData] = useState<Statement | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  async function request(url: string, body?: unknown) {
    const r = await apiFetch(url, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const result = await r.json();
    if (!r.ok) {
      throw new Error(result.error ?? 'تعذر تحميل الكشف');
    }
    return result;
  }
  useEffect(() => {
    if (!can(user, 'kpi.statement')) {
      return;
    }
    let live = true;
    setData(null);
    setUid('');
    setCycleState('loading');
    Promise.all([request('/api/kpi/statement?cycle=' + encodeURIComponent(cycle)), request('/api/kpi/cycle-lock?cycle=' + encodeURIComponent(cycle)), request('/api/kpi/policy-versions')]).then(([r, state, policies]) => {
      if (live) { setCycleState(state.state); setVersions(policies.versions); }
      if (live) {
        setRoster(r.moderators);
        setStatements(r.statements);
      }
    }).catch(e => {
      if (live) {
        setMessage(e.message);
      }
    });
    return () => {
      live = false;
    };
  }, [cycle, user]);
  async function load(refresh = false) {
    const cached = refresh ? undefined : statements.find(s => s.uid === uid && s.cycle === cycle);
    const result: Statement = cached ?? await request('/api/kpi/statement?cycle=' + encodeURIComponent(cycle) + '&uid=' + encodeURIComponent(uid));
    setData(result);
    setStatements(previous => [...previous.filter(s => s.uid !== result.uid || s.cycle !== result.cycle), result]);
    setValues(Object.fromEntries(fields.map(([key]) => [key, String(result.manual[key] ?? '')])));
  }
  async function act(action: 'load' | 'save' | 'approve') {
    setBusy(true);
    setMessage('');
    try {
      if (action === 'save') {
        await request('/api/kpi/manual', { cycle, uid, values: Object.fromEntries(Object.entries(values).filter(([key, value]) => value !== String(data?.manual[key as keyof ManualInput] ?? '')).map(([key, value]) => [key, value === '' ? null : Number(value)])) });
      }
      if (action === 'approve') {
        const draft = await request('/api/kpi/statement', { cycle, uid });
        const result = await request('/api/kpi/statement/approve', { cycleKey: cycle, uid, versionId: draft.versionId });
        setMessage('تم اعتماد المرتب: ' + result.versionId + (result.missing.length ? ' — المبلغ النهائي غير مكتمل' : ''));
      }
      await load(action !== 'load');
    }
    catch (e) {
      setMessage((e as Error).message);
    }
    finally {
      setBusy(false);
    }
  }
  async function cycleAction(action: 'close' | 'reopen') {
    setBusy(true); setMessage('');
    try {
      const state = await request('/api/kpi/cycle-lock', { cycle, action, ...(action === 'reopen' ? { reason: reopenReason } : {}) });
      setCycleState(state.state); setData(null); setUid(''); setReopenReason('');
      const result = await request('/api/kpi/statement?cycle=' + encodeURIComponent(cycle));
      setRoster(result.moderators); setStatements(result.statements);
      setMessage(action === 'close' ? 'تم قفل الدورة وحفظ نسخة ثابتة' : 'تمت إعادة الفتح مع حفظ النسخة السابقة');
    } catch (e) { setMessage((e as Error).message); }
    finally { setBusy(false); }
  }
  if (!can(user, 'kpi.statement')) {
    return <Unauthorized />;
  }
  return <div data-ds-redesign dir="rtl" className="space-y-4 text-text tabular-nums">
    <PageHeader title="كشف المؤشرات والمرتب — معاينة" />
    <p>الاعتماد يسجل مرتب السياسة 4 في المحاسبة لشهر بداية الدورة. المصادر الناقصة تمنع الاعتماد.</p>
    {roster.some(m => m.isActive !== false && m.payrollPolicyVersion !== 4) && <p role="alert" className="rounded border border-warning bg-surface p-3 text-warning">لسه على النظام القديم — الخصومات القديمة شغالة لهم: {roster.filter(m => m.isActive !== false && m.payrollPolicyVersion !== 4).map(m => m.name).join('، ')}</p>}
    <FilterBar>
    <label>الدورة<Input disabled={busy} type="month" min="2026-10" value={cycle} onChange={e => setCycle(e.target.value)} /></label>
    <select disabled={busy} aria-label="الموظفة" className="h-9 rounded-lg border border-border bg-surface px-3 text-sm text-text" value={uid} onChange={e => {
      setUid(e.target.value);
      setData(null);
    }}>
      <option value="">اختاري الموظفة</option>
      {[...roster].sort((a, b) => Number(b.isActive !== false) - Number(a.isActive !== false)).map(m => <option key={m.uid} value={m.uid}>{m.name}{m.isActive === false ? ' (معطّلة)' : ''}</option>)}
    </select>
    <Button disabled={busy || !uid} onClick={() => act('load')}>عرض الكشف</Button>
    </FilterBar>
    <Section title="الدورة وإصدارات سياسة المؤشرات">
      <p>حالة الدورة: {cycleState === 'closed' ? 'مقفولة — القيم ثابتة' : cycleState === 'closing' ? 'جارٍ القفل' : cycleState === 'open' ? 'مفتوحة' : 'جارٍ التحميل'}</p>
      {user?.role === 'admin' && <>
        <Button disabled={busy || cycleState !== 'open' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(cycle) || cycle < '2026-10' || Date.now() < cycleBounds(cycle).endMs} onClick={() => setLockDialog(true)}>قفل الدورة</Button>
        {['closed', 'closing'].includes(cycleState) && <label>سبب إعادة الفتح<Input disabled={busy} value={reopenReason} onChange={e => setReopenReason(e.target.value)} /><Button disabled={busy || !reopenReason.trim()} onClick={() => cycleAction('reopen')}>إعادة فتح الدورة</Button></label>}
      </>}
      <p>السياسة الفعالة في الكشف: <bdi>{data?.policyVersionId ?? 'اختاري موظفة'}</bdi></p>
      <p>من غير إصدار محفوظ، يظل القاموس الحالي والمدخلات الناقصة موزعة على الأوزان المتاحة. الإصدارات للعرض فقط هنا.</p>
      {versions.length === 0 ? <p>لا توجد إصدارات محفوظة — القاموس الحالي</p> : <DataTable rowKey={v => v.id} data={versions} columns={[
        { header: 'الإصدار', cell: v => <bdi>{v.id}</bdi> }, { header: 'يسري من', cell: v => <bdi>{v.effectiveFrom}</bdi> },
        { header: 'الناقص', cell: v => v.dictionary.missingInputs === 'zero' ? 'صفر مثل الإكسل' : 'توزيع على المتاح' }, { header: 'السبب', cell: v => v.reason },
      ]} />}
    </Section>
    <AlertDialog open={lockDialog} onOpenChange={setLockDialog}><AlertDialogContent dir="rtl">
      <AlertDialogHeader><AlertDialogTitle>تأكيد قفل الدورة</AlertDialogTitle><AlertDialogDescription>سيتم حفظ المدخلات ومصادرها والسياسة والدرجات والترتيب لكل موظفة، ومنع تعديل المدخلات والتقييمات. إعادة الفتح تحتاج سببًا مسجلًا وتحفظ النسخة السابقة.</AlertDialogDescription></AlertDialogHeader>
      <AlertDialogFooter><AlertDialogCancel>رجوع</AlertDialogCancel><AlertDialogAction onClick={() => cycleAction('close')}>تأكيد قفل الدورة</AlertDialogAction></AlertDialogFooter>
    </AlertDialogContent></AlertDialog>
    {message && <p role="status">{message}</p>}
    {data && <>
      <Section title={data.name}>
      <div className="grid gap-3 md:grid-cols-2">
        {fields.map(([key, label]) => <label key={key}>{label} — {data.manual[key] == null ? 'غير مدخل' : 'يدوي'}<Input disabled={busy || cycleState !== 'open' || user?.role !== 'admin'} type="number" step="any" value={values[key] ?? ''} onChange={e => { setValues(v => ({ ...v, [key]: e.target.value })); }} /></label>)}
      </div>
      <Button disabled={busy || cycleState !== 'open' || user?.role !== 'admin'} onClick={() => act('save')}>حفظ المدخلات وإعادة الحساب</Button>
      {Object.entries(data.settings).map(([key, v]) => <p key={key}>{key}: {fmtNumber(v.value)}<ProvenanceLabel {...v} /></p>)}
      <p>الدرجة: {data.kpi.score === null ? 'N/A' : fmtNumber(data.kpi.score)} — {data.kpi.rating}</p>
      <DataTable rowKey={r => r.id} data={data.kpi.rows} columns={[
        { header: 'المؤشر', cell: r => r.name },
        { header: 'القيمة', cell: r => <>{r.value === null ? '—' : r.id === 1 ? fmtMoney(r.value) : [8, 9, 13].includes(r.id) ? fmtNumber(r.value * 100, 1) + '%' : fmtNumber(r.value)}<ProvenanceLabel {...r} /></> },
        { header: 'الهدف', cell: r => r.id === 1 ? fmtMoney(r.target) : [8, 9, 13].includes(r.id) ? fmtNumber(r.target * 100, 1) + '%' : fmtNumber(r.target) },
        { header: 'الوزن', cell: r => fmtNumber(r.weight) },
        { header: 'الإنجاز', cell: r => r.achievement === null ? 'N/A' : fmtNumber(r.achievement * 100, 1) + '%' },
      ]} />
      <h2>تفصيل المرتب</h2>
      {Object.entries(data.payroll).map(([key, value]) => <p key={key}>{key}: {Array.isArray(value) ? value.join('، ') : typeof value === 'number' ? ['lateMinutes', 'timeDeductionDays', 'absenceDeductionDays'].includes(key) ? fmtNumber(value) : fmtMoney(value) : String(value)}</p>)}
      {Object.entries(data.sources).map(([key, value]) => <p key={key}>{key}: {typeof value === 'number' ? fmtNumber(value) : value}</p>)}
      <h2>البيعات للمراجعة</h2>
      <DataTable rowKey={r => r.source + "/" + r.id} rowClassName={r => r.flags.length ? "bg-warning/10" : ""} data={data.sales} columns={[
        { header: 'المصدر / المعرف', cell: r => r.source + '/' + r.id },
        { header: 'العميل', cell: r => r.customer },
        { header: 'المبلغ', cell: r => <><bdi>{fmtMoney(r.amount)}</bdi>{!r.counted && ' — مستبعد من الإجمالي'}</> },
        { header: 'علامات المراجعة', cell: r => <StatusBadge label={r.flags.join('، ') || '—'} variant={r.flags.length ? 'warning' : 'default'} /> },
      ]} />
      <Button disabled={busy || !['open', 'closed'].includes(cycleState) || !can(user, 'kpi.statement.approve') || data.payroll.missing.length > 0 || roster.find(m => m.uid === uid)?.payrollPolicyVersion !== 4 || data.cycle !== cycle || data.uid !== uid || Object.entries(values).some(([k, v]) => v !== String(data.manual[k as keyof ManualInput] ?? ''))} onClick={() => act('approve')}>اعتماد نسخة الكشف</Button>
      </Section>
      <AssessmentHistory key={data.cycle + '__' + data.uid} cycle={data.cycle} uid={data.uid} canCreate={user?.role === 'admin' && cycleState === 'open'} disabled={busy || data.cycle !== cycle || data.uid !== uid} onSaved={() => load(true)} onBusyChange={setBusy} />
    </>}
  </div>;
}
