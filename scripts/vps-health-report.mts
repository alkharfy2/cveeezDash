/**
 * تقرير صحة يومي للداشبورد على السيرفر — آخر 24 ساعة مقابل الـ24 اللي قبلها.
 *
 *   npx tsx scripts/vps-health-report.mts            # يطبع Markdown ويحفظه في probe-shots/health/
 *   npx tsx scripts/vps-health-report.mts --hours 48 # نافذة مختلفة
 *
 * المصادر:
 *  - السيرفر عبر SSH (مفتاح ~/.ssh/mazboot_waha): الحاوية، الذاكرة/القرص، لوج الكرون،
 *    access log بتاع Caddy (الويب هوكات + 5xx + زمن الاستجابة)، لوج التطبيق، fail2ban.
 *  - Firestore (Admin SDK من .env.production.local): الوارد/الصادر لكل قناة، ردود الـAI،
 *    المتابعات، محادثات جديدة (منها بدون رقم)، مهام، بيعات، دفعات، تصعيدات،
 *    وزمن أول رد على العميل (وسيط).
 *
 * قراءة فقط. التكلفة: ~10k قراءة Firestore لكل تشغيلة (رسايل يومين) — مرة في اليوم.
 * الأعلام الحمرا في الآخر هي اللي تستاهل نظرة؛ الباقي أرقام للمقارنة عبر الأيام.
 */
