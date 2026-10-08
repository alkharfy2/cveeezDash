'use client';

import { useState, useCallback } from 'react';
import { useFirestore, useUser } from '@/firebase';
import { doc, getDoc, writeBatch, serverTimestamp, addDoc, collection as firestoreCollection, Timestamp } from 'firebase/firestore';
import { useToast } from './use-toast';
import { apiFetch } from '@/lib/api-client';

export interface BulkOperationsHook {
  selectedIds: Set<string>;
  isSelecting: boolean;
  isProcessing: boolean;
  selectAll: (ids: string[]) => void;
  deselectAll: () => void;
  toggleSelect: (id: string) => void;
  toggleSelectMode: () => void;
  bulkUpdateStatus: (status: string) => Promise<boolean>;
  bulkDelete: () => Promise<boolean>;
  bulkArchive: () => Promise<boolean>;
  bulkAssignDesigner: (designerId: string, designerName: string) => Promise<boolean>;
  bulkUpdatePriority: (priority: string) => Promise<boolean>;
}

export function useBulkOperations(collection: string = 'tasks'): BulkOperationsHook {
  const firestore = useFirestore();
  const { user } = useUser();
  const { toast } = useToast();

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isSelecting, setIsSelecting] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);

  // Log activity helper
  const logBulkActivity = useCallback(async (action: string, count: number) => {
    if (!firestore || !user) return;
    try {
      await addDoc(firestoreCollection(firestore, 'activities'), {
        type: 'bulk_action',
        title: 'إجراء جماعي',
        description: `نفّذ ${user.name || 'مستخدم'} "${action}" على ${count} عنصر`,
        userId: user.id,
        userName: user.name || user.email || 'مستخدم',
        userRole: user.role,
        metadata: { action, count },
        createdAt: Timestamp.now(),
      });
    } catch (e) {
      console.error('Error logging activity:', e);
    }
  }, [firestore, user]);

  // Select all
  const selectAll = useCallback((ids: string[]) => {
    setSelectedIds(new Set(ids));
  }, []);

  // Deselect all
  const deselectAll = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  // Toggle select single item
  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const newSet = new Set(prev);
      if (newSet.has(id)) {
        newSet.delete(id);
      } else {
        newSet.add(id);
      }
      return newSet;
    });
  }, []);

  // Toggle select mode
  const toggleSelectMode = useCallback(() => {
    setIsSelecting((prev) => !prev);
    if (isSelecting) {
      setSelectedIds(new Set());
    }
  }, [isSelecting]);

  // Bulk update status
  const bulkUpdateStatus = useCallback(
    async (status: string): Promise<boolean> => {
      if (!firestore || selectedIds.size === 0) {
        toast({
          variant: 'destructive',
          title: 'خطأ',
          description: 'لم يتم تحديد أي عنصر',
        });
        return false;
      }

      setIsProcessing(true);

      try {
        const ids = Array.from(selectedIds);
        const statusLabels: Record<string, string> = {
          new: 'جديد', in_progress: 'قيد التنفيذ', submitted: 'تم التسليم',
          to_review: 'قيد المراجعة', done: 'مكتمل', cancelled: 'ملغي',
        };
        const DELIVERED_STATUSES = ['submitted', 'to_review', 'done'];

        // انتقالات التسليم لتاسكات لازم تعدّي على بوابة الدفع لكل مهمة (سيرفر) —
        // القواعد بتمنع الكتابة المباشرة، والبوابة بترفض غير المدفوع (402).
        if (collection === 'tasks' && DELIVERED_STATUSES.includes(status)) {
          const results = await Promise.all(
            ids.map(async (id) => {
              try {
                const res = await apiFetch('/api/tasks/deliver', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ taskId: id, status }),
                });
                return { id, ok: res.ok, code: res.status };
              } catch {
                return { id, ok: false, code: 0 };
              }
            })
          );
          const okCount = results.filter((r) => r.ok).length;
          const blocked = results.filter((r) => r.code === 402).length;
          const failed = results.length - okCount;

          if (okCount > 0) {
            await logBulkActivity(`تغيير الحالة إلى "${statusLabels[status] || status}"`, okCount);
          }
          if (failed === 0) {
            toast({ title: 'تم بنجاح ✅', description: `تم تحديث ${okCount} مهمة` });
          } else {
            const otherFailed = failed - blocked;
            toast({
              variant: 'destructive',
              title: blocked > 0 ? '🔒 بعض المهام غير مدفوعة' : 'تحديث جزئي',
              description:
                `تم ${okCount}` +
                (blocked ? ` — محجوب للدفع: ${blocked}` : '') +
                (otherFailed ? ` — فشل: ${otherFailed}` : ''),
            });
          }

          setSelectedIds(new Set());
          setIsSelecting(false);
          return failed === 0;
        }

        // الحالات العادية (new/in_progress/cancelled أو مجموعات أخرى) — batch زي ما هي.
        const batch = writeBatch(firestore);
        ids.forEach((id) => {
          const docRef = doc(firestore, collection, id);
          batch.update(docRef, {
            status,
            updatedAt: serverTimestamp(),
          });
        });

        await batch.commit();
        await logBulkActivity(`تغيير الحالة إلى "${statusLabels[status] || status}"`, ids.length);

        toast({
          title: 'تم بنجاح ✅',
          description: `تم تحديث ${ids.length} عنصر`,
        });

        // Clear selection
        setSelectedIds(new Set());
        setIsSelecting(false);

        return true;
      } catch (error: any) {
        console.error('Bulk update error:', error);
        toast({
          variant: 'destructive',
          title: 'فشل التحديث',
          description: error.message || 'حدث خطأ أثناء التحديث',
        });
        return false;
      } finally {
        setIsProcessing(false);
      }
    },
    [firestore, selectedIds, collection, toast, logBulkActivity]
  );

  // «Bulk delete» = bulk VOID (owner rule, Oct 2026: nothing is deleted). Each record is
  // archived + voided with who/when; tasks are also cancelled so they leave revenue and
  // commission everywhere (countsAsRevenue). The previous status is kept on the record.
  const bulkDelete = useCallback(async (): Promise<boolean> => {
    if (!firestore || selectedIds.size === 0) {
      toast({
        variant: 'destructive',
        title: 'خطأ',
        description: 'لم يتم تحديد أي عنصر',
      });
      return false;
    }

    setIsProcessing(true);

    try {
      const batch = writeBatch(firestore);
      const ids = Array.from(selectedIds);
      const snaps = await Promise.all(ids.map((id) => getDoc(doc(firestore, collection, id))));

      snaps.forEach((snap) => {
        if (!snap.exists()) return;
        const prevStatus = (snap.data() as { status?: string }).status ?? null;
        batch.update(snap.ref, {
          archived: true,
          archivedAt: serverTimestamp(),
          voided: true,
          voidedAt: serverTimestamp(),
          voidedBy: user?.uid ?? null,
          voidReason: 'bulk_delete',
          ...(collection === 'tasks' ? { status: 'cancelled', statusBeforeVoid: prevStatus } : {}),
          updatedAt: serverTimestamp(),
        });
      });

      await batch.commit();

      // Log activity
      await logBulkActivity('إلغاء', ids.length);

      toast({
        title: 'تم الإلغاء ✅',
        description: `اتلغى ${ids.length} عنصر — اتشالوا من القايمة والإيراد وبياناتهم محفوظة`,
      });

      setSelectedIds(new Set());
      setIsSelecting(false);

      return true;
    } catch (error: any) {
      console.error('Bulk delete error:', error);
      toast({
        variant: 'destructive',
        title: 'فشل الحذف',
        description: error.message || 'حدث خطأ أثناء الحذف',
      });
      return false;
    } finally {
      setIsProcessing(false);
    }
  }, [firestore, selectedIds, collection, toast, logBulkActivity, user]);

