'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import { 
  Play, 
  Pause, 
  Square, 
  Clock, 
  History,
  Timer,
  AlertCircle
} from 'lucide-react';
import { useFirestore, useUser, useCollection } from '@/firebase';
import { 
  collection, 
  query, 
  where, 
  addDoc, 
  updateDoc, 
  doc, 
  Timestamp,
  orderBy
} from 'firebase/firestore';
import { TimeEntry, User } from '@/lib/types';
import { cn } from '@/lib/utils';
import { format } from 'date-fns';
import { ar } from 'date-fns/locale';

interface TimeTrackerProps {
  taskId: string;
  taskName?: string;
  designerId?: string;
  isDesigner?: boolean;
}

// تحويل الثواني لصيغة مقروءة
export function formatDuration(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;

  if (hours > 0) {
    return `${hours}س ${minutes}د ${secs}ث`;
  } else if (minutes > 0) {
    return `${minutes}د ${secs}ث`;
  }
  return `${secs}ث`;
}

// تحويل الثواني لصيغة رقمية HH:MM:SS
export function formatTime(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;

  return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

export function TimeTracker({ taskId, taskName, designerId, isDesigner = false }: TimeTrackerProps) {
  const firestore = useFirestore();
  const { user } = useUser();
  
  const [isRunning, setIsRunning] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [currentEntryId, setCurrentEntryId] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [showHistory, setShowHistory] = useState(false);

  // جلب سجلات الوقت لهذه المهمة
  const timeEntriesQuery = useMemo(() => {
    if (!firestore || !taskId) return null;
    return query(
      collection(firestore, 'timeEntries'),
      where('taskId', '==', taskId),
      orderBy('startTime', 'desc')
    );
  }, [firestore, taskId]);

  const { data: timeEntries, loading: entriesLoading } = useCollection<TimeEntry>(timeEntriesQuery);

  // جلب الجلسة الجارية للمستخدم الحالي
  const activeEntryQuery = useMemo(() => {
    if (!firestore || !user || !taskId) return null;
    return query(
      collection(firestore, 'timeEntries'),
      where('taskId', '==', taskId),
      where('userId', '==', user.uid),
      where('isRunning', '==', true)
    );
  }, [firestore, user?.uid, taskId]);

  const { data: activeEntries } = useCollection<TimeEntry>(activeEntryQuery);

  // استعادة الجلسة الجارية عند التحميل
  useEffect(() => {
    if (activeEntries && activeEntries.length > 0) {
      const activeEntry = activeEntries[0];
      setCurrentEntryId(activeEntry.id);
      setIsRunning(true);
      
      // حساب الوقت المنقضي
      const startTime = activeEntry.startTime instanceof Timestamp 
        ? activeEntry.startTime.toDate() 
        : new Date(activeEntry.startTime);
      const elapsed = Math.floor((Date.now() - startTime.getTime()) / 1000);
      setCurrentTime(elapsed);
    }
  }, [activeEntries]);

  // تحديث المؤقت
  useEffect(() => {
    let interval: NodeJS.Timeout;
    
    if (isRunning) {
      interval = setInterval(() => {
        setCurrentTime(prev => prev + 1);
      }, 1000);
    }

    return () => {
      if (interval) clearInterval(interval);
    };
  }, [isRunning]);

  // بدء تتبع الوقت
  const startTracking = async () => {
    if (!firestore || !user) return;

    try {
      const newEntry: Omit<TimeEntry, 'id'> = {
        taskId,
        userId: user.uid,
        userName: user.displayName || user.email || 'Unknown',
        startTime: Timestamp.now(),
        duration: 0,
        isRunning: true,
        createdAt: Timestamp.now(),
      };

      const docRef = await addDoc(collection(firestore, 'timeEntries'), newEntry);
      setCurrentEntryId(docRef.id);
      setIsRunning(true);
      setCurrentTime(0);
    } catch (error) {
      console.error('Error starting time tracking:', error);
    }
  };

  // إيقاف مؤقت
  const pauseTracking = async () => {
    if (!firestore || !currentEntryId) return;

    try {
      await updateDoc(doc(firestore, 'timeEntries', currentEntryId), {
        duration: currentTime,
        isRunning: false,
        endTime: Timestamp.now(),
        notes: notes || undefined,
      });
      
      setIsRunning(false);
    } catch (error) {
      console.error('Error pausing time tracking:', error);
    }
  };

  // استئناف
  const resumeTracking = async () => {
    if (!firestore || !user) return;

    // إنشاء جلسة جديدة للاستئناف
    await startTracking();
  };

  // إيقاف نهائي
  const stopTracking = async () => {
    if (!firestore || !currentEntryId) return;

    try {
      await updateDoc(doc(firestore, 'timeEntries', currentEntryId), {
        duration: currentTime,
        isRunning: false,
        endTime: Timestamp.now(),
        notes: notes || undefined,
      });
      
      setIsRunning(false);
      setCurrentEntryId(null);
      setCurrentTime(0);
      setNotes('');
    } catch (error) {
      console.error('Error stopping time tracking:', error);
    }
  };

  // حساب إجمالي الوقت
  const totalTime = useMemo(() => {
    if (!timeEntries) return 0;
    return timeEntries.reduce((sum, entry) => {
      if (entry.isRunning) {
        const startTime = entry.startTime instanceof Timestamp 
          ? entry.startTime.toDate() 
          : new Date(entry.startTime);
        const elapsed = Math.floor((Date.now() - startTime.getTime()) / 1000);
        return sum + elapsed;
      }
      return sum + (entry.duration || 0);
    }, 0);
  }, [timeEntries, currentTime]);

  // التحقق من أن المستخدم هو المصمم
  const canTrack = isDesigner || user?.uid === designerId;

  if (!canTrack) {
    // عرض إحصائيات الوقت فقط للآخرين
    return (
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-lg flex items-center gap-2">
            <Clock className="h-5 w-5 text-primary" />
            وقت العمل
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-muted-foreground">إجمالي الوقت</p>
              <p className="text-2xl font-bold text-primary">{formatDuration(totalTime)}</p>
            </div>
            <div className="text-right">
              <p className="text-sm text-muted-foreground">عدد الجلسات</p>
              <p className="text-2xl font-bold">{timeEntries?.length || 0}</p>
            </div>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className={cn(isRunning && 'ring-2 ring-green-500 ring-offset-2')}>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <CardTitle className="text-lg flex items-center gap-2">
            <Timer className={cn('h-5 w-5', isRunning ? 'text-green-500 animate-pulse' : 'text-primary')} />
            تتبع الوقت
            {isRunning && (
              <Badge variant="default" className="bg-green-500 animate-pulse">
                جاري
              </Badge>
            )}
          </CardTitle>
          <Button 
            variant="ghost" 
            size="sm"
            onClick={() => setShowHistory(!showHistory)}
          >
            <History className="h-4 w-4 mr-1" />
            السجل
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* المؤقت */}
        <div className="text-center py-4 bg-accent rounded-lg">
          <p className="text-3xl sm:text-4xl md:text-5xl font-mono font-bold text-primary">
            {formatTime(currentTime)}
          </p>
          <p className="text-sm text-muted-foreground mt-2">
            {isRunning ? 'جاري تسجيل الوقت...' : 'اضغط ابدأ لتسجيل الوقت'}
          </p>
        </div>

        {/* أزرار التحكم */}
        <div className="flex items-center justify-center gap-3">
          {!isRunning && !currentEntryId && (
            <Button onClick={startTracking} className="bg-green-600 hover:bg-green-700">
              <Play className="h-5 w-5 mr-2" />
              ابدأ
            </Button>
          )}
          
          {isRunning && (
            <>
              <Button onClick={pauseTracking} variant="outline">
                <Pause className="h-5 w-5 mr-2" />
                إيقاف مؤقت
              </Button>
              <Button onClick={stopTracking} variant="destructive">
                <Square className="h-5 w-5 mr-2" />
                إنهاء
              </Button>
            </>
          )}
          
          {!isRunning && currentEntryId && (
            <>
              <Button onClick={resumeTracking} className="bg-green-600 hover:bg-green-700">
                <Play className="h-5 w-5 mr-2" />
                استئناف
              </Button>
              <Button onClick={stopTracking} variant="destructive">
                <Square className="h-5 w-5 mr-2" />
                إنهاء
              </Button>
            </>
          )}
        </div>

        {/* ملاحظات */}
        {(isRunning || currentEntryId) && (
          <div>
            <Textarea
              placeholder="ملاحظات عن هذه الجلسة (اختياري)..."
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
            />
          </div>
        )}

        {/* إحصائيات */}
        <div className="grid grid-cols-2 gap-4 pt-2 border-t">
          <div className="text-center">
            <p className="text-sm text-muted-foreground">إجمالي الوقت</p>
            <p className="text-xl font-bold text-primary">{formatDuration(totalTime)}</p>
          </div>
          <div className="text-center">
            <p className="text-sm text-muted-foreground">عدد الجلسات</p>
            <p className="text-xl font-bold">{timeEntries?.length || 0}</p>
          </div>
        </div>

        {/* سجل الجلسات */}
        {showHistory && timeEntries && timeEntries.length > 0 && (
          <div className="border-t pt-4">
            <h4 className="font-medium mb-3 flex items-center gap-2">
              <History className="h-4 w-4" />
              سجل الجلسات
            </h4>
            <div className="space-y-2 max-h-60 overflow-y-auto">
              {timeEntries.map((entry) => {
                const startTime = entry.startTime instanceof Timestamp 
                  ? entry.startTime.toDate() 
                  : new Date(entry.startTime);
                
                return (
                  <div 
                    key={entry.id}
                    className={cn(
                      'p-3 rounded-lg border',
                      entry.isRunning ? 'bg-green-50 border-green-200 dark:bg-green-950/20' : 'bg-accent'
                    )}
                  >
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="text-sm font-medium">
                          {format(startTime, 'EEEE d MMMM', { locale: ar })}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {format(startTime, 'hh:mm a', { locale: ar })}
                          {entry.endTime && (
                            <> → {format(
                              entry.endTime instanceof Timestamp 
                                ? entry.endTime.toDate() 
                                : new Date(entry.endTime),
                              'hh:mm a',
                              { locale: ar }
                            )}</>
                          )}
                        </p>
                      </div>
                      <div className="text-right">
                        <Badge variant={entry.isRunning ? 'default' : 'secondary'}>
                          {entry.isRunning ? (
                            <span className="flex items-center gap-1">
                              <span className="w-2 h-2 bg-white rounded-full animate-pulse" />
                              جاري
                            </span>
                          ) : (
                            formatDuration(entry.duration || 0)
                          )}
                        </Badge>
                      </div>
                    </div>
                    {entry.notes && (
                      <p className="text-xs text-muted-foreground mt-2 border-t pt-2">
                        {entry.notes}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// مكون مصغر للعرض في قائمة المهام
export function TimeTrackerMini({ taskId }: { taskId: string }) {
  const firestore = useFirestore();
  
  const timeEntriesQuery = useMemo(() => {
    if (!firestore || !taskId) return null;
    return query(
      collection(firestore, 'timeEntries'),
      where('taskId', '==', taskId)
    );
  }, [firestore, taskId]);

  const { data: timeEntries } = useCollection<TimeEntry>(timeEntriesQuery);

  const totalTime = useMemo(() => {
    if (!timeEntries) return 0;
    return timeEntries.reduce((sum, entry) => sum + (entry.duration || 0), 0);
  }, [timeEntries]);

  const hasActiveSession = timeEntries?.some(e => e.isRunning);

  if (totalTime === 0 && !hasActiveSession) return null;

  return (
    <div className="flex items-center gap-1 text-xs text-muted-foreground">
      <Clock className={cn('h-3 w-3', hasActiveSession && 'text-green-500 animate-pulse')} />
      <span>{formatDuration(totalTime)}</span>
      {hasActiveSession && (
        <span className="w-1.5 h-1.5 bg-green-500 rounded-full animate-pulse" />
      )}
    </div>
  );
}

export default TimeTracker;
