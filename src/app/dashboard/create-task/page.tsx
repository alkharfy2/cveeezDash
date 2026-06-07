'use client';

import { useState, useEffect, useCallback } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { useToast } from '@/hooks/use-toast';
import { useRouter } from 'next/navigation';
import { useUser, useFirestore } from '@/firebase';
import { collection, addDoc, serverTimestamp, query, where, getDocs, orderBy, doc, updateDoc } from 'firebase/firestore';
import { Save, Loader2, Megaphone, AlertCircle, Zap, MessageCircle } from 'lucide-react';
import { uploadMultipleFiles } from '@/lib/storage-service';
import { STORAGE_FOLDERS } from '@/lib/r2';
import type { Experience, Service, Campaign, SmsPayment } from '@/lib/types';
import { notifyTaskCreated } from '@/lib/notifications';
import { AIConversationDialog } from '@/components/tasks/AIConversationDialog';
import { upsertClient, updateClientStats } from '@/lib/clients-service';
import type { Client } from '@/lib/types';
import { getAvailableSmsPayments, findMatchingPayments, linkSmsPaymentToTask, MatchResult } from '@/lib/sms-matching-service';
import { extractText } from '@/lib/text-extractor';
import { checkDataCompleteness, formatMissingFieldsMessage } from '@/lib/data-completeness';
import { ClientCard, ServicesCard, FinancialCard, AttachmentsCard } from './_components';
import { SmartAssignment } from '@/components/tasks/SmartAssignment';
import { ConversationLinkField, EMPTY_CONVERSATION_LINK, type ConversationLinkValue } from '@/components/tasks/ConversationLinkField';
import { findConversationByPhone } from '@/lib/conversation-link';
import { useQuickCreate } from '@/contexts/QuickCreateContext';