// Bulk archive (mark as archived)
  const bulkArchive = useCallback(async (): Promise<boolean> => {
    if (!firestore || selectedIds.size === 0) {
      toast({
        variant: 'destructive',
        title: 'خطأ',
        description: 'لم يتم تحديد أي عنصر',
      });
      return false;
    }

    setIsProcessing(true);

    try {
      const batch = writeBatch(firestore);
      const ids = Array.from(selectedIds);

      ids.forEach((id) => {
        const docRef = doc(firestore, collection, id);
        batch.update(docRef, {
          archived: true,
          archivedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });

      await batch.commit();

      toast({
        title: 'تم الأرشفة ✅',
        description: `تم أرشفة ${ids.length} عنصر`,
      });

      // Clear selection
      setSelectedIds(new Set());
      setIsSelecting(false);

      return true;
    } catch (error: any) {
      console.error('Bulk archive error:', error);
      toast({
        variant: 'destructive',
        title: 'فشل الأرشفة',
        description: error.message || 'حدث خطأ أثناء الأرشفة',
      });
      return false;
    } finally {
      setIsProcessing(false);
    }
  }, [firestore, selectedIds, collection, toast]);

  // Bulk assign designer
  const bulkAssignDesigner = useCallback(
    async (designerId: string, designerName: string): Promise<boolean> => {
      if (!firestore || selectedIds.size === 0) {
        toast({
          variant: 'destructive',
          title: 'خطأ',
          description: 'لم يتم تحديد أي عنصر',
        });
        return false;
      }

      setIsProcessing(true);

      try {
        const batch = writeBatch(firestore);
        const ids = Array.from(selectedIds);

        ids.forEach((id) => {
          const docRef = doc(firestore, collection, id);
          batch.update(docRef, {
            designerId,
            designerName,
            updatedAt: serverTimestamp(),
          });
        });

        await batch.commit();

        toast({
          title: 'تم التعيين ✅',
          description: `تم تعيين ${ids.length} مهمة للمصمم "${designerName}"`,
        });

        setSelectedIds(new Set());
        setIsSelecting(false);

        return true;
      } catch (error: any) {
        console.error('Bulk assign error:', error);
        toast({
          variant: 'destructive',
          title: 'فشل التعيين',
          description: error.message || 'حدث خطأ أثناء التعيين',
        });
        return false;
      } finally {
        setIsProcessing(false);
      }
    },
    [firestore, selectedIds, collection, toast]
  );

  // Bulk update priority
  const bulkUpdatePriority = useCallback(
    async (priority: string): Promise<boolean> => {
      if (!firestore || selectedIds.size === 0) {
        toast({
          variant: 'destructive',
          title: 'خطأ',
          description: 'لم يتم تحديد أي عنصر',
        });
        return false;
      }

      setIsProcessing(true);

      try {
        const batch = writeBatch(firestore);
        const ids = Array.from(selectedIds);

        ids.forEach((id) => {
          const docRef = doc(firestore, collection, id);
          batch.update(docRef, {
            priority,
            updatedAt: serverTimestamp(),
          });
        });

        await batch.commit();

        const priorityLabels: Record<string, string> = {
          low: 'منخفضة',
          medium: 'متوسطة',
          high: 'عالية',
        };

        toast({
          title: 'تم التحديث ✅',
          description: `تم تغيير أولوية ${ids.length} مهمة إلى "${priorityLabels[priority] || priority}"`,
        });

        setSelectedIds(new Set());
        setIsSelecting(false);

        return true;
      } catch (error: any) {
        console.error('Bulk priority update error:', error);
        toast({
          variant: 'destructive',
          title: 'فشل التحديث',
          description: error.message || 'حدث خطأ أثناء التحديث',
        });
        return false;
      } finally {
        setIsProcessing(false);
      }
    },
    [firestore, selectedIds, collection, toast]
  );

  return {
    selectedIds,
    isSelecting,
    isProcessing,
    selectAll,
    deselectAll,
    toggleSelect,
    toggleSelectMode,
    bulkUpdateStatus,
    bulkDelete,
    bulkArchive,
    bulkAssignDesigner,
    bulkUpdatePriority,
  };
}
