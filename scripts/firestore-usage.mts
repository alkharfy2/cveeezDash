/**
 * قراءات Firestore الحقيقية (من Google Cloud Monitoring) + توزيعها على الصفحات (من عدّاد القراءات).
 *
 *   npx tsx scripts/firestore-usage.mts                      # آخر 14 يوم + عدّاد النهارده
 *   npx tsx scripts/firestore-usage.mts --days 30 --hours 24 # + آخر 24 ساعة ساعة بساعة
 *   npx tsx scripts/firestore-usage.mts --meter 2026-10-13   # عدّاد يوم معيّن (بتوقيت القاهرة)
 *
 * قراءة فقط. حساب الخدمة (FIREBASE_* من .env.production.local) محتاج roles/monitoring.viewer
 * — اتدّى في 13 أكتوبر 2026. التكلفة: مستند واحد من ops_read_meter.
 * السعر: الداتا بيز في nam5 (Standard) ≈ 0.06$ لكل 100 ألف قراءة بعد 50 ألف مجانية يوميًا
 * (اليوم المجاني بيتقفل على نص الليل بتوقيت المحيط الهادي).
 */
import nextEnv from '@next/env';
nextEnv.loadEnvConfig(process.cwd(), false, { info: () => {}, error: console.error });
import { GoogleAuth } from 'google-auth-library';
import { cert, initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf('--' + name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const DAYS = Number(arg('days', '14'));
const HOURS = Number(arg('hours', '0'));
const PRICE_PER_READ = 0.06 / 100_000;
const FREE_READS = 50_000;
const ymdIn = (tz: string, ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
const METER_DAY = arg('meter', ymdIn('Africa/Cairo', Date.now()));

const projectId = process.env.FIREBASE_PROJECT_ID!;
const credentials = {
  client_email: process.env.FIREBASE_CLIENT_EMAIL!,
  private_key: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n').replace(/^["']|["']$/g, ''),
};

// ── Cloud Monitoring: hourly sums, folded into Pacific days ──────────────────
const client = await new GoogleAuth({ credentials, scopes: ['https://www.googleapis.com/auth/monitoring.read'] }).getClient();
async function hourly(metric: string): Promise<Array<{ end: string; value: number; type: string }>> {
  const out: Array<{ end: string; value: number; type: string }> = [];
  const end = new Date(), start = new Date(end.getTime() - DAYS * 86400e3);
  let pageToken = '';
  do {
    const p = new URLSearchParams({
      filter: `metric.type="${metric}"`, 'interval.startTime': start.toISOString(), 'interval.endTime': end.toISOString(),
      'aggregation.alignmentPeriod': '3600s', 'aggregation.perSeriesAligner': 'ALIGN_SUM', 'aggregation.crossSeriesReducer': 'REDUCE_SUM',
    });
    p.append('aggregation.groupByFields', 'metric.label.type');
    if (pageToken) p.set('pageToken', pageToken);
    const { data } = await client.request<{ timeSeries?: Array<{ metric: { labels?: Record<string, string> }; points: Array<{ interval: { endTime: string }; value: { int64Value?: string; doubleValue?: number } }> }>; nextPageToken?: string }>({
      url: `https://monitoring.googleapis.com/v3/projects/${projectId}/timeSeries?${p}`,
    });
    for (const s of data.timeSeries ?? []) for (const pt of s.points) {
      out.push({ end: pt.interval.endTime, value: Number(pt.value.int64Value ?? pt.value.doubleValue ?? 0), type: s.metric.labels?.type ?? '' });
    }
    pageToken = data.nextPageToken ?? '';
  } while (pageToken);
  return out;
}
const [reads, writes] = await Promise.all([
  hourly('firestore.googleapis.com/document/read_count'),
  hourly('firestore.googleapis.com/document/write_count'),
]);
const days = new Map<string, { reads: number; writes: number; notFound: number }>();
const day = (k: string) => days.get(k) ?? days.set(k, { reads: 0, writes: 0, notFound: 0 }).get(k)!;
for (const r of reads) {
  const d = day(ymdIn('America/Los_Angeles', Date.parse(r.end)));
  d.reads += r.value;
  if (r.type === 'NOT_FOUND') d.notFound += r.value;
}
for (const w of writes) day(ymdIn('America/Los_Angeles', Date.parse(w.end))).writes += w.value;
console.log(`\n## Firestore reads per day (Pacific day; free ${FREE_READS.toLocaleString('en-US')} reads)\n`);
console.log('| day | reads | of which missing docs | writes | est. cost |\n|---|---:|---:|---:|---:|');
let billable = 0, counted = 0;
for (const [k, d] of [...days].sort()) {
  const cost = Math.max(0, d.reads - FREE_READS) * PRICE_PER_READ;
  console.log(`| ${k} | ${d.reads.toLocaleString('en-US')} | ${d.notFound.toLocaleString('en-US')} | ${d.writes.toLocaleString('en-US')} | $${cost.toFixed(2)} |`);
  if (k !== ymdIn('America/Los_Angeles', Date.now())) { billable += Math.max(0, d.reads - FREE_READS); counted++; }
}
if (counted) console.log(`\nfull days: ${counted} — avg ${Math.round([...days].filter(([k]) => k !== ymdIn('America/Los_Angeles', Date.now())).reduce((s, [, d]) => s + d.reads, 0) / counted).toLocaleString('en-US')} reads/day — ≈ $${(billable / counted * 30 * PRICE_PER_READ).toFixed(2)} per 30 days at this pace`);

if (HOURS > 0) {
  const byHour = new Map<string, number>();
  for (const r of reads) if (Date.parse(r.end) >= Date.now() - HOURS * 3600e3) byHour.set(r.end, (byHour.get(r.end) ?? 0) + r.value);
  const label = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', day: '2-digit', month: '2-digit', hour: '2-digit', hour12: false });
  console.log(`\n## last ${HOURS} hours (Cairo, hour ending)\n`);
  for (const [end, v] of [...byHour].sort()) console.log(label.format(Date.parse(end)).padEnd(12), v.toLocaleString('en-US').padStart(9));
}

// ── Read meter: which route/page made them ───────────────────────────────────
if (!getApps().length) initializeApp({ credential: cert({ projectId, clientEmail: credentials.client_email, privateKey: credentials.private_key }) });
const snap = await getFirestore().collection('ops_read_meter').doc(METER_DAY).get();
console.log(`\n## read meter ${METER_DAY} (Cairo day; flushed every 3 min)\n`);
if (!snap.exists) console.log('no meter data for that day');
else {
  const data = snap.data()!;
  const rows = Object.entries((data.reads ?? {}) as Record<string, number>).map(([k, v]) => ({ k, v: Number(v), c: Number(data.calls?.[k] ?? 0) }));
  const bySource = new Map<string, number>();
  for (const r of rows) bySource.set(r.k.split('|')[0], (bySource.get(r.k.split('|')[0]) ?? 0) + r.v);
  const total = Number(data.total) || 1;
  console.log(`total ${Number(data.total).toLocaleString('en-US')} — top sources:`);
  for (const [s, v] of [...bySource].sort((a, b) => b[1] - a[1]).slice(0, 20)) console.log(`${v.toLocaleString('en-US').padStart(9)}  ${(v / total * 100).toFixed(1).padStart(5)}%  ${s}`);
  console.log('\ntop rows (source|collection|kind — reads / calls):');
  for (const r of rows.sort((a, b) => b.v - a.v).slice(0, 25)) console.log(`${r.v.toLocaleString('en-US').padStart(9)} ${String(r.c).padStart(6)}  ${r.k}`);
}
process.exitCode = 0;
