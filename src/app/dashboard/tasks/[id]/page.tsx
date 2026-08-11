'use client';
import { apiFetch } from '@/lib/api-client';

import { useState, useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Skeleton } from '@/components/ui/skeleton';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useToast } from '@/hooks/use-toast';
import { useUser, useFirestore } from '@/firebase';
import { useLanguage } from '@/contexts/LanguageContext';
import { doc, getDoc, updateDoc, deleteDoc, serverTimestamp, collection, query, where, getDocs, getCountFromServer, Timestamp } from 'firebase/firestore';
import {
  ArrowLeft,
  FileText,
  Edit,
  Loader2,
  Trash2,
  Receipt,
  ArrowRightLeft,
  Sparkles,
  ShieldCheck,
  Search,
  MessageCircle,
  Star,
  ThumbsUp,
  ThumbsDown,
  Play,
  Flame,
  Megaphone,
} from 'lucide-react';
import { uploadMultipleFiles } from '@/lib/storage-service';
import { STORAGE_FOLDERS } from '@/lib/r2';
import { notifyTaskStatusChanged, notifyDeliveryUploaded } from '@/lib/notifications';

// Fire-and-forget: tells the WhatsApp follow-up engine to schedule a utility
// template (5 min later) when a task transitions into a status that has an
// approved Meta template mapped (e.g. to_review → cveeez_task_review).
async function triggerTaskStatusTemplate(task: any, newStatus: string) {
  try {
    await apiFetch('/api/whatsapp/task-trigger', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        task: {
          id: task.id,
          taskId: task.taskId,
          clientName: task.clientName,
          clientPhone: task.clientPhone,
          clientWhatsapp: task.clientWhatsapp,
        },
        newStatus,
      }),
    });
  } catch (err) {
    console.error('Task trigger failed:', err);
  }
}
import { TaskTimeline } from '@/components/tasks/TaskTimeline';
import { ScopedConversation } from '@/components/whatsapp/scoped-conversation';
import { TaskComments } from '@/components/tasks/TaskComments';
import { FilePreviewModal } from '@/components/tasks/FilePreviewModal';
import { TransferTaskDialog } from '@/components/tasks/TransferTaskDialog';
import { HarvestReviewDialog } from '@/components/tasks/HarvestReviewDialog';
import { createInvoiceFromTask } from '@/lib/invoice-service';
import { ExportTaskPDFButton } from '@/components/dashboard/export-pdf-button';
import { DetailsTab, FilesTab, DeliveryTab, FinancialTab } from './_components';
import { QCChecklistTab } from '@/components/qc-checklist/qc-checklist-tab';
import { CvWriter } from '@/components/cv-writer/cv-writer';
import { RejectionModal } from '@/components/rejection/rejection-modal';
import { RejectionHistory } from '@/components/rejection/rejection-history';
import { ClientFeedback } from '@/components/tasks/ClientFeedback';
import { WorkflowProgressBar } from '@/components/tasks/WorkflowProgressBar';
import type { TaskQCChecklist, TaskStatus, VisualQcResult } from '@/lib/types';

// دالة للحصول على لون الحالة
const getStatusColor = (status: string) => {
  const colors: Record<string, string> = {
    new: 'bg-blue-500',
    in_progress: 'bg-yellow-500',
    submitted: 'bg-purple-500',
    to_review: 'bg-orange-500',
    done: 'bg-green-500',
    cancelled: 'bg-gray-500',
    revision: 'bg-red-400',
    rejected: 'bg-red-600',
  };
  return colors[status] || 'bg-gray-500';
};

// دالة للحصول على نص الحالة بالعربية
const getStatusText = (status: string) => {
  const texts: Record<string, string> = {
    new: 'جديد',
    in_progress: 'قيد التنفيذ',
    submitted: 'تم التسليم',
    to_review: 'قيد المراجعة',
    done: 'مكتمل',
    cancelled: 'ملغي',
    revision: 'مطلوب تعديل',
    rejected: 'مرفوض',
  };
  return texts[status] || status;
};

// دالة للحصول على نص الأولوية بالعربية
const getPriorityText = (priority: string) => {
  const texts: Record<string, string> = {
    low: 'عادي',
    medium: 'متوسط',
    high: 'مستعجل',
  };
  return texts[priority] || priority;
};

// دالة للحصول على لون الأولوية
const getPriorityColor = (priority: string) => {
  const colors: Record<string, string> = {
    low: 'bg-gray-100 text-gray-800',
    medium: 'bg-yellow-100 text-yellow-800',
    high: 'bg-red-100 text-red-800',
  };
  return colors[priority] || 'bg-gray-100 text-gray-800';
};

