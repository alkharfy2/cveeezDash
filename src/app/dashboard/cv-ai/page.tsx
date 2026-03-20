'use client';

import { useState, useEffect } from 'react';
import { useSearchParams } from 'next/navigation';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { useFirestore, useUser } from '@/firebase';
import { useToast } from '@/hooks/use-toast';
import { collection, query, where, getDocs, doc, getDoc, orderBy, limit } from 'firebase/firestore';
import { Sparkles, Search } from 'lucide-react';
import { CvWriter } from '@/components/cv-writer/cv-writer';

export default function CvAiPage() {
  const searchParams = useSearchParams();
  const firestore = useFirestore();
  const { user } = useUser();
  const { toast } = useToast();

  const taskIdFromUrl = searchParams.get('taskId');

  const [tasks, setTasks] = useState<any[]>([]);
  const [selectedTaskId, setSelectedTaskId] = useState<string>(taskIdFromUrl || '');
  const [selectedTask, setSelectedTask] = useState<any>(null);
  const [loadingTasks, setLoadingTasks] = useState(true);
  const [loadingTask, setLoadingTask] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');

  // Load recent tasks for the selector
  useEffect(() => {
    const loadTasks = async () => {
      if (!user) return;
      try {
        const tasksRef = collection(firestore, 'tasks');
        const q = query(tasksRef, orderBy('createdAt', 'desc'), limit(100));
        const snapshot = await getDocs(q);
        const tasksList = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
        setTasks(tasksList);
      } catch (error) {
        console.error('Error loading tasks:', error);
      } finally {
        setLoadingTasks(false);
      }
    };
    loadTasks();
  }, [firestore, user]);

  // Load selected task details
  useEffect(() => {
    if (!selectedTaskId) {
      setSelectedTask(null);
      return;
    }

    const loadTaskDetails = async () => {
      setLoadingTask(true);
      try {
        const taskDoc = await getDoc(doc(firestore, 'tasks', selectedTaskId));
        if (taskDoc.exists()) {
          setSelectedTask({ id: taskDoc.id, ...taskDoc.data() });
        } else {
          toast({
            variant: 'destructive',
            title: 'لم يتم العثور على التاسك',
            description: 'التاسك المحدد غير موجود.',
          });
          setSelectedTask(null);
        }
      } catch (error: any) {
        toast({
          variant: 'destructive',
          title: 'خطأ',
          description: error.message,
        });
      } finally {
        setLoadingTask(false);
      }
    };

    loadTaskDetails();
  }, [selectedTaskId, firestore, toast]);

  // Auto-select task from URL
  useEffect(() => {
    if (taskIdFromUrl && !selectedTaskId) {
      setSelectedTaskId(taskIdFromUrl);
    }
  }, [taskIdFromUrl, selectedTaskId]);

  // Filter tasks by search
  const filteredTasks = tasks.filter((t) => {
    if (!searchTerm) return true;
    const search = searchTerm.toLowerCase();
    return (
      t.clientName?.toLowerCase().includes(search) ||
      t.taskId?.toLowerCase().includes(search) ||
      t.clientJobTitle?.toLowerCase().includes(search)
    );
  });

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex items-center gap-3">
        <div className="h-10 w-10 rounded-lg bg-purple-100 dark:bg-purple-900 flex items-center justify-center">
          <Sparkles className="h-5 w-5 text-purple-600 dark:text-purple-400" />
        </div>
        <div>
          <h1 className="text-xl sm:text-2xl font-bold">كاتب السيرة الذاتية AI</h1>
          <p className="text-sm text-muted-foreground">اختر تاسك وسيتم سحب بيانات العميل تلقائياً لتوليد سيرة ذاتية احترافية</p>
        </div>
      </div>

      {/* Task Selector */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">اختيار التاسك</CardTitle>
          <CardDescription>اختر التاسك المراد توليد سيرة ذاتية لعميله</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {/* Search */}
          <div className="relative">
            <Search className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="بحث باسم العميل أو رقم التاسك..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pr-9"
            />
          </div>

          {loadingTasks ? (
            <Skeleton className="h-10 w-full" />
          ) : (
            <Select value={selectedTaskId} onValueChange={setSelectedTaskId}>
              <SelectTrigger>
                <SelectValue placeholder="اختر تاسك..." />
              </SelectTrigger>
              <SelectContent>
                {filteredTasks.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.taskId} - {t.clientName} {t.clientJobTitle ? `(${t.clientJobTitle})` : ''}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          {selectedTask && (
            <div className="p-3 bg-slate-50 dark:bg-slate-900 rounded-lg text-sm space-y-1">
              <p><span className="font-medium">العميل:</span> {selectedTask.clientName}</p>
              <p><span className="font-medium">المسمى الوظيفي:</span> {selectedTask.clientJobTitle || 'غير محدد'}</p>
              <p><span className="font-medium">الخدمات:</span> {selectedTask.services?.map((s: any) => s.type).join('، ') || 'غير محدد'}</p>
            </div>
          )}
        </CardContent>
      </Card>

      {/* CV Writer Component */}
      {loadingTask ? (
        <Card>
          <CardContent className="py-8 space-y-4">
            <Skeleton className="h-6 w-48" />
            <Skeleton className="h-32 w-full" />
            <Skeleton className="h-32 w-full" />
          </CardContent>
        </Card>
      ) : selectedTask ? (
        <CvWriter
          task={selectedTask}
          onCvGenerated={(cv) => {
            setSelectedTask((prev: any) => prev ? { ...prev, generatedCV: cv } : prev);
          }}
        />
      ) : (
        <Card>
          <CardContent className="py-12 text-center text-muted-foreground">
            <Sparkles className="h-12 w-12 mx-auto mb-4 opacity-30" />
            <p>اختر تاسك من القائمة أعلاه لبدء توليد السيرة الذاتية</p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
