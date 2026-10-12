'use client';
import { Section, fmtNumber, fmtMoney, fmtDuration } from '@/components/ds';
import type { PrivatePerformance } from '@/lib/kpi/performance';
import { nextYmd } from '@/lib/kpi/cycle';
import { businessYmd } from '@/lib/tz';
import { cn } from '@/lib/utils';
import { ProvenanceLabel } from './provenance-label';
export const formatMetric = (value: number | null) => value === null ? '—' : fmtNumber(value);
/** Short seconds read as seconds; anything longer as «36:55 د» — «2,215» seconds tells nobody anything. */
export const fmtSeconds = (value: number | null) => value === null ? '—' : value < 120 ? fmtNumber(value) + ' ث' : fmtDuration(value);
type Row = PrivatePerformance['scorecard']['rows'][number];
const PERCENT_IDS = [8, 9, 13];
function rowValue(r: Row, value: number, format: typeof formatMetric) {
  return r.id === 1 ? fmtMoney(value) : PERCENT_IDS.includes(r.id) ? fmtNumber(value * 100, 1) + '٪' : r.id === 6 ? fmtSeconds(value) : r.id === 7 ? format(value) + ' د' : format(value);
}
export const achievementTone = (pct: number) => pct >= 100 ? 'success' as const : pct >= 75 ? 'info' as const : pct >= 50 ? 'warning' as const : 'danger' as const;
const BAR = { success: 'bg-success', info: 'bg-info', warning: 'bg-warning', danger: 'bg-danger' };
const TEXT = { success: 'text-success', info: 'text-info', warning: 'text-warning', danger: 'text-danger' };
const shortYmd = (ymd: string) => Number(ymd.slice(8, 10)) + '/' + Number(ymd.slice(5, 7));
export function PerformanceDetails({ data, format = formatMetric }: { format?: typeof formatMetric; data: Pick<PrivatePerformance, 'weekly' | 'scorecard'> }) {
  const measured = data.scorecard.rows.filter(r => r.achievement !== null);
  const missing = data.scorecard.rows.filter(r => r.achievement === null);
  const today = businessYmd();
  // Weeks that haven't started yet are all zeros — they read as a collapse, not as «not yet».
  const weeks = data.weekly.filter(w => w.startYmd <= today);
  const th = 'whitespace-nowrap px-2 py-2 text-start text-xs font-medium text-text-muted';
  const td = 'whitespace-nowrap px-2 py-2.5 text-start';
  return <>
    <Section title="تفاصيل التقييم">
      {measured.length ? <ul className="space-y-4">
        {measured.map(r => {
          const pct = Math.round(r.achievement! * 100);
          const tone = achievementTone(pct);
          return <li key={r.id} className="space-y-1.5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <span className="font-medium">{r.name} <span className="text-xs font-normal text-text-muted">· وزنه {fmtNumber(r.weight)}٪</span></span>
              <span className="text-sm">
                <bdi className="font-semibold">{r.value === null ? '—' : rowValue(r, r.value, format)}</bdi>
                <span className="text-text-muted"> · الهدف <bdi>{rowValue(r, r.target, format)}</bdi></span>
                <ProvenanceLabel {...r} />
              </span>
            </div>
            <div className="flex items-center gap-3">
              <div className="h-2 flex-1 overflow-hidden rounded-full bg-surface-muted" role="progressbar" aria-label={'إنجاز ' + r.name} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                <div className={cn('h-full rounded-full', BAR[tone])} style={{ width: Math.min(100, pct) + '%' }} />
              </div>
              <bdi className={cn('w-12 shrink-0 text-end text-sm font-bold tabular-nums', TEXT[tone])}>{fmtNumber(pct)}٪</bdi>
            </div>
          </li>;
        })}
      </ul> : <p className="text-sm text-text-muted">لسه مفيش مؤشر متقاس في الدورة دي.</p>}
      {!!missing.length && <p className="rounded-lg bg-surface-muted/60 p-3 text-sm text-text-muted">
        لسه مش متقاسة ومش داخلة في الدرجة: {missing.map(r => r.name).join('، ')}
      </p>}
      <p className="text-xs text-text-muted">الإنجاز = القيمة ÷ الهدف، وليه سقف لكل مؤشر. أول رد: لحد 80 ثانية 100٪، لحد 100 ثانية 75٪، لحد 120 ثانية 50٪، وأكتر من كده صفر.</p>
    </Section>
    <Section title="التطور أسبوع بأسبوع">
      {/* Phones: one card per week — seven columns don't fit 360px and a sideways-scrolling table reads as cut off. */}
      {!!weeks.length && <ul className="space-y-2 sm:hidden">
        {weeks.map(w => <li key={w.startYmd} className="rounded-lg border border-border p-3">
          <p className="mb-2 font-semibold">
            <bdi>{shortYmd(w.startYmd)} – {shortYmd(nextYmd(w.endYmdExclusive, -1))}</bdi>
            {today < w.endYmdExclusive && <span className="ms-1.5 rounded-full bg-info/10 px-1.5 text-[11px] font-normal text-info">جاري</span>}
          </p>
          <dl className="keep-grid grid grid-cols-3 gap-x-2 gap-y-2 text-sm tabular-nums">
            {([['أول رد', fmtSeconds(w.meanSec)], ['الوسيط', fmtSeconds(w.medianSec)], ['نشاط (د)', format(w.activeMinutes)], ['عملاء', format(w.distinctCustomers)], ['تأخير الرد', format(w.replyDelayMinutes) + ' د'], ['تأخير البداية', format(w.lateStartMinutes) + ' د']] as const).map(([label, value]) => <div key={label}>
              <dt className="text-[11px] text-text-muted">{label}</dt>
              <dd className="font-medium"><bdi>{value}</bdi></dd>
            </div>)}
          </dl>
        </li>)}
      </ul>}
      {weeks.length ? <div className="-mx-2 hidden overflow-x-auto sm:block">
        <table className="w-full text-sm tabular-nums">
          <thead>
            <tr className="border-b border-border">
              <th scope="col" className={th}>الأسبوع</th>
              <th scope="col" className={th}>أول رد</th>
              <th scope="col" className={th}>الوسيط</th>
              <th scope="col" className={th}>نشاط (د)</th>
              <th scope="col" className={th}>عملاء</th>
              <th scope="col" className={th}>تأخير الرد (د)</th>
              <th scope="col" className={th}>تأخير البداية (د)</th>
            </tr>
          </thead>
          <tbody>
            {weeks.map(w => <tr key={w.startYmd} className="border-b border-border/60 last:border-0">
              <td className={cn(td, 'font-medium')}>
                <bdi>{shortYmd(w.startYmd)} – {shortYmd(nextYmd(w.endYmdExclusive, -1))}</bdi>
                {today < w.endYmdExclusive && <span className="ms-1.5 rounded-full bg-info/10 px-1.5 text-[11px] text-info">جاري</span>}
              </td>
              <td className={td}>{fmtSeconds(w.meanSec)}</td>
              <td className={td}>{fmtSeconds(w.medianSec)}</td>
              <td className={cn(td, 'font-semibold')}>{format(w.activeMinutes)}</td>
              <td className={td}>{format(w.distinctCustomers)}</td>
              <td className={td}>{format(w.replyDelayMinutes)}</td>
              <td className={td}>{format(w.lateStartMinutes)}</td>
            </tr>)}
          </tbody>
        </table>
      </div> : <p className="text-sm text-text-muted">الدورة لسه مابدأتش.</p>}
    </Section>
  </>;
}
