'use client';

import { useState, useEffect, useCallback } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { apiFetch } from '@/lib/api-client';
import { useUser, useFirestore } from '@/firebase';
import { doc, getDoc, updateDoc, serverTimestamp } from 'firebase/firestore';
import { ArrowLeft, Save, Loader2, MessageSquare, Lock, Check, AlertCircle } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import { getAvailableSmsPayments, linkSmsPaymentToTask, unlinkSmsPaymentFromTask, formatSmsPaymentForDropdown, recordSmsPaymentAmount, sms2PaymentAmount, smsAmountMatches } from '@/lib/sms-matching-service';
import type { SmsPayment } from '@/lib/types';

const STATUS_OPTIONS = [
  { value: 'new', label: 'جديد' },
  { value: 'in_progress', label: 'قيد التنفيذ' },
  { value: 'submitted', label: 'تم التسليم' },
  { value: 'to_review', label: 'قيد المراجعة' },
  { value: 'done', label: 'مكتمل' },
  { value: 'cancelled', label: 'ملغي' },
];

export default function EditTaskPage() {
  const params = useParams();
  const router = useRouter();
  const { user } = useUser();
  const firestore = useFirestore();
  const { toast } = useToast();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [task, setTask] = useState<any>(null);

  // Form fields
  const [clientName, setClientName] = useState('');
  const [clientPhone, setClientPhone] = useState('');
  const [clientEmail, setClientEmail] = useState('');
  const [clientJobTitle, setClientJobTitle] = useState('');
  const [clientWhatsapp, setClientWhatsapp] = useState('');
  const [clientAddress, setClientAddress] = useState('');
  const [clientEducation, setClientEducation] = useState('');
  const [clientSkills, setClientSkills] = useState('');
  const [clientExperience, setClientExperience] = useState('');
  const [conversation, setConversation] = useState('');
  const [status, setStatus] = useState('new');
  const [notes, setNotes] = useState('');
  const [financialTotal, setFinancialTotal] = useState('');
  const [financialPaid, setFinancialPaid] = useState('');
  const [financialCurrency, setFinancialCurrency] = useState('EGP');

  // SMS Payment linking states
  const [availableSmsPayments, setAvailableSmsPayments] = useState<SmsPayment[]>([]);
  const [selectedSmsPaymentId, setSelectedSmsPaymentId] = useState<string>('');
  const [selectedSmsPaymentId2, setSelectedSmsPaymentId2] = useState<string>('');
  const [originalLinkedSmsId, setOriginalLinkedSmsId] = useState<string | null>(null);
  const [originalLinkedSmsId2, setOriginalLinkedSmsId2] = useState<string | null>(null);
  const [smsPaymentsLoading, setSmsPaymentsLoading] = useState(false);
  const [unlinkingSms, setUnlinkingSms] = useState(false);

  // Load available SMS payments
  const loadAvailableSmsPayments = useCallback(async () => {
    if (!firestore) return;
    setSmsPaymentsLoading(true);
    try {
      const payments = await getAvailableSmsPayments(firestore, 48);
      setAvailableSmsPayments(payments);
    } catch (error) {
      console.error('Error loading SMS payments:', error);
    } finally {
      setSmsPaymentsLoading(false);
    }
  }, [firestore]);

  // Load SMS payments when page loads
  useEffect(() => {
    loadAvailableSmsPayments();
  }, [loadAvailableSmsPayments]);

  // إلغاء ربط رسالة دفع (أدمن فقط) — يحرّر الرسالة ويعيد تفعيل الاختيار
  const handleUnlinkSms = useCallback(async (paymentId: string, slot: 1 | 2) => {
    if (!task?.id) return;
    setUnlinkingSms(true);
    try {
      const result = await unlinkSmsPaymentFromTask(paymentId, task.id);
      if (!result.success) {
        toast({ variant: 'destructive', title: 'فشل', description: result.error || 'تعذّر إلغاء الربط' });
        return;
      }
      if (slot === 1) {
        setOriginalLinkedSmsId(null);
        setSelectedSmsPaymentId('');
      } else {
        setOriginalLinkedSmsId2(null);
        setSelectedSmsPaymentId2('');
      }
      await loadAvailableSmsPayments();
      toast({ title: 'تم ✅', description: 'تم إلغاء ربط رسالة الدفع — بقت متاحة من جديد' });
    } catch (error) {
      console.error('Error unlinking SMS payment:', error);
      toast({ variant: 'destructive', title: 'فشل', description: 'تعذّر إلغاء الربط' });
    } finally {
      setUnlinkingSms(false);
    }
  }, [task, toast, loadAvailableSmsPayments]);

  // Load task data
  useEffect(() => {
    const loadTask = async () => {
      if (!params.id || !firestore) return;

      try {
        setLoading(true);
        const taskDoc = await getDoc(doc(firestore, 'tasks', params.id as string));

        if (!taskDoc.exists()) {
          toast({
            variant: 'destructive',
            title: 'خطأ',
            description: 'المهمة غير موجودة',
          });
          router.push('/dashboard/tasks');
          return;
        }

        const taskData: any = { id: taskDoc.id, ...taskDoc.data() };
        setTask(taskData);

        // Populate form fields
        setClientName(taskData.clientName || '');
        setClientPhone(taskData.clientPhone || '');
        setClientEmail(taskData.clientEmail || '');
        setClientJobTitle(taskData.clientJobTitle || '');
        setClientWhatsapp(taskData.clientWhatsapp || '');
        setClientAddress(taskData.clientAddress || '');
        setClientEducation(taskData.clientEducation || '');
        setClientSkills(taskData.clientSkills || '');
        setClientExperience(taskData.clientExperience || '');
        setConversation(taskData.conversation || '');
        setStatus(taskData.status || 'new');
        setNotes(taskData.notes || '');
        setFinancialTotal(taskData.financialTotal?.toString() || '');
        setFinancialPaid(taskData.financialPaid?.toString() || '');
        setFinancialCurrency(taskData.financialCurrency || 'EGP');
        
        // تحميل بيانات ربط SMS
        setSelectedSmsPaymentId(taskData.linkedSmsPaymentId || '');
        setSelectedSmsPaymentId2(taskData.linkedSmsPaymentId2 || '');
        setOriginalLinkedSmsId(taskData.linkedSmsPaymentId || null);
        setOriginalLinkedSmsId2(taskData.linkedSmsPaymentId2 || null);
      } catch (error: any) {
        console.error('Error loading task:', error);
        toast({
          variant: 'destructive',
          title: 'خطأ',
          description: error.message,
        });
      } finally {
        setLoading(false);
      }
    };

    loadTask();
  }, [params.id, firestore, toast, router]);

  // Check permissions
  // الجميع ما عدا المصمم يستطيع التعديل
  const canEdit = user?.role !== 'designer';
  const isModerator = user?.role === 'moderator';
  const isAdmin = user?.role === 'admin';
  // فقط الأدمن يستطيع التعديل على البيانات المالية
  const canEditFinancial = isAdmin;

  useEffect(() => {
    if (!loading && !canEdit) {
      toast({
        variant: 'destructive',
        title: 'غير مصرح',
        description: 'ليس لديك صلاحية لتعديل المهام',
      });
      router.push(`/dashboard/tasks/${params.id}`);
    }
  }, [loading, canEdit, router, params.id, toast]);

  // Handle save
  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!task || !firestore) return;

    // Basic validation
    if (!clientName.trim()) {
      toast({
        variant: 'destructive',
        title: 'خطأ',
        description: 'اسم العميل مطلوب',
      });
      return;
    }

    if (!clientPhone.trim()) {
      toast({
        variant: 'destructive',
        title: 'خطأ',
        description: 'رقم هاتف العميل مطلوب',
      });
      return;
    }

