'use client';

import { useState, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { AlertTriangle, Clock } from 'lucide-react';
import { useFirestore } from '@/firebase';
import { getRejectionsByTask, REJECTION_CATEGORIES } from '@/lib/rejection-service';
import type { Rejection } from '@/lib/types';

interface RejectionHistoryProps {
  taskId: string;
  rejectionCount?: number;
}

export function RejectionHistory({ taskId, rejectionCount }: RejectionHistoryProps) {
  const firestore = useFirestore();
  const [rejections, setRejections] = useState<Rejection[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const load = async () => {
      try {
        const data = await getRejectionsByTask(firestore, taskId);
        setRejections(data);
      } catch (error) {
        console.error('Error loading rejections:', error);
      } finally {
        setLoading(false);
      }
    };
    load();
  }, [firestore, taskId]);

  if (loading) {
    return (
      <Card>
        <CardContent className="py-6 space-y-3">
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-20 w-full" />
        </CardContent>
      </Card>
    );
  }

  if (rejections.length === 0) return null;

  return (
    <Card className="border-red-200 dark:border-red-800 bg-red-50/50 dark:bg-red-950/20">
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2 text-red-700 dark:text-red-400">
          <AlertTriangle className="h-5 w-5" />
          سجل الرفض ({rejections.length})
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {rejections.map((r) => {
          const catInfo = REJECTION_CATEGORIES[r.category] || { label: r.category, icon: '📝' };
          const date = r.createdAt?.toDate
            ? r.createdAt.toDate().toLocaleDateString('ar-EG', {
                year: 'numeric',
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              })
            : 'غير محدد';

          return (
            <div
              key={r.id}
              className="p-3 rounded-lg border border-red-200 dark:border-red-800 bg-white dark:bg-slate-900 space-y-2"
            >
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-center gap-2">
                  <span>{catInfo.icon}</span>
                  <span className="font-medium text-sm">{catInfo.label}</span>
                  <Badge
                    variant={r.newStatus === 'rejected' ? 'destructive' : 'outline'}
                    className="text-xs"
                  >
                    {r.newStatus === 'rejected' ? 'مرفوض' : 'مطلوب تعديل'}
                  </Badge>
                </div>
                <span className="text-xs text-muted-foreground flex items-center gap-1">
                  <Clock className="h-3 w-3" />
                  {date}
                </span>
              </div>
              <p className="text-sm text-slate-700 dark:text-slate-300">{r.reason}</p>
              {r.notes && (
                <p className="text-xs text-muted-foreground border-t pt-2 mt-2">
                  ملاحظات: {r.notes}
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                بواسطة: {r.rejectedByName}
              </p>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
