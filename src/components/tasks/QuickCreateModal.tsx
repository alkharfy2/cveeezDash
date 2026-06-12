'use client';

import { useState, useEffect, useCallback } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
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
import { Loader2, Zap, ExternalLink } from 'lucide-react';
import { useFirebaseApp, useUser } from '@/firebase';
import { getFirestore, collection, addDoc, serverTimestamp } from 'firebase/firestore';
import { upsertClient, updateClientStats } from '@/lib/clients-service';
import { notifyTaskCreated } from '@/lib/notifications';
import { calculateSmartAssignment } from '@/lib/task-assignment';
import { useToast } from '@/hooks/use-toast';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import type { ServiceType, DeliveryTimeType } from '@/lib/types';
import type { QuickCreatePrefill } from '@/contexts/QuickCreateContext';
import { ConversationLinkField, EMPTY_CONVERSATION_LINK, type ConversationLinkValue } from '@/components/tasks/ConversationLinkField';
import { findConversationByPhone } from '@/lib/conversation-link';
import { effectiveSlaHours } from '@/lib/sla';

// أنواع الخدمات
const SERVICE_TYPES: ServiceType[] = [
  'سيرة ذاتية (ATS)',
  'سيرة ذاتية (Standard)',
  'تحسين بروفايل لينكدإن',
  'سيرة ذاتية بنمط Europass',
  'بورتفوليو أعمال',
  'تنسيق وتجهيز 10 مواقع توظيف',
  'تعديل/تحسين السيرة',
  'سيرة ذاتية بنمط الخليج',
];

// مواعيد التسليم — يختار المودريتور المدة المناسبة لكل مهمة (تتحكم في بدء تنبيهات التأخر)
const DELIVERY_TIMES: DeliveryTimeType[] = [
  '3 ساعات',
  '6 ساعات',
  '12 ساعة',
  '24 ساعة',
  '48 ساعة',
  '72 ساعة',
];

interface QuickCreateModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  prefill?: QuickCreatePrefill;
}

