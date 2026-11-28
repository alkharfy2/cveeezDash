/**
 * هل الموقع بيقبل توقيع الجسر بتاع السيرفر؟ — بدون أي أثر جانبي.
 *
 *   npx tsx scripts/bridge-check.mts
 *
 * بيبعت طلب موقّع بـBRIDGE_SHARED_SECRET بتاع السيرفر (بيتقرا عبر SSH من
 * /opt/cveeez-dash/.env — مش من .env المحلي اللي قيمته فاضية؛ ملف الأسرار القديم في /root اتمسح 28-نوفمبر)
 * بجسم فاضي لـ/api/bridge/cv-generate على cveeez.net:
 *   401 → السر مختلف بين الطرفين (لسه ما اتحطش في Vercel أو ما اتعملش Redeploy)
 *   400 → التوقيع اتقبل ووصلنا لفحص الحمولة = الجسر شغال (والجسم الفاضي اترفض قبل أي توليد)
 */
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as bridge from '../src/lib/bridge/client';
// tsx loads src/ as CJS here, so a namespace import is the reliable shape
const signBody: typeof bridge.signBody = (bridge as { signBody?: typeof bridge.signBody; default?: { signBody: typeof bridge.signBody } }).signBody ?? (bridge as { default: { signBody: typeof bridge.signBody } }).default.signBody;

const KEY = process.env.VPS_KEY || join(homedir(), '.ssh', 'mazboot_waha');
const HOST = process.env.VPS_HOST || 'root@169.58.4.4';
const site = (process.env.CVEEEZ_SITE_URL_OVERRIDE || 'https://cveeez.net').replace(/\/+$/, '');
const secret = execFileSync('ssh', ['-i', KEY, '-o', 'BatchMode=yes', HOST, "grep -E '^BRIDGE_SHARED_SECRET=' /opt/cveeez-dash/.env | head -n1 | cut -d= -f2- | tr -d '\"\\r'"], { encoding: 'utf8' }).trim();
if (!/^[0-9a-f]{64}$/.test(secret)) throw new Error('could not read the secret from the VPS');
const path = '/api/bridge/cv-generate';
const rawBody = '{}';
const timestamp = Date.now().toString();
const nonce = crypto.randomUUID();
const res = await fetch(`${site}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-bridge-timestamp': timestamp, 'x-bridge-nonce': nonce, 'x-bridge-signature': signBody(secret, timestamp, nonce, rawBody, path) }, body: rawBody });
const text = (await res.text()).slice(0, 200);
const verdict = res.status === 401 ? '❌ السر مختلف — الموقع لسه على القيمة القديمة (Vercel env + Redeploy)' : res.status === 400 ? '✅ التوقيع اتقبل — الجسر شغال' : `ℹ️ رد غير متوقع ${res.status}`;
console.log(`${site}${path} → ${res.status} ${text}\n${verdict}`);
