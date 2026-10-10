'use client';
import { useState, type Dispatch, type SetStateAction } from 'react';
import { Section, DataTable } from '@/components/ds';
import { TabsContent } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { CAPABILITIES, LEGACY_ROLES } from '@/lib/access/capabilities';
import { CAPABILITY_LABELS, ROLE_LABELS } from '@/lib/access/labels';
import { DAYS_ORDERED, DAY_LABELS_AR, SHIFT_LABELS_AR, type WeekSchedule } from '@/lib/shift-types';
import { apiFetch } from '@/lib/api-client';
export type ProfileAccessState = { presetId: string; grants: string[]; revokes: string[]; services: string[]; isActive: boolean };
type AuditRow = { id: string; timestamp: string | null; actorName?: string; reason?: string; changes?: unknown; before?: unknown; after?: unknown };
type Props = {
  userId: string;
  access: ProfileAccessState;
  setAccess: Dispatch<SetStateAction<ProfileAccessState>>;
  servicesText: string;
  setServicesText: (value: string) => void;
  shiftSchedule: WeekSchedule;
  setShiftSchedule: Dispatch<SetStateAction<WeekSchedule>>;
};
export function ProfileAccessTabs({ userId, access, setAccess, servicesText, setServicesText, shiftSchedule, setShiftSchedule }: Props) {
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
        <Label>قالب الصلاحيات
          <select className="block rounded border border-border bg-surface p-2" value={access.presetId} onChange={event => setAccess(value => ({ ...value, presetId: event.target.value }))}>
            <option value="">حسب الدور الحالي</option>
            {LEGACY_ROLES.map(role => <option key={role} value={role}>{ROLE_LABELS[role]}</option>)}
          </select>
        </Label>
        {(['grants', 'revokes'] as const).map(key => <fieldset key={key} className="space-y-2 rounded-lg border border-border bg-surface/50 p-3">
          <legend className="px-1 text-sm font-semibold text-text">{key === 'grants' ? 'منح الصلاحيات' : 'سحب الصلاحيات'}</legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {CAPABILITIES.map(cap => <label key={cap} className="flex gap-2">
              <input type="checkbox" checked={access[key].includes(cap)} onChange={event => setAccess(value => ({
                ...value,
                [key]: event.target.checked ? [...value[key], cap] : value[key].filter(item => item !== cap),
              }))} />
              {CAPABILITY_LABELS[cap]}
            </label>)}
          </div>
        </fieldset>)}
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
