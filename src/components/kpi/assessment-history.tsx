'use client';
import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { assessmentTypes, assessmentTypeLabels, type AssessmentInput, type Assessment } from '@/lib/kpi/assessments';
import { Section, DataTable, fmtNumber, fmtDate } from '@/components/ds';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { ProvenanceLabel } from './provenance-label';

export function AssessmentHistory({ cycle, uid, canCreate, disabled, onSaved, onBusyChange }: { cycle: string; uid: string; canCreate: boolean; disabled: boolean; onSaved: () => Promise<void>; onBusyChange: (busy: boolean) => void }) {
  const [attempts, setAttempts] = useState<Assessment[]>([]);
  const [type, setType] = useState<AssessmentInput['type']>('english');
  const [score, setScore] = useState('');
  const [accuracy, setAccuracy] = useState('');
  const [note, setNote] = useState('');
  const [contentVersion, setContentVersion] = useState('manual-v1');
  const [weekKey, setWeekKey] = useState('');
  const [courseId, setCourseId] = useState('');
  const [courses, setCourses] = useState<{ id: string; title: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function request(url: string, body?: unknown) {
    const response = await apiFetch(url, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? 'تعذر تحميل التقييمات');
    return result;
  }
  const historyUrl = '/api/kpi/assessments?cycle=' + encodeURIComponent(cycle) + '&uid=' + encodeURIComponent(uid);
  useEffect(() => {
    let live = true;
    request(historyUrl).then(result => { if (live) setAttempts(result.attempts); }).catch(error => { if (live) setMessage(error.message); });
    return () => { live = false; };
  }, [historyUrl]);
  useEffect(() => {
    if (type !== 'course' || !canCreate) return;
    let live = true;
    request('/api/academy/courses').then(result => { if (live) setCourses(result.courses); }).catch(error => { if (live) setMessage(error.message); });
    return () => { live = false; };
  }, [type, canCreate]);
  async function save() {
    setBusy(true);
    onBusyChange(true);
    setMessage('');
    try {
      await request('/api/kpi/assessments', { uid, type, cycleKey: cycle, score: Number(score), contentVersion, source: 'manual', ...(type === 'typing' && accuracy !== '' ? { accuracy: Number(accuracy) } : {}), ...(type === 'course' ? { courseId } : {}), ...(type === 'platforms' && weekKey ? { weekKey } : {}), ...(note.trim() ? { details: { note: note.trim() } } : {}) });
      setAttempts((await request(historyUrl)).attempts);
      await onSaved();
      setScore('');
      setAccuracy('');
      setNote('');
      setMessage('تم تسجيل محاولة جديدة');
    } catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); onBusyChange(false); }
  }
  return <Section title="التقييمات والمحاولات السابقة">
    {canCreate && <form className="space-y-3" onSubmit={event => { event.preventDefault(); void save(); }}>
      <h3>تسجيل تقييم</h3>
      <fieldset disabled={disabled || busy} className="grid gap-3 md:grid-cols-2">
        <label>النوع<select className="block w-full rounded border border-border bg-surface p-2 text-text" value={type} onChange={event => setType(event.target.value as AssessmentInput['type'])}>{assessmentTypes.filter(value => value !== 'course').map(value => <option key={value} value={value}>{assessmentTypeLabels[value]}</option>)}</select></label>
        <label>{type === 'typing' ? 'كلمات في الدقيقة' : 'الدرجة (0–100)'}<Input required type="number" min="0" max={type === 'typing' ? undefined : 100} step="any" value={score} onChange={event => setScore(event.target.value)} /></label>
        {type === 'typing' && <label>الدقة (0–1، اختياري)<Input type="number" min="0" max="1" step="any" value={accuracy} onChange={event => setAccuracy(event.target.value)} /></label>}
        {type === 'platforms' && <label>بداية الأسبوع (اختياري)<Input type="date" value={weekKey} onChange={event => setWeekKey(event.target.value)} /></label>}
        {type === 'course' && <label>الكورس<select required className="block w-full rounded border border-border bg-surface p-2 text-text" value={courseId} onChange={event => setCourseId(event.target.value)}><option value="">اختاري الكورس</option>{courses.map(course => <option key={course.id} value={course.id}>{course.title}</option>)}</select></label>}
        <label>نسخة المحتوى<Input required maxLength={128} value={contentVersion} onChange={event => setContentVersion(event.target.value)} /></label>
        <label>ملاحظة (اختياري)<Input maxLength={1000} value={note} onChange={event => setNote(event.target.value)} /></label>
      </fieldset>
      {type === 'course' && <p className="text-sm text-text-muted">نتيجة النجاح الحالية للمؤشر تُسجَّل من صفحة الكورسات.</p>}
      <Button disabled={disabled || busy || score === ''} type="submit">تسجيل تقييم</Button>
    </form>}
    {message && <p role="status" className="text-text-muted">{message}</p>}
    <DataTable data={attempts} rowKey={attempt => attempt.id!} columns={[
      { header: 'النوع / الكورس', cell: attempt => assessmentTypeLabels[attempt.type] + (attempt.courseId ? ' — ' + attempt.courseId : '') },
      { header: 'المحاولة', cell: attempt => fmtNumber(attempt.attempt) },
      { header: 'الدرجة', cell: attempt => <>{fmtNumber(attempt.score)}<ProvenanceLabel source={attempt.source === 'manual' ? 'manual' : 'measured'} enteredBy={attempt.gradedBy} enteredAt={String(attempt.gradedAt)} /></> },
      { header: 'الدقة', cell: attempt => attempt.accuracy === undefined ? '—' : fmtNumber(attempt.accuracy * 100, 1) + '%' },
      { header: 'نسخة المحتوى / الأسبوع', cell: attempt => attempt.contentVersion + (attempt.weekKey ? ' — ' + attempt.weekKey : '') },
      { header: 'المُقيّم / الوقت', cell: attempt => attempt.gradedBy + ' — ' + fmtDate(String(attempt.gradedAt)) },
      { header: 'الملاحظة', cell: attempt => typeof attempt.details?.note === 'string' ? attempt.details.note : '—' },
    ]} />
  </Section>;
}
