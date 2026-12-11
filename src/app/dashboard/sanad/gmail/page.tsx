'use client';

// Arabic-only internal view (Phase C L5 smoke). All reads and actions use the admin /api/sanad/gmail route.
import { useCallback, useEffect, useState } from 'react';
import { PageHeader } from '@/components/ds';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api-client';
import type { GmailAdminView } from '@/lib/sanad/gmail/smoke';
import type { GmailTokenStatus } from '@/lib/sanad/gmail/oauth';

const STATUS: Record<GmailTokenStatus, string> = { connected: 'مربوط', disconnected: 'اتفصل', revoke_pending: 'جاري الإلغاء', revoked: 'اتلغى' };
const CODES: Record<string, string> = {
  no_test_inbox: 'مفيش إيميل اختبار متسجل على السيرفر (SANAD_GMAIL_TEST_INBOXES).', gmail_not_connected: 'حسابك مش مربوط. اعمل لينك الربط الأول.',
  gmail_disconnected: 'الربط وقع من Google. اربط تاني.', daily_limit: 'وصلت لحد 5 تجارب النهارده.', kms_unavailable: 'خدمة التشفير مش متاحة دلوقتي.',
  token_unavailable: 'Google مش بيرد دلوقتي. جرّب بعد شوية.', not_configured: 'Gmail مش متجهز على السيرفر لسه.', sanad_off: 'سند متقفل.',
};

export default function SanadGmailPage() {
  const [data, setData] = useState<(GmailAdminView & { reviewer: { enabled: boolean; url: string | null } }) | null>(null), [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(''), [link, setLink] = useState('');
  const load = useCallback(async () => {
    setBusy(true);
    try {
      const response = await apiFetch('/api/sanad/gmail', { cache: 'no-store' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setData(body);
    } catch (e) { setMessage(e instanceof Error && e.message === 'forbidden' ? 'الصفحة دي للأدمن بس.' : 'تعذر التحميل. حاول تاني.'); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const act = async (action: 'staff_link' | 'staff_test_send' | 'staff_revoke' | 'reviewer_rotate' | 'reviewer_disable') => {
    setBusy(true); setMessage('');
    try {
      const response = await apiFetch('/api/sanad/gmail', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action }) });
      const body = await response.json();
      if (!response.ok) { setMessage(CODES[body.error] ?? 'العملية فشلت.'); return; }
      if (action === 'reviewer_rotate' || action === 'reviewer_disable') setMessage(action === 'reviewer_rotate' ? 'اتعمل رابط مراجع جديد. الرابط القديم والجلسات القديمة اتقفلت.' : 'رابط المراجع اتقفل.');
      else if (action === 'staff_link') { setLink(body.url); setMessage('افتح اللينك على موبايلك (Chrome/Safari). شغّال 24 ساعة ولمرة واحدة.'); }
      else if (action === 'staff_revoke') { setLink(''); setMessage(body.result === 'revoked' ? 'اتفصل ✅' : body.result === 'pending' ? 'هيتلغى أول ما Google يرد.' : 'مفيش ربط.'); }
      else setMessage(body.status === 'sent' ? `اتبعت ✅ (${body.providerRef}) — شوف «المرسل» في Gmail بتاعك وصندوق الاختبار.`
        : body.status === 'refused' ? (CODES[body.code] ?? body.code) : `مش متأكدين إنه اتبعت (${body.code}). شوف «المرسل» قبل ما تجرّب تاني.`);
      await load();
    } catch { setMessage('العملية فشلت.'); }
    finally { setBusy(false); }
  };
  return (
    <div className="space-y-4" dir="rtl">
      <PageHeader title="سند · Gmail" description="ربط حسابك وتجربة إرسال واحد لإيميل اختبار الفريق (المرحلة C)." />
      {message && <p className="rounded-md border px-3 py-2 text-sm">{message}</p>}
      <Card>
        <CardHeader><CardTitle>الإعداد</CardTitle></CardHeader>
        <CardContent className="flex flex-wrap gap-2 text-sm">
          <Badge variant={data?.configured ? 'default' : 'outline'}>{data?.configured ? 'Gmail متجهز' : 'Gmail مش متجهز'}</Badge>
          <Badge variant="outline">إيميلات الاختبار: {data?.testInboxes ?? '—'}</Badge>
          {data && (Object.keys(STATUS) as GmailTokenStatus[]).map(k => <Badge key={k} variant="outline">{STATUS[k]}: {data.counts[k] ?? 0}</Badge>)}
          {data && <Badge variant="outline">في انتظار الإلغاء: {data.counts.retired}</Badge>}
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>رابط مراجع Google</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p>دخول خاص للمراجع من غير دفع أو تليفون. حسابات المراجعين مش داخلة في العدادات أعلاه. تغيير الرابط أو تعطيله يقفل الجلسات القديمة.</p>
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => void act('reviewer_rotate')}>إنشاء / تغيير الرابط</Button>
            <Button disabled={busy || !data?.reviewer?.enabled} variant="outline" onClick={() => void act('reviewer_disable')}>تعطيل</Button>
            <Button disabled={busy || !data?.reviewer?.url} variant="secondary" onClick={() => { if (data?.reviewer.url) void navigator.clipboard.writeText(data.reviewer.url).then(() => setMessage('اتنسخ الرابط.')).catch(() => setMessage('تعذر النسخ.')); }}>نسخ الرابط</Button>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>حسابي</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p>{data?.me ? `${STATUS[data.me.status]}${data.me.email ? ` · ${data.me.email}` : ''}` : 'مش مربوط.'} · تجارب النهارده: {data?.smokeToday ?? 0}/5</p>
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy || !data?.configured} onClick={() => void act('staff_link')}>لينك ربط حسابي</Button>
            <Button disabled={busy || data?.me?.status !== 'connected'} variant="secondary" onClick={() => void act('staff_test_send')}>إرسال تجريبي</Button>
            <Button disabled={busy || !data?.me || data.me.status === 'revoked'} variant="outline" onClick={() => void act('staff_revoke')}>فصل حسابي</Button>
          </div>
          {link && <p className="break-all rounded-md bg-muted px-3 py-2 font-mono text-xs" dir="ltr">{link}</p>}
        </CardContent>
      </Card>
    </div>
  );
}
