'use client';
import { extractCoordinates, isShortMapLink } from '@/lib/attendance/location-ref';

import { useUser } from '@/firebase';
import { Section, PageHeader } from '@/components/ds';
import { ProfilePerformanceDrawer } from '@/components/kpi/profile-performance-drawer';
import { Unauthorized } from '@/components/ds/unauthorized';
import { ProfileAccessTabs } from '@/components/users/profile-access-tabs';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import React, { useState, useEffect, useRef } from 'react';
import { profileRequiresReason } from '@/lib/access/profile';
import { isNormalizedAccess, normalizeAccess } from '@/lib/access/routes';
import { useRouter, useParams } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { useFirestore } from '@/firebase';
import { doc, getDoc } from 'firebase/firestore';
import { useToast } from '@/hooks/use-toast';
import { ArrowRight, Check, Loader2, Save, X } from 'lucide-react';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { apiFetch } from '@/lib/api-client';
import { cn } from '@/lib/utils';
import { BrandRoleControl } from '@/components/users/brand-role-control';
import { allBrandsScope, brandRole, isAllBrands, readBrandScope, setBrandRole } from '@/lib/brands/brand-roles';
import { DAYS_ORDERED, DAY_LABELS_AR, type DayOfWeek } from '@/lib/shift-types';
import type { User, ServiceType } from '@/lib/types';

function PageSkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-96" />
    </div>
  );
}

