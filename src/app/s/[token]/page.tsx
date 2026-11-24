import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { getAdminDb } from '@/lib/firebase-admin';
import { loadStatusPage } from '@/lib/sanad/daily/status-page';
import { resolveSanadRuntime } from '@/lib/sanad/config';
import { sanadLog } from '@/lib/sanad/redact';

export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const metadata: Metadata = {
  title: 'حالتك مع سند', description: 'متابعة وظايفك مع سند',
  robots: { index: false, follow: false }, referrer: 'no-referrer',
};

export default async function StatusPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!resolveSanadRuntime(process.env, null).enabled) notFound();
  let view;
  try { view = await loadStatusPage(getAdminDb(), token, { env: process.env, nowMs: Date.now() }); }
  catch { sanadLog.warn('daily:status', 'status_page_unavailable'); }
  if (!view) notFound();
  return (
    <main dir="rtl" className="mx-auto w-full max-w-[560px] space-y-5 px-4 py-8 text-right leading-relaxed sm:py-12">
      <header className="space-y-2">
        <p className="text-sm font-medium text-muted-foreground">سند · متابعة الوظائف</p>
        <h1 className="text-2xl font-bold">حالتك مع سند</h1>
        <p className="text-sm text-muted-foreground">هنا وظايفك أنت بس. كل الأوقات بتوقيت القاهرة.</p>
      </header>
      <Card>
        <CardHeader><CardTitle><h2>وظايف النهارده</h2></CardTitle></CardHeader>
        <CardContent>
          {view.today.length ? <ul className="divide-y">
            {view.today.map((item, i) => <li key={i} className="space-y-2 py-4 first:pt-0 last:pb-0">
              <p className="break-words font-semibold [overflow-wrap:anywhere]">{item.title}</p>
              <p className="break-words text-sm text-muted-foreground [overflow-wrap:anywhere]">{item.employerLabel}</p>
              <Badge variant="secondary" className="max-w-full whitespace-normal leading-relaxed">{item.statusLabel}</Badge>
            </li>)}
          </ul> : <p className="text-sm text-muted-foreground">لسه مفيش قائمة وظايف للنهارده.</p>}
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle><h2>الأسبوع ده</h2></CardTitle></CardHeader>
        <CardContent>
          <dl className="space-y-3 text-sm">
            {[
              ['إيميلات اتبعتت', view.week.emailsSent], ['ملفات تقديم وصلتك', view.week.kitsDelivered],
              ['جهات كلمتك', view.week.called], ['مقابلات اتسجلت', view.week.interview],
            ].map(([label, count]) => <div key={label} className="flex items-baseline justify-between gap-4">
              <dt>{label}</dt><dd className="font-semibold tabular-nums">{count}</dd>
            </div>)}
          </dl>
          <p className="mt-4 text-xs text-muted-foreground">من يوم الأحد · النتائج حسب اللي بلّغتنا بيه.</p>
        </CardContent>
      </Card>
      <Card><CardContent className="flex flex-wrap items-center justify-between gap-3 pt-4 sm:pt-6">
        <h2 className="font-semibold">التقديم التلقائي</h2>
        <Badge variant="outline">{view.autopilot ? 'شغّال' : 'موقوف'}</Badge>
      </CardContent></Card>
      <footer className="space-y-2 text-xs text-muted-foreground">
        <p>آخر تحديث: {view.updatedAt} · القاهرة</p>
        <p>الرابط صالح لمدة 7 أيام. ابعت «رابط جديد» على واتساب علشان تستبدله.</p>
      </footer>
    </main>
  );
}
