'use client';

import { useState, useEffect } from 'react';
import { collection, getDocs, query, where, doc, updateDoc } from 'firebase/firestore';
import { useFirebase } from '@/firebase/provider';
import { notifyTaskTransferred } from '@/lib/notifications';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Label } from '@/components/ui/label';
import { Loader2, Users, AlertCircle, ArrowRightLeft } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import type { User } from '@/lib/types';

interface TransferTaskDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  task: {
    id: string;
    taskId: string;
    clientName: string;
    designerId: string;
    designerName: string;
    moderatorId?: string;
  };
  currentUserName: string;
  onTransferComplete: () => void;
}

export function TransferTaskDialog({
  open,
  onOpenChange,
  task,
  currentUserName,
  onTransferComplete,
}: TransferTaskDialogProps) {
  const { firestore } = useFirebase();
  const [designers, setDesigners] = useState<User[]>([]);
  const [selectedDesignerId, setSelectedDesignerId] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Fetch available designers
  useEffect(() => {
    if (open && firestore) {
      fetchDesigners();
    }
  }, [open, firestore]);

  const fetchDesigners = async () => {
    if (!firestore) return;

    setLoading(true);
    setError(null);

    try {
      const usersRef = collection(firestore, 'users');
      const designersQuery = query(
        usersRef,
        where('role', '==', 'designer'),
        where('isActive', '==', true)
      );

      const querySnapshot = await getDocs(designersQuery);
      const designersList: User[] = [];

      querySnapshot.forEach((doc) => {
        const userData = doc.data() as User;
        // Exclude the current designer from the list
        if (doc.id !== task.designerId) {
          designersList.push({
            ...userData,
            id: doc.id,
          });
        }
      });

      setDesigners(designersList);

      if (designersList.length === 0) {
        setError('لا يوجد مصممين متاحين للتحويل');
      }
    } catch (err) {
      console.error('Error fetching designers:', err);
      setError('حدث خطأ أثناء تحميل المصممين');
    } finally {
      setLoading(false);
    }
  };

  const handleTransfer = async () => {
    if (!selectedDesignerId || !firestore) return;

    setTransferring(true);
    setError(null);

    try {
      // Find the selected designer
      const selectedDesigner = designers.find((d) => d.id === selectedDesignerId);
      if (!selectedDesigner) {
        throw new Error('المصمم المحدد غير موجود');
      }

      // Update task in Firestore
      const taskRef = doc(firestore, 'tasks', task.id);
      await updateDoc(taskRef, {
        designerId: selectedDesignerId,
        designerName: selectedDesigner.name,
        updatedAt: new Date(),
      });

      // Send notifications
      await notifyTaskTransferred(
        firestore,
        task.id,
        task.taskId,
        task.clientName,
        task.designerId,
        selectedDesignerId,
        task.designerName,
        selectedDesigner.name,
        currentUserName
      );

      // Call the callback to refresh the task data
      onTransferComplete();

      // Close the dialog
      onOpenChange(false);

      // Reset form
      setSelectedDesignerId('');
    } catch (err) {
      console.error('Error transferring task:', err);
      setError('حدث خطأ أثناء تحويل المهمة. يرجى المحاولة مرة أخرى.');
    } finally {
      setTransferring(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[95vw] max-w-[550px] max-h-[90vh] overflow-y-auto bg-gradient-to-br from-white to-slate-50 dark:from-slate-900 dark:to-slate-950 border-2 shadow-2xl">
        <DialogHeader className="space-y-3">
          <DialogTitle className="flex items-center gap-3 text-xl sm:text-2xl font-bold">
            <div className="p-2 bg-gradient-to-br from-blue-500 to-blue-600 rounded-xl shadow-lg">
              <Users className="h-5 w-5 sm:h-6 sm:w-6 text-white" />
            </div>
            <span className="bg-gradient-to-r from-slate-900 to-slate-600 dark:from-slate-100 dark:to-slate-400 bg-clip-text text-transparent">
              تحويل المهمة إلى مصمم آخر
            </span>
          </DialogTitle>
          <DialogDescription className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            قم باختيار المصمم الذي تريد تحويل المهمة إليه. سيتم إرسال إشعار فوري للمصمم الحالي والمصمم الجديد بالتحويل.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 py-2">
          {/* Current Designer Info - Enhanced */}
          <div className="relative overflow-hidden rounded-xl border-2 border-blue-200 dark:border-blue-900 bg-gradient-to-r from-blue-50 to-indigo-50 dark:from-blue-950/30 dark:to-indigo-950/30 p-4 shadow-sm">
            <div className="absolute top-0 right-0 w-32 h-32 bg-blue-200 dark:bg-blue-800 rounded-full -mr-16 -mt-16 opacity-20"></div>
            <p className="text-xs font-semibold text-blue-600 dark:text-blue-400 mb-2 uppercase tracking-wide">المصمم الحالي</p>
            <p className="font-bold text-lg text-slate-900 dark:text-slate-100">{task.designerName}</p>
          </div>

          {/* Designer Selection - Enhanced */}
          <div className="space-y-3">
            <Label htmlFor="designer" className="text-base font-semibold text-slate-700 dark:text-slate-300">
              اختر المصمم الجديد
            </Label>
            {loading ? (
              <div className="flex flex-col items-center justify-center py-12 bg-slate-50 dark:bg-slate-900 rounded-xl">
                <Loader2 className="h-8 w-8 animate-spin text-blue-600 mb-3" />
                <p className="text-sm text-slate-500">جاري تحميل المصممين...</p>
              </div>
            ) : designers.length > 0 ? (
              <Select value={selectedDesignerId} onValueChange={setSelectedDesignerId}>
                <SelectTrigger id="designer" className="w-full h-12 border-2 rounded-xl hover:border-blue-400 transition-colors">
                  <SelectValue placeholder="🎨 اختر المصمم..." />
                </SelectTrigger>
                <SelectContent className="max-h-[300px] rounded-xl border-2">
                  {designers.map((designer) => (
                    <SelectItem
                      key={designer.id}
                      value={designer.id}
                      className="cursor-pointer rounded-lg my-1 mx-1 hover:bg-blue-50 dark:hover:bg-blue-950"
                    >
                      <div className="flex flex-col items-start gap-1 py-2">
                        <span className="font-semibold text-sm text-slate-900 dark:text-slate-100">{designer.name}</span>
                        {designer.email && (
                          <span className="text-xs text-slate-500 dark:text-slate-400">
                            {designer.email}
                          </span>
                        )}
                      </div>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
          </div>

          {/* Error Message - Enhanced */}
          {error && (
            <Alert variant="destructive" className="border-2 rounded-xl">
              <AlertCircle className="h-5 w-5" />
              <AlertDescription className="font-medium">{error}</AlertDescription>
            </Alert>
          )}

          {/* Task Info - Enhanced */}
          <div className="relative overflow-hidden rounded-xl border-2 border-emerald-200 dark:border-emerald-900 bg-gradient-to-r from-emerald-50 to-teal-50 dark:from-emerald-950/30 dark:to-teal-950/30 p-4 shadow-sm">
            <div className="absolute bottom-0 left-0 w-24 h-24 bg-emerald-200 dark:bg-emerald-800 rounded-full -ml-12 -mb-12 opacity-20"></div>
            <p className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 mb-2 uppercase tracking-wide">بيانات المهمة</p>
            <p className="font-bold text-lg text-slate-900 dark:text-slate-100 mb-1">{task.clientName}</p>
            <div className="inline-flex items-center gap-1.5 bg-emerald-100 dark:bg-emerald-900 px-2 py-1 rounded-lg">
              <span className="text-xs font-medium text-emerald-700 dark:text-emerald-300">#{task.taskId.slice(-8)}</span>
            </div>
          </div>
        </div>

        <DialogFooter className="gap-3 flex-col sm:flex-row pt-4 border-t-2">
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={transferring}
            className="w-full sm:w-auto border-2 hover:bg-slate-50 dark:hover:bg-slate-800 h-11 font-medium"
          >
            إلغاء
          </Button>
          <Button
            onClick={handleTransfer}
            disabled={!selectedDesignerId || transferring || loading}
            className="w-full sm:w-auto bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-700 hover:to-blue-800 text-white shadow-lg hover:shadow-xl transition-all h-11 font-bold"
          >
            {transferring ? (
              <>
                <Loader2 className="h-5 w-5 mr-2 animate-spin" />
                جاري التحويل...
              </>
            ) : (
              <>
                <ArrowRightLeft className="h-4 w-4 mr-2" />
                تحويل المهمة
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