// دالة لتنسيق التاريخ
const formatDate = (date: any) => {
  if (!date) return 'غير محدد';
  const d = date.toDate ? date.toDate() : new Date(date);
  return d.toLocaleDateString('ar-EG', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
};

export default function TaskDetailsPage() {
  const params = useParams();
  const router = useRouter();
  const { user } = useUser();
  const firestore = useFirestore();
  const { toast } = useToast();
  const { t } = useLanguage();

  const [task, setTask] = useState<any>(null);
  const [designer, setDesigner] = useState<any>(null);
  const [moderator, setModerator] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [updating, setUpdating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [creatingInvoice, setCreatingInvoice] = useState(false);
  const [newStatus, setNewStatus] = useState('');
  const [deliveryUrls, setDeliveryUrls] = useState<string[]>([]);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [showTransferDialog, setShowTransferDialog] = useState(false);
  const [previewFiles, setPreviewFiles] = useState<any[]>([]);
  const [previewIndex, setPreviewIndex] = useState(0);
  const [showPreview, setShowPreview] = useState(false);
  const [showRejectionModal, setShowRejectionModal] = useState(false);
  const [rejectionNewStatus, setRejectionNewStatus] = useState<'revision' | 'rejected'>('revision');

  // WhatsApp conversation ID for linking
  const [whatsappConvId, setWhatsappConvId] = useState<string | null>(null);
  // True once we've actually queried for a conversation (so we can show a
  // disabled "no conversation" button instead of silently hiding it).
  const [whatsappConvSearched, setWhatsappConvSearched] = useState(false);
  // Designer-scoped single-client conversation modal.
  const [showScopedConv, setShowScopedConv] = useState(false);
  // Controlled tab so the "Generate CV" button can switch to the in-task writer.
  const [activeTab, setActiveTab] = useState('details');
  // عدد التعليقات الجديدة منذ آخر فتح لتاب «التعليقات» (lastSeen في localStorage)
  const [unreadComments, setUnreadComments] = useState(0);
  // زر «استعجال» — المودريتور ينبه المصمم إن العميل بيستعجل
  const [rushing, setRushing] = useState(false);

  // حالة مرفقات العميل للتعديل
  const [oldCvUrls, setOldCvUrls] = useState<string[]>([]);
  const [certificatesUrls, setCertificatesUrls] = useState<string[]>([]);
  const [imagesUrls, setImagesUrls] = useState<string[]>([]);
  const [payment1Urls, setPayment1Urls] = useState<string[]>([]);
  const [payment2Urls, setPayment2Urls] = useState<string[]>([]);
  const [secondPaymentAmount, setSecondPaymentAmount] = useState<number>(0);
  const [secondPaymentMethod, setSecondPaymentMethod] = useState<string>('');

  // تحميل بيانات المهمة
  useEffect(() => {
    const loadTask = async () => {
      if (!params.id) return;

      try {
        setLoading(true);
        const taskDoc = await getDoc(doc(firestore, 'tasks', params.id as string));

        if (!taskDoc.exists()) {
          toast({
            variant: 'destructive',
            title: 'خطأ',
            description: 'المهمة غير موجودة',
          });
          router.push('/dashboard');
          return;
        }

        const taskData = { id: taskDoc.id, ...taskDoc.data() } as any;
        setTask(taskData);
        setNewStatus(taskData.status || 'new');
        setDeliveryUrls(taskData.deliveryUrls || []);

        // تهيئة مرفقات العميل
        setOldCvUrls(taskData.oldCvUrls || []);
        setCertificatesUrls(taskData.certificatesUrls || []);
        setImagesUrls(taskData.imagesUrls || []);
        setPayment1Urls(taskData.payment1Urls || []);
        setPayment2Urls(taskData.payment2Urls || []);

        // جلب بيانات المصمم
        if (taskData.designerId) {
          try {
            const designerDoc = await getDoc(doc(firestore, 'users', taskData.designerId));
            if (designerDoc.exists()) {
              setDesigner({ id: designerDoc.id, ...designerDoc.data() });
            }
          } catch (error) {
            console.error('Error loading designer:', error);
          }
        }

        // جلب بيانات المودريتور
        if (taskData.moderatorId) {
          try {
            const moderatorDoc = await getDoc(doc(firestore, 'users', taskData.moderatorId));
            if (moderatorDoc.exists()) {
              setModerator({ id: moderatorDoc.id, ...moderatorDoc.data() });
            }
          } catch (error) {
            console.error('Error loading moderator:', error);
          }
        }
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

  // البحث عن محادثة واتساب مرتبطة بالعميل
  useEffect(() => {
    // 1) لو المهمة متربطة صراحةً بمحادثة (وقت الإنشاء) استخدمها مباشرة
    if (task?.conversationId) {
      setWhatsappConvId(String(task.conversationId));
      setWhatsappConvSearched(true);
      return;
    }
    // 2) مهمة من رقم خارجي → لا توجد محادثة إنبوكس
    if (task?.isExternalTask) {
      setWhatsappConvId(null);
      setWhatsappConvSearched(true);
      return;
    }
    // 3) المهام القديمة بدون ربط → fallback بالبحث عبر رقم الهاتف
    if (!task?.clientPhone && !task?.clientWhatsapp) return;
    const phone = (task.clientPhone || task.clientWhatsapp || '').replace(/[^0-9]/g, '');
    if (!phone) return;

    const vars = new Set<string>();
    vars.add(phone);
    vars.add(`+${phone}`);
    if (phone.startsWith('0')) vars.add(phone.substring(1));
    const stripped = phone.startsWith('0') ? phone.substring(1) : phone;
    if (!stripped.startsWith('20')) { vars.add(`20${stripped}`); vars.add(`+20${stripped}`); }
    if (phone.length > 10) {
      const local = phone.substring(phone.length - 10);
      vars.add(local);
      vars.add(`0${local}`);
    }
    const unique = Array.from(vars).slice(0, 10);

    const convRef = collection(firestore, 'whatsapp_conversations');
    const q = query(convRef, where('clientPhone', 'in', unique));
    setWhatsappConvSearched(false);
    getDocs(q).then((snap) => {
      setWhatsappConvId(!snap.empty ? snap.docs[0].id : null);
    }).catch(() => {
      setWhatsappConvId(null);
    }).finally(() => setWhatsappConvSearched(true));
  }, [task?.conversationId, task?.isExternalTask, task?.clientPhone, task?.clientWhatsapp, firestore]);

  // Badge التعليقات الغير مقروءة: count query واحدة (قراءة واحدة تقريباً) عند فتح
  // الصفحة، باستخدام آخر وقت مشاهدة محفوظ محلياً لكل مستخدم/مهمة.
  useEffect(() => {
    if (!task?.id || !user?.uid || !firestore) return;
    const key = `task_comments_seen_${task.id}_${user.uid}`;
    const lastSeen = Number(localStorage.getItem(key) || 0);
    const base = collection(firestore, 'taskComments');
    const q =
      lastSeen > 0
        ? query(base, where('taskId', '==', task.id), where('createdAt', '>', Timestamp.fromMillis(lastSeen)))
        : query(base, where('taskId', '==', task.id));
    getCountFromServer(q)
      .then((snap) => setUnreadComments(snap.data().count))
      .catch(() => setUnreadComments(0));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task?.id, user?.uid, firestore]);

  // فتح تاب التعليقات = اعتبار الكل مقروء
  useEffect(() => {
    if (activeTab !== 'comments' || !task?.id || !user?.uid) return;
    localStorage.setItem(`task_comments_seen_${task.id}_${user.uid}`, String(Date.now()));
    setUnreadComments(0);
  }, [activeTab, task?.id, user?.uid]);

  // «استعجال» — إشعار واتساب + جرس + FCM للمصمم إن العميل بيستعجل (cooldown 5 دقايق)
  const handleRush = async () => {
    if (!task?.id || rushing) return;
    setRushing(true);
    try {
      const res = await apiFetch('/api/whatsapp/task-rush', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId: task.id }),
      });
      const d = await res.json().catch(() => ({}));
      if (d?.cooldown) {
        toast({ title: '⏳ استنى شوية', description: 'تم إرسال استعجال لنفس المهمة من قريب — جرّب بعد 5 دقايق' });
      } else if (d?.ok) {
        toast({ title: '🔥 تم الإرسال', description: 'وصل للمصمم تنبيه استعجال على الواتساب' });
      } else if (res.ok) {
        toast({ title: 'تم التنبيه', description: 'وصل إشعار داخلي للمصمم (واتساب متعذر — النافذة مقفولة أو لا يوجد رقم)' });
      } else {
        toast({ variant: 'destructive', title: 'فشل', description: d?.error || 'تعذر إرسال الاستعجال' });
      }
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'فشل', description: e?.message || 'خطأ في الشبكة' });
    } finally {
      setRushing(false);
    }
  };

  // تحديث حالة المهمة
  const handleUpdateStatus = async () => {
    if (!task || newStatus === task.status) return;

    // حماية: المصمم لا يستطيع تحويل المهمة لـ to_review (قيد المراجعة) —
    // هذه صلاحية حصرية للمشرف/الأدمن. (يعكس قاعدة DESIGNER_SUBMIT_ONLY على السيرفر)
    if (user?.role === 'designer' && newStatus === 'to_review') {
      toast({
        variant: 'destructive',
        title: 'غير مسموح',
        description: 'تحويل المهمة لـ "قيد المراجعة" من صلاحيات المشرف فقط.',
      });
      return;
    }

    // QC تنبيه فقط (غير إلزامي) عند التحويل لـ done
    if (newStatus === 'done') {
      try {
        const freshTaskDoc = await getDoc(doc(firestore, 'tasks', task.id));
        const freshQc = freshTaskDoc.data()?.qcChecklist as TaskQCChecklist | undefined;
        if (!freshQc?.isComplete) {
          toast({
            title: '⚠️ تنبيه: فحص الجودة غير مكتمل',
            description: 'يُفضل إكمال فحص الجودة (QC) قبل تحويل المهمة لمكتمل.',
          });
        }
        // تحديث الـ local state بأحدث بيانات QC
        if (freshQc) {
          setTask((prev: any) => ({ ...prev, qcChecklist: freshQc }));
        }
      } catch {
        // لو فشل التحقق نكمل عادي
      }
    }

    // Rejection Gate: فتح نافذة تسجيل سبب الرفض
    if (newStatus === 'revision' || newStatus === 'rejected') {
      setRejectionNewStatus(newStatus as 'revision' | 'rejected');
      setShowRejectionModal(true);
      return;
    }

    setUpdating(true);
    const previousStatus = task.status; // قبل التحديث — لإطلاق إشعار المراجعة عند الانتقال الفعلي فقط
    try {
      // انتقالات التسليم (submitted/to_review/done) لازم تعدّي على بوابة الدفع (سيرفر) —
      // القواعد بتمنعها من الكلاينت. الحالات الأخرى عادية من الكلاينت.
      const DELIVERED_STATUSES = ['submitted', 'to_review', 'done'];
      if (DELIVERED_STATUSES.includes(newStatus)) {
        const gateRes = await apiFetch('/api/tasks/deliver', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ taskId: task.id, status: newStatus }),
        });
        const gateData = await gateRes.json().catch(() => ({}));
        if (gateRes.status === 402) {
          setNewStatus(task.status); // ارجع القائمة لحالتها الحقيقية (الانتقال اترفض)
          toast({
            variant: 'destructive',
            title: '🔒 الدفع غير مكتمل',
            description: 'مينفعش تحويل المهمة لحالة تسليم قبل تحصيل قيمة الدفع المطلوبة.',
          });
          return;
        }
        if (!gateRes.ok) throw new Error(gateData?.error || 'تعذّر تحديث الحالة');
      } else {
        await updateDoc(doc(firestore, 'tasks', task.id), {
          status: newStatus,
          updatedAt: serverTimestamp(),
        });
      }

      setTask({ ...task, status: newStatus });

      // التحويل لـ"تم التسليم" من القائمة = نفس إشعار "مرسل للمراجعة" (واتساب + FCM
      // للمودريتور صاحب المهمة + مودريتورز الشيفت) اللي بيطلع من زر رفع التسليم.
      if (newStatus === 'submitted' && previousStatus !== 'submitted') {
        apiFetch('/api/whatsapp/task-review', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ taskId: task.id, previousStatus }),
        }).catch(() => {});
      }

      // إرسال إشعار بتحديث الحالة
      try {
        await notifyTaskStatusChanged(
          firestore,
          task.id,
          task.taskId,
          task.clientName,
          newStatus,
          task.moderatorId,
          task.designerId
        );
      } catch (notifError) {
        console.error('Error sending notification:', notifError);
      }

      triggerTaskStatusTemplate(task, newStatus);

      toast({
        title: 'تم التحديث',
        description: `تم تغيير الحالة إلى: ${getStatusText(newStatus)}`,
      });
    } catch (error: any) {
      toast({
        variant: 'destructive',
        title: 'فشل',
        description: error.message,
      });
    } finally {
      setUpdating(false);
    }
  };

  // تسجيل بدء العمل على المهمة (يضبط designerAckedAt ويسكِت تنبيه "ابدأ الآن")
  const handleAcknowledge = async () => {
    if (!task || task.designerAckedAt) return;
    setUpdating(true);
    try {
      const updates: any = { designerAckedAt: serverTimestamp(), updatedAt: serverTimestamp() };
      if (task.status === 'new') updates.status = 'in_progress';
      await updateDoc(doc(firestore, 'tasks', task.id), updates);
      setTask({ ...task, ...updates, designerAckedAt: new Date(), status: updates.status || task.status });
      if (updates.status) setNewStatus(updates.status);
      toast({ title: 'تم', description: 'تم تسجيل بدء العمل على المهمة' });
    } catch (error: any) {
      toast({ variant: 'destructive', title: 'فشل', description: error.message });
    } finally {
      setUpdating(false);
    }
  };

  // فتح المحادثة: المصمم يفتح نافذة مقيّدة بالعميل، باقي الأدوار يذهبون للـ inbox الكامل
  const openConversation = () => {
    if (!whatsappConvId) return;
    if (user?.role === 'designer') {
      setShowScopedConv(true);
    } else {
      router.push(`/dashboard/whatsapp?conversation=${whatsappConvId}`);
    }
  };

  // حذف المهمة
  const handleDeleteTask = async () => {
    if (!task) return;

    setDeleting(true);
    try {
      await deleteDoc(doc(firestore, 'tasks', task.id));
      toast({
        title: 'تم الحذف',
        description: 'تم حذف المهمة بنجاح',
      });
      router.push('/dashboard/tasks');
    } catch (error: any) {
      toast({
        variant: 'destructive',
        title: 'فشل',
        description: error.message,
      });
      setDeleting(false);
    }
  };

  // إنشاء فاتورة من المهمة
  const handleCreateInvoice = async () => {
    if (!task || !user) return;

    setCreatingInvoice(true);
    try {
      const companyData = {
        companyName: 'Cveezy',
        companyAddress: 'القاهرة، مصر',
        companyPhone: '+20 123 456 7890',
        companyEmail: 'info@cveezy.com',
        companyTaxId: '123-456-789',
      };

      const invoiceId = await createInvoiceFromTask(
        firestore,
        task,
        user.uid,
        companyData,
        {
          taxRate: 0, // 0% ضريبة (يمكن تخصيصها)
          discount: 0,
          dueDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000), // استحقاق بعد 7 أيام
        }
      );

      toast({
        title: 'تم إنشاء الفاتورة',
        description: 'تم إنشاء الفاتورة بنجاح',
      });

      // الانتقال لصفحة الفاتورة
      router.push(`/dashboard/invoices/${invoiceId}`);
    } catch (error: any) {
      console.error('Error creating invoice:', error);
      toast({
        variant: 'destructive',
        title: 'فشل',
        description: 'فشل إنشاء الفاتورة',
      });
    } finally {
      setCreatingInvoice(false);
    }
  };

  // إعادة تحميل المهمة بعد التحويل
  const handleTransferComplete = async () => {
    if (!params.id) return;

    try {
      const taskDoc = await getDoc(doc(firestore, 'tasks', params.id as string));
      if (taskDoc.exists()) {
        const taskData = { id: taskDoc.id, ...taskDoc.data() } as any;
        setTask(taskData);

        // جلب بيانات المصمم الجديد
        if (taskData.designerId) {
          const designerDoc = await getDoc(doc(firestore, 'users', taskData.designerId));
          if (designerDoc.exists()) {
            setDesigner({ id: designerDoc.id, ...designerDoc.data() });
          }
        }

        toast({
          title: 'تم التحويل بنجاح',
          description: 'تم تحويل المهمة إلى المصمم الجديد',
        });
      }
    } catch (error) {
      console.error('Error reloading task:', error);
    }
  };

  // رفع ملفات التسليم
  const handleDeliveryUpload = async (files: File[]) => {
    const urls = await uploadMultipleFiles(files, task.taskId, STORAGE_FOLDERS.DELIVERY);
    return urls;
  };

  // حفظ ملفات التسليم
  const handleSaveDelivery = async () => {
    if (deliveryUrls.length === 0) {
      toast({
        variant: 'destructive',
        title: 'خطأ',
        description: 'يجب رفع ملف واحد على الأقل',
      });
      return;
    }

    setUpdating(true);
    const previousStatus = task.status; // captured before the update — fire the review alert only on a real transition
    try {
      // التسليم عبر بوابة السيرفر: تتحقق من الدفع وتكتب الحقول المحجوزة (deliveryUrls/status)
      // بالـ Admin SDK. قواعد Firestore بتمنع كتابتها مباشرة من الكلاينت.
      const gateRes = await apiFetch('/api/tasks/deliver', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId: task.id, deliveryUrls, status: 'submitted' }),
      });
      const gateData = await gateRes.json().catch(() => ({}));
      if (gateRes.status === 402) {
        toast({
          variant: 'destructive',
          title: '🔒 الدفع غير مكتمل',
          description: 'مينفعش تسليم المهمة قبل تحصيل قيمة الدفع المطلوبة.',
        });
        return;
      }
      if (!gateRes.ok) throw new Error(gateData?.error || 'تعذّر حفظ التسليم');

      setTask({ ...task, deliveryUrls, status: 'submitted' });
      setNewStatus('submitted');

      triggerTaskStatusTemplate(task, 'submitted');

      // إشعار "مرسل للمراجعة": واتساب + FCM للمودريتور صاحب المهمة ومودريتورز الشيفت الحالي.
      apiFetch('/api/whatsapp/task-review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId: task.id, previousStatus }),
      }).catch(() => {});

      // إرسال إشعار للمشرف بأن التسليم تم
      try {
        await notifyDeliveryUploaded(
          firestore,
          task.id,
          task.taskId,
          task.clientName,
          task.moderatorId
        );
      } catch (notifError) {
        console.error('Error sending notification:', notifError);
      }

      toast({
        title: 'تم الحفظ',
        description: 'تم رفع ملفات التسليم بنجاح',
      });
    } catch (error: any) {
      toast({
        variant: 'destructive',
        title: 'فشل',
        description: error.message,
      });
    } finally {
      setUpdating(false);
    }
  };

  // رفع مرفقات العميل مع الحفظ التلقائي في Firestore
  const handleOldCvUpload = async (files: File[]) => {
    try {
      const urls = await uploadMultipleFiles(files, task.taskId, STORAGE_FOLDERS.OLD_CV);
      // حفظ تلقائي في Firestore
      if (urls.length > 0) {
        const newUrls = [...oldCvUrls, ...urls];
        setOldCvUrls(newUrls);
        await updateDoc(doc(firestore, 'tasks', task.id), {
          oldCvUrls: newUrls,
          updatedAt: serverTimestamp(),
        });
        setTask({ ...task, oldCvUrls: newUrls });
        toast({
          title: 'تم الرفع',
          description: `تم رفع وحفظ ${urls.length} ملف بنجاح`,
        });
      }
      return urls;
    } catch (error: any) {
      toast({
        variant: 'destructive',
        title: 'فشل',
        description: error.message,
      });
      return [];
    }
  };

  const handleCertificatesUpload = async (files: File[]) => {
    try {
      const urls = await uploadMultipleFiles(files, task.taskId, STORAGE_FOLDERS.CERTIFICATES);
      // حفظ تلقائي في Firestore
      if (urls.length > 0) {
        const newUrls = [...certificatesUrls, ...urls];
        setCertificatesUrls(newUrls);
        await updateDoc(doc(firestore, 'tasks', task.id), {
          certificatesUrls: newUrls,
          updatedAt: serverTimestamp(),
        });
        setTask({ ...task, certificatesUrls: newUrls });
        toast({
          title: 'تم الرفع',
          description: `تم رفع وحفظ ${urls.length} ملف بنجاح`,
        });
      }
      return urls;
    } catch (error: any) {
      toast({
        variant: 'destructive',
        title: 'فشل',
        description: error.message,
      });
      return [];
    }
  };

  const handleImagesUpload = async (files: File[]) => {
    try {
      const urls = await uploadMultipleFiles(files, task.taskId, STORAGE_FOLDERS.IMAGES);
      // حفظ تلقائي في Firestore
      if (urls.length > 0) {
        const newUrls = [...imagesUrls, ...urls];
        setImagesUrls(newUrls);
        await updateDoc(doc(firestore, 'tasks', task.id), {
          imagesUrls: newUrls,
          updatedAt: serverTimestamp(),
        });
        setTask({ ...task, imagesUrls: newUrls });
        toast({
          title: 'تم الرفع',
          description: `تم رفع وحفظ ${urls.length} ملف بنجاح`,
        });
      }
      return urls;
    } catch (error: any) {
      toast({
        variant: 'destructive',
        title: 'فشل',
        description: error.message,
      });
      return [];
    }
  };

  const handlePayment1Upload = async (files: File[]) => {
    try {
      const urls = await uploadMultipleFiles(files, task.taskId, STORAGE_FOLDERS.PAYMENT_1);
      // حفظ تلقائي في Firestore
      if (urls.length > 0) {
        const newUrls = [...payment1Urls, ...urls];
        setPayment1Urls(newUrls);
        await updateDoc(doc(firestore, 'tasks', task.id), {
          payment1Urls: newUrls,
          updatedAt: serverTimestamp(),
        });
        setTask({ ...task, payment1Urls: newUrls });
        toast({
          title: 'تم الرفع',
          description: `تم رفع وحفظ ${urls.length} ملف بنجاح`,
        });
      }
      return urls;
    } catch (error: any) {
      toast({
        variant: 'destructive',
        title: 'فشل',
        description: error.message,
      });
      return [];
    }
  };

  const handlePayment2Upload = async (files: File[]) => {
    try {
      const urls = await uploadMultipleFiles(files, task.taskId, STORAGE_FOLDERS.PAYMENT_2);
      // حفظ تلقائي في Firestore
      if (urls.length > 0) {
        const newUrls = [...payment2Urls, ...urls];
        setPayment2Urls(newUrls);
        await updateDoc(doc(firestore, 'tasks', task.id), {
          payment2Urls: newUrls,
          updatedAt: serverTimestamp(),
        });
        setTask({ ...task, payment2Urls: newUrls });
        toast({
          title: 'تم الرفع',
          description: `تم رفع وحفظ ${urls.length} ملف بنجاح`,
        });
      }
      return urls;
    } catch (error: any) {
      toast({
        variant: 'destructive',
        title: 'فشل',
        description: error.message,
      });
      return [];
    }
  };


  // حذف ملف من مرفقات العميل
  const handleDeleteAttachment = async (type: string, index: number) => {
    const attachmentMap: Record<string, [string[], (urls: string[]) => void]> = {
      oldCv: [oldCvUrls, setOldCvUrls],
      certificates: [certificatesUrls, setCertificatesUrls],
      images: [imagesUrls, setImagesUrls],
      payment1: [payment1Urls, setPayment1Urls],
      payment2: [payment2Urls, setPayment2Urls],
    };

    const [currentUrls, setUrls] = attachmentMap[type];
    const newUrls = currentUrls.filter((_, i) => i !== index);
    setUrls(newUrls);

    // حفظ التغييرات مباشرة في قاعدة البيانات
    setUpdating(true);
    try {
      const fieldName = type === 'oldCv' ? 'oldCvUrls' : `${type}Urls`;
      await updateDoc(doc(firestore, 'tasks', task.id), {
        [fieldName]: newUrls,
        updatedAt: serverTimestamp(),
      });

      setTask({ ...task, [fieldName]: newUrls });

      toast({
        title: 'تم الحذف',
        description: 'تم حذف الملف بنجاح',
      });
    } catch (error: any) {
      toast({
        variant: 'destructive',
        title: 'فشل',
        description: error.message,
      });
      // استعادة الملف في حالة الفشل
      setUrls(currentUrls);
    } finally {
      setUpdating(false);
    }
  };

  // فتح معاينة الملف
  const handlePreviewFile = (files: string[], index: number) => {
    const fileObjects = files.map((url, i) => ({
      url,
      name: `ملف ${i + 1}`,
      type: url.toLowerCase().endsWith('.pdf') ? 'pdf' as const : 'image' as const,
    }));
    setPreviewFiles(fileObjects);
    setPreviewIndex(index);
    setShowPreview(true);
  };

  // إضافة الدفعة الثانية
  const handleAddSecondPayment = async () => {
    if (secondPaymentAmount <= 0) {
      toast({
        variant: 'destructive',
        title: 'خطأ',
        description: 'يجب إدخال مبلغ الدفعة الثانية',
      });
      return;
    }

    if (secondPaymentAmount > task.financialRemaining) {
      toast({
        variant: 'destructive',
        title: 'خطأ',
        description: `المبلغ أكبر من المتبقي (${task.financialRemaining} ${task.financialCurrency})`,
      });
      return;
    }

    if (payment2Urls.length === 0) {
      toast({
        variant: 'destructive',
        title: 'خطأ',
        description: 'يجب رفع إيصال الدفعة الثانية',
      });
      return;
    }

    setUpdating(true);
    try {
      // تسجيل الدفعة عبر السيرفر (الحقول المالية محجوزة من الكلاينت بالقواعد)
      const payRes = await apiFetch('/api/tasks/add-payment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          taskId: task.id,
          amount: secondPaymentAmount,
          method: secondPaymentMethod || task.paymentMethod,
          receiptUrls: payment2Urls,
        }),
      });
      const payData = await payRes.json().catch(() => ({}));
      if (!payRes.ok) {
        throw new Error(
          payData?.error === 'AMOUNT_EXCEEDS_REMAINING'
            ? 'المبلغ أكبر من المتبقي'
            : payData?.error || 'تعذّر إضافة الدفعة',
        );
      }
      const newPaidAmount = payData.financialPaid;
      const newRemainingAmount = payData.financialRemaining;
      const newPaymentStatus = payData.paymentStatus;

      setTask({
        ...task,
        financialPaid: newPaidAmount,
        financialRemaining: newRemainingAmount,
        paymentStatus: newPaymentStatus,
        payment2Urls,
        paymentMethod2: secondPaymentMethod || task.paymentMethod,
      });

      setSecondPaymentAmount(0);
      setSecondPaymentMethod('');

      toast({
        title: 'تم الحفظ',
        description: 'تم إضافة الدفعة الثانية بنجاح',
      });
    } catch (error: any) {
      toast({
        variant: 'destructive',
        title: 'فشل',
        description: error.message,
      });
    } finally {
      setUpdating(false);
    }
  };

  if (loading) {
    return (
      <div className="max-w-[1200px] mx-auto space-y-6">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  if (!task) {
    return (
      <div className="text-center py-12">
        <p className="text-muted-foreground">المهمة غير موجودة</p>
      </div>
    );
  }

  // التحقق من الصلاحيات
  // الجميع ما عدا المصمم يستطيع التعديل
  const canEdit = user?.role !== 'designer';
  // الأدمن فقط يستطيع الحذف
  const canDelete = user?.role === 'admin';
  const canUpdateStatus = user?.uid === task.designerId || user?.uid === task.moderatorId || user?.role === 'admin';
  // المصمم صاحب المهمة + الأدمن يستطيعون رفع ملفات التسليم
  const canUploadDelivery = user?.uid === task.designerId || user?.role === 'admin';
  // الجميع ما عدا المصمم يستطيع تعديل مرفقات العميل
  const canEditClientAttachments = user?.role !== 'designer';
  // المشرف، المدير، والقائد يستطيعون إضافة الدفعة الثانية
  const canAddSecondPayment = user?.role === 'admin' || user?.role === 'moderator' || user?.role === 'team_leader' || user?.role === 'designer_manager' || user?.role === 'moderator_manager';

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-white to-blue-50 dark:from-slate-950 dark:via-slate-900 dark:to-slate-950">
      <div className="max-w-7xl mx-auto space-y-4 sm:space-y-6 px-4 sm:px-6 lg:px-8 py-6">
        {/* Modern Header Card */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-xl border border-slate-200 dark:border-slate-800 p-4 sm:p-6 hover:shadow-2xl transition-shadow duration-300">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 sm:gap-6">
            {/* Title Section */}
            <div className="flex items-start gap-4">
              <Button
                variant="ghost"
                size="icon"
                onClick={() => router.back()}
                className="shrink-0 h-10 w-10 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <ArrowLeft className="h-5 w-5" />
              </Button>
              <div className="min-w-0 flex-1">
                <div className="flex flex-col sm:flex-row sm:items-center gap-3 mb-2">
                  <h1 className="text-2xl sm:text-3xl font-bold bg-gradient-to-r from-slate-900 to-slate-600 dark:from-slate-100 dark:to-slate-400 bg-clip-text text-transparent">
                    {task.clientName}
                  </h1>
                  <Badge className={`${getStatusColor(task.status)} text-white border-0 px-4 py-1.5 text-sm font-medium shadow-md w-fit`}>
                    {getStatusText(task.status)}
                  </Badge>
                </div>
                <div className="flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400">
                  <div className="inline-flex items-center gap-1.5 bg-slate-100 dark:bg-slate-800 px-3 py-1.5 rounded-lg">
                    <FileText className="h-3.5 w-3.5" />
                    <span className="font-medium">#{task.taskId.slice(-8)}</span>
                  </div>
                  {/* Ad source — campaign → ad set → ad (CTWA attribution) */}
                  {task.campaign?.campaignName && (
                    <div
                      className="inline-flex items-center gap-1.5 bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-400 px-3 py-1.5 rounded-lg text-xs font-medium"
                      title={`الحملة: ${task.campaign.campaignName}${task.campaign.adsetName ? `\nالمجموعة: ${task.campaign.adsetName}` : ''}${task.campaign.adName ? `\nالإعلان: ${task.campaign.adName}` : ''}`}
                    >
                      <Megaphone className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate max-w-[260px]">
                        {task.campaign.campaignName}
                        {task.campaign.adsetName ? ` • ${task.campaign.adsetName}` : ''}
                        {task.campaign.adName ? ` • ${task.campaign.adName}` : ''}
                      </span>
                    </div>
                  )}
                  {/* Client Feedback Rating Badge */}
                  {task.clientFeedback?.rating && (
                    <div className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium ${
                      task.clientFeedback.rating >= 5
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400'
                        : task.clientFeedback.rating >= 3
                        ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400'
                        : 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400'
                    }`}>
                      {task.clientFeedback.rating >= 5
                        ? <><Star className="h-3.5 w-3.5" /><span>تقييم العميل: ⭐ ممتاز</span></>
                        : task.clientFeedback.rating >= 3
                        ? <><ThumbsUp className="h-3.5 w-3.5" /><span>تقييم العميل: 👍 جيد</span></>
                        : <><ThumbsDown className="h-3.5 w-3.5" /><span>تقييم العميل: 👎 ضعيف</span></>
                      }
                    </div>
                  )}
                  {/* Service Quality Badge */}
                  {task.visualQcResults && Object.keys(task.visualQcResults).length > 0 && (
                    <ServiceQualityBadge
                      visualQcResults={task.visualQcResults}
                      serviceType={task.services?.[0]?.type || task.serviceType}
                    />
                  )}
                </div>
              </div>
            </div>

            {/* Actions */}
            <div className="flex flex-wrap items-center gap-2">
              {/* Designer: acknowledge / start the task (sets designerAckedAt, silences "start now") */}
              {user?.uid === task.designerId && !task.designerAckedAt && task.status !== 'done' && task.status !== 'cancelled' && (
                <Button
                  onClick={handleAcknowledge}
                  disabled={updating}
                  className="bg-gradient-to-r from-indigo-600 to-indigo-700 hover:from-indigo-700 hover:to-indigo-800 text-white shadow-lg hover:shadow-xl transition-all"
                >
                  <Play className="h-4 w-4 mr-2" />
                  <span className="hidden sm:inline">بدأت العمل</span>
                  <span className="sm:hidden">بدأت</span>
                </Button>
              )}
              {user?.uid === task.designerId && task.designerAckedAt && task.status !== 'done' && task.status !== 'cancelled' && (
                <Badge className="bg-indigo-100 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-400 border-0 px-3 py-1.5">
                  <Play className="h-3.5 w-3.5 mr-1" />
                  قيد العمل
                </Badge>
              )}
              {(user?.role === 'admin' || user?.role === 'moderator' || user?.role === 'team_leader' || user?.role === 'designer_manager' || user?.role === 'moderator_manager') && (
                <>
                  {task.designerId && task.status !== 'done' && task.status !== 'cancelled' && (
                    <Button
                      onClick={handleRush}
                      disabled={rushing}
                      className="bg-gradient-to-r from-orange-500 to-red-600 hover:from-orange-600 hover:to-red-700 text-white shadow-lg hover:shadow-xl transition-all"
                      title="إرسال تنبيه استعجال للمصمم (العميل بيستعجل)"
                    >
                      {rushing ? (
                        <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      ) : (
                        <Flame className="h-4 w-4 mr-2" />
                      )}
                      <span className="hidden sm:inline">استعجال</span>
                      <span className="sm:hidden">🔥</span>
                    </Button>
                  )}
                  <Button
                    onClick={() => setShowTransferDialog(true)}
                    className="bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-700 hover:to-blue-800 text-white shadow-lg hover:shadow-xl transition-all"
                  >
                    <ArrowRightLeft className="h-4 w-4 mr-2" />
                    <span className="hidden sm:inline">تحويل المهمة</span>
                    <span className="sm:hidden">تحويل</span>
                  </Button>
                  <Button
                    onClick={handleCreateInvoice}
                    disabled={creatingInvoice}
                    className="bg-gradient-to-r from-emerald-600 to-emerald-700 hover:from-emerald-700 hover:to-emerald-800 text-white shadow-lg hover:shadow-xl transition-all"
                  >
                    {creatingInvoice ? (
                      <>
                        <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                        <span>جاري...</span>
                      </>
                    ) : (
                      <>
                        <Receipt className="h-4 w-4 mr-2" />
                        <span className="hidden sm:inline">إنشاء فاتورة</span>
                        <span className="sm:hidden">فاتورة</span>
                      </>
                    )}
                  </Button>
                </>
              )}

              {/* «اسحب البيانات» — deliberately placed BEFORE «توليد السيرة».
                  That is the order of the job: gather what the client already
                  told us, then build. Tasks born from QuickCreate, the funnel
                  or a night sale arrive with every client field null, and until
                  now the only way to fill them was to read the chat and retype
                  it. */}
              {(user?.role === 'designer' || user?.role === 'moderator' || user?.role === 'admin'
                || user?.role === 'team_leader' || user?.role === 'moderator_manager'
                || user?.role === 'designer_manager') && (
                <HarvestReviewDialog
                  taskId={task.id}
                  conversationId={whatsappConvId || task.conversationId}
                  onSaved={(written) => {
                    // The page holds the task in local state (no live snapshot),
                    // so patch it rather than leaving the form showing stale
                    // values the moderator just replaced.
                    setTask((prev: any) => (prev ? { ...prev, ...written } : prev));
                  }}
                />
              )}

              {/* «أنشئ الخدمة» — builds the CV from the task's data and opens
                  the live preview. Sits right after «اسحب البيانات» because
                  that is the order of the work: gather, then build. */}
              {(user?.role === 'designer' || user?.role === 'moderator' || user?.role === 'admin'
                || user?.role === 'team_leader' || user?.role === 'moderator_manager'
                || user?.role === 'designer_manager') && (
                <Button
                  onClick={() => router.push(`/dashboard/tasks/${task.id}/cv`)}
                  className="border-0 bg-gradient-to-r from-teal-600 to-emerald-600 text-white hover:from-teal-700 hover:to-emerald-700"
                >
                  <Sparkles className="mr-2 h-4 w-4" />
                  أنشئ الخدمة
                </Button>
              )}

              {(user?.role === 'designer' || user?.role === 'moderator' || user?.role === 'admin') && (
                <Button
                  onClick={() => {
                    // Designers can't open the standalone /dashboard/cv-ai page (role-gated)
                    // → switch to the in-task CV writer tab instead.
                    if (user?.role === 'designer') {
                      setActiveTab('cv-ai');
                      return;
                    }
                    const params = new URLSearchParams({
                      taskId: task.taskId,
                      taskDocId: task.id,
                      moderatorId: task.moderatorId,
                      clientName: task.clientName,
                      clientJobTitle: task.clientJobTitle || '',
                      clientPhone: task.clientPhone,
                      clientEmail: task.clientEmail || '',
                      clientAddress: task.clientAddress || '',
                      clientEducation: task.clientEducation || '',
                      clientSkills: task.clientSkills || '',
                      clientExperience: task.clientExperience || '',
                      notes: task.notes || '',
                    });
                    router.push(`/dashboard/cv-ai?${params.toString()}`);
                  }}
                  className="bg-gradient-to-r from-teal-600 to-emerald-600 hover:from-teal-700 hover:to-emerald-700 text-white border-0"
                >
                  <Sparkles className="h-4 w-4 mr-2" />
                  {t('task.generate_cv')}
                </Button>
              )}

              {/* WhatsApp Conversation Link Button - visible to moderators and designers */}
              {(user?.role === 'admin' || user?.role === 'moderator' || user?.role === 'designer' || user?.role === 'team_leader' || user?.role === 'designer_manager' || user?.role === 'moderator_manager') && (
                whatsappConvId ? (
                  <Button
                    onClick={openConversation}
                    className="bg-gradient-to-r from-green-600 to-green-700 hover:from-green-700 hover:to-green-800 text-white shadow-lg hover:shadow-xl transition-all"
                  >
                    <MessageCircle className="h-4 w-4 mr-2" />
                    <span className="hidden sm:inline">محادثة واتساب</span>
                    <span className="sm:hidden">واتساب</span>
                  </Button>
                ) : whatsappConvSearched && (task.clientPhone || task.clientWhatsapp) ? (
                  <span title="لا توجد محادثة واتساب مرتبطة بهذا العميل">
                    <Button
                      disabled
                      variant="outline"
                      className="border-2 text-muted-foreground"
                    >
                      <MessageCircle className="h-4 w-4 mr-2" />
                      <span className="hidden sm:inline">لا توجد محادثة</span>
                      <span className="sm:hidden">واتساب</span>
                    </Button>
                  </span>
                ) : null
              )}

              {canEdit && (
                <Button
                  onClick={() => router.push(`/dashboard/tasks/${task.id}/edit`)}
                  variant="outline"
                  className="border-2 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  <Edit className="h-4 w-4 mr-2" />
                  تعديل
                </Button>
              )}

              <ExportTaskPDFButton 
                task={task} 
                designer={designer} 
                moderator={moderator}
              />

              {canDelete && (
                <Button
                  onClick={() => setShowDeleteDialog(true)}
                  disabled={deleting}
                  variant="outline"
                  className="border-2 border-red-200 text-red-600 hover:bg-red-50 dark:border-red-900 dark:hover:bg-red-950"
                >
                  <Trash2 className="h-4 w-4 mr-2" />
                  حذف
                </Button>
              )}
            </div>
          </div>
        </div>

      {/* Workflow Progress Bar */}
      <WorkflowProgressBar currentStatus={task.status} />

      <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
        <TabsList className="flex w-full overflow-x-auto gap-1.5 sm:gap-2 bg-slate-100 dark:bg-slate-900 p-1.5 sm:p-2 rounded-xl h-auto">
          <TabsTrigger value="details" className="rounded-lg data-[state=active]:bg-white dark:data-[state=active]:bg-slate-800 data-[state=active]:shadow-md transition-all whitespace-nowrap text-xs sm:text-sm px-2 sm:px-3">التفاصيل</TabsTrigger>
          <TabsTrigger value="files" className="rounded-lg data-[state=active]:bg-white dark:data-[state=active]:bg-slate-800 data-[state=active]:shadow-md transition-all whitespace-nowrap text-xs sm:text-sm px-2 sm:px-3">الملفات</TabsTrigger>
          <TabsTrigger value="delivery-qc" className="rounded-lg data-[state=active]:bg-white dark:data-[state=active]:bg-slate-800 data-[state=active]:shadow-md transition-all whitespace-nowrap text-xs sm:text-sm px-2 sm:px-3">التسليم والجودة</TabsTrigger>
          <TabsTrigger value="financial" className="rounded-lg data-[state=active]:bg-white dark:data-[state=active]:bg-slate-800 data-[state=active]:shadow-md transition-all whitespace-nowrap text-xs sm:text-sm px-2 sm:px-3">المالية</TabsTrigger>
          <TabsTrigger value="cv-ai" className="rounded-lg data-[state=active]:bg-white dark:data-[state=active]:bg-slate-800 data-[state=active]:shadow-md transition-all whitespace-nowrap text-xs sm:text-sm px-2 sm:px-3">كاتب CV</TabsTrigger>
          {/* Internal discussion — never for the customer. taskComments is now
              staff-only in firestore.rules, so rendering this tab for a client
              would show them a permission error on their own order page. */}
          {user?.role !== 'client' && (
            <TabsTrigger value="comments" className="rounded-lg data-[state=active]:bg-white dark:data-[state=active]:bg-slate-800 data-[state=active]:shadow-md transition-all whitespace-nowrap text-xs sm:text-sm px-2 sm:px-3">
              التعليقات
              {unreadComments > 0 && (
                <span className="ms-1.5 inline-flex items-center justify-center rounded-full bg-red-500 text-white text-[10px] font-bold h-[18px] min-w-[18px] px-1 leading-none">
                  {unreadComments > 99 ? '99+' : unreadComments}
                </span>
              )}
            </TabsTrigger>
          )}
        </TabsList>

        {/* Tab 1: التفاصيل + Timeline */}
        <TabsContent value="details" className="space-y-6">
          <DetailsTab
            task={task}
            designer={designer}
            moderator={moderator}
            user={user}
            newStatus={newStatus}
            setNewStatus={setNewStatus}
            updating={updating}
            canUpdateStatus={canUpdateStatus}
            handleUpdateStatus={handleUpdateStatus}
            formatDate={formatDate}
            getPriorityText={getPriorityText}
            getPriorityColor={getPriorityColor}
            whatsappConvId={whatsappConvId}
            whatsappConvSearched={whatsappConvSearched}
            onOpenConversation={openConversation}
          />
          {/* سجل الرفض */}
          {(task.rejectionCount > 0 || task.status === 'revision' || task.status === 'rejected') && (
            <RejectionHistory taskId={task.id} rejectionCount={task.rejectionCount} />
          )}
          {/* Timeline merged here */}
          <div className="border-t pt-4 sm:pt-6">
            <h3 className="text-lg font-semibold mb-4">سير العمل</h3>
            <TaskTimeline
              currentStatus={task.status}
              createdAt={task.createdAt}
              updatedAt={task.updatedAt}
              completedAt={task.completedAt}
              statusHistory={task.statusHistory}
            />
          </div>
        </TabsContent>

        {/* Tab 2: الملفات */}
        <TabsContent value="files" className="space-y-4 sm:space-y-6">
          <FilesTab
            task={task}
            canEditClientAttachments={canEditClientAttachments}
            updating={updating}
            oldCvUrls={oldCvUrls}
            setOldCvUrls={setOldCvUrls}
            certificatesUrls={certificatesUrls}
            setCertificatesUrls={setCertificatesUrls}
            imagesUrls={imagesUrls}
            setImagesUrls={setImagesUrls}
            payment1Urls={payment1Urls}
            setPayment1Urls={setPayment1Urls}
            payment2Urls={payment2Urls}
            setPayment2Urls={setPayment2Urls}
            handleOldCvUpload={handleOldCvUpload}
            handleCertificatesUpload={handleCertificatesUpload}
            handleImagesUpload={handleImagesUpload}
            handlePayment1Upload={handlePayment1Upload}
            handlePayment2Upload={handlePayment2Upload}
            handleDeleteAttachment={handleDeleteAttachment}
            handlePreviewFile={handlePreviewFile}
          />
        </TabsContent>

        {/* Tab 3: التسليم + فحص الجودة */}
        <TabsContent value="delivery-qc" className="space-y-6">
          <DeliveryTab
            task={task}
            canUploadDelivery={canUploadDelivery}
            updating={updating}
            deliveryUrls={deliveryUrls}
            setDeliveryUrls={setDeliveryUrls}
            handleDeliveryUpload={handleDeliveryUpload}
            handleSaveDelivery={handleSaveDelivery}
            handlePreviewFile={handlePreviewFile}
            t={t}
          />
          <div className="border-t pt-4 sm:pt-6">
            <h3 className="text-lg font-semibold mb-4">فحص الجودة</h3>
            <QCChecklistTab
              task={task}
              user={user}
              onChecklistUpdate={(checklist) => setTask({ ...task, qcChecklist: checklist })}
              onVisualQcResultsUpdate={(results) => setTask({ ...task, visualQcResults: results })}
            />
          </div>
        </TabsContent>

        {/* Tab 4: المالية */}
        <TabsContent value="financial" className="space-y-6">
          <FinancialTab
            task={task}
            canAddSecondPayment={canAddSecondPayment}
            updating={updating}
            secondPaymentAmount={secondPaymentAmount}
            setSecondPaymentAmount={setSecondPaymentAmount}
            secondPaymentMethod={secondPaymentMethod}
            setSecondPaymentMethod={setSecondPaymentMethod}
            payment2Urls={payment2Urls}
            setPayment2Urls={setPayment2Urls}
            handlePayment2Upload={handlePayment2Upload}
            handleAddSecondPayment={handleAddSecondPayment}
            handlePreviewFile={handlePreviewFile}
          />
        </TabsContent>

        {/* Tab 5: كاتب السيرة الذاتية AI */}
        <TabsContent value="cv-ai" className="space-y-6">
          <CvWriter
            task={task}
            onCvGenerated={(cv) => setTask({ ...task, generatedCV: cv })}
            onAutoQcComplete={(result) => setTask({ ...task, autoQcResult: result })}
          />
        </TabsContent>

        {/* Tab 6: التعليقات + تقييم العميل — staff only, see the trigger above */}
        <TabsContent value="comments" className="space-y-6">
          {user?.role !== 'client' && (
            <TaskComments
              taskId={task.id}
              taskDisplayId={task.taskId}
              clientName={task.clientName}
              designerId={task.designerId}
              moderatorId={task.moderatorId}
              conversationId={whatsappConvId}
            />
          )}
          {/* Client feedback merged here */}
          <div className="border-t pt-4 sm:pt-6">
            <h3 className="text-lg font-semibold mb-4">تقييم العميل</h3>
            <ClientFeedback
              task={task}
              onFeedbackSaved={(fb) => setTask({ ...task, clientFeedback: fb })}
            />
          </div>
        </TabsContent>
      </Tabs>

      {/* Designer-scoped single-client conversation */}
      {whatsappConvId && (
        <ScopedConversation
          taskId={task.id}
          conversationId={whatsappConvId}
          clientName={task.clientName}
          open={showScopedConv}
          onOpenChange={setShowScopedConv}
        />
      )}

      {/* File Preview Modal */}
      <FilePreviewModal
        isOpen={showPreview}
        onClose={() => setShowPreview(false)}
        files={previewFiles}
        initialIndex={previewIndex}
      />

      {/* Delete Confirmation Dialog */}
      <AlertDialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>هل أنت متأكد من الحذف؟</AlertDialogTitle>
            <AlertDialogDescription>
              هذا الإجراء لا يمكن التراجع عنه. سيتم حذف المهمة نهائياً من النظام.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>إلغاء</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDeleteTask}
              className="bg-red-600 hover:bg-red-700"
              disabled={deleting}
            >
              {deleting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin mr-2" />
                  جاري الحذف...
                </>
              ) : (
                'حذف المهمة'
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Rejection Modal */}
      {task && user && (
        <RejectionModal
          open={showRejectionModal}
          onClose={() => setShowRejectionModal(false)}
          onSubmit={async () => {
            setShowRejectionModal(false);
            // تحديث الحالة بعد تسجيل سبب الرفض
            setUpdating(true);
            try {
              await updateDoc(doc(firestore, 'tasks', task.id), {
                status: rejectionNewStatus,
                updatedAt: serverTimestamp(),
              });
              setTask({ ...task, status: rejectionNewStatus });
              triggerTaskStatusTemplate(task, rejectionNewStatus);
              try {
                await notifyTaskStatusChanged(
                  firestore,
                  task.id,
                  task.taskId,
                  task.clientName,
                  rejectionNewStatus,
                  task.moderatorId,
                  task.designerId
                );
              } catch (notifError) {
                console.error('Error sending notification:', notifError);
              }
              toast({
                title: 'تم التحديث',
                description: `تم تغيير الحالة إلى: ${getStatusText(rejectionNewStatus)}`,
              });
            } catch (error: any) {
              toast({
                variant: 'destructive',
                title: 'فشل',
                description: error.message,
              });
            } finally {
              setUpdating(false);
            }
          }}
          task={task}
          user={user}
          newStatus={rejectionNewStatus}
          previousStatus={task.status as TaskStatus}
          designerName={designer?.name || designer?.displayName || task.designerName || 'غير محدد'}
        />
      )}

      {/* Transfer Task Dialog */}
      {task && user && (
        <TransferTaskDialog
          open={showTransferDialog}
          onOpenChange={setShowTransferDialog}
          task={{
            id: task.id,
            taskId: task.taskId,
            clientName: task.clientName,
            designerId: task.designerId,
            designerName: task.designerName,
            moderatorId: task.moderatorId,
          }}
          currentUserName={user.name || user.email || 'مستخدم'}
          onTransferComplete={handleTransferComplete}
        />
      )}
      </div>
    </div>
  );
}

// Service Quality Badge — shown in task header
function ServiceQualityBadge({ visualQcResults, serviceType }: { visualQcResults: { [fileName: string]: VisualQcResult }; serviceType?: string }) {
  const results = Object.values(visualQcResults);
  const avgScore = results.reduce((sum, r) => sum + r.overallScore, 0) / results.length;
  const isAts = serviceType?.includes('ATS');
  const avgAts = isAts ? results.reduce((sum, r) => sum + (r.atsCheck?.score || 0), 0) / results.length : undefined;

  const getColor = (s: number) => {
    if (s >= 80) return 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400';
    if (s >= 60) return 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400';
    return 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400';
  };

  return (
    <div className="flex items-center gap-1.5 flex-wrap">
      <div className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium ${getColor(avgScore)}`}>
        <ShieldCheck className="h-3.5 w-3.5" />
        <span>جودة الخدمة: {Math.round(avgScore)}/100</span>
        {results.length > 1 && <span className="text-[10px] opacity-70">({results.length} ملفات)</span>}
      </div>
      {isAts && avgAts !== undefined && (
        <div className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium ${getColor(avgAts)}`}>
          <Search className="h-3.5 w-3.5" />
          <span>ATS: {Math.round(avgAts)}/100</span>
        </div>
      )}
    </div>
  );
}
