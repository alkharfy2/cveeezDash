'use client';
import { useState, type Dispatch, type SetStateAction } from 'react';
import { Section, DataTable } from '@/components/ds';
import { TabsContent } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { CAPABILITY_LABELS, ROLE_LABELS } from '@/lib/access/labels';
import { ACTION_CAPABILITIES, PAGE_CAPABILITIES, roleOpens } from '@/lib/access/routes';
import { DAYS_ORDERED, DAY_LABELS_AR, SHIFT_LABELS_AR, type WeekSchedule } from '@/lib/shift-types';
import { apiFetch } from '@/lib/api-client';
export type ProfileAccessState = { presetId: string; grants: string[]; revokes: string[]; services: string[]; isActive: boolean };
type AuditRow = { id: string; timestamp: string | null; actorName?: string; reason?: string; changes?: unknown; before?: unknown; after?: unknown };
type Props = {
  userId: string;
  /** The role picked in the form — the ceiling of what the checkboxes can leave on. */
  role: string;
  access: ProfileAccessState;
  setAccess: Dispatch<SetStateAction<ProfileAccessState>>;
  servicesText: string;
  setServicesText: (value: string) => void;
  shiftSchedule: WeekSchedule;
  setShiftSchedule: Dispatch<SetStateAction<WeekSchedule>>;
};
const capLabel = (cap: string) => CAPABILITY_LABELS[cap] ?? cap;

export function ProfileAccessTabs({ userId, role, access, setAccess, servicesText, setServicesText, shiftSchedule, setShiftSchedule }: Props) {
  const inRole = (cap: string) => roleOpens({ role }, cap);
  const groups = [
    { title: 'التابات والصفحات', caps: PAGE_CAPABILITIES.filter(inRole) },
    { title: 'صلاحيات جوه الصفحات', caps: ACTION_CAPABILITIES.filter(inRole) },
  ];
  const revoked = new Set(access.revokes);
  const setAllowed = (cap: string, allowed: boolean) => setAccess(value => ({
    ...value,
    revokes: allowed ? value.revokes.filter(item => item !== cap) : [...value.revokes.filter(item => item !== cap), cap],
  }));
  // Older saves (two lists, منح + سحب): a key ticked in both — the take-away won — or a grant beyond
  // the role, which never opened a tab. The next save keeps the take-aways only.
  const bothWays = access.grants.filter(cap => revoked.has(cap));
  const outsideRole = access.grants.filter(cap => !inRole(cap));
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [auditError, setAuditError] = useState('');
  const [auditLoading, setAuditLoading] = useState(false);
  async function loadAudit() {
    setAuditLoading(true);
    try {
      const response = await apiFetch('/api/admin/users/' + encodeURIComponent(userId) + '/audit');
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setAudit(data.records);
      setAuditError('');
    } catch (error) {
      setAuditError((error as Error).message);
    } finally {
      setAuditLoading(false);
    }
  }
  return <>
    <TabsContent value="permissions">
      <Section title="الصلاحيات">
        <p className="text-sm text-text-muted">
          الموظف بيشوف اللي دوره ({ROLE_LABELS[role] ?? role}) بيفتحه، وتقدر تشيل منه أي حاجة: التاب يختفي من القائمة والصفحة تتقفل لو اتفتحت بلينك. عشان تديله صفحات أكتر من دوره غيّر الدور.
        </p>
        {(bothWays.length > 0 || outsideRole.length > 0 || access.presetId) && <div role="note" className="space-y-1 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm text-text">
          {bothWays.length > 0 && <p>متعلّم عليها في المنح والسحب مع بعض، والسحب هو اللي كان شغال (فهي ظاهرة تحت مقفولة): {bothWays.map(capLabel).join('، ')}.</p>}
          {outsideRole.length > 0 && <p>ممنوحة قبل كده بره الدور ومكانتش بتفتح تاب، وهتتمسح مع الحفظ: {outsideRole.map(capLabel).join('، ')}.</p>}
          {access.presetId && <p>كان متحدد له قالب «{ROLE_LABELS[access.presetId] ?? access.presetId}»، وهيرجع لصلاحيات دوره مع الحفظ.</p>}
        </div>}
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => setAccess(value => ({ ...value, revokes: [...new Set([...value.revokes, ...groups[0].caps])] }))}>إخفاء كل التابات</Button>
          <Button type="button" variant="outline" size="sm" onClick={() => setAccess(value => ({ ...value, revokes: [] }))}>رجوع لصلاحيات الدور كاملة</Button>
        </div>
        {groups.map(group => group.caps.length > 0 && <fieldset key={group.title} className="space-y-2 rounded-lg border border-border bg-surface/50 p-3">
          <legend className="px-1 text-sm font-semibold text-text">{group.title} <span className="font-normal text-text-muted">(<bdi className="tabular-nums">{group.caps.filter(cap => !revoked.has(cap)).length}/{group.caps.length}</bdi>)</span></legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {group.caps.map(cap => <label key={cap} className="flex items-center gap-2">
              <input type="checkbox" checked={!revoked.has(cap)} onChange={event => setAllowed(cap, event.target.checked)} />
              {capLabel(cap)}
            </label>)}
          </div>
        </fieldset>)}
        {revoked.has('dashboard.view') && <p className="text-xs text-text-muted">من غير «لوحة التحكم»: لو مطلوب منه حضور، الرئيسية بتبقى «تسجيل الحضور» بس.</p>}
      </Section>
    </TabsContent>
    <TabsContent value="shift">
      <Section title="تعيين الشيفتات">
        {DAYS_ORDERED.map(day => <fieldset key={day} className="space-y-2 rounded-lg border border-border bg-surface/50 p-3">
          <legend className="px-1 text-sm font-semibold text-text">{DAY_LABELS_AR[day]}</legend>
          {(['morning', 'evening', 'night'] as const).map(shift => <label className="ms-3" key={shift}>
            <input type="checkbox" checked={shiftSchedule[day]?.[shift] === true} onChange={event => setShiftSchedule(value => ({
              ...value,
              [day]: { ...value[day], [shift]: event.target.checked },
            }))} />
            {SHIFT_LABELS_AR[shift]}
          </label>)}
        </fieldset>)}
      </Section>
    </TabsContent>
    <TabsContent value="services">
      <Section title="خدمات المصمم">
        <Label>الخدمات (افصل بفاصلة)
          <Input className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary" value={servicesText} onChange={event => setServicesText(event.target.value)} />
        </Label>
      </Section>
    </TabsContent>
    <TabsContent value="audit">
      <Section title="سجل التعديلات">
        <Button type="button" disabled={auditLoading} onClick={() => void loadAudit()}>تحميل السجل</Button>
        {auditError && <p role="alert">{auditError}</p>}
        <DataTable data={audit} loading={auditLoading} rowKey={row => row.id} columns={[
          { header: 'الوقت', cell: row => row.timestamp ? <bdi className="tabular-nums">{new Date(row.timestamp).toLocaleString('ar-EG-u-nu-latn')}</bdi> : '—' },
          { header: 'المسؤول', cell: row => row.actorName || '—' },
          { header: 'السبب', cell: row => row.reason || '—' },
          { header: 'التغييرات', cell: row => <pre className="whitespace-pre-wrap text-xs bg-surface/50 p-2 rounded border border-border">{JSON.stringify(row.changes || { before: row.before, after: row.after }, null, 2)}</pre> },
        ]} />
      </Section>
    </TabsContent>
  </>;
}
