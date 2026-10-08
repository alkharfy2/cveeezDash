'use client';

import { useState, useCallback } from 'react';
import { doc, updateDoc, serverTimestamp, Timestamp } from 'firebase/firestore';
import { useFirestore } from '@/firebase';
import { useToast } from '@/hooks/use-toast';
import type { TaskQCChecklist } from '@/lib/types';

export const QC_CHECKLIST_ITEMS = [
  { id: 'client_name', label: 'اسم العميل مكتوب صح ومطابق للبيانات الأصلية', category: 'data' },
  { id: 'contact_info', label: 'رقم الموبايل / الإيميل مطابق للبيانات الأصلية', category: 'data' },
  { id: 'job_title', label: 'المسمى الوظيفي مطابق (مش متغير من الـ AI)', category: 'data' },
  { id: 'companies_dates', label: 'أسماء الشركات والتواريخ مطابقة بالظبط', category: 'data' },
  { id: 'education', label: 'اسم الجامعة والدرجة العلمية مطابقين', category: 'data' },
  { id: 'no_ai_additions', label: 'مفيش مهارات أو خبرات الـ AI ضافها من عنده', category: 'ai' },
  { id: 'no_fake_numbers', label: 'مفيش أرقام أو إحصائيات الـ AI اخترعها', category: 'ai' },
  { id: 'canva_format', label: 'التنسيق على Canva سليم (خطوط، ألوان، محاذاة)', category: 'design' },
  { id: 'pdf_export', label: 'ملف PDF اتعمل وشكله سليم', category: 'design' },
  { id: 'ats_keywords', label: 'كل الـ Keywords المهمة للوظيفة موجودة (ATS)', category: 'ats' },
] as const;

export type QCChecklistItemId = typeof QC_CHECKLIST_ITEMS[number]['id'];

interface UseQCChecklistOptions {
  taskId: string;
  userId: string;
  userRole: string;
  taskDesignerId: string;
}

export function useQCChecklist({ taskId, userId, userRole, taskDesignerId }: UseQCChecklistOptions) {
  const firestore = useFirestore();
  const { toast } = useToast();
  const [saving, setSaving] = useState(false);

  // الأدوار اللي تقدر تملا الـ QC (المدير، تيم ليدر، مدير المصممين، مدير المودريتور، المصمم، المودريتور)
  const qcRoles = ['admin', 'team_leader', 'designer_manager', 'moderator_manager', 'designer', 'moderator'];
  const canEdit = qcRoles.includes(userRole);
  const canView = true; // الكل يقدر يشوف

  const toggleItem = useCallback(
    async (
      itemId: string,
      currentChecklist: TaskQCChecklist | undefined
    ): Promise<TaskQCChecklist> => {
      if (!canEdit) {
        toast({
          variant: 'destructive',
          title: 'غير مسموح',
          description: 'فحص الجودة مسموح فقط للأدوار المصرح لها',
        });
        return currentChecklist || { items: {}, isComplete: false };
      }

      setSaving(true);
      try {
        const items = { ...(currentChecklist?.items || {}) };
        const isCurrentlyChecked = items[itemId]?.checked || false;

        if (isCurrentlyChecked) {
          // Uncheck
          delete items[itemId];
        } else {
          // Check
          items[itemId] = {
            checked: true,
            checkedBy: userId,
            checkedAt: Timestamp.now(),
          };
        }

        // حساب اكتمال الـ QC
        const checkedCount = Object.values(items).filter((i) => i.checked).length;
        const isComplete = checkedCount === QC_CHECKLIST_ITEMS.length;

        const updatedChecklist: TaskQCChecklist = {
          items,
          isComplete,
          ...(isComplete ? { completedAt: Timestamp.now() } : {}),
        };

        await updateDoc(doc(firestore, 'tasks', taskId), {
          qcChecklist: updatedChecklist,
          updatedAt: serverTimestamp(),
        });

        if (isComplete) {
          toast({
            title: '✅ فحص الجودة مكتمل',
            description: 'تم إكمال جميع نقاط فحص الجودة. يمكنك الآن تحويل التاسك لحالة "مكتمل".',
          });
        }

        return updatedChecklist;
      } catch (error: any) {
        toast({
          variant: 'destructive',
          title: 'خطأ',
          description: 'فشل حفظ فحص الجودة: ' + error.message,
        });
        return currentChecklist || { items: {}, isComplete: false };
      } finally {
        setSaving(false);
      }
    },
    [canEdit, firestore, taskId, toast, userId]
  );

  return {
    canEdit,
    canView,
    saving,
    toggleItem,
    checklistItems: QC_CHECKLIST_ITEMS,
  };
}