export default function EditUserPage() {
  const firestore = useFirestore();
  const { user: actor } = useUser();
  const [servicesText, setServicesText] = useState('');
  const [reason, setReason] = useState('');
  const initialChanges = useRef<Record<string, unknown> | null>(null);
  const [access, setAccess] = useState({ presetId: '', grants: [] as string[], revokes: [] as string[], services: [] as string[], isActive: true });
  const [shiftSchedule, setShiftSchedule] = useState<import('@/lib/shift-types').WeekSchedule>({});
  const router = useRouter();
  const params = useParams();
  const { toast } = useToast();

  const userId = params.id as string;

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const photoInputRef = useRef<HTMLInputElement>(null);

  const [formData, setFormData] = useState({
    name: '',
    email: '',
    phoneNumber: '',
    role: 'client' as 'admin' | 'moderator' | 'designer' | 'client' | 'team_leader' | 'designer_manager' | 'moderator_manager',
    serviceExpertise: [] as string[],
    isTrainee: false,
    maxDailyTasks: 5,
    priorityWeight: 0,
    allowedBrands: [] as string[], // brands a moderator may see/reply to; empty = ALL brands
    assistantBrands: {} as Record<string, number>, // brandId → N: «مساعد» there (1 كل N دورات)
    attendanceMode: 'office' as 'office' | 'remote', // الوضع الافتراضي للتسجيل السريع
    attendanceTrack: true, // تتبّع الحضور
    attendancePolicy: 'hybrid' as 'office_only' | 'hybrid', // سياسة المكتب/البيت الشهرية
    // ── نظام أغسطس 2026 ──
    officeMapUrl: '',
    homeMapUrl: '',
    attendanceRequireLocation: false,       // التحقق من موقع الحضور بالـGPS
    attendanceAllowedLocationIds: [] as string[], // الأماكن المسموح التسجيل منها (فاضية = أي مكان)
    /**
     * 'auto' = الرقم بييجي من شيفت الموظف (صباحي 8 / مسائي 7).
     * 'custom' = رقم صريح بيغلب الشيفت.
     *
     * ⚠️ الحقل ده مش زخرفة واجهة: من غيره الفورم كان بيكتب رقم **دايمًا**، و
     * `resolveEmployeeConfig` بتعتبر أي رقم صريح تجاوز بيغلب الشيفت — فكل موظف
     * بيتحفظ من هنا كان بياخد صفر ثابت («الخاصية مقفولة») والاشتقاق من الشيفت
     * عمره ما كان هيتطبّق على حد.
     */
    attendanceTargetHoursMode: 'auto' as 'auto' | 'custom',
    attendanceTargetHours: 0,               // هدف ساعات الشاشة اليومي (لما المود = custom)
    attendanceStartYmd: '',                 // أول يوم يشتغل عليه النظام
    attendanceWeeklyOffDays: [] as DayOfWeek[], // إجازته الأسبوعية (فاضي = العام)
    attendanceDeductions: 'auto' as 'auto' | 'on' | 'off', // خصم الفلوس
    salaryType: 'percentage' as 'percentage' | 'fixed' | 'fixed_plus_commission',
    fixedSalary: 0,
    payrollPolicy4: false,
    photoURL: '',
  });
  const [brandOptions, setBrandOptions] = useState<{ id: string; label: string; stopped: boolean }[]>([]);

  // Brand list = the gateway brand registry (seeds cveeez/promptmaster/makkah-store/wazaef + any
  // owner-added) — the same unified brands used across official + gateway channels.
  useEffect(() => {
    apiFetch('/api/waha/brands')
      .then((r) => r.json())
      .then((d) => { if (Array.isArray(d.brands)) setBrandOptions(d.brands.map((b: { id: string; label: string; status?: string }) => ({ id: b.id, label: b.label, stopped: b.status === 'stopped' }))); })
      .catch(() => {});
  }, []);

  // أماكن الشركة المسجّلة في إعدادات الحضور — عشان المدير يختار منها أماكن الموظف
  // ده. فشل التحميل بيسيب القايمة فاضية والواجهة بتقول كده صراحة — لأن قايمة
  // فاضية من غير سبب بتبان كأن الشركة مالهاش أماكن، والمدير بيروح يضيفها من تاني.
  const [officeLocations, setOfficeLocations] = useState<{ id: string; label: string }[]>([]);
  const [locationsFailed, setLocationsFailed] = useState(false);
  useEffect(() => {
    apiFetch('/api/attendance/settings')
      .then((r) => r.json())
      .then((d) => {
        const locs = d?.settings?.locations;
        if (Array.isArray(locs)) {
          setOfficeLocations(locs.map((l: { id: string; label: string }) => ({ id: l.id, label: l.label })));
        }
      })
      .catch(() => setLocationsFailed(true));
  }, []);

  // لينك البيت المختصر (maps.app.goo.gl — اللي بيطلع من «مشاركة الموقع» في الموبايل) مفيهوش
  // إحداثيات، والمتصفح مبيقدرش يفتح التحويل بتاعه — فالسيرفر بيقراه ونعرض الدبوس للتأكيد.
  const [resolvedHome, setResolvedHome] = useState<{ url: string; lat: number; lng: number } | null>(null);
  const [resolvingHome, setResolvingHome] = useState(false);
  const homeUrl = formData.homeMapUrl.trim();
  useEffect(() => {
    if (!isShortMapLink(homeUrl) || resolvedHome?.url === homeUrl) return;
    let alive = true;
    const t = setTimeout(() => {
      setResolvingHome(true);
      apiFetch('/api/attendance/resolve-map-link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: homeUrl }),
      })
        .then((r) => r.json())
        .then((d) => { if (alive && Number.isFinite(d?.lat) && Number.isFinite(d?.lng)) setResolvedHome({ url: homeUrl, lat: d.lat, lng: d.lng }); })
        .catch(() => {})
        .finally(() => { if (alive) setResolvingHome(false); });
    }, 500);
    return () => { alive = false; clearTimeout(t); };
  }, [homeUrl, resolvedHome?.url]);
  // نفس اللينك المحفوظ → نحتفظ بالإحداثيات المحفوظة لو قراءة اللينك فشلت (ما نمسحهاش بـnull).
  const storedHome = user?.attendanceProfile?.homeMapUrl === homeUrl ? user?.attendanceProfile?.homeLocation ?? null : null;
  const homeCoords = extractCoordinates(homeUrl)
    ?? (resolvedHome?.url === homeUrl ? { lat: resolvedHome.lat, lng: resolvedHome.lng } : null)
    ?? storedHome;

  // Load user data
  useEffect(() => {
    const loadUser = async () => {
      if (!firestore || !userId) return;

      try {
        const userDoc = await getDoc(doc(firestore, 'users', userId));

        if (!userDoc.exists()) {
          toast({
            variant: 'destructive',
            title: 'خطأ',
            description: 'المستخدم غير موجود',
          });
          router.push('/dashboard/users');
          return;
        }

        const userData = { id: userDoc.id, ...userDoc.data() } as User;
        initialChanges.current = null;
        setUser(userData);
        setServicesText((userData.services || []).join('، '));
        setAccess({ presetId: userData.presetId || '', grants: userData.grants || [], revokes: userData.revokes || [], services: userData.services || [], isActive: userData.isActive !== false });
        setShiftSchedule((userData as User & { shiftSchedule?: import('@/lib/shift-types').WeekSchedule }).shiftSchedule || {});
        setFormData({
          name: userData.name || '',
          email: userData.email || '',
          phoneNumber: userData.phoneNumber || '',
          role: userData.role || 'client',
          serviceExpertise: userData.serviceExpertise || [],
          isTrainee: userData.isTrainee === true,
          maxDailyTasks: userData.maxDailyTasks ?? 5,
          priorityWeight: userData.priorityWeight ?? 0,
          ...readBrandScope(userData as { allowedBrands?: unknown; assistantBrands?: unknown }),
          attendanceMode: userData.attendanceProfile?.mode === 'remote' ? 'remote' : 'office',
          // default tracking: on for مودريتور/مصمم, off for باقي الأدوار — unless explicitly set.
          attendanceTrack:
            userData.attendanceProfile?.track ??
            (userData.role === 'moderator' || userData.role === 'designer'),
          attendancePolicy: userData.attendanceProfile?.policy === 'office_only' ? 'office_only' : 'hybrid',
          officeMapUrl: userData.attendanceProfile?.officeMapUrl || '',
          homeMapUrl: userData.attendanceProfile?.homeMapUrl || '',
          attendanceRequireLocation: userData.attendanceProfile?.requireLocation === true,
          attendanceAllowedLocationIds: userData.attendanceProfile?.allowedLocationIds || [],
          // رقم مخزّن = تجاوز صريح؛ null/مش موجود = تلقائي من الشيفت.
          // `Number.isFinite` مش زيادة: مستند فيه NaN محفوظ بالغلط كان هيعدّي
          // كـ«رقم» ويقفل الاشتقاق على الموظف ده من غير ما يبان سبب.
          attendanceTargetHoursMode:
            Number.isFinite(userData.attendanceProfile?.onScreenTargetHours) ? 'custom' : 'auto',
          attendanceTargetHours: userData.attendanceProfile?.onScreenTargetHours ?? 0,
          attendanceStartYmd: userData.attendanceProfile?.startYmd || '',
          attendanceWeeklyOffDays: userData.attendanceProfile?.weeklyOffDays || [],
          attendanceDeductions:
            userData.attendanceProfile?.deductionsEnabled === true ? 'on'
            : userData.attendanceProfile?.deductionsEnabled === false ? 'off'
            : 'auto',
          salaryType: userData.salaryType || 'percentage',
          fixedSalary: userData.fixedSalary ?? 0,
          payrollPolicy4: userData.payrollPolicyVersion === 4,
          photoURL: userData.photoURL || '',
        });
      } catch (error: any) {
        toast({
          variant: 'destructive',
          title: 'فشل',
          description: error.message,
        });
      } finally {
        setLoading(false);
      }
    };

    loadUser();
  }, [firestore, userId, router, toast]);

  const buildChanges = () => {
    const updateData: Record<string, unknown> = {
      name: formData.name,
      email: formData.email,
      phoneNumber: formData.phoneNumber,
      role: formData.role,
      serviceExpertise: formData.serviceExpertise,
      isTrainee: formData.isTrainee,
      maxDailyTasks: formData.maxDailyTasks,
      priorityWeight: formData.priorityWeight,
      // Only a moderator is brand-scoped; other roles store [] (= all brands / not applicable).
      allowedBrands: formData.allowedBrands,
      assistantBrands: formData.assistantBrands,
      ...access,
      // The «الصلاحيات» screen keeps take-aways inside the role only (src/lib/access/routes.ts).
      ...normalizeAccess(formData.role, access.revokes),
      services: servicesText.split(/[,،]/).map(v => v.trim()).filter(Boolean),
      shiftSchedule,
    };

    // إضافة أو إزالة نوع المدير
    if (formData.role === 'designer_manager' || formData.role === 'moderator_manager') {
      updateData.managerType = formData.role;
    } else {
      updateData.managerType = null;
    }

    // نوع الدوام لتتبّع الحضور — للأدوار التشغيلية فقط.
    const attendanceRoles = ['moderator', 'designer', 'team_leader', 'moderator_manager', 'designer_manager'];
    updateData.attendanceProfile = attendanceRoles.includes(formData.role)
      ? {
          ...user?.attendanceProfile,
          mode: formData.attendanceMode,
          officeMapUrl: formData.officeMapUrl.trim(),
          homeMapUrl: formData.homeMapUrl.trim(),
          homeLocation: homeCoords,
          track: formData.attendanceTrack,
          policy: formData.attendancePolicy,
          requireLocation: formData.attendanceRequireLocation,
          // Keep configured homes even when office GPS verification is disabled.
          allowedLocationIds: formData.attendanceAllowedLocationIds,
          // null = تلقائي حسب الشيفت. رقم = تجاوز صريح (والصفر تجاوز صريح كمان،
          // وهو الطريقة الوحيدة لقفل الخاصية عن موظف معيّن).
          onScreenTargetHours: formData.attendanceTargetHoursMode === 'auto'
            ? null
            : Math.max(0, Number(formData.attendanceTargetHours) || 0),
          startYmd: formData.attendanceStartYmd || null,
          weeklyOffDays: formData.attendanceWeeklyOffDays,
          deductionsEnabled:
            formData.attendanceDeductions === 'on' ? true
            : formData.attendanceDeductions === 'off' ? false
            : null,
        }
      : user?.attendanceProfile ?? null;

    // ── نوع الراتب ────────────────────────────────────────────────────────
    // ممنوع التغيير في نص الشهر (قرار المالك): لو النوع اتغيّر، النوع القديم
    // بيتحفظ ومعاه أول شهر يسري فيه الجديد، فالشهر الجاري بيفضل يتحسب بالقديم
    // لحد ما يخلص. من غير كده، تغيير يوم 20 كان هيعيد حساب الشهر كله بأثر رجعي.
    const storedType = user?.salaryType || 'percentage';
    const typeChanged = formData.salaryType !== storedType;
    updateData.salaryType = formData.salaryType;
    updateData.fixedSalary = Math.max(0, Number(formData.fixedSalary) || 0);
    if (typeChanged) {
      const now = new Date();
      const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
      updateData.salaryTypeEffectiveFrom =
        `${nextMonth.getUTCFullYear()}-${String(nextMonth.getUTCMonth() + 1).padStart(2, '0')}`;
      // لو فيه تغيير معلّق أصلاً، «القديم» يفضل هو القديم الحقيقي — مش النوع
      // المعلّق اللي لسه ما اشتغلش يوم واحد.
      const hasPending = !!user?.salaryTypeEffectiveFrom
        && user.salaryTypeEffectiveFrom > `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
      if (!hasPending) {
        updateData.prevSalaryType = storedType;
        updateData.prevFixedSalary = user?.fixedSalary ?? 0;
      }
    }

    if (formData.payrollPolicy4 !== (user?.payrollPolicyVersion === 4)) updateData.payrollPolicyVersion = formData.payrollPolicy4 ? 4 : null;
    updateData.photoURL = formData.photoURL || null;
    return updateData;
  };

  const currentChanges = buildChanges();
  if (user && !loading && !initialChanges.current) initialChanges.current = currentChanges;
  // Compare with the loaded form so defaults do not turn data edits into policy changes.
  const changes = Object.fromEntries(Object.entries(currentChanges).filter(([key, value]) =>
    JSON.stringify(initialChanges.current?.[key] ?? null) !== JSON.stringify(value)
  ));
  // An older save (grants beyond the role, a preset, a key both granted and revoked) is rewritten
  // clean on the next save even when the checkboxes weren't touched.
  if (user && !isNormalizedAccess(user.role || '', user)) for (const key of ['presetId', 'grants', 'revokes']) changes[key] = currentChanges[key];
  const needsReason = profileRequiresReason(changes);

  // Same rules as the self-service profile photo; the URL is saved with the form («حفظ»), so it lands in the audit log.
  const handleEmployeePhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/jpg', 'image/webp'].includes(file.type)) {
      toast({ title: 'نوع ملف غير صالح', description: 'يرجى اختيار صورة بصيغة JPG أو PNG أو WEBP', variant: 'destructive' });
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      toast({ title: 'حجم الملف كبير جداً', description: 'يرجى اختيار صورة أصغر من 5 ميجابايت', variant: 'destructive' });
      return;
    }
    setUploadingPhoto(true);
    try {
      const body = new FormData();
      body.append('file', file);
      body.append('userId', userId);
      const res = await apiFetch('/api/profile-upload', { method: 'POST', body });
      const data = await res.json();
      if (!res.ok || typeof data.url !== 'string') throw new Error(data.error || 'فشل رفع الصورة');
      setFormData(f => ({ ...f, photoURL: data.url }));
      toast({ title: 'اترفعت الصورة', description: 'دوس «حفظ» عشان تتسجل للموظف' });
    } catch (error: any) {
      toast({ title: 'فشل رفع الصورة', description: error.message || 'حدث خطأ أثناء رفع الصورة', variant: 'destructive' });
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (actor?.role !== 'admin') return;

    // Validation
    if (!formData.name || !formData.email || !formData.phoneNumber) {
      toast({
        variant: 'destructive',
        title: 'خطأ',
        description: 'جميع الحقول مطلوبة',
      });
      return;
    }

    if (!firestore || !userId) return;

    setSaving(true);

    try {
      const response = await apiFetch('/api/admin/users/' + encodeURIComponent(userId) + '/profile', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ changes, reason }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'تعذر حفظ الملف');
      if (result.status?.authUpdated === false) throw new Error('تم حفظ الملف، لكن تعذر تحديث تسجيل الدخول: ' + result.status.warning);

      toast({
        title: 'تم التحديث',
        description: 'تم تحديث بيانات المستخدم بنجاح',
      });

      router.push('/dashboard/users');
    } catch (error: any) {
      toast({
        variant: 'destructive',
        title: 'فشل',
        description: error.message,
      });
    } finally {
      setSaving(false);
    }
  };

  if (actor && actor.role !== 'admin') return <Unauthorized />;
  if (loading || !actor) {
    return <PageSkeleton />;
  }

  if (!user) {
    return null;
  }

  return (
    <div className="space-y-6 min-w-0 text-text">
      <React.Suspense fallback={null}><ProfilePerformanceDrawer uid={userId} /></React.Suspense>
      {/* Header */}
      <PageHeader
        title="تعديل المستخدم"
        description={`تحديث بيانات المستخدم: ${user.name}`}
        actions={
          <Link href="/dashboard/users">
            <Button variant="outline" className="min-h-[44px]">
              <ArrowRight className="h-4 w-4 ms-2" />
              العودة للقائمة
            </Button>
          </Link>
        }
      />

      {/* Form */}
      <form onSubmit={handleSubmit}>
        <Card className="rounded-xl border-border bg-surface text-text">
          <CardHeader>
            <CardTitle>بيانات المستخدم</CardTitle>
          </CardHeader>
          <CardContent className="space-y-6">
            {needsReason && <Label>سبب التعديل<Input className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary" value={reason} onChange={e => setReason(e.target.value)} /></Label>}
            <Tabs defaultValue="basic">
              <TabsList className="flex flex-wrap h-auto bg-surface/50 border border-border p-1 gap-1">{[['basic', 'البيانات'], ['permissions', 'الصلاحيات'], ['brands', 'البراندات'], ['shift', 'الشيفت'], ['attendance', 'الحضور'], ['payroll', 'المرتب'], ...(formData.role === 'designer' ? [['services', 'الخدمات']] : []), ['audit', 'السجل']].map(([value, label]) => <TabsTrigger key={value} value={value}>{label}</TabsTrigger>)}</TabsList>
              <ProfileAccessTabs userId={userId} role={formData.role} access={access} setAccess={setAccess} servicesText={servicesText} setServicesText={setServicesText} shiftSchedule={shiftSchedule} setShiftSchedule={setShiftSchedule} />
              <TabsContent value="brands"><Section title="البراندات">
            {(() => {
              const scope = { allowedBrands: formData.allowedBrands, assistantBrands: formData.assistantBrands };
              const allIds = brandOptions.map((b) => b.id);
              const apply = (next: ReturnType<typeof setBrandRole>) => {
                if ('error' in next) { toast({ variant: 'destructive', title: 'مينفعش', description: next.error }); return; }
                setFormData((f) => ({ ...f, ...next }));
              };
              return (
                <div className="space-y-3 rounded-lg border border-border p-3 bg-surface/50">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1">
                      <Label>الدور في كل براند</Label>
                      <p className="text-xs text-text-muted max-w-2xl">
                        <b>مقفول</b>: مش بيتوزع عليه ومش بيشوفه · <b>أساسي</b>: بياخد دوره كامل · <b>مساعد</b>: بياخد عميل جديد واحد كل كام دورة (الدورة = كل أساسي متاح ياخد عميل).
                        لو قفلت براند، العملاء اللي معاه فعلاً بيفضلوا معاه — التوزيع الجاي بس هو اللي بيتقفل.
                      </p>
                    </div>
                    {!isAllBrands(scope) && (
                      <Button type="button" variant="outline" size="sm" onClick={() => setFormData((f) => ({ ...f, ...allBrandsScope() }))}>
                        كل البراندات (والجديدة كمان)
                      </Button>
                    )}
                  </div>
                  <div className="divide-y divide-border rounded-md border border-border bg-surface">
                    {brandOptions.map((b) => (
                      <div key={b.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                        <span className="text-sm font-medium">
                          {b.label}
                          {b.stopped && <span className="ms-2 text-[11px] text-text-muted">(موقوف)</span>}
                        </span>
                        <BrandRoleControl
                          label={b.label}
                          role={brandRole(scope, b.id)}
                          ratio={formData.assistantBrands[b.id] ?? 4}
                          onRole={(role) => apply(setBrandRole(scope, b.id, role, allIds))}
                          onRatio={(n) => apply(setBrandRole(scope, b.id, 'assistant', allIds, n))}
                        />
                      </div>
                    ))}
                  </div>
                  {isAllBrands(scope) ? (
                    <p className="text-[11px] text-warning">⚠️ كل البراندات مفتوحة له، وأي براند جديد هيتفتح له تلقائي.</p>
                  ) : (
                    <p className="text-[11px] text-text-muted">أي براند جديد هيتضاف هيبقى مقفول عليه لحد ما تفتحه من هنا.</p>
                  )}
                </div>
              );
            })()}

</Section></TabsContent>
              <TabsContent value="attendance"><Section title="الحضور">
            {/* نوع الدوام + تتبّع الحضور — للأدوار التشغيلية */}
            {['moderator', 'designer', 'team_leader', 'moderator_manager', 'designer_manager'].includes(formData.role) && (
              <div className="space-y-3 rounded-lg border border-border p-3 bg-surface/50">
                <Label>الحضور والدوام</Label>
                <p className="text-xs text-text-muted">
                  ميعاد الحضور بيتحدد من شيفت الموظف (صفحة الشيفتات)، والمصمم 10:00 صباحًا.
                  سلّم التأخير والخصم والإجازات بتتظبط من <Link href="/dashboard/attendance/settings" className="underline">إعدادات الحضور</Link>.
                </p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="attendancePolicy" className="text-sm">نوع الحضور</Label>
                    <Select
                      value={formData.attendancePolicy}
                      onValueChange={(value) => setFormData({ ...formData, attendancePolicy: value as 'office_only' | 'hybrid' })}
                    >
                      <SelectTrigger className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary" id="attendancePolicy">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="border-border bg-surface text-text">
                        <SelectItem value="hybrid">هايبرد (مكتب + بيت)</SelectItem>
                        <SelectItem value="office_only">مكتب دائم</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="attendanceMode" className="text-sm">الوضع الافتراضي</Label>
                    <Select
                      value={formData.attendanceMode}
                      onValueChange={(value) => setFormData({ ...formData, attendanceMode: value as 'office' | 'remote' })}
                    >
                      <SelectTrigger className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary" id="attendanceMode">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="border-border bg-surface text-text">
                        <SelectItem value="office">مكتب (افتراضي)</SelectItem>
                        <SelectItem value="remote">بيت (افتراضي)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex items-end">
                    <label className="flex items-center gap-2 cursor-pointer pb-2">
                      <Checkbox
                        checked={formData.attendanceTrack}
                        onCheckedChange={(checked) => setFormData({ ...formData, attendanceTrack: checked === true })}
                      />
                      <span className="text-sm">تتبّع الحضور</span>
                    </label>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 pt-2 border-t border-border">
                  <div className="space-y-1.5">
                    <Label htmlFor="attStart" className="text-sm">النظام يبدأ من يوم</Label>
                    <Input
                      className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary"
                      id="attStart"
                      type="date"
                      value={formData.attendanceStartYmd}
                      onChange={(e) => setFormData({ ...formData, attendanceStartYmd: e.target.value })}
                    />
                    <p className="text-[11px] text-text-muted">الأيام اللي قبله مبتتحسبش غياب ولا خصم.</p>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="attHoursMode" className="text-sm">هدف ساعات الشاشة (يومي)</Label>
                    <Select
                      value={formData.attendanceTargetHoursMode}
                      onValueChange={(v) => setFormData({ ...formData, attendanceTargetHoursMode: v as 'auto' | 'custom' })}
                    >
                      <SelectTrigger className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary" id="attHoursMode"><SelectValue /></SelectTrigger>
                      <SelectContent className="border-border bg-surface text-text">
                        <SelectItem value="auto">تلقائي حسب الشيفت (صباحي 8 · مسائي 7)</SelectItem>
                        <SelectItem value="custom">رقم مخصص</SelectItem>
                      </SelectContent>
                    </Select>
                    {formData.attendanceTargetHoursMode === 'custom' && (
                      <Input
                        className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary"
                        id="attHours"
                        type="number"
                        min={0}
                        step={0.5}
                        value={formData.attendanceTargetHours}
                        onChange={(e) => setFormData({ ...formData, attendanceTargetHours: Number(e.target.value) })}
                      />
                    )}
                    <p className="text-[11px] text-text-muted">
                      «تلقائي» = الرقم بييجي من جدول شيفتاته. «رقم مخصص» بيغلب الشيفت، وصفر بيقفل الخاصية عنه.
                    </p>
                    {/* وجود المصمم مش بيتقاس: النبضة بتتبع المودريتور وقادة الفريق بس،
                        والأنشطة كلها محادثات. لو حد حط له ساعات هدف كان هيطلع بصفر
                        دقيقة كل يوم — الكود بيتجاهله، بس المدير لازم يعرف ليه. */}
                    {formData.attendanceTargetHoursMode === 'custom' && formData.attendanceTargetHours > 0
                      && !['moderator', 'team_leader', 'moderator_manager'].includes(formData.role) && (
                      <p className="text-[11px] text-warning">
                        ⚠️ ساعات الشاشة بتتقاس للمودريتور وقادة الفريق بس. الرقم ده مش هيتطبّق على الدور ده.
                      </p>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="attDeduct" className="text-sm">خصم الفلوس</Label>
                    <Select
                      value={formData.attendanceDeductions}
                      onValueChange={(v) => setFormData({ ...formData, attendanceDeductions: v as 'auto' | 'on' | 'off' })}
                    >
                      <SelectTrigger className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary" id="attDeduct"><SelectValue /></SelectTrigger>
                      <SelectContent className="border-border bg-surface text-text">
                        <SelectItem value="auto">تلقائي (حسب نوع الراتب)</SelectItem>
                        <SelectItem value="on">مفعّل</SelectItem>
                        <SelectItem value="off">تسجيل وتنبيهات بس</SelectItem>
                      </SelectContent>
                    </Select>
                    <p className="text-[11px] text-text-muted">
                      «تلقائي» = مفعّل لأصحاب «ثابت + عمولة» بس، لأن الخصم محتاج قيمة يوم من مرتب ثابت.
                    </p>
                  </div>
                </div>

                <label className="flex items-center gap-2 cursor-pointer">
                  <Checkbox
                    checked={formData.attendanceRequireLocation}
                    onCheckedChange={(checked) => setFormData({ ...formData, attendanceRequireLocation: checked === true })}
                  />
                  <span className="text-sm">التحقق من موقع الحضور بالـGPS</span>
                </label>

                <div className="space-y-2">
                  <Label>رابط موقع المكتب</Label>
                  <Input className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary" value={formData.officeMapUrl} onChange={e => setFormData(f => ({ ...f, officeMapUrl: e.target.value }))} />
                  {/^https?:\/\//.test(formData.officeMapUrl) && <a className="block underline" href={formData.officeMapUrl} target="_blank" rel="noreferrer">عرض موقع المكتب</a>}
                  <p className="text-[11px] text-text-muted">
                    للعرض بس — المكتب اللي الحضور والانصراف بيتقاسوا عليه بيتحدد من «إعدادات الحضور ← مواقع المكتب».
                  </p>
                  <Label>رابط موقع البيت</Label>
                  <Input className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary" value={formData.homeMapUrl} onChange={e => setFormData(f => ({ ...f, homeMapUrl: e.target.value }))} />
                  <p className="text-[11px] text-text-muted">
                    الموظف يفتح خرائط جوجل وهو في البيت ← يدوس على النقطة الزرقا ← «مشاركة» ← ينسخ اللينك. اللينك المختصر مقبول.
                  </p>
                  {homeUrl && (
                    resolvingHome && !homeCoords ? (
                      <p className="text-xs text-text-muted flex items-center gap-1"><Loader2 className="h-3 w-3 animate-spin" /> بنقرا اللينك…</p>
                    ) : homeCoords ? (
                      <p className="text-xs text-success">
                        📍 {homeCoords.lat.toFixed(6)}, {homeCoords.lng.toFixed(6)} —{' '}
                        <a className="underline" href={`https://www.google.com/maps?q=${homeCoords.lat},${homeCoords.lng}`} target="_blank" rel="noreferrer">
                          اتأكد من الدبوس على الخريطة
                        </a>
                      </p>
                    ) : (
                      <p className="text-xs text-warning">مقدرناش نطلّع مكان من اللينك ده — ابعت لينك من «مشاركة» في خرائط جوجل.</p>
                    )
                  )}
                </div>
                {formData.attendanceRequireLocation && (
                  <div className="space-y-1.5 rounded-lg border border-border p-3 bg-surface/50">
                    <Label className="text-sm">الأماكن المسموح التسجيل منها</Label>
                    <p className="text-[11px] text-text-muted">
                      مفيش أي اختيار = أي مكان مسجّل في الإعدادات. اختار مكان أو أكتر عشان تقصره عليها.
                    </p>
                    {/* فشل التحميل بيتقال صراحة: قايمة فاضية من غير سبب بتبان كأن
                        الشركة مالهاش أماكن، فالمدير بيروح يضيفها من تاني ويلاقي
                        نفسه كرّرها. */}
                    {locationsFailed ? (
                      <p className="text-xs text-warning">
                        ⚠️ مقدرناش نحمّل الأماكن. الاختيار المحفوظ زي ما هو — اعمل تحديث للصفحة.
                      </p>
                    ) : officeLocations.length === 0 ? (
                      <p className="text-xs text-text-muted">مفيش أماكن متسجّلة في إعدادات الحضور.</p>
                    ) : (
                      <div className="flex flex-wrap gap-2 pt-1">
                        {officeLocations.map((loc) => {
                          const checked = formData.attendanceAllowedLocationIds.includes(loc.id);
                          return (
                            <button
                              type="button"
                              key={loc.id}
                              aria-pressed={checked}
                              onClick={() => setFormData((f) => ({
                                ...f,
                                attendanceAllowedLocationIds: checked
                                  ? f.attendanceAllowedLocationIds.filter((x) => x !== loc.id)
                                  : [...f.attendanceAllowedLocationIds, loc.id],
                              }))}
                              className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm transition ${
                                checked
                                  ? 'border-success bg-success/10 text-success'
                                  : 'border-border bg-surface text-text hover:bg-surface/80'
                              }`}
                            >
                              <span
                                aria-hidden="true"
                                className={cn('flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border', checked ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-slate-400 dark:border-slate-500')}
                              >
                                {checked && <Check className="h-3 w-3" />}
                              </span>
                              {loc.label}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                <div className="space-y-1.5">
                  <Label className="text-sm">إجازته الأسبوعية</Label>
                  <div className="flex flex-wrap gap-1.5">
                    {DAYS_ORDERED.map((day) => {
                      const on = formData.attendanceWeeklyOffDays.includes(day);
                      return (
                        <Button
                          key={day}
                          type="button"
                          size="sm"
                          variant={on ? 'default' : 'outline'}
                          onClick={() => setFormData({
                            ...formData,
                            attendanceWeeklyOffDays: on
                              ? formData.attendanceWeeklyOffDays.filter((d) => d !== day)
                              : [...formData.attendanceWeeklyOffDays, day],
                          })}
                        >
                          {DAY_LABELS_AR[day]}
                        </Button>
                      );
                    })}
                  </div>
                  <p className="text-[11px] text-text-muted">سيبها فاضية عشان يمشي على الإجازة العامة للشركة.</p>
                </div>
              </div>
            )}

</Section></TabsContent>
              <TabsContent value="payroll"><Section title="سياسة المرتب">
            {formData.role === 'moderator' && <label className="flex items-center gap-2">
              <Checkbox checked={formData.payrollPolicy4} onCheckedChange={checked => setFormData(f => ({ ...f, payrollPolicy4: checked === true }))} />
              على سياسة المرتب الجديدة (من دورة أكتوبر)
            </label>}
<p>نسخة السياسة: <bdi className="tabular-nums">{formData.payrollPolicy4 ? 4 : (user.payrollPolicyVersion ?? 'النظام القديم')}</bdi></p><Link href="/dashboard/kpi/statement" className="underline">كشف المرتب</Link></Section></TabsContent>
              <TabsContent value="basic" className="space-y-6 rounded-lg border border-border bg-surface p-4 text-start text-text">
                <label><Checkbox checked={access.isActive} onCheckedChange={checked => setAccess(a => ({ ...a, isActive: checked === true }))} /> حساب نشط</label>
            {/* صورة الموظف — مسار ملف على جهاز (مش https) بيتعرض أول حرفين بدل صورة مكسورة */}
            <div className="flex flex-wrap items-center gap-4">
              {/^https?:\/\//.test(formData.photoURL)
                ? <img src={formData.photoURL} alt="" className="h-16 w-16 shrink-0 rounded-full border border-border object-cover" />
                : <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-semibold text-text-muted">{formData.name.slice(0, 2) || '—'}</div>}
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" disabled={uploadingPhoto} onClick={() => photoInputRef.current?.click()}>
                  {uploadingPhoto && <Loader2 className="h-4 w-4 ml-2 animate-spin" />}
                  تغيير صورة الموظف
                </Button>
                {formData.photoURL && <Button type="button" variant="ghost" size="sm" disabled={uploadingPhoto} onClick={() => setFormData(f => ({ ...f, photoURL: '' }))}>إزالة الصورة</Button>}
                <input ref={photoInputRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={handleEmployeePhoto} />
              </div>
              <p className="basis-full text-xs text-text-muted">الصورة بتتسجل لما تدوس «حفظ».</p>
            </div>
            {/* الاسم الكامل */}
            <div className="space-y-2">
              <Label htmlFor="name">الاسم الكامل *</Label>
              <Input
                className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary"
                id="name"
                type="text"
                placeholder="أدخل الاسم الكامل"
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                required
              />
            </div>

            {/* البريد الإلكتروني */}
            <div className="space-y-2">
              <Label htmlFor="email">البريد الإلكتروني *</Label>
              <Input
                className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary"
                id="email"
                type="email"
                placeholder="example@domain.com"
                value={formData.email}
                onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                required
              />
              <p className="text-xs text-text-muted">
                ملاحظة: تغيير البريد الإلكتروني لن يؤثر على حساب Firebase Authentication
              </p>
            </div>

            {/* رقم الهاتف */}
            <div className="space-y-2">
              <Label htmlFor="phoneNumber">رقم الهاتف *</Label>
              <Input
                className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary"
                id="phoneNumber"
                type="tel"
                placeholder="01xxxxxxxxx"
                value={formData.phoneNumber}
                onChange={(e) => setFormData({ ...formData, phoneNumber: e.target.value })}
                required
              />
            </div>

            {/* الدور */}
            <div className="space-y-2">
              <Label htmlFor="role">الدور *</Label>
              <Select
                value={formData.role}
                onValueChange={(value: any) => setFormData({ ...formData, role: value })}
              >
                <SelectTrigger className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary" id="role">
                  <SelectValue placeholder="اختر الدور" />
                </SelectTrigger>
                <SelectContent className="border-border bg-surface text-text">
                  <SelectItem value="client">عميل</SelectItem>
                  <SelectItem value="designer">مصمم</SelectItem>
                  <SelectItem value="moderator">مشرف</SelectItem>
                  <SelectItem value="designer_manager">مدير المصممين</SelectItem>
                  <SelectItem value="moderator_manager">مدير المودريتور</SelectItem>
                  <SelectItem value="team_leader">قائد فريق</SelectItem>
                  <SelectItem value="admin">مدير</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {/* نظام الراتب — للمصمم والمودريتور */}
            {['moderator', 'designer'].includes(formData.role) && (
              <div className="space-y-3 rounded-lg border p-3 bg-warning/10 text-warning border-warning/20">
                <Label>نظام الراتب</Label>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="salaryType" className="text-sm">النوع</Label>
                    <Select
                      value={formData.salaryType}
                      onValueChange={(v) => setFormData({ ...formData, salaryType: v as typeof formData.salaryType })}
                    >
                      <SelectTrigger className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary" id="salaryType"><SelectValue /></SelectTrigger>
                      <SelectContent className="border-border bg-surface text-text">
                        <SelectItem value="percentage">نسبة من صافي الربح</SelectItem>
                        <SelectItem value="fixed">مرتب ثابت</SelectItem>
                        <SelectItem value="fixed_plus_commission">مرتب ثابت + عمولة شرائح</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  {formData.salaryType !== 'percentage' && (
                    <div className="space-y-1.5">
                      <Label htmlFor="fixedSalary" className="text-sm">المرتب الثابت الشهري (جنيه)</Label>
                      <Input
                        className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary"
                        id="fixedSalary"
                        type="number"
                        min={0}
                        value={formData.fixedSalary}
                        onChange={(e) => setFormData({ ...formData, fixedSalary: Number(e.target.value) })}
                      />
                      <p className="text-[11px] text-text-muted">
                        قيمة اليوم (اللي بيتخصم منها) = المرتب ÷ أيام الشهر بعد طرح الإجازات الأسبوعية.
                      </p>
                    </div>
                  )}
                </div>
                {/* تغيير النوع ممنوع في نص الشهر — الرسالة دي بتقول للمدير ده قبل ما يحفظ،
                    مش بعد ما يستغرب إن الشهر الجاري ما اتغيّرش. */}
                {user && formData.salaryType !== (user.salaryType || 'percentage') && (
                  <p className="text-xs text-warning bg-warning/10 border border-warning/20 rounded p-2">
                    ⚠️ تغيير نوع الراتب بيسري من <strong>أول الشهر الجاي</strong>. الشهر الجاري هيخلص بالنظام القديم —
                    التغيير في نص الشهر ممنوع عشان الشهر ما يتحسبش بأثر رجعي.
                  </p>
                )}
                {user?.salaryTypeEffectiveFrom && (
                  <p className="text-xs text-text-muted">
                    فيه تغيير معلّق بيبدأ من الشهر: <strong><bdi className="tabular-nums">{user.salaryTypeEffectiveFrom}</bdi></strong>
                  </p>
                )}
              </div>
            )}

            {/* Smart Assignment Fields - للمصممين فقط */}
            {formData.role === 'designer' && (
              <div className="border-t border-border pt-6 space-y-4">
                <h3 className="font-semibold text-lg">إعدادات التوزيع الذكي</h3>

                {/* متدرب */}
                <div className="flex items-center gap-3">
                  <Checkbox
                    id="isTrainee"
                    checked={formData.isTrainee}
                    onCheckedChange={(checked) =>
                      setFormData({
                        ...formData,
                        isTrainee: checked === true,
                        maxDailyTasks: checked === true ? 3 : 5,
                      })
                    }
                  />
                  <Label htmlFor="isTrainee" className="cursor-pointer">
                    متدرب (يأخذ ATS فقط في أول أسبوعين)
                  </Label>
                </div>

                {/* الحد الأقصى اليومي */}
                <div className="space-y-2">
                  <Label htmlFor="maxDailyTasks">الحد الأقصى للتاسكات اليومية</Label>
                  <Input
                    className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary"
                    id="maxDailyTasks"
                    type="number"
                    min={1}
                    max={100}
                    value={formData.maxDailyTasks}
                    onChange={(e) =>
                      setFormData({ ...formData, maxDailyTasks: parseInt(e.target.value) || 5 })
                    }
                  />
                  <p className="text-xs text-text-muted">
                    افتراضي: 5 للمحترفين، 3 للمتدربين
                  </p>
                </div>

                {/* وزن الأولوية */}
                <div className="space-y-2">
                  <Label htmlFor="priorityWeight">وزن الأولوية (0-100)</Label>
                  <Input
                    className="bg-surface border-border text-text placeholder:text-text-muted focus-visible:ring-primary"
                    id="priorityWeight"
                    type="number"
                    min={0}
                    max={100}
                    value={formData.priorityWeight}
                    onChange={(e) =>
                      setFormData({ ...formData, priorityWeight: Math.min(100, Math.max(0, parseInt(e.target.value) || 0)) })
                    }
                  />
                  <p className="text-xs text-text-muted">
                    كلما زاد الرقم، زادت أولوية المصمم في التوزيع الذكي (يُضاف مباشرة للدرجة)
                  </p>
                </div>

                {/* التخصصات */}
                <div className="space-y-2">
                  <Label>التخصصات (أنواع الخدمات)</Label>
                  <div className="flex flex-wrap gap-2">
                    {formData.serviceExpertise.map((s, i) => (
                      <Badge key={i} variant="secondary" className="gap-1 text-sm">
                        {s}
                        <button
                          type="button"
                          onClick={() =>
                            setFormData({
                              ...formData,
                              serviceExpertise: formData.serviceExpertise.filter((_, idx) => idx !== i),
                            })
                          }
                          className="hover:text-danger"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </Badge>
                    ))}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {([
                      'سيرة ذاتية (ATS)',
                      'سيرة ذاتية (Standard)',
                      'تحسين بروفايل لينكدإن',
                      'سيرة ذاتية بنمط Europass',
                      'بورتفوليو أعمال',
                      'تنسيق وتجهيز 10 مواقع توظيف',
                      'تعديل/تحسين السيرة',
                      'سيرة ذاتية بنمط الخليج',
                    ] as ServiceType[]).filter(
                      (s) => !formData.serviceExpertise.includes(s)
                    ).map((s) => (
                      <Button
                        key={s}
                        type="button"
                        variant="outline"
                        size="sm"
                        className="text-xs"
                        onClick={() =>
                          setFormData({
                            ...formData,
                            serviceExpertise: [...formData.serviceExpertise, s],
                          })
                        }
                      >
                        + {s}
                      </Button>
                    ))}
                  </div>
                  <p className="text-xs text-text-muted">
                    المصمم المتخصص يحصل على +30 نقطة في خوارزمية التوزيع
                  </p>
                </div>
              </div>
            )}

            {/* معلومات إضافية */}
            <div className="p-4 bg-surface/50 rounded-lg space-y-2">
              <p className="text-sm">
                <strong>UID:</strong> {user.uid}
              </p>
              <p className="text-sm">
                <strong>تاريخ الإنشاء:</strong>{' '}
                <bdi className="tabular-nums">{user.createdAt
                  ? new Date(
                      typeof user.createdAt === 'object' && 'toDate' in user.createdAt
                        ? (user.createdAt as any).toDate()
                        : user.createdAt
                    ).toLocaleString('ar-EG-u-nu-latn')
                  : '-'}</bdi>
              </p>
            </div>

              </TabsContent>
            </Tabs>
            {/* Action Buttons */}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 sm:gap-4 pt-4 border-t border-border">
              <Button type="submit" disabled={saving} className="flex-1 min-h-[44px]">
                {saving ? (
                  <>
                    <Loader2 className="h-4 w-4 ms-2 animate-spin" />
                    جاري الحفظ...
                  </>
                ) : (
                  <>
                    <Save className="h-4 w-4 ms-2" />
                    حفظ التعديلات
                  </>
                )}
              </Button>
              <Link href="/dashboard/users" className="flex-1">
                <Button type="button" variant="outline" className="w-full min-h-[44px]">
                  إلغاء
                </Button>
              </Link>
            </div>
          </CardContent>
        </Card>
      </form>
    </div>
  );
}
