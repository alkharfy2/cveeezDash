'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Loader2 } from 'lucide-react';
import { REJECTION_CATEGORIES, createRejection } from '@/lib/rejection-service';
import { useFirestore } from '@/firebase';
import { useToast } from '@/hooks/use-toast';
import type { RejectionCategory, TaskStatus } from '@/lib/types';

interface RejectionModalProps {
  open: boolean;
  onClose: () => void;
  onSubmit: () => void;
  task: any;
  user: any;
  newStatus: 'revision' | 'rejected';
  previousStatus: TaskStatus;
  designerName: string;
}

export function RejectionModal({
  open,
  onClose,
  onSubmit,
  task,
  user,
  newStatus,
  previousStatus,
  designerName,
}: RejectionModalProps) {
  const firestore = useFirestore();
  const { toast } = useToast();
  const [category, setCategory] = useState<RejectionCategory | ''>('');
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async () => {
    if (!category || !reason.trim()) {
      toast({
        variant: 'destructive',
        title: 'بيانات ناقصة',
        description: 'اختر فئة الرفض واكتب السبب.',
      });
      return;
    }

    setSubmitting(true);
    try {
      await createRejection(firestore, {
        taskId: task.id,
        taskDisplayId: task.taskId,
        clientName: task.clientName,
        designerId: task.designerId,
        designerName: designerName || 'غير محدد',
        rejectedBy: user.uid,
        rejectedByName: user.displayName || user.email || 'غير محدد',
        category: category as RejectionCategory,
        reason: reason.trim(),
        notes: notes.trim() || undefined,
        previousStatus,
        newStatus,
      });

      toast({
        title: newStatus === 'rejected' ? '❌ تم رفض التاسك' : '🔄 تم طلب التعديل',
        description: `تم تسجيل سبب الرفض وإشعار المصمم.`,
      });

      // Reset form
      setCategory('');
      setReason('');
      setNotes('');
      onSubmit();
    } catch (error: any) {
      toast({
        variant: 'destructive',
        title: 'خطأ',
        description: error.message,
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="border-border bg-surface text-text sm:max-w-[500px]" dir="rtl">
        <DialogHeader>
          <DialogTitle className="text-start">
            {newStatus === 'rejected' ? '❌ رفض التاسك' : '🔄 طلب تعديل'}
          </DialogTitle>
          <DialogDescription className="text-start">
            {newStatus === 'rejected'
              ? `سيتم رفض التاسك ${task.taskId} وإشعار المصمم "${designerName}" بالسبب.`
              : `سيتم إرجاع التاسك ${task.taskId} للمصمم "${designerName}" للتعديل.`}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {/* Category */}
          <div className="space-y-2">
            <Label>فئة الرفض *</Label>
            <Select value={category} onValueChange={(v) => setCategory(v as RejectionCategory)}>
              <SelectTrigger className="bg-surface border-border text-text">
                <SelectValue placeholder="اختر فئة الرفض..." />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(REJECTION_CATEGORIES).map(([key, val]) => (
                  <SelectItem key={key} value={key}>
                    {val.icon} {val.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Reason */}
          <div className="space-y-2">
            <Label>سبب الرفض *</Label>
            <Textarea className="bg-surface border-border text-text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="اكتب سبب الرفض بالتفصيل..."
              rows={3}
              dir="auto"
            />
          </div>

          {/* Notes */}
          <div className="space-y-2">
            <Label>ملاحظات إضافية (اختياري)</Label>
            <Textarea className="bg-surface border-border text-text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="أي ملاحظات إضافية للمصمم..."
              rows={2}
              dir="auto"
            />
          </div>
        </div>

        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" onClick={onClose} disabled={submitting}>
            إلغاء
          </Button>
          <Button
            onClick={handleSubmit}
            disabled={submitting || !category || !reason.trim()}
            variant={newStatus === 'rejected' ? 'destructive' : 'default'}
            className="gap-2"
          >
            {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
            {newStatus === 'rejected' ? 'تأكيد الرفض' : 'إرسال للتعديل'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
