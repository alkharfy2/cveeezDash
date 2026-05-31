'use client';

import { useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { Loader2, RefreshCw, Send } from 'lucide-react';

interface Check {
  check: string;
  ok: boolean;
  detail: unknown;
  hint?: string;
}
interface DiagResult {
  ok: boolean;
  summary: string;
  checks: Check[];
}

export default function NotificationDiagnosticPage() {
  const [data, setData] = useState<DiagResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (withSend: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/notifications/push-diagnostic${withSend ? '?send=1' : ''}`);
      if (!res.ok) {
        setError(`HTTP ${res.status} — ${(await res.text()).slice(0, 200)}`);
        setData(null);
      } else {
        setData(await res.json());
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-2xl mx-auto p-4 sm:p-6 space-y-4" dir="rtl">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-xl font-bold">تشخيص الإشعارات (Push)</h1>
        <div className="flex items-center gap-2">
          <Button onClick={() => run(false)} disabled={loading} size="sm" className="gap-1">
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            فحص
          </Button>
          <Button onClick={() => run(true)} disabled={loading} size="sm" variant="outline" className="gap-1">
            <Send className="h-4 w-4" />
            فحص + إرسال تجريبي لي
          </Button>
        </div>
      </div>

      <p className="text-xs text-muted-foreground">
        هذه الصفحة تنادي endpoint التشخيص بتوكن دخولك تلقائياً. «إرسال تجريبي» يبعت إشعاراً حقيقياً لأجهزتك المسجّلة.
      </p>

      {error && (
        <div className="rounded-md border border-red-300 bg-red-50 dark:bg-red-900/20 p-3 text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {data && (
        <div className="space-y-3">
          <div className={`rounded-md p-3 text-sm font-medium ${data.ok ? 'bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-300' : 'bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-300'}`}>
            {data.summary}
          </div>
          {data.checks.map((c, i) => (
            <div key={i} className={`rounded-md border p-3 ${c.ok ? 'border-emerald-200 dark:border-emerald-800/60' : 'border-red-300 dark:border-red-800/60 bg-red-50/40 dark:bg-red-900/10'}`}>
              <div className="flex items-center gap-2 text-sm font-medium">
                <span>{c.ok ? '✅' : '❌'}</span>
                <span>{c.check}</span>
              </div>
              <pre className="mt-1 text-[11px] whitespace-pre-wrap break-words text-muted-foreground">
                {typeof c.detail === 'string' ? c.detail : JSON.stringify(c.detail, null, 2)}
              </pre>
              {c.hint && <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">💡 {c.hint}</p>}
            </div>
          ))}
        </div>
      )}

      {!data && !error && !loading && (
        <p className="text-sm text-muted-foreground">اضغط «فحص» لبدء التشخيص.</p>
      )}
    </div>
  );
}