export default function CreateTaskPage() {
  const { user } = useUser();
  const firestore = useFirestore();
  const { toast } = useToast();
  const router = useRouter();
  const { openQuickCreate } = useQuickCreate();

  // حالة التحميل
  const [loading, setLoading] = useState(false);
  const [designers, setDesigners] = useState<any[]>([]);
  const [moderators, setModerators] = useState<any[]>([]);

  // معرف المهمة الفريد
  const [taskId] = useState(`${Date.now()}`);

  // العميل المختار
  const [selectedClient, setSelectedClient] = useState<Client | null>(null);

  // 1. بيانات العميل
  const [clientName, setClientName] = useState('');
  const [whatsappSource, setWhatsappSource] = useState('');
  const [clientJobTitle, setClientJobTitle] = useState('');
  const [clientPhone, setClientPhone] = useState('');
  const [clientEmail, setClientEmail] = useState('');
  const [clientWhatsapp, setClientWhatsapp] = useState('');
  const [clientAddress, setClientAddress] = useState('');
  const [clientEducation, setClientEducation] = useState('');
  const [clientSkills, setClientSkills] = useState('');
  const [clientSkillsList, setClientSkillsList] = useState<string[]>([]);
  const [clientExperience, setClientExperience] = useState('');
  const [clientExperienceList, setClientExperienceList] = useState<Experience[]>([]);
  const [taskDate, setTaskDate] = useState(new Date().toISOString().split('T')[0]);
  // حقول العميل الجديدة
  const [clientLinkedIn, setClientLinkedIn] = useState('');
  const [clientCountry, setClientCountry] = useState('');
  const [clientBirthYear, setClientBirthYear] = useState('');

  // الحملة الإعلانية
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [selectedCampaignId, setSelectedCampaignId] = useState('');
  const [selectedCampaign, setSelectedCampaignData] = useState<Campaign | null>(null);

  // 2. الخدمات
  const [services, setServices] = useState<Service[]>([]);

  // 3. التعيين
  const [designerId, setDesignerId] = useState('');
  const [moderatorId, setModeratorId] = useState('');
  const [priority, setPriority] = useState<'low' | 'medium' | 'high'>('medium');

  // 4. المالية
  const [financialTotal, setFinancialTotal] = useState('');
  const [financialPaid, setFinancialPaid] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('');

  // 5. المرفقات
  const [oldCvUrls, setOldCvUrls] = useState<string[]>([]);
  const [certificatesUrls, setCertificatesUrls] = useState<string[]>([]);
  const [imagesUrls, setImagesUrls] = useState<string[]>([]);
  const [payment1Urls, setPayment1Urls] = useState<string[]>([]);
  const [payment2Urls, setPayment2Urls] = useState<string[]>([]);

  // 6. ملاحظات
  const [notes, setNotes] = useState('');
  const [conversation, setConversation] = useState('');

  // ربط المهمة بمحادثة واتساب (إجباري إلا لو رقم خارجي)
  const [convLink, setConvLink] = useState<ConversationLinkValue>(EMPTY_CONVERSATION_LINK);

  // 7. ربط رسائل الدفع SMS
  const [availableSmsPayments, setAvailableSmsPayments] = useState<SmsPayment[]>([]);
  const [selectedSmsPaymentId, setSelectedSmsPaymentId] = useState<string>('');
  const [selectedSmsPaymentId2, setSelectedSmsPaymentId2] = useState<string>('');
  const [autoMatchedPayment, setAutoMatchedPayment] = useState<MatchResult | null>(null);
  const [isMatchingPayment, setIsMatchingPayment] = useState(false);
  const [smsPaymentsLoading, setSmsPaymentsLoading] = useState(false);

  // تحميل رسائل الدفع المتاحة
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

  // تحميل المصممين والمشرفين والحملات
  useEffect(() => {
    const loadUsers = async () => {
      try {
        // تحميل المصممين
        const designersQuery = query(
          collection(firestore, 'users'),
          where('role', '==', 'designer')
        );
        const designersSnap = await getDocs(designersQuery);
        const designersData = designersSnap.docs.map((doc) => ({
          id: doc.id,
          ...doc.data(),
        }));
        setDesigners(designersData);

        // تحميل المشرفين
        const moderatorsQuery = query(
          collection(firestore, 'users'),
          where('role', '==', 'moderator')
        );
        const moderatorsSnap = await getDocs(moderatorsQuery);
        const moderatorsData = moderatorsSnap.docs.map((doc) => ({
          id: doc.id,
          ...doc.data(),
        }));
        setModerators(moderatorsData);

        // تحميل الحملات النشطة فقط
        const campaignsQuery = query(
          collection(firestore, 'campaigns'),
          orderBy('name', 'asc')
        );
        const campaignsSnap = await getDocs(campaignsQuery);
        const campaignsData = (campaignsSnap.docs
          .map((doc) => ({
            id: doc.id,
            ...doc.data(),
          })) as Campaign[])
          .filter((c) => c.isActive === true);
        setCampaigns(campaignsData);
      } catch (error) {
        console.error('Error loading users:', error);
      }
    };

    loadUsers();
  }, [firestore]);

  // تحميل رسائل الدفع المتاحة عند تحميل الصفحة
  useEffect(() => {
    loadAvailableSmsPayments();
  }, [loadAvailableSmsPayments]);

  // معالج اختيار الحملة
  const handleCampaignChange = (campaignId: string) => {
    setSelectedCampaignId(campaignId);
    const campaign = campaigns.find(c => c.id === campaignId);
    setSelectedCampaignData(campaign || null);
    // تحديد مصدر الواتساب تلقائياً من الحملة
    if (campaign) {
      setWhatsappSource(campaign.whatsappSource);
    }
  };

  // دالة رفع الملفات
  const handleFileUpload = async (files: File[], folder: string) => {
    const urls = await uploadMultipleFiles(files, taskId, folder as any);
    return urls;
  };

  // دالة محاولة المطابقة التلقائية عند رفع سكرين شوت إثبات الدفع
  const tryAutoMatchPayment = async (files: File[]) => {
    if (!firestore || files.length === 0) return;
    
    setIsMatchingPayment(true);
    try {
      // استخراج النص من أول صورة
      const extractedText = await extractText(files[0]);
      
      if (extractedText) {
        // محاولة المطابقة
        const matches = await findMatchingPayments(firestore, {
          amount: financialPaid ? parseFloat(financialPaid) : undefined,
          clientName: clientName || undefined,
          extractedText: extractedText,
          tolerance: 5, // 5% تسامح
          hoursBack: 48,
        });

        if (matches.length > 0) {
          const bestMatch = matches[0];
          setAutoMatchedPayment(bestMatch);
          
          // اختيار تلقائي إذا كانت الثقة عالية (>= 70%)
          if (bestMatch.confidence >= 70) {
            setSelectedSmsPaymentId(bestMatch.payment.id);
            toast({
              title: '✨ تم العثور على تطابق!',
              description: `تم مطابقة الدفعة تلقائياً: ${bestMatch.payment.extractedAmount} جنيه من ${bestMatch.payment.senderName || 'غير معروف'} (ثقة ${bestMatch.confidence}%)`,
            });
          } else {
            toast({
              title: '💡 اقتراح مطابقة',
              description: `وجدنا رسالة مشابهة. يرجى التحقق واختيارها يدوياً.`,
            });
          }
        }
      }
    } catch (error) {
      console.error('Error in auto-matching:', error);
    } finally {
      setIsMatchingPayment(false);
    }
  };

  // دالة رفع إثبات الدفع الأولى مع المطابقة التلقائية
  const handlePayment1Upload = async (files: File[]) => {
    const urls = await handleFileUpload(files, STORAGE_FOLDERS.PAYMENT_1);
    setPayment1Urls([...payment1Urls, ...urls]);
    
    // محاولة المطابقة التلقائية
    await tryAutoMatchPayment(files);
    
    return urls;
  };

  // دالة رفع إثبات الدفع الثانية مع المطابقة التلقائية
  const handlePayment2Upload = async (files: File[]) => {
    const urls = await handleFileUpload(files, STORAGE_FOLDERS.PAYMENT_2);
    setPayment2Urls([...payment2Urls, ...urls]);
    
    return urls;
  };

  // فلترة رسائل الدفع المتاحة (استثناء المختارة)
  const getFilteredSmsPayments = (excludeId?: string) => {
    return availableSmsPayments.filter(p => {
      if (p.id === selectedSmsPaymentId && p.id !== excludeId) return false;
      if (p.id === selectedSmsPaymentId2 && p.id !== excludeId) return false;
      return true;
    });
  };

  // إضافة مهارة
  const addSkill = () => {
    const skill = prompt('أدخل المهارة:');
    if (skill && skill.trim()) {
      setClientSkillsList([...clientSkillsList, skill.trim()]);
    }
  };

  // حذف مهارة
  const removeSkill = (index: number) => {
    setClientSkillsList(clientSkillsList.filter((_, i) => i !== index));
  };

  // إضافة خبرة
  const addExperience = () => {
    const newExperience: Experience = {
      companyName: '',
      jobTitle: '',
      startMonth: '01',
      startYear: '2020',
      isCurrent: false,
      notes: '',
    };
    setClientExperienceList([...clientExperienceList, newExperience]);
  };

  // تحديث خبرة
  const updateExperience = (index: number, field: keyof Experience, value: any) => {
    const updated = [...clientExperienceList];
    updated[index] = { ...updated[index], [field]: value };
    setClientExperienceList(updated);
  };

  // حذف خبرة
  const removeExperience = (index: number) => {
    setClientExperienceList(clientExperienceList.filter((_, i) => i !== index));
  };

  // إضافة خدمة
  const addService = () => {
    const newService: Service = {
      type: 'سيرة ذاتية (ATS)',
      language: 'عربي',
      deliveryTime: '24 ساعة',
      notes: '',
    };
    setServices([...services, newService]);
  };

  // تحديث خدمة
  const updateService = (index: number, field: keyof Service, value: any) => {
    const updated = [...services];
    updated[index] = { ...updated[index], [field]: value };
    setServices(updated);
  };

  // حذف خدمة
  const removeService = (index: number) => {
    setServices(services.filter((_, i) => i !== index));
  };

  // حساب المتبقي
  const financialRemaining = financialTotal && financialPaid
    ? parseFloat(financialTotal) - parseFloat(financialPaid)
    : 0;

  // معالج اختيار العميل
  const handleClientSelected = (client: Client | null) => {
    setSelectedClient(client);

    if (client) {
      // ملء البيانات من العميل
      setClientName(client.name);
      setClientPhone(client.phone);
      setClientEmail(client.email || '');
      setClientWhatsapp(client.whatsapp || '');
      setClientAddress(client.address || '');
      setClientEducation(client.education || '');
      setClientJobTitle(client.jobTitle || '');
      setClientSkills(client.skills || '');
      // تحويل skillsList إلى string[] إذا كانت CvSkill[]
      const skillsArray = (client.skillsList || []).map((skill: any) => 
        typeof skill === 'string' ? skill : skill.name
      );
      setClientSkillsList(skillsArray);
      setClientExperience(client.experience || '');
      setClientExperienceList(client.experienceList || []);
      // الحقول الجديدة
      setClientLinkedIn(client.linkedIn || '');
      setClientCountry(client.country || '');
      setClientBirthYear(client.birthYear?.toString() || '');
    } else {
      // مسح البيانات
      setClientName('');
      setClientPhone('');
      setClientEmail('');
      setClientWhatsapp('');
      setClientAddress('');
      setClientEducation('');
      setClientJobTitle('');
      setClientSkills('');
      setClientSkillsList([]);
      setClientExperience('');
      setClientExperienceList([]);
      // مسح الحقول الجديدة
      setClientLinkedIn('');
      setClientCountry('');
      setClientBirthYear('');
    }
  };

  // معالج استخراج البيانات من AI
  const handleDataExtracted = (extractedData: any) => {
    // ملء بيانات العميل
    if (extractedData.clientName) setClientName(extractedData.clientName);
    if (extractedData.clientPhone) setClientPhone(extractedData.clientPhone);
    if (extractedData.clientEmail) setClientEmail(extractedData.clientEmail);
    if (extractedData.clientJobTitle) setClientJobTitle(extractedData.clientJobTitle);
    if (extractedData.clientWhatsapp) setClientWhatsapp(extractedData.clientWhatsapp);
    if (extractedData.clientAddress) setClientAddress(extractedData.clientAddress);
    if (extractedData.clientEducation) setClientEducation(extractedData.clientEducation);
    if (extractedData.clientSkills) setClientSkills(extractedData.clientSkills);
    if (extractedData.clientExperience) setClientExperience(extractedData.clientExperience);

    // ملء البيانات المالية
    if (extractedData.financialTotal) {
      setFinancialTotal(extractedData.financialTotal.toString());
      // Set paid amount to 0 by default so user can fill it
      setFinancialPaid('0');
    }

    // ملء تاريخ التسليم
    if (extractedData.dueDate) {
      try {
        setTaskDate(extractedData.dueDate);
      } catch (e) {
        console.error('Invalid date format:', extractedData.dueDate);
      }
    }

    // ملء الملاحظات
    if (extractedData.notes) {
      setNotes((prev) => prev ? `${prev}\n\n${extractedData.notes}` : extractedData.notes);
    }

    // حفظ المحادثة
    if (extractedData.conversation) {
      setConversation(extractedData.conversation);
    }

    // معالجة الخدمات - إضافة معلومات الخدمات إلى الملاحظات
    if (extractedData.services && Array.isArray(extractedData.services)) {
      const servicesText = extractedData.services
        .map((s: any, i: number) => {
          let serviceInfo = `${i + 1}. ${s.type || 'خدمة غير محددة'}`;
          if (s.language) serviceInfo += ` - اللغة: ${s.language}`;
          if (s.deliveryTime) serviceInfo += ` - وقت التسليم: ${s.deliveryTime}`;
          if (s.description) serviceInfo += `\n   التفاصيل: ${s.description}`;
          return serviceInfo;
        })
        .join('\n');
      setNotes((prev) => prev ? `${prev}\n\nالخدمات المستخرجة:\n${servicesText}` : `الخدمات المستخرجة:\n${servicesText}`);
    }

    // عرض toast للمستخدم
    toast({
      title: 'تم التحليل بنجاح! ✅',
      description: 'تم ملء الحقول تلقائياً. يرجى مراجعة البيانات قبل الحفظ.',
    });
  };

  // حفظ المهمة
  const handleSave = async () => {
    // التحقق من الحقول المطلوبة
    if (!selectedCampaignId) {
      toast({ variant: 'destructive', title: 'خطأ', description: 'يجب اختيار الحملة الإعلانية' });
      return;
    }
    if (!clientName.trim()) {
      toast({ variant: 'destructive', title: 'خطأ', description: 'الاسم الكامل مطلوب' });
      return;
    }
    if (!clientPhone.trim()) {
      toast({ variant: 'destructive', title: 'خطأ', description: 'رقم التليفون مطلوب' });
      return;
    }
    if (!designerId) {
      toast({ variant: 'destructive', title: 'خطأ', description: 'يجب اختيار مصمم' });
      return;
    }
    if (!moderatorId) {
      toast({ variant: 'destructive', title: 'خطأ', description: 'يجب اختيار مشرف' });
      return;
    }
    if (services.length === 0) {
      toast({ variant: 'destructive', title: 'خطأ', description: 'يجب إضافة خدمة واحدة على الأقل' });
      return;
    }
    if (!financialTotal || !financialPaid) {
      toast({ variant: 'destructive', title: 'خطأ', description: 'المبالغ المالية مطلوبة' });
      return;
    }

    // التحقق من اكتمال البيانات حسب نوع الخدمة (Data Completeness Gate)
    // الخبرات ممكن تكون نص حر أو خبرات تفصيلية مهيكلة — أي واحدة فيهم كافية
    const hasExperience = clientExperience.trim() || clientExperienceList.length > 0;
    const hasSkills = clientSkills.trim() || clientSkillsList.length > 0;
    const completenessData: Record<string, string | undefined> = {
      clientName: clientName.trim() || undefined,
      clientEmail: clientEmail.trim() || undefined,
      clientPhone: clientPhone.trim() || undefined,
      clientJobTitle: clientJobTitle.trim() || undefined,
      clientExperience: hasExperience ? 'filled' : undefined,
      clientEducation: clientEducation.trim() || undefined,
      clientSkills: hasSkills ? 'filled' : undefined,
      clientLinkedIn: clientLinkedIn.trim() || undefined,
      clientCountry: clientCountry.trim() || undefined,
    };
    const completenessResult = checkDataCompleteness(services, completenessData);
    if (!completenessResult.isComplete) {
      toast({
        variant: 'destructive',
        title: '⚠️ بيانات ناقصة',
        description: formatMissingFieldsMessage(completenessResult.missingFields),
      });
      return;
    }

    // التحقق من تطابق مبالغ رسائل SMS مع المبالغ المالية
    const totalAmount = parseFloat(financialTotal);
    const paidAmount = parseFloat(financialPaid);
    const remainingAmount = totalAmount - paidAmount;

    // التحقق من رسالة SMS للدفعة الأولى
    if (selectedSmsPaymentId) {
      const selectedPayment1 = availableSmsPayments.find(p => p.id === selectedSmsPaymentId);
      if (selectedPayment1 && selectedPayment1.extractedAmount) {
        const diff1 = Math.abs(selectedPayment1.extractedAmount - paidAmount);
        const tolerance1 = paidAmount * 0.02; // تسامح 2%
        
        if (diff1 > tolerance1 && diff1 > 5) { // تجاهل الفرق إذا كان أقل من 5 جنيه
          toast({ 
            variant: 'destructive', 
            title: '⚠️ تحذير: عدم تطابق المبلغ', 
            description: `مبلغ رسالة SMS للدفعة الأولى (${selectedPayment1.extractedAmount} جنيه) لا يطابق المبلغ المدفوع (${paidAmount} جنيه). الفرق: ${diff1.toFixed(2)} جنيه` 
          });
          return;
        }
      }
    }

    // التحقق من رسالة SMS للدفعة الثانية
    if (selectedSmsPaymentId2 && remainingAmount > 0) {
      const selectedPayment2 = availableSmsPayments.find(p => p.id === selectedSmsPaymentId2);
      if (selectedPayment2 && selectedPayment2.extractedAmount) {
        const diff2 = Math.abs(selectedPayment2.extractedAmount - remainingAmount);
        const tolerance2 = remainingAmount * 0.02; // تسامح 2%
        
        if (diff2 > tolerance2 && diff2 > 5) { // تجاهل الفرق إذا كان أقل من 5 جنيه
          toast({ 
            variant: 'destructive', 
            title: '⚠️ تحذير: عدم تطابق المبلغ', 
            description: `مبلغ رسالة SMS للدفعة الثانية (${selectedPayment2.extractedAmount} جنيه) لا يطابق المبلغ المتبقي (${remainingAmount} جنيه). الفرق: ${diff2.toFixed(2)} جنيه` 
          });
          return;
        }
      }
    }

    // بوابة ربط المحادثة: لازم محادثة (اختيار يدوي أو تطابق تلقائي بالرقم) أو رقم خارجي
    const isExternalTask = convLink.mode === 'external';
    let linkedConversationId: string | null = null;
    let conversationLinkSource: 'manual' | 'auto' | null = null;
    if (!isExternalTask) {
      if (convLink.conversationId) {
        linkedConversationId = convLink.conversationId;
        conversationLinkSource = 'manual';
      } else {
        const match =
          (await findConversationByPhone(firestore, clientPhone)) ||
          (clientWhatsapp ? await findConversationByPhone(firestore, clientWhatsapp) : null);
        if (match) {
          linkedConversationId = match.id;
          conversationLinkSource = 'auto';
        }
      }
      if (!linkedConversationId) {
        toast({
          variant: 'destructive',
          title: 'مطلوب ربط محادثة',
          description: 'اختر محادثة العميل من القائمة، أو حدّد «رقم خارجي» لو المهمة مش من الإنبوكس.',
        });
        return;
      }
    }

    setLoading(true);

    try {
      // حساب موعد التسليم
      const maxDeliveryHours = Math.max(
        ...services.map((s) => {
          const match = s.deliveryTime.match(/\d+/);
          return match ? parseInt(match[0]) : 24;
        })
      );
      const dueDate = new Date(taskDate);
      dueDate.setHours(dueDate.getHours() + maxDeliveryHours);

      // إنشاء أو تحديث العميل
      let clientId = selectedClient?.id;

      if (!clientId) {
        // عميل جديد - إنشاء أو تحديث بواسطة رقم الهاتف
        clientId = await upsertClient(firestore, {
          name: clientName,
          phone: clientPhone,
          email: clientEmail || undefined,
          whatsapp: clientWhatsapp || undefined,
          address: clientAddress || undefined,
          education: clientEducation || undefined,
          jobTitle: clientJobTitle || undefined,
          skills: clientSkills || undefined,
          skillsList: clientSkillsList.length > 0 ? clientSkillsList : undefined,
          experience: clientExperience || undefined,
          experienceList: clientExperienceList.length > 0 ? clientExperienceList : undefined,
          // حقول جديدة
          linkedIn: clientLinkedIn || undefined,
          country: clientCountry || undefined,
          birthYear: clientBirthYear ? parseInt(clientBirthYear) : undefined,
          campaignId: selectedCampaignId || undefined,
        });
      }

      // حساب حالة الدفع
      const totalAmount = parseFloat(financialTotal);
      const paidAmount = parseFloat(financialPaid);
      let paymentStatus: 'unpaid' | 'partial' | 'paid' = 'unpaid';
      if (paidAmount >= totalAmount) {
        paymentStatus = 'paid';
      } else if (paidAmount > 0) {
        paymentStatus = 'partial';
      }

      // تحضير بيانات المهمة
      const taskData = {
        taskId,
        // الحملة الإعلانية
        campaignId: selectedCampaignId,
        campaignName: selectedCampaign?.name || '',
        clientId, // Reference to client
        clientName,
        clientJobTitle: clientJobTitle || null,
        clientPhone,
        clientEmail: clientEmail || null,
        clientWhatsapp: clientWhatsapp || null,
        clientAddress: clientAddress || null,
        clientEducation: clientEducation || null,
        clientSkills: clientSkills || null,
        clientSkillsList: clientSkillsList.length > 0 ? clientSkillsList : [],
        clientExperience: clientExperience || null,
        clientExperienceList: clientExperienceList.length > 0 ? clientExperienceList : [],
        // حقول العميل الجديدة
        clientLinkedIn: clientLinkedIn || null,
        clientCountry: clientCountry || null,
        clientBirthYear: clientBirthYear ? parseInt(clientBirthYear) : null,
        services,
        designerId,
        moderatorId,
        status: 'new',
        priority, // User-selected priority
        paymentStatus, // Calculated payment status
        financialTotal: parseFloat(financialTotal),
        financialPaid: parseFloat(financialPaid),
        financialRemaining,
        financialCurrency: 'EGP',
        whatsappSource,
        paymentMethod,
        oldCvUrls,
        certificatesUrls,
        imagesUrls,
        payment1Urls,
        payment2Urls,
        deliveryUrls: [],
        notes,
        conversation,
        // ربط المحادثة
        conversationId: linkedConversationId,
        conversationLinkSource,
        isExternalTask,
        deliveryLink: '',
        taskDate: new Date(taskDate),
        dueDate,
        createdAt: serverTimestamp(),
        createdBy: user?.uid || '',
        updatedAt: serverTimestamp(),
        // ربط رسائل SMS
        linkedSmsPaymentId: selectedSmsPaymentId || null,
        linkedSmsPaymentId2: selectedSmsPaymentId2 || null,
        // علامة للمهام غير المربوطة برسائل SMS (إذا كان هناك دفع ولكن لم يتم الربط)
        hasUnlinkedPayment: parseFloat(financialPaid) > 0 && !selectedSmsPaymentId,
      };

      // إنشاء المهمة في Firebase (Airtable sync يتم server-side بعد الحفظ، non-blocking)
      const docRef = await addDoc(collection(firestore, 'tasks'), taskData);

      // مزامنة Airtable في الخلفية — لا توقف إنشاء المهمة لو فشلت
      fetch('/api/airtable/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ table: 'tasks', firestoreId: docRef.id }),
      }).catch(() => {});

      // تحديث إحصائيات العميل
      if (clientId) {
        try {
          await updateClientStats(firestore, clientId, parseFloat(financialTotal), false);
        } catch (error) {
          console.error('Error updating client stats:', error);
          // لا نوقف العملية إذا فشل تحديث الإحصائيات
        }
      }

      // إرسال إشعارات للمصمم والمشرف
      try {
        await notifyTaskCreated(
          firestore,
          docRef.id,
          taskId,
          clientName,
          designerId,
          moderatorId
        );
      } catch (notifError) {
        console.error('Error sending notifications:', notifError);
        // لا نوقف العملية إذا فشلت الإشعارات
      }

      // ربط رسائل SMS بالمهمة (عبر السيرفر — يضمن عدم ربط نفس الرسالة بمهمتين)
      const fromScreenshot = autoMatchedPayment !== null;
      let alreadyLinked = false;
      const linkPatch: Record<string, unknown> = {};

      if (selectedSmsPaymentId) {
        try {
          await linkSmsPaymentToTask(selectedSmsPaymentId, docRef.id, clientName, fromScreenshot);
        } catch (smsError: unknown) {
          console.error('Error linking SMS payment 1:', smsError);
          if (smsError instanceof Error && smsError.message === 'PAYMENT_ALREADY_LINKED') alreadyLinked = true;
          // الربط فشل → نصحّح بيانات المهمة فلا تدّعي إنها مربوطة
          linkPatch.linkedSmsPaymentId = null;
          linkPatch.hasUnlinkedPayment = parseFloat(financialPaid) > 0;
        }
      }

      if (selectedSmsPaymentId2) {
        try {
          await linkSmsPaymentToTask(selectedSmsPaymentId2, docRef.id, clientName, false);
        } catch (smsError: unknown) {
          console.error('Error linking SMS payment 2:', smsError);
          if (smsError instanceof Error && smsError.message === 'PAYMENT_ALREADY_LINKED') alreadyLinked = true;
          linkPatch.linkedSmsPaymentId2 = null;
        }
      }

      if (Object.keys(linkPatch).length > 0) {
        await updateDoc(doc(firestore, 'tasks', docRef.id), linkPatch).catch(() => {});
        if (alreadyLinked) {
          toast({
            variant: 'destructive',
            title: 'تنبيه',
            description: 'رسالة الدفع دي مربوطة بمهمة تانية ❌ — اتحفظت المهمة من غير ربط الدفع.',
          });
        }
      }

      toast({ title: 'نجح!', description: 'تم حفظ المهمة بنجاح ✅' });

      // إعادة التوجيه
      router.push('/dashboard');
    } catch (error: any) {
      console.error('Error saving task:', error);
      toast({ variant: 'destructive', title: 'فشل', description: error.message });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-white to-blue-50 dark:from-slate-950 dark:via-slate-900 dark:to-slate-950 pb-10">
      <div className="max-w-6xl mx-auto space-y-6 px-4 sm:px-6 lg:px-8 py-6">
        {/* Modern Header */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-xl border border-slate-200 dark:border-slate-800 p-4 sm:p-6 hover:shadow-2xl transition-shadow duration-300">
          <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-3 sm:gap-6">
            <div className="flex-1">
              <h1 className="text-2xl sm:text-3xl md:text-4xl font-bold bg-gradient-to-r from-slate-900 to-slate-600 dark:from-slate-100 dark:to-slate-400 bg-clip-text text-transparent mb-2">
                تسجيل مهمة / عميل جديد
              </h1>
              <p className="text-sm sm:text-base text-slate-600 dark:text-slate-400 flex items-center gap-2">
                <span className="inline-flex items-center gap-1.5 bg-blue-100 dark:bg-blue-900 px-3 py-1 rounded-full text-blue-700 dark:text-blue-300 font-medium">
                  املأ جميع البيانات المطلوبة
                </span>
                <button
                  onClick={() => openQuickCreate()}
                  className="inline-flex items-center gap-1.5 bg-amber-100 dark:bg-amber-900/50 px-3 py-1 rounded-full text-amber-700 dark:text-amber-300 font-medium hover:bg-amber-200 dark:hover:bg-amber-800/50 transition-colors"
                >
                  <Zap className="w-3.5 h-3.5" />
                  وضع سريع
                </button>
              </p>
            </div>
            
            {/* تحذير عند وجود دفعة بدون ربط SMS */}
            {parseFloat(financialPaid || '0') > 0 && !selectedSmsPaymentId && (
              <Alert className="bg-amber-50 dark:bg-amber-950/30 border-amber-300 dark:border-amber-800">
                <AlertCircle className="h-4 w-4 text-amber-600" />
                <AlertDescription className="text-amber-800 dark:text-amber-200 text-sm">
                  <strong>⚠️ تنبيه:</strong> يوجد مبلغ مدفوع ({financialPaid} جنيه) ولكن لم يتم ربط رسالة SMS. 
                  سيتم حفظ المهمة مع علامة "غير مربوطة".
                </AlertDescription>
              </Alert>
            )}
            
            <Button
              onClick={handleSave}
              disabled={loading}
              size="lg"
              className="bg-gradient-to-r from-emerald-600 to-emerald-700 hover:from-emerald-700 hover:to-emerald-800 text-white shadow-lg hover:shadow-xl transition-all w-full sm:w-auto h-12 font-bold"
            >
              {loading ? (
                <>
                  <Loader2 className="h-5 w-5 animate-spin mr-2" />
                  جاري الحفظ...
                </>
              ) : (
                <>
                  <Save className="h-5 w-5 mr-2" />
                  حفظ المهمة
                </>
              )}
            </Button>
          </div>
        </div>

        {/* AI Conversation Button - Enhanced */}
        <div className="flex justify-center">
          <div className="bg-gradient-to-r from-purple-50 to-pink-50 dark:from-purple-950/30 dark:to-pink-950/30 rounded-2xl p-4 border-2 border-purple-200 dark:border-purple-900 shadow-lg">
            <AIConversationDialog onDataExtracted={handleDataExtracted} />
          </div>
        </div>

        {/* الحملة الإعلانية - إجباري */}
        <Card className="border-2 border-purple-200 dark:border-purple-800 shadow-xl rounded-2xl overflow-hidden">
          <CardHeader className="bg-gradient-to-r from-purple-50 to-pink-50 dark:from-purple-950/30 dark:to-pink-950/30 border-b-2 border-purple-200 dark:border-purple-900">
            <CardTitle className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-slate-100 flex items-center gap-3">
              <div className="p-2 bg-gradient-to-br from-purple-500 to-pink-600 rounded-xl shadow-lg">
                <Megaphone className="h-5 w-5 text-white" />
              </div>
              الحملة الإعلانية *
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4 pt-6">
            <div>
              <Label htmlFor="campaign">اختر الحملة الإعلانية *</Label>
              <Select value={selectedCampaignId} onValueChange={handleCampaignChange}>
                <SelectTrigger className={!selectedCampaignId ? 'border-red-300' : ''}>
                  <SelectValue placeholder="اختر الحملة..." />
                </SelectTrigger>
                <SelectContent>
                  {campaigns.length === 0 ? (
                    <SelectItem value="no-campaigns" disabled>
                      لا توجد حملات نشطة
                    </SelectItem>
                  ) : (
                    campaigns.map((campaign) => (
                      <SelectItem key={campaign.id} value={campaign.id}>
                        {campaign.name}
                      </SelectItem>
                    ))
                  )}
                </SelectContent>
              </Select>
            </div>
            
            {/* عرض الرسالة الترحيبية للحملة المختارة */}
            {selectedCampaign && (
              <Alert className="bg-purple-50 dark:bg-purple-950/30 border-purple-200 dark:border-purple-800">
                <AlertCircle className="h-4 w-4 text-purple-600" />
                <AlertDescription className="text-purple-800 dark:text-purple-200">
                  <strong>الرسالة الترحيبية:</strong>
                  <p className="mt-1 whitespace-pre-wrap">{selectedCampaign.welcomeMessage}</p>
                </AlertDescription>
              </Alert>
            )}
          </CardContent>
        </Card>

        {/* ربط المحادثة - إجباري إلا لو رقم خارجي */}
        <Card className="border-2 border-green-200 dark:border-green-800 shadow-xl rounded-2xl overflow-hidden">
          <CardHeader className="bg-gradient-to-r from-green-50 to-emerald-50 dark:from-green-950/30 dark:to-emerald-950/30 border-b-2 border-green-200 dark:border-green-900">
            <CardTitle className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-slate-100 flex items-center gap-3">
              <div className="p-2 bg-gradient-to-br from-green-500 to-emerald-600 rounded-xl shadow-lg">
                <MessageCircle className="h-5 w-5 text-white" />
              </div>
              ربط المحادثة *
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-6">
            <ConversationLinkField
              firestore={firestore}
              value={convLink}
              onChange={setConvLink}
              clientPhone={clientPhone}
              disabled={loading}
            />
          </CardContent>
        </Card>

        <ClientCard
          selectedClient={selectedClient}
          handleClientSelected={handleClientSelected}
          clientName={clientName}
          setClientName={setClientName}
          whatsappSource={whatsappSource}
          setWhatsappSource={setWhatsappSource}
          clientJobTitle={clientJobTitle}
          setClientJobTitle={setClientJobTitle}
          clientPhone={clientPhone}
          setClientPhone={setClientPhone}
          clientEmail={clientEmail}
          setClientEmail={setClientEmail}
          clientWhatsapp={clientWhatsapp}
          setClientWhatsapp={setClientWhatsapp}
          clientAddress={clientAddress}
          setClientAddress={setClientAddress}
          clientLinkedIn={clientLinkedIn}
          setClientLinkedIn={setClientLinkedIn}
          clientCountry={clientCountry}
          setClientCountry={setClientCountry}
          clientBirthYear={clientBirthYear}
          setClientBirthYear={setClientBirthYear}
          clientEducation={clientEducation}
          setClientEducation={setClientEducation}
          clientSkills={clientSkills}
          setClientSkills={setClientSkills}
          clientSkillsList={clientSkillsList}
          addSkill={addSkill}
          removeSkill={removeSkill}
          clientExperience={clientExperience}
          setClientExperience={setClientExperience}
          clientExperienceList={clientExperienceList}
          addExperience={addExperience}
          updateExperience={updateExperience}
          removeExperience={removeExperience}
          taskDate={taskDate}
          setTaskDate={setTaskDate}
          loading={loading}
        />

        <ServicesCard
          services={services}
          addService={addService}
          removeService={removeService}
          updateService={updateService}
        />

        <Card className="border-2 border-slate-200 dark:border-slate-800 shadow-xl rounded-2xl overflow-hidden">
          <CardHeader className="bg-gradient-to-r from-purple-50 to-pink-50 dark:from-purple-950/30 dark:to-pink-950/30 border-b-2 border-purple-200 dark:border-purple-900">
            <CardTitle className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-slate-100 flex items-center gap-3">
              <div className="p-2 bg-gradient-to-br from-purple-500 to-purple-600 rounded-xl shadow-lg">
                <span className="text-white text-lg">3️⃣</span>
              </div>
              التعيين الذكي والأولوية
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <SmartAssignment
              selectedDesignerId={designerId}
              selectedModeratorId={moderatorId}
              onDesignerChange={setDesignerId}
              onModeratorChange={setModeratorId}
              serviceType={services[0]?.type}
            />
            <div className="max-w-xs">
              <Label htmlFor="priority">الأولوية *</Label>
              <Select value={priority} onValueChange={(v: any) => setPriority(v)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="low">
                    <span className="flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-blue-500"></span>
                      منخفضة
                    </span>
                  </SelectItem>
                  <SelectItem value="medium">
                    <span className="flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-yellow-500"></span>
                      متوسطة
                    </span>
                  </SelectItem>
                  <SelectItem value="high">
                    <span className="flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-red-500"></span>
                      عالية
                    </span>
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          </CardContent>
        </Card>

        <FinancialCard
          financialTotal={financialTotal}
          setFinancialTotal={setFinancialTotal}
          financialPaid={financialPaid}
          setFinancialPaid={setFinancialPaid}
          financialRemaining={financialRemaining}
          paymentMethod={paymentMethod}
          setPaymentMethod={setPaymentMethod}
          smsPaymentsLoading={smsPaymentsLoading}
          loadAvailableSmsPayments={loadAvailableSmsPayments}
          autoMatchedPayment={autoMatchedPayment}
          selectedSmsPaymentId={selectedSmsPaymentId}
          setSelectedSmsPaymentId={setSelectedSmsPaymentId}
          selectedSmsPaymentId2={selectedSmsPaymentId2}
          setSelectedSmsPaymentId2={setSelectedSmsPaymentId2}
          getFilteredSmsPayments={getFilteredSmsPayments}
          availableSmsPayments={availableSmsPayments}
          isMatchingPayment={isMatchingPayment}
        />

        <AttachmentsCard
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
          handleFileUpload={handleFileUpload}
          handlePayment1Upload={handlePayment1Upload}
          handlePayment2Upload={handlePayment2Upload}
        />

        {/* البطاقة 6: ملاحظات عامة */}
        <Card className="border-2 border-slate-200 dark:border-slate-800 shadow-xl rounded-2xl overflow-hidden">
          <CardHeader className="bg-gradient-to-r from-cyan-50 to-sky-50 dark:from-cyan-950/30 dark:to-sky-950/30 border-b-2 border-cyan-200 dark:border-cyan-900">
            <CardTitle className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-slate-100 flex items-center gap-3">
              <div className="p-2 bg-gradient-to-br from-cyan-500 to-cyan-600 rounded-xl shadow-lg">
                <span className="text-white text-lg">6️⃣</span>
              </div>
              ملاحظات عامة
            </CardTitle>
          </CardHeader>
          <CardContent>
            <Textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="أي ملاحظات أو تعليمات إضافية..."
              rows={4}
            />
          </CardContent>
        </Card>

        {/* Footer Actions */}
        <div className="sticky bottom-4 z-10">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border-2 border-slate-200 dark:border-slate-800 p-3 sm:p-4">
            <div className="flex flex-col sm:flex-row justify-end gap-2 sm:gap-3">
              <Button
                variant="outline"
                onClick={() => router.back()}
                className="w-full sm:w-auto order-2 sm:order-1 border-2 hover:bg-slate-50 dark:hover:bg-slate-800 h-10 sm:h-11 font-medium"
              >
                إلغاء
              </Button>
              <Button
                onClick={handleSave}
                disabled={loading}
                size="lg"
                className="bg-gradient-to-r from-emerald-600 to-emerald-700 hover:from-emerald-700 hover:to-emerald-800 text-white shadow-lg hover:shadow-xl transition-all w-full sm:w-auto order-1 sm:order-2 h-11 font-bold"
              >
                {loading ? (
                  <>
                    <Loader2 className="h-5 w-5 animate-spin mr-2" />
                    جاري الحفظ...
                  </>
                ) : (
                  <>
                    <Save className="h-5 w-5 mr-2" />
                    حفظ المهمة
                  </>
                )}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