setSaving(true);

    try {
      // Calculate remaining
      const total = parseFloat(financialTotal) || 0;
      const paid = parseFloat(financialPaid) || 0;
      const remaining = total - paid;

      // Prepare update data
      const updateData: any = {
        clientName: clientName.trim(),
        clientPhone: clientPhone.trim(),
        clientEmail: clientEmail.trim() || null,
        clientJobTitle: clientJobTitle.trim() || null,
        clientWhatsapp: clientWhatsapp.trim() || null,
        clientAddress: clientAddress.trim() || null,
        clientEducation: clientEducation.trim() || null,
        clientSkills: clientSkills.trim() || null,
        clientExperience: clientExperience.trim() || null,
        conversation: conversation.trim() || null,
        status,
        notes: notes.trim() || null,
        financialCurrency,
        updatedAt: serverTimestamp(),
        // completedAt محجوز للبوابة (الـ deliver route بيضبطه عند الدخول لـ done) —
        // متبعتوش من الكلاينت عشان قواعد Firestore بتمنعه.
      };

      // إضافة ربط SMS إذا تم اختيار رسالة جديدة (ولم تكن مربوطة من قبل)
      if (selectedSmsPaymentId && !originalLinkedSmsId) {
        updateData.linkedSmsPaymentId = selectedSmsPaymentId;
        updateData.hasUnlinkedPayment = false;
      }
      if (selectedSmsPaymentId2 && !originalLinkedSmsId2) {
        updateData.linkedSmsPaymentId2 = selectedSmsPaymentId2;
      }

      // Only Admin can update financial totals and paid amounts
      if (isAdmin) {
        updateData.financialTotal = total;
        updateData.financialPaid = paid;
        updateData.financialRemaining = remaining;
        // إعادة حساب حالة الدفع مع المبالغ (زي create-task) عشان المستحقات/الفواتير تفضل صح
        updateData.paymentStatus = remaining <= 0 ? 'paid' : (paid > 0 ? 'partial' : 'unpaid');
      }

      // انتقال حالة التسليم (submitted/to_review/done) لازم يعدّي على بوابة الدفع (سيرفر) —
      // قواعد Firestore بتمنعه من الكلاينت. نبعته للبوابة لوحده ونشيله من updateData.
      const DELIVERED_STATUSES = ['submitted', 'to_review', 'done'];
      if (DELIVERED_STATUSES.includes(status) && status !== task.status) {
        const gateRes = await apiFetch('/api/tasks/deliver', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ taskId: task.id, status }),
        });
        const gateData = await gateRes.json().catch(() => ({}));
        if (gateRes.status === 402) {
          toast({
            variant: 'destructive',
            title: '🔒 الدفع غير مكتمل',
            description: 'مينفعش تحويل المهمة لحالة تسليم قبل تحصيل قيمة الدفع المطلوبة.',
          });
          setSaving(false);
          return;
        }
        if (!gateRes.ok) throw new Error(gateData?.error || 'تعذّر تحديث الحالة');
        delete updateData.status;
        delete updateData.completedAt;
      }

      // Update task in Firebase
      await updateDoc(doc(firestore, 'tasks', task.id), updateData);

      // مزامنة Airtable في الخلفية — لا توقف حفظ التعديل لو فشلت
      apiFetch('/api/airtable/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ table: 'tasks', firestoreId: task.id }),
      }).catch(() => {});

      // Fire WhatsApp follow-up trigger only if status actually changed
      if (status !== task.status) {
        apiFetch('/api/whatsapp/task-trigger', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            task: {
              id: task.id,
              taskId: task.taskId,
              clientName: clientName.trim(),
              clientPhone: clientPhone.trim(),
              clientWhatsapp: clientWhatsapp.trim(),
            },
            newStatus: status,
          }),
        }).catch((err) => console.error('Task trigger failed:', err));
      }

      // ربط رسائل SMS بالمهمة (إذا تم اختيار رسالة جديدة) — عبر السيرفر يضمن التفرّد
      let alreadyLinkedEdit = false;
      const linkPatchEdit: Record<string, unknown> = {};

      if (selectedSmsPaymentId && !originalLinkedSmsId) {
        try {
          await linkSmsPaymentToTask(selectedSmsPaymentId, task.id, clientName, false);
        } catch (smsError: unknown) {
          console.error('Error linking SMS payment 1:', smsError);
          if (smsError instanceof Error && smsError.message === 'PAYMENT_ALREADY_LINKED') alreadyLinkedEdit = true;
          linkPatchEdit.linkedSmsPaymentId = null;
          linkPatchEdit.hasUnlinkedPayment = (parseFloat(financialPaid) || 0) > 0;
        }
      }
      let secondPaymentFailed = false;
      if (selectedSmsPaymentId2 && !originalLinkedSmsId2) {
        try {
          await linkSmsPaymentToTask(selectedSmsPaymentId2, task.id, clientName, false);
          // ربط «رسالة الدفعة الثانية» معناه إن العميل دفع الباقي — مبلغها بيتسجّل
          // كدفعة عبر add-payment (الحقول المالية مقفولة على الكلاينت لغير الأدمن).
          // بس لو مبلغها بيطابق المتبقي: لو الرسالة اتربطت بعد ما الدفعة اتسجّلت
          // فعلاً من صفحة المهمة (المتبقي بقى صغير والرسالة أكبر منه بكتير) ما نعدّهاش
          // مرتين — التحذير الأحمر تحت الخانة بيقول للمودريتور إن فيه اختلاف.
          const sms2Amount = sms2PaymentAmount(availableSmsPayments, selectedSmsPaymentId2);
          if (sms2Amount > 0 && remaining > 0 && smsAmountMatches(sms2Amount, remaining)) {
            try {
              await recordSmsPaymentAmount(task.id, Math.min(sms2Amount, remaining));
            } catch (payError) {
              console.error('Error recording SMS payment 2 amount:', payError);
              secondPaymentFailed = true;
            }
          }
        } catch (smsError: unknown) {
          console.error('Error linking SMS payment 2:', smsError);
          if (smsError instanceof Error && smsError.message === 'PAYMENT_ALREADY_LINKED') alreadyLinkedEdit = true;
          linkPatchEdit.linkedSmsPaymentId2 = null;
        }
      }
      if (secondPaymentFailed) {
        toast({
          variant: 'destructive',
          title: 'تنبيه',
          description: 'اتربطت رسالة الدفعة الثانية لكن مبلغها ما اتسجّلش على المهمة — سجّله من صفحة المهمة («دفعة تانية»).',
        });
      }
      if (Object.keys(linkPatchEdit).length > 0) {
        await updateDoc(doc(firestore, 'tasks', task.id), linkPatchEdit).catch(() => {});
        if (alreadyLinkedEdit) {
          toast({
            variant: 'destructive',
            title: 'تنبيه',
            description: 'رسالة الدفع دي مربوطة بمهمة تانية ❌ — اتحفظ التعديل من غير ربط الدفع.',
          });
        }
      }

      toast({
        title: 'تم الحفظ ✅',
        description: 'تم تحديث بيانات المهمة بنجاح',
      });

      // Redirect back to task details
      router.push(`/dashboard/tasks/${task.id}`);
    } catch (error: any) {
      console.error('Error saving task:', error);
      toast({
        variant: 'destructive',
        title: 'فشل الحفظ',
        description: error.message,
      });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="max-w-4xl mx-auto space-y-6">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  if (!task || !canEdit) {
    return null;
  }

  return (
    <div className="max-w-4xl mx-auto space-y-4 sm:space-y-6 px-4 sm:px-0">
      {/* Header */}
      <div className="flex items-center gap-3 sm:gap-4">
        <Button variant="outline" size="icon" onClick={() => router.back()} className="shrink-0">
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <div className="flex-1 min-w-0">
          <h1 className="text-2xl sm:text-3xl font-headline font-bold truncate">تعديل المهمة</h1>
          <p className="text-sm sm:text-base text-muted-foreground truncate">المهمة #{task.taskId}</p>
        </div>
      </div>

      <form onSubmit={handleSave} className="space-y-6">
        {/* Client Information */}
        <Card>
          <CardHeader>
            <CardTitle>معلومات العميل</CardTitle>
            <CardDescription>البيانات الأساسية للعميل</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {/* Client Name */}
            <div className="space-y-2">
              <Label htmlFor="clientName">
                اسم العميل <span className="text-red-500">*</span>
              </Label>
              <Input
                id="clientName"
                value={clientName}
                onChange={(e) => setClientName(e.target.value)}
                placeholder="أدخل اسم العميل الكامل"
                required
              />
            </div>

            {/* Client Phone */}
            <div className="space-y-2">
              <Label htmlFor="clientPhone">
                رقم الهاتف <span className="text-red-500">*</span>
              </Label>
              <Input
                id="clientPhone"
                type="tel"
                value={clientPhone}
                onChange={(e) => setClientPhone(e.target.value)}
                placeholder="01234567890"
                required
              />
            </div>

            {/* Client Email */}
            <div className="space-y-2">
              <Label htmlFor="clientEmail">البريد الإلكتروني</Label>
              <Input
                id="clientEmail"
                type="email"
                value={clientEmail}
                onChange={(e) => setClientEmail(e.target.value)}
                placeholder="example@email.com"
              />
            </div>

            {/* Job Title */}
            <div className="space-y-2">
              <Label htmlFor="clientJobTitle">المسمى الوظيفي</Label>
              <Input
                id="clientJobTitle"
                value={clientJobTitle}
                onChange={(e) => setClientJobTitle(e.target.value)}
                placeholder="مثل: مدير مبيعات"
              />
            </div>

            {/* WhatsApp */}
            <div className="space-y-2">
              <Label htmlFor="clientWhatsapp">رقم واتساب</Label>
              <Input
                id="clientWhatsapp"
                type="tel"
                value={clientWhatsapp}
                onChange={(e) => setClientWhatsapp(e.target.value)}
                placeholder="01234567890"
              />
            </div>

            {/* Address */}
            <div className="space-y-2">
              <Label htmlFor="clientAddress">العنوان</Label>
              <Input
                id="clientAddress"
                value={clientAddress}
                onChange={(e) => setClientAddress(e.target.value)}
                placeholder="المدينة، الحي..."
              />
            </div>

            {/* Education */}
            <div className="space-y-2">
              <Label htmlFor="clientEducation">التعليم</Label>
              <Input
                id="clientEducation"
                value={clientEducation}
                onChange={(e) => setClientEducation(e.target.value)}
                placeholder="مثل: بكالوريوس هندسة"
              />
            </div>

            {/* Skills */}
            <div className="space-y-2">
              <Label htmlFor="clientSkills">المهارات</Label>
              <Textarea
                id="clientSkills"
                value={clientSkills}
                onChange={(e) => setClientSkills(e.target.value)}
                placeholder="Python, React, etc..."
                rows={2}
              />
            </div>

            {/* Experience */}
            <div className="space-y-2">
              <Label htmlFor="clientExperience">الخبرات</Label>
              <Textarea
                id="clientExperience"
                value={clientExperience}
                onChange={(e) => setClientExperience(e.target.value)}
                placeholder="اكتب ملخص الخبرات..."
                rows={3}
              />
            </div>

            {/* Conversation */}
            {conversation && (
              <div className="space-y-2">
                <Label htmlFor="conversation">المحادثة الأصلية</Label>
                <Textarea
                  id="conversation"
                  value={conversation}
                  onChange={(e) => setConversation(e.target.value)}
                  placeholder="المحادثة مع العميل..."
                  rows={6}
                  className="font-mono text-sm"
                />
              </div>
            )}
          </CardContent>
        </Card>

        {/* Task Status */}
        <Card>
          <CardHeader>
            <CardTitle>حالة المهمة</CardTitle>
            <CardDescription>تحديث حالة المهمة الحالية</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              <Label htmlFor="status">الحالة</Label>
              <Select value={status} onValueChange={setStatus}>
                <SelectTrigger id="status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {STATUS_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </CardContent>
        </Card>

        {/* Financial Information */}
        <Card>
          <CardHeader>
            <CardTitle>المعلومات المالية</CardTitle>
            <CardDescription>
              {isModerator
                ? 'عرض البيانات المالية (للتعديل تواصل مع المدير)'
                : 'تحديث البيانات المالية للمهمة'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {!canEditFinancial && (
              <div className="p-3 bg-yellow-50 dark:bg-yellow-950 border border-yellow-200 dark:border-yellow-800 rounded-lg">
                <p className="text-sm text-yellow-800 dark:text-yellow-200">
                  ملاحظة: لا يمكن تعديل المبالغ المالية. فقط المدير يمكنه ذلك.
                </p>
              </div>
            )}

            {/* Currency */}
            <div className="space-y-2">
              <Label htmlFor="currency">العملة</Label>
              <Select
                value={financialCurrency}
                onValueChange={setFinancialCurrency}
                disabled={!canEditFinancial}
              >
                <SelectTrigger id="currency">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="EGP">جنيه مصري (EGP)</SelectItem>
                  <SelectItem value="USD">دولار أمريكي (USD)</SelectItem>
                  <SelectItem value="SAR">ريال سعودي (SAR)</SelectItem>
                  <SelectItem value="AED">درهم إماراتي (AED)</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Total Amount */}
              <div className="space-y-2">
                <Label htmlFor="financialTotal">المبلغ الإجمالي</Label>
                <Input
                  id="financialTotal"
                  type="number"
                  min="0"
                  step="0.01"
                  value={financialTotal}
                  onChange={(e) => setFinancialTotal(e.target.value)}
                  placeholder="0.00"
                  disabled={!canEditFinancial}
                  className={!canEditFinancial ? 'bg-muted cursor-not-allowed' : ''}
                />
              </div>

              {/* Paid Amount */}
              <div className="space-y-2">
                <Label htmlFor="financialPaid">المبلغ المدفوع</Label>
                <Input
                  id="financialPaid"
                  type="number"
                  min="0"
                  step="0.01"
                  value={financialPaid}
                  onChange={(e) => setFinancialPaid(e.target.value)}
                  placeholder="0.00"
                  disabled={!canEditFinancial}
                  className={!canEditFinancial ? 'bg-muted cursor-not-allowed' : ''}
                />
              </div>
            </div>

            {/* Remaining (calculated) */}
            {financialTotal && financialPaid && (
              <div className="p-4 bg-muted rounded-lg">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">المبلغ المتبقي:</span>
                  <span className="text-lg font-bold">
                    {(parseFloat(financialTotal) - parseFloat(financialPaid)).toFixed(2)}{' '}
                    {financialCurrency}
                  </span>
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {/* SMS Payment Linking */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <MessageSquare className="h-5 w-5 text-emerald-600" />
              ربط رسائل الدفع SMS
            </CardTitle>
            <CardDescription>
              ربط رسائل SMS المستلمة بالمهمة للتحقق من الدفع
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {/* رسالة SMS للدفعة الأولى */}
            <div className="space-y-2">
              <Label>رسالة SMS للدفعة الأولى (المبلغ المدفوع)</Label>
              {originalLinkedSmsId ? (
                // مربوطة مسبقاً - مقفلة
                <div className="flex items-center gap-2 p-3 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 rounded-lg">
                  <Lock className="h-4 w-4 text-emerald-600" />
                  <span className="text-sm text-emerald-700 dark:text-emerald-300">
                    ✅ مربوطة برسالة SMS (ID: {originalLinkedSmsId.slice(-8)})
                  </span>
                  {isAdmin && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="mr-auto text-red-600 hover:text-red-700 hover:bg-red-50"
                      disabled={unlinkingSms}
                      onClick={() => handleUnlinkSms(originalLinkedSmsId, 1)}
                    >
                      {unlinkingSms ? <Loader2 className="h-4 w-4 animate-spin" /> : 'إلغاء الربط'}
                    </Button>
                  )}
                </div>
              ) : (
                // غير مربوطة - يمكن الاختيار
                <>
                  <Select 
                    value={selectedSmsPaymentId || '_none'} 
                    onValueChange={(val) => setSelectedSmsPaymentId(val === '_none' ? '' : val)}
                  >
                    <SelectTrigger className={selectedSmsPaymentId ? 'border-emerald-500' : ''}>
                      <SelectValue placeholder={smsPaymentsLoading ? 'جاري التحميل...' : 'اختر رسالة الدفع...'} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="_none">-- بدون ربط --</SelectItem>
                      {availableSmsPayments
                        .filter(p => p.id !== selectedSmsPaymentId2)
                        .map((payment) => (
                          <SelectItem key={payment.id} value={payment.id}>
                            {formatSmsPaymentForDropdown(payment)}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                  {selectedSmsPaymentId && (
                    <p className="text-xs text-emerald-600 flex items-center gap-1">
                      <Check className="h-3 w-3" /> تم اختيار رسالة - ستُقفل بعد الحفظ
                    </p>
                  )}
                  {/* تحذير عدم تطابق المبلغ */}
                  {selectedSmsPaymentId && financialPaid && (() => {
                    const selectedPayment = availableSmsPayments.find(p => p.id === selectedSmsPaymentId);
                    const paidAmount = parseFloat(financialPaid);
                    if (selectedPayment?.extractedAmount && Math.abs(selectedPayment.extractedAmount - paidAmount) > 5) {
                      return (
                        <Alert className="bg-red-50 dark:bg-red-950/30 border-red-200">
                          <AlertCircle className="h-4 w-4 text-red-600" />
                          <AlertDescription className="text-red-700 dark:text-red-300 text-sm">
                            ⚠️ المبلغ لا يتطابق! SMS: {selectedPayment.extractedAmount} جنيه ≠ المدفوع: {paidAmount} جنيه
                          </AlertDescription>
                        </Alert>
                      );
                    }
                    return null;
                  })()}
                </>
              )}
            </div>

            {/* رسالة SMS للدفعة الثانية */}
            <div className="space-y-2">
              <Label>رسالة SMS للدفعة الثانية (المبلغ المتبقي)</Label>
              {originalLinkedSmsId2 ? (
                // مربوطة مسبقاً - مقفلة
                <div className="flex items-center gap-2 p-3 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 rounded-lg">
                  <Lock className="h-4 w-4 text-emerald-600" />
                  <span className="text-sm text-emerald-700 dark:text-emerald-300">
                    ✅ مربوطة برسالة SMS (ID: {originalLinkedSmsId2.slice(-8)})
                  </span>
                  {isAdmin && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="mr-auto text-red-600 hover:text-red-700 hover:bg-red-50"
                      disabled={unlinkingSms}
                      onClick={() => handleUnlinkSms(originalLinkedSmsId2, 2)}
                    >
                      {unlinkingSms ? <Loader2 className="h-4 w-4 animate-spin" /> : 'إلغاء الربط'}
                    </Button>
                  )}
                </div>
              ) : (
                // غير مربوطة - يمكن الاختيار
                <>
                  <Select 
                    value={selectedSmsPaymentId2 || '_none'} 
                    onValueChange={(val) => setSelectedSmsPaymentId2(val === '_none' ? '' : val)}
                  >
                    <SelectTrigger className={selectedSmsPaymentId2 ? 'border-emerald-500' : ''}>
                      <SelectValue placeholder="اختر رسالة الدفع..." />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="_none">-- بدون ربط --</SelectItem>
                      {availableSmsPayments
                        .filter(p => p.id !== selectedSmsPaymentId)
                        .map((payment) => (
                          <SelectItem key={payment.id} value={payment.id}>
                            {formatSmsPaymentForDropdown(payment)}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                  {selectedSmsPaymentId2 && (
                    <p className="text-xs text-emerald-600 flex items-center gap-1">
                      <Check className="h-3 w-3" /> تم اختيار رسالة - ستُقفل بعد الحفظ
                    </p>
                  )}
                  {/* تحذير عدم تطابق المبلغ */}
                  {selectedSmsPaymentId2 && financialTotal && financialPaid && (() => {
                    const selectedPayment = availableSmsPayments.find(p => p.id === selectedSmsPaymentId2);
                    const remainingAmount = parseFloat(financialTotal) - parseFloat(financialPaid);
                    if (selectedPayment?.extractedAmount && remainingAmount > 0 && Math.abs(selectedPayment.extractedAmount - remainingAmount) > 5) {
                      return (
                        <Alert className="bg-red-50 dark:bg-red-950/30 border-red-200">
                          <AlertCircle className="h-4 w-4 text-red-600" />
                          <AlertDescription className="text-red-700 dark:text-red-300 text-sm">
                            ⚠️ المبلغ لا يتطابق! SMS: {selectedPayment.extractedAmount} جنيه ≠ المتبقي: {remainingAmount} جنيه
                          </AlertDescription>
                        </Alert>
                      );
                    }
                    return null;
                  })()}
                </>
              )}
            </div>

            {availableSmsPayments.length === 0 && !smsPaymentsLoading && !originalLinkedSmsId && !originalLinkedSmsId2 && (
              <p className="text-sm text-muted-foreground">
                لا توجد رسائل دفع متاحة في آخر 48 ساعة
              </p>
            )}
          </CardContent>
        </Card>

        {/* Notes */}
        <Card>
          <CardHeader>
            <CardTitle>ملاحظات</CardTitle>
            <CardDescription>ملاحظات إضافية حول المهمة</CardDescription>
          </CardHeader>
          <CardContent>
            <Textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="أي ملاحظات إضافية..."
              rows={4}
            />
          </CardContent>
        </Card>

        {/* Actions */}
        <div className="flex flex-col sm:flex-row items-center gap-3 sm:gap-4">
          <Button type="submit" disabled={saving} className="w-full sm:flex-1 order-1">
            {saving ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin mr-2" />
                جاري الحفظ...
              </>
            ) : (
              <>
                <Save className="h-4 w-4 mr-2" />
                حفظ التغييرات
              </>
            )}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => router.back()}
            disabled={saving}
            className="w-full sm:w-auto order-2"
          >
            إلغاء
          </Button>
        </div>
      </form>
    </div>
  );
}
