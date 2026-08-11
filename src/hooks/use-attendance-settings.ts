'use client';

// قراءة إعدادات الحضور من الواجهة (شرائح العمولة، سلّم الخصم، …).
//
// المصدر واحد: `/api/attendance/settings`. الصفحات اللي بتحسب فلوس (المحاسبة،
// الأرباح اليومية) **لازم** تستنى التحميل قبل ما تعرض أرقام — لو حسبت بالافتراضي
// وهي مستنية، مودريتور على نظام العمولة هيشوف رقم غلط للحظة، والأسوأ إن رقم المدير
// ورقم الموظف ممكن يختلفوا لو الافتراضي اتغيّر عن المحفوظ.
import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import {
  DEFAULT_ATTENDANCE_SETTINGS,
  mergeAttendanceSettings,
  type AttendanceSettings,
} from '@/lib/attendance/settings-types';

export interface UseAttendanceSettings {
  settings: AttendanceSettings;
  loading: boolean;
  /** خطأ في القراءة — القيم المعروضة وقتها افتراضية ومش موثوقة للفلوس. */
  error: string | null;
  reload: () => void;
}

export function useAttendanceSettings(enabled = true): UseAttendanceSettings {
  const [settings, setSettings] = useState<AttendanceSettings>(DEFAULT_ATTENDANCE_SETTINGS);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!enabled) { setLoading(false); return; }
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const res = await apiFetch('/api/attendance/settings');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as { settings?: Partial<AttendanceSettings> };
        if (cancelled) return;
        setSettings(mergeAttendanceSettings(data.settings));
        setError(null);
      } catch (e) {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : 'failed');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [enabled, tick]);

  return { settings, loading, error, reload: () => setTick((t) => t + 1) };
}
