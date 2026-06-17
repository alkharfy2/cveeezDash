'use client';

import React, { useState, useEffect } from 'react';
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
import { doc, getDoc, updateDoc, serverTimestamp } from 'firebase/firestore';
import { useToast } from '@/hooks/use-toast';
import { ArrowRight, Loader2, Save, X } from 'lucide-react';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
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
  const router = useRouter();
  const params = useParams();
  const { toast } = useToast();

  const userId = params.id as string;

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [user, setUser] = useState<User | null>(null);

  const [formData, setFormData] = useState({
    name: '',
    email: '',
    phoneNumber: '',
    role: 'client' as 'admin' | 'moderator' | 'designer' | 'client' | 'team_leader' | 'designer_manager' | 'moderator_manager',
    serviceExpertise: [] as string[],
    isTrainee: false,
    maxDailyTasks: 5,
    priorityWeight: 0,
  });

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
        setUser(userData);
        setFormData({
          name: userData.name || '',
          email: userData.email || '',
          phoneNumber: userData.phoneNumber || '',
          role: userData.role || 'client',
          serviceExpertise: userData.serviceExpertise || [],
          isTrainee: userData.isTrainee === true,
          maxDailyTasks: userData.maxDailyTasks ?? 5,
          priorityWeight: userData.priorityWeight ?? 0,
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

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
      const updateData: Record<string, unknown> = {
        name: formData.name,
        email: formData.email,
        phoneNumber: formData.phoneNumber,
        role: formData.role,
        serviceExpertise: formData.serviceExpertise,
        isTrainee: formData.isTrainee,
        maxDailyTasks: formData.maxDailyTasks,
        priorityWeight: formData.priorityWeight,
        updatedAt: serverTimestamp(),
      };

      // إضافة أو إزالة نوع المدير
      if (formData.role === 'designer_manager' || formData.role === 'moderator_manager') {
        updateData.managerType = formData.role;
      } else {
        updateData.managerType = null;
      }

      await updateDoc(doc(firestore, 'users', userId), updateData);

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

  if (loading) {
    return <PageSkeleton />;
  }

  if (!user) {
    return null;
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 sm:gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-headline font-bold">تعديل المستخدم</h1>
          <p className="text-sm sm:text-base text-muted-foreground">
            تحديث بيانات المستخدم: {user.name}
          </p>
        </div>
        <Link href="/dashboard/users">
          <Button variant="outline" className="min-h-[44px]">
            <ArrowRight className="h-4 w-4 ml-2" />
            العودة للقائمة
          </Button>
        </Link>
      </div>

      {/* Form */}
      <form onSubmit={handleSubmit}>
        <Card>
          <CardHeader>
            <CardTitle>بيانات المستخدم</CardTitle>
          </CardHeader>
          <CardContent className="space-y-6">
            {/* الاسم الكامل */}
            <div className="space-y-2">
              <Label htmlFor="name">الاسم الكامل *</Label>
              <Input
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
                id="email"
                type="email"
                placeholder="example@domain.com"
                value={formData.email}
                onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                required
              />
              <p className="text-xs text-muted-foreground">
                ملاحظة: تغيير البريد الإلكتروني لن يؤثر على حساب Firebase Authentication
              </p>
            </div>

            {/* رقم الهاتف */}
            <div className="space-y-2">
              <Label htmlFor="phoneNumber">رقم الهاتف *</Label>
              <Input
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
                <SelectTrigger id="role">
                  <SelectValue placeholder="اختر الدور" />
                </SelectTrigger>
                <SelectContent>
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

            {/* الحالة (للعرض فقط — تُدار من قائمة المستخدمين) */}
            <div className="space-y-2">
              <Label>الحالة</Label>
              <div className="flex items-center justify-between rounded-lg border p-3">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
                    user.isActive !== false
                      ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                      : 'bg-rose-100 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      user.isActive !== false ? 'bg-emerald-500' : 'bg-rose-500'
                    }`}
                  />
                  {user.isActive !== false ? 'نشط' : 'معطل'}
                </span>
                <span className="text-xs text-muted-foreground">
                  التفعيل/التعطيل يتم من قائمة المستخدمين (يقفل الدخول بالكامل)
                </span>
              </div>
            </div>

            {/* Smart Assignment Fields - للمصممين فقط */}
            {formData.role === 'designer' && (
              <div className="border-t pt-6 space-y-4">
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
                    id="maxDailyTasks"
                    type="number"
                    min={1}
                    max={100}
                    value={formData.maxDailyTasks}
                    onChange={(e) =>
                      setFormData({ ...formData, maxDailyTasks: parseInt(e.target.value) || 5 })
                    }
                  />
                  <p className="text-xs text-muted-foreground">
                    افتراضي: 5 للمحترفين، 3 للمتدربين
                  </p>
                </div>

                {/* وزن الأولوية */}
                <div className="space-y-2">
                  <Label htmlFor="priorityWeight">وزن الأولوية (0-100)</Label>
                  <Input
                    id="priorityWeight"
                    type="number"
                    min={0}
                    max={100}
                    value={formData.priorityWeight}
                    onChange={(e) =>
                      setFormData({ ...formData, priorityWeight: Math.min(100, Math.max(0, parseInt(e.target.value) || 0)) })
                    }
                  />
                  <p className="text-xs text-muted-foreground">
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
                          className="hover:text-red-500"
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
                  <p className="text-xs text-muted-foreground">
                    المصمم المتخصص يحصل على +30 نقطة في خوارزمية التوزيع
                  </p>
                </div>
              </div>
            )}

            {/* معلومات إضافية */}
            <div className="p-4 bg-muted rounded-lg space-y-2">
              <p className="text-sm">
                <strong>UID:</strong> {user.uid}
              </p>
              <p className="text-sm">
                <strong>تاريخ الإنشاء:</strong>{' '}
                {user.createdAt
                  ? new Date(
                      typeof user.createdAt === 'object' && 'toDate' in user.createdAt
                        ? (user.createdAt as any).toDate()
                        : user.createdAt
                    ).toLocaleString('ar-EG')
                  : '-'}
              </p>
            </div>

            {/* Action Buttons */}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 sm:gap-4 pt-4">
              <Button type="submit" disabled={saving} className="flex-1 min-h-[44px]">
                {saving ? (
                  <>
                    <Loader2 className="h-4 w-4 ml-2 animate-spin" />
                    جاري الحفظ...
                  </>
                ) : (
                  <>
                    <Save className="h-4 w-4 ml-2" />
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