export function QuickCreateModal({ open, onOpenChange, prefill }: QuickCreateModalProps) {
  const app = useFirebaseApp();
  const firestore = getFirestore(app);
  const { user } = useUser();
  const { toast } = useToast();
  const router = useRouter();

  // Form state
  const [clientName, setClientName] = useState('');
  const [clientPhone, setClientPhone] = useState('');
  const [serviceType, setServiceType] = useState<ServiceType>('سيرة ذاتية (ATS)');
  const [deliveryTime, setDeliveryTime] = useState<DeliveryTimeType>('24 ساعة');
  const [financialTotal, setFinancialTotal] = useState('');
  const [convLink, setConvLink] = useState<ConversationLinkValue>(EMPTY_CONVERSATION_LINK);

  // Internal state
  const [loading, setLoading] = useState(false);
  const [saveAndOpen, setSaveAndOpen] = useState(false);

  // Reset form when modal opens
  useEffect(() => {
    if (open) {
      setClientName(prefill?.clientName || '');
      setClientPhone(prefill?.clientPhone || '');
      setServiceType((prefill?.serviceType as ServiceType) || 'سيرة ذاتية (ATS)');
      setDeliveryTime('24 ساعة');
      setFinancialTotal(prefill?.expectedAmount ? String(prefill.expectedAmount) : '');
      setConvLink(EMPTY_CONVERSATION_LINK);
      setLoading(false);
      setSaveAndOpen(false);
    }
  }, [open, prefill]);

  const handleSave = useCallback(async (openAfterSave: boolean) => {
    // Validation
    if (!clientName.trim()) {
      toast({ variant: 'destructive', title: 'اسم العميل مطلوب' });
      return;
    }
    if (!clientPhone.trim()) {
      toast({ variant: 'destructive', title: 'رقم التليفون مطلوب' });
      return;
    }
    if (!financialTotal || parseFloat(financialTotal) <= 0) {
      toast({ variant: 'destructive', title: 'المبلغ الإجمالي مطلوب' });
      return;
    }

    // بوابة ربط المحادثة: لازم محادثة (يدوي أو تطابق تلقائي) أو رقم خارجي
    const isExternalTask = convLink.mode === 'external';
    let linkedConversationId: string | null = null;
    let conversationLinkSource: 'manual' | 'auto' | null = null;
    if (!isExternalTask) {
      if (convLink.conversationId) {
        linkedConversationId = convLink.conversationId;
        conversationLinkSource = 'manual';
      } else {
        const match = await findConversationByPhone(firestore, clientPhone);
        if (match) {
          linkedConversationId = match.id;
          conversationLinkSource = 'auto';
        }
      }
      if (!linkedConversationId) {
        toast({
          variant: 'destructive',
          title: 'مطلوب ربط محادثة',
          description: 'اختر محادثة العميل، أو حدّد «رقم خارجي» لو المهمة مش من الإنبوكس.',
        });
        return;
      }
    }

    setLoading(true);
    setSaveAndOpen(openAfterSave);

    try {
      const taskId = `${Date.now()}`;
      const totalAmount = parseFloat(financialTotal);

      // Smart Assignment — get best designer automatically
      let designerId = '';
      try {
        const assignment = await calculateSmartAssignment(firestore, serviceType);
        if (assignment.recommended && !assignment.recommended.blocked) {
          designerId = assignment.recommended.uid;
        } else if (assignment.designers.length > 0) {
          const available = assignment.designers.find(d => !d.blocked);
          if (available) designerId = available.uid;
        }
      } catch (err) {
        console.error('Smart assignment error:', err);
      }

      // Upsert client
      const clientId = await upsertClient(firestore, {
        name: clientName.trim(),
        phone: clientPhone.trim(),
      });

      // موعد التسليم: نافذة الـ SLA حسب المدة المختارة — و10 أيام تلقائياً لخدمة لينكدإن
      const now = new Date();
      const slaHours = effectiveSlaHours([{ type: serviceType, language: 'عربي', deliveryTime }]);
      const dueDate = new Date(now);
      dueDate.setHours(dueDate.getHours() + slaHours);

      // Build task data
      const taskData = {
        taskId,
        // الحملة تُسنَد تلقائياً من المحادثة المرتبطة — لم تعد تُختار يدوياً
        campaignId: '',
        campaignName: '',
        clientId,
        clientName: clientName.trim(),
        clientJobTitle: null,
        clientPhone: clientPhone.trim(),
        clientEmail: null,
        clientWhatsapp: null,
        clientAddress: null,
        clientEducation: null,
        clientSkills: null,
        clientSkillsList: [],
        clientExperience: null,
        clientExperienceList: [],
        clientLinkedIn: null,
        clientCountry: null,
        clientBirthYear: null,
        services: [{
          type: serviceType,
          language: 'عربي' as const,
          deliveryTime,
          notes: '',
        }],
        designerId,
        moderatorId: user?.uid || '',
        status: 'new',
        priority: 'medium' as const,
        paymentStatus: totalAmount > 0 ? 'paid' as const : 'unpaid' as const,
        financialTotal: totalAmount,
        financialPaid: totalAmount, // Default: full payment
        financialRemaining: 0,
        financialCurrency: 'EGP' as const,
        whatsappSource: '',
        paymentMethod: 'تحويل',
        oldCvUrls: [],
        certificatesUrls: [],
        imagesUrls: [],
        payment1Urls: [],
        payment2Urls: [],
        deliveryUrls: [],
        notes: '',
        conversation: '',
        conversationId: linkedConversationId,
        conversationLinkSource,
        isExternalTask,
        deliveryLink: '',
        taskDate: now,
        dueDate,
        createdAt: serverTimestamp(),
        createdBy: user?.uid || '',
        updatedAt: serverTimestamp(),
        linkedSmsPaymentId: null,
        linkedSmsPaymentId2: null,
        hasUnlinkedPayment: totalAmount > 0,
      };

      // Create task in Firestore
      const docRef = await addDoc(collection(firestore, 'tasks'), taskData);

      // Update client stats
      if (clientId) {
        try {
          await updateClientStats(firestore, clientId, totalAmount, false);
        } catch (err) {
          console.error('Error updating client stats:', err);
        }
      }

      // Send notifications
      if (designerId) {
        try {
          await notifyTaskCreated(firestore, docRef.id, taskId, clientName.trim(), designerId, user?.uid || '');
        } catch (err) {
          console.error('Error sending notifications:', err);
        }
      }

      onOpenChange(false);

      toast({
        title: 'تم إنشاء المهمة بنجاح',
        description: `رقم المهمة: #${taskId.slice(-8)}. البيانات التفصيلية يمكن إضافتها لاحقاً.`,
        action: (
          <Button variant="outline" size="sm" onClick={() => router.push(`/dashboard/tasks/${docRef.id}`)}>
            فتح المهمة
          </Button>
        ),
      });

      if (openAfterSave) {
        router.push(`/dashboard/tasks/${docRef.id}`);
      }
    } catch (error: any) {
      console.error('Quick create error:', error);
      toast({
        variant: 'destructive',
        title: 'فشل إنشاء المهمة',
        description: error.message || 'حدث خطأ أثناء الإنشاء',
      });
    } finally {
      setLoading(false);
      setSaveAndOpen(false);
    }
  }, [clientName, clientPhone, serviceType, deliveryTime, financialTotal, convLink, firestore, user, toast, router, onOpenChange]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" dir="rtl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Zap className="w-5 h-5 text-amber-500" />
            إنشاء مهمة سريع
          </DialogTitle>
          <DialogDescription>
            أدخل البيانات الأساسية فقط — باقي التفاصيل يمكن إضافتها لاحقاً
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {/* Client Name */}
          <div className="space-y-2">
            <Label htmlFor="quick-name">اسم العميل <span className="text-red-500">*</span></Label>
            <Input
              id="quick-name"
              value={clientName}
              onChange={(e) => setClientName(e.target.value)}
              placeholder="أدخل اسم العميل"
              disabled={loading}
              autoFocus
            />
          </div>

          {/* Phone */}
          <div className="space-y-2">
            <Label htmlFor="quick-phone">رقم التليفون <span className="text-red-500">*</span></Label>
            <Input
              id="quick-phone"
              value={clientPhone}
              onChange={(e) => setClientPhone(e.target.value)}
              placeholder="01XXXXXXXXX"
              disabled={loading}
              dir="ltr"
            />
          </div>

          {/* Conversation link */}
          <div className="space-y-2">
            <Label>ربط المحادثة <span className="text-red-500">*</span></Label>
            <ConversationLinkField
              firestore={firestore}
              value={convLink}
              onChange={setConvLink}
              clientPhone={clientPhone}
              disabled={loading}
            />
          </div>

          {/* Service Type */}
          <div className="space-y-2">
            <Label>نوع الخدمة</Label>
            <Select value={serviceType} onValueChange={(v) => setServiceType(v as ServiceType)} disabled={loading}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SERVICE_TYPES.map((type) => (
                  <SelectItem key={type} value={type}>{type}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Delivery Time — يتحكم في موعد التسليم وبدء تنبيهات التأخر */}
          <div className="space-y-2">
            <Label>وقت التسليم</Label>
            <Select value={deliveryTime} onValueChange={(v) => setDeliveryTime(v as DeliveryTimeType)} disabled={loading}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {DELIVERY_TIMES.map((time) => (
                  <SelectItem key={time} value={time}>{time}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {serviceType === 'تحسين بروفايل لينكدإن' && (
              <p className="text-xs text-muted-foreground">
                خدمة لينكدإن مدتها 10 أيام تلقائياً — تنبيهات التأخر تبدأ قبل الموعد بيومين.
              </p>
            )}
          </div>

          {/* Financial Total */}
          <div className="space-y-2">
            <Label htmlFor="quick-total">المبلغ الإجمالي (ج.م) <span className="text-red-500">*</span></Label>
            <Input
              id="quick-total"
              type="number"
              value={financialTotal}
              onChange={(e) => setFinancialTotal(e.target.value)}
              placeholder="0"
              min="0"
              disabled={loading}
              dir="ltr"
            />
          </div>
        </div>

        <DialogFooter className="flex-col gap-2 sm:flex-col">
          <div className="flex gap-2 w-full">
            <Button
              onClick={() => handleSave(false)}
              disabled={loading}
              className="flex-1"
            >
              {loading && !saveAndOpen ? <Loader2 className="w-4 h-4 animate-spin ml-2" /> : null}
              حفظ
            </Button>
            <Button
              variant="outline"
              onClick={() => handleSave(true)}
              disabled={loading}
              className="flex-1"
            >
              {loading && saveAndOpen ? <Loader2 className="w-4 h-4 animate-spin ml-2" /> : null}
              حفظ وفتح التفاصيل
            </Button>
          </div>
          <div className="text-center text-sm text-muted-foreground">
            محتاج تدخل بيانات أكتر؟{' '}
            <Link
              href="/dashboard/create-task"
              onClick={() => onOpenChange(false)}
              className="text-primary hover:underline inline-flex items-center gap-1"
            >
              افتح الفورم الكامل
              <ExternalLink className="w-3 h-3" />
            </Link>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