import nextEnv from '@next/env';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
nextEnv.loadEnvConfig(process.cwd(), false, { info: () => {}, error: console.error });
import { cert, initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

const HOURS = Number(process.argv[process.argv.indexOf('--hours') + 1]) || 24;
const HOST = process.env.VPS_HOST || 'root@169.58.4.4';
const KEY = process.env.VPS_KEY || join(homedir(), '.ssh', 'mazboot_waha');
const now = Date.now();
const W = HOURS * 3600 * 1000;
const cur = { from: now - W, to: now }, prev = { from: now - 2 * W, to: now - W };
const iso = (ms: number) => new Date(ms).toISOString();

// ───────────────────────────── server side (one ssh) ─────────────────────────
const remote = `
set +e
APP=$(docker ps --filter 'name=cveeez-dash' --filter 'health=healthy' --format '{{.Names}}' | head -1); [ -z "$APP" ] && APP=$(docker ps --filter 'name=cveeez-dash' --format '{{.Names}}' | head -1)
echo "@container $APP: $(docker inspect -f '{{.State.Status}} {{.State.Health.Status}} restarts={{.RestartCount}} started={{.State.StartedAt}}' "$APP" 2>/dev/null)"
echo "@image $(docker images cveeezdash --format '{{.Tag}}' | grep -vE '^(latest|previous|slot-a|slot-b)$' | head -1 | cut -c1-7)"
echo "@mem $(docker stats --no-stream --format '{{.MemUsage}}' "$APP" 2>/dev/null)"
echo "@host mem_avail_mb=$(free -m | awk '/Mem:/{print $7}') swap_mb=$(free -m | awk '/Swap:/{print $3}') disk=$(df -h / | tail -1 | awk '{print $5}') load=$(cut -d' ' -f1-3 /proc/loadavg)"
echo "@f2b $(fail2ban-client status sshd 2>/dev/null | grep -E 'Currently banned' | grep -oE '[0-9]+' | head -1)"
CUR_FROM=${Math.floor(cur.from / 1000)}; PREV_FROM=${Math.floor(prev.from / 1000)}; NOW=${Math.floor(now / 1000)}
# cron log: only real status lines (timestamp-prefixed)
for win in cur prev; do
  if [ $win = cur ]; then F=$CUR_FROM; T=$NOW; else F=$PREV_FROM; T=$CUR_FROM; fi
  grep -E '^20[0-9]{2}-' /var/log/cveeez-cron.log | awk -v F=$F -v T=$T -v W=$win '{
    cmd="date -u -d \\""$1"\\" +%s"; cmd | getline ts; close(cmd);
    if (ts>=F && ts<T) { runs[$2]++; if ($3 ~ /^[0-9]+$/ && $3!="200" && $3!="000") bad[$2]++; if ($3=="WAIT" || $3=="000") wait[$2]++; t=$4; sub(/s$/,"",t); if (t+0>mx[$2]) mx[$2]=t+0 }
  } END { for (r in runs) printf "@cron %s %s runs=%d bad=%d wait=%d max=%.1f\\n", W, r, runs[r], bad[r]+0, wait[r]+0, mx[r] }'
done
# access log (Caddy JSON): inbound webhooks by uri+status, api 5xx, api latency p50/p95
docker exec cveeez-caddy sh -c 'cat /data/access.log' 2>/dev/null | awk -v CF=$CUR_FROM -v PF=$PREV_FROM -v NOW=$NOW '
{
  ts=$0; sub(/.*"ts":/,"",ts); sub(/[,}].*/,"",ts); ts=ts+0;
  if (ts<PF || ts>=NOW) next; w=(ts>=CF)?"cur":"prev";
  st=$0; sub(/.*"status":/,"",st); sub(/[,}].*/,"",st); st=st+0;
  uri=$0; sub(/.*"uri":"/,"",uri); sub(/".*/,"",uri); sub(/\\?.*/,"",uri);
  dur=$0; sub(/.*"duration":/,"",dur); sub(/[,}].*/,"",dur); dur=dur+0;
  if (uri ~ /^\\/api\\/(whatsapp\\/webhook(-sales)?|waha\\/webhook|messenger\\/webhook|kashier\\/webhook|sms-payments|messenger\\/sendpulse-webhook)$/) hook[w" "uri" "st]++;
  if (uri ~ /^\\/api\\//) { api[w]++; if (st>=500) api5[w]++; n[w]++; d[w, n[w]]=dur }
}
END {
  for (k in hook) printf "@hook %s %d\\n", k, hook[k];
  for (w in api) {
    m=n[w]; for(i=1;i<=m;i++) a[i]=d[w,i]; # insertion sort is fine for <100k
    for(i=2;i<=m;i++){v=a[i];j=i-1;while(j>0&&a[j]>v){a[j+1]=a[j];j--}a[j+1]=v}
    printf "@api %s req=%d 5xx=%d p50=%.2f p95=%.2f\\n", w, api[w], api5[w]+0, a[int(m*0.5)+1], a[int(m*0.95)+1];
    delete a
  }
}'
# app log signatures
for win in cur prev; do
  if [ $win = cur ]; then S="$(date -u -d @$CUR_FROM +%FT%TZ)"; U="$(date -u +%FT%TZ)"; else S="$(date -u -d @$PREV_FROM +%FT%TZ)"; U="$(date -u -d @$CUR_FROM +%FT%TZ)"; fi
  L=$(for c in $(docker ps -a --filter 'name=cveeez-dash' --format '{{.Names}}'); do docker logs --since "$S" --until "$U" "$c" 2>&1; done)
  echo "@applog $win sender_less=$(echo "$L" | grep -c 'without a sender') gemini_exhausted=$(echo "$L" | grep -c 'models/keys exhausted') gemini_503=$(echo "$L" | grep -c 'high demand') errors=$(echo "$L" | grep -ciE '^(error|\\[.*\\] error|TypeError|Unhandled)') save_failed=$(echo "$L" | grep -c 'Error saving inbound')"
done
`;
const ssh = spawnSync('ssh', ['-i', KEY, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', HOST, 'bash -s'], { input: remote, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const lines = (ssh.stdout || '').split('\n');
const srv = {
  container: lines.find((l) => l.startsWith('@container '))?.slice(11) || 'ssh failed',
  image: lines.find((l) => l.startsWith('@image '))?.slice(7) || '?',
  mem: lines.find((l) => l.startsWith('@mem '))?.slice(5) || '?',
  host: lines.find((l) => l.startsWith('@host '))?.slice(6) || '?',
  f2b: lines.find((l) => l.startsWith('@f2b '))?.slice(5) || '?',
  cron: {} as Record<string, Record<string, { runs: number; bad: number; wait: number; max: number }>>,
  hook: {} as Record<string, Record<string, number>>,
  api: {} as Record<string, string>,
  applog: {} as Record<string, string>,
};
for (const l of lines) {
  let m;
  if ((m = l.match(/^@cron (cur|prev) (\S+) runs=(\d+) bad=(\d+) wait=(\d+) max=([\d.]+)/))) { (srv.cron[m[1]] ||= {})[m[2]] = { runs: +m[3], bad: +m[4], wait: +m[5], max: +m[6] }; }
  else if ((m = l.match(/^@hook (cur|prev) (\S+) (\d+) (\d+)/))) { (srv.hook[m[1]] ||= {})[`${m[2]} ${m[3]}`] = +m[4]; }
  else if ((m = l.match(/^@api (cur|prev) (.*)/))) srv.api[m[1]] = m[2];
  else if ((m = l.match(/^@applog (cur|prev) (.*)/))) srv.applog[m[1]] = m[2];
}

// ───────────────────────────── Firestore side ─────────────────────────────────
if (!getApps().length) { const pk = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n').replace(/^["']|["']$/g, ''); initializeApp({ credential: cert({ projectId: process.env.FIREBASE_PROJECT_ID!, clientEmail: process.env.FIREBASE_CLIENT_EMAIL!, privateKey: pk }) }); }
const db = getFirestore();
type Win = { from: number; to: number };
const T = (ms: number) => Timestamp.fromMillis(ms);
async function range(col: string, field: string, w: Win, select?: string[]) {
  let q: FirebaseFirestore.Query = db.collection(col).where(field, '>=', T(w.from)).where(field, '<', T(w.to));
  if (select) q = q.select(...select);
  return (await q.get()).docs.map((d) => ({ id: d.id, ...d.data() } as Record<string, unknown>));
}
const senderClass = (s: unknown) => { const v = String(s || ''); if (/^ai-|^ai$/.test(v)) return 'ai'; if (/follow-up|cross-sell|broadcast|scheduled|task-status|feedback|optout|escalation|payment-system|system/.test(v)) return 'auto'; return 'human'; };
type Stats = Record<string, number | string>;
async function firestoreWindow(w: Win): Promise<Stats> {
  const st: Stats = {};
  const ms = (x: unknown) => (x as { toMillis?: () => number })?.toMillis?.() ?? 0;
  // official line
  const off = await range('whatsapp_messages', 'timestamp', w, ['direction', 'sentBy', 'conversationId', 'timestamp', 'type']);
  const inb = off.filter((m) => m.direction === 'inbound'), out = off.filter((m) => m.direction === 'outbound');
  st['official inbound'] = inb.length; st['official outbound'] = out.length;
  for (const c of ['human', 'ai', 'auto']) st[`official out ${c}`] = out.filter((m) => senderClass(m.sentBy) === c).length;
  st['official audio in'] = inb.filter((m) => m.type === 'audio').length;
  // first-response latency (median, minutes): inbound → next outbound in same thread within 6h
  const byConv: Record<string, Array<{ t: number; d: string }>> = {};
  for (const m of off) (byConv[String(m.conversationId)] ||= []).push({ t: ms(m.timestamp), d: String(m.direction) });
  const lat: number[] = [];
  for (const arr of Object.values(byConv)) { arr.sort((a, b) => a.t - b.t); for (let i = 0; i < arr.length; i++) { if (arr[i].d !== 'inbound') continue; if (i > 0 && arr[i - 1].d === 'inbound') continue; const nxt = arr.slice(i + 1).find((x) => x.d === 'outbound'); if (nxt && nxt.t - arr[i].t < 6 * 3600e3) lat.push((nxt.t - arr[i].t) / 60000); } }
  lat.sort((a, b) => a - b); st['official first-reply median (min)'] = lat.length ? +lat[Math.floor(lat.length / 2)].toFixed(1) : '—'; st['official threads answered'] = lat.length;
  // sales + gateway + messenger
  const sales = await range('sales_whatsapp_messages', 'timestamp', w, ['direction']); st['sales inbound'] = sales.filter((m) => m.direction === 'inbound').length; st['sales outbound'] = sales.length - (st['sales inbound'] as number);
  const gw = await range('gateway_messages', 'timestamp', w, ['direction', 'sentBy']); const gin = gw.filter((m) => m.direction === 'inbound'); st['gateway inbound'] = gin.length; st['gateway outbound'] = gw.length - gin.length; st['gateway out ai'] = gw.filter((m) => m.direction === 'outbound' && senderClass(m.sentBy) === 'ai').length;
  const msgr = await range('messenger_messages', 'timestamp', w, ['direction']).catch(() => []); st['messenger inbound'] = msgr.filter((m) => m.direction === 'inbound').length;
  // new threads / business objects
  const newConv = await range('whatsapp_conversations', 'createdAt', w, ['phonePending', 'entryPoint']); st['official new threads'] = newConv.length; st['  of which no-phone (BSUID)'] = newConv.filter((c) => c.phonePending === true).length; st['  of which from ads (CTWA)'] = newConv.filter((c) => c.entryPoint === 'ctwa').length;
  st['gateway new threads'] = (await range('gateway_conversations', 'createdAt', w, ['phonePending'])).length;
  st['tasks created'] = (await range('tasks', 'createdAt', w, ['status'])).length;
  st['sales registered'] = (await range('sales', 'createdAt', w, ['amount'])).length;
  st['payments received (sms/kashier)'] = (await range('sms_payments', 'timestamp', w, ['provider']).catch(() => [])).length;
  st['escalations opened'] = (await range('escalations', 'createdAt', w, ['status']).catch(() => [])).length;
  st['follow-ups sent'] = out.filter((m) => String(m.sentBy) === 'smart-follow-up').length;
  return st;
}
const [fsCur, fsPrev] = await Promise.all([firestoreWindow(cur), firestoreWindow(prev)]);

// ───────────────────────────── render ─────────────────────────────────────────
const md: string[] = [];
const delta = (a: number | string, b: number | string) => (typeof a === 'number' && typeof b === 'number') ? (b === 0 ? (a === 0 ? '' : '(new)') : `${a >= b ? '+' : ''}${Math.round(((a - b) / b) * 100)}%`) : '';
md.push(`# صحة الداشبورد — ${new Date(now).toLocaleString('ar-EG', { timeZone: 'Africa/Cairo' })}`);
md.push(`نافذة: آخر ${HOURS} ساعة (${iso(cur.from).slice(0, 16)}Z → ${iso(now).slice(0, 16)}Z) مقابل الـ${HOURS} اللي قبلها.\n`);
md.push(`## السيرفر\n- الحاوية: \`${srv.container}\` build=\`${srv.image}\` mem=\`${srv.mem}\`\n- المضيف: ${srv.host} · fail2ban banned now: ${srv.f2b || '?'}`);
md.push(`- API: الآن \`${srv.api.cur || '?'}\` · قبل \`${srv.api.prev || '?'}\` (الزمن بالثواني، p50/p95 لكل /api/*)`);
md.push(`- لوج التطبيق: الآن \`${srv.applog.cur || '?'}\` · قبل \`${srv.applog.prev || '?'}\``);
md.push(`\n## الويب هوكات الداخلة (حالة × عدد)\n| المسار | الآن | قبل |\n|---|---|---|`);
const hookKeys = [...new Set([...Object.keys(srv.hook.cur || {}), ...Object.keys(srv.hook.prev || {})])].sort();
for (const k of hookKeys) md.push(`| \`${k}\` | ${srv.hook.cur?.[k] ?? 0} | ${srv.hook.prev?.[k] ?? 0} |`);
md.push(`\n## الكرونات (تشغيلات / فشل حقيقي ≥400 / تخطّي وقت إعادة تشغيل / أطول تنفيذ)\n| المسار | الآن | قبل |\n|---|---|---|`);
const cronKeys = [...new Set([...Object.keys(srv.cron.cur || {}), ...Object.keys(srv.cron.prev || {})])].sort();
for (const k of cronKeys) { const a = srv.cron.cur?.[k], b = srv.cron.prev?.[k]; md.push(`| \`${k.replace('/api/cron/', '').replace('/api/', '')}\` | ${a ? `${a.runs} / ${a.bad} / ${a.wait} / ${a.max}s` : '—'} | ${b ? `${b.runs} / ${b.bad} / ${b.wait} / ${b.max}s` : '—'} |`); }
md.push(`\n## الشغل الحقيقي (Firestore)\n| المؤشر | الآن | قبل | Δ |\n|---|---|---|---|`);
for (const k of Object.keys(fsCur)) md.push(`| ${k} | ${fsCur[k]} | ${fsPrev[k]} | ${delta(fsCur[k], fsPrev[k])} |`);
// red flags
const flags: string[] = [];
const cron5 = Object.entries(srv.cron.cur || {}).filter(([, v]) => v.bad > 0); if (cron5.length) flags.push(`كرونات فشلت: ${cron5.map(([k, v]) => `${k.replace('/api/cron/', '')}×${v.bad}`).join('، ')}`);
const hook5 = Object.entries(srv.hook.cur || {}).filter(([k]) => / 5\d\d$/.test(k)); if (hook5.length) flags.push(`ويب هوكات رجّعت 5xx: ${hook5.map(([k, v]) => `${k}×${v}`).join('، ')}`);
const api5 = Number((srv.api.cur || '').match(/5xx=(\d+)/)?.[1] || 0); if (api5 > 0) flags.push(`${api5} استجابة 5xx على /api في النافذة`);
const restarts = Number(srv.container.match(/restarts=(\d+)/)?.[1] || 0); if (restarts > 0) flags.push(`الحاوية اتعادت ${restarts} مرة (انهيار؟)`);
const memMb = (() => { const m = srv.mem.match(/([\d.]+)(MiB|GiB)/); return m ? (m[2] === 'GiB' ? +m[1] * 1024 : +m[1]) : 0; })(); if (memMb > 1200) flags.push(`ذاكرة الحاوية ${Math.round(memMb)}MB من 1536 — قريبة من الحد`);
const disk = Number(srv.host.match(/disk=(\d+)%/)?.[1] || 0); if (disk >= 80) flags.push(`القرص ${disk}%`);
const sl = Number((srv.applog.cur || '').match(/sender_less=(\d+)/)?.[1] || 0); if (sl > 0) flags.push(`${sl} رسالة واردة بدون مرسِل اتخطت — شكل حمولة جديد من Meta؟`);
const gx = Number((srv.applog.cur || '').match(/gemini_exhausted=(\d+)/)?.[1] || 0); if (gx > 30) flags.push(`Gemini «exhausted» ${gx} مرة — المتابعات/الردود بتقع على البديل كتير`);
for (const k of ['official inbound', 'gateway inbound']) { const a = fsCur[k] as number, b = fsPrev[k] as number; if (b >= 30 && a < b * 0.5) flags.push(`${k} نزل ${Math.round((1 - a / b) * 100)}% (${a} مقابل ${b}) — ويب هوك واقع؟`); }
if ((fsCur['official inbound'] as number) > 30 && (fsCur['official out ai'] as number) === 0) flags.push('صفر ردود AI على الخط الرسمي رغم وجود وارد — مفاتيح الـAI؟');
if ((fsCur['official first-reply median (min)'] as number) > 30) flags.push(`وسيط أول رد ${fsCur['official first-reply median (min)']} دقيقة`);
md.push(`\n## أعلام حمرا\n${flags.length ? flags.map((f) => `- 🔴 ${f}`).join('\n') : '- ✅ مفيش'}`);
if (ssh.status !== 0) md.push(`\n> ⚠️ SSH فشل: ${(ssh.stderr || '').slice(0, 200)}`);

const out = md.join('\n');
console.log(out);
const dir = join('probe-shots', 'health'); mkdirSync(dir, { recursive: true });
const file = join(dir, `${new Date(now).toISOString().slice(0, 10)}.md`); writeFileSync(file, out); console.log(`\n(saved: ${file})`);
