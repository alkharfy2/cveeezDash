'use client';

import React from 'react';
import { Card, CardContent } from '@/components/ui/card';
import {
  CheckCircle2,
  Clock,
  PlayCircle,
  Upload,
  XCircle,
  AlertCircle,
} from 'lucide-react';
import { cn } from '@/lib/utils';

interface TimelineEvent {
  status: string;
  label: string;
  timestamp?: any;
  icon: React.ComponentType<{ className?: string }>;
  color: string;
  isActive: boolean;
  isCompleted: boolean;
}

interface TaskTimelineProps {
  currentStatus: string;
  createdAt?: any;
  updatedAt?: any;
  completedAt?: any;
  statusHistory?: Array<{
    status: string;
    timestamp: any;
    changedBy?: string;
  }>;
}

const formatDateTime = (date: any) => {
  if (!date) return '';
  const d = date.toDate ? date.toDate() : new Date(date);
  return d.toLocaleDateString('ar-EG-u-nu-latn', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const STATUS_ORDER = ['new', 'in_progress', 'submitted', 'to_review', 'done'];

export function TaskTimeline({
  currentStatus,
  createdAt,
  updatedAt,
  completedAt,
  statusHistory = [],
}: TaskTimelineProps) {
  // تحديد الحالات مع الأيقونات
  const statusConfig: Record<string, { label: string; icon: any; color: string }> = {
    new: {
      label: 'مهمة جديدة',
      icon: Clock,
      color: 'blue',
    },
    in_progress: {
      label: 'قيد التنفيذ',
      icon: PlayCircle,
      color: 'yellow',
    },
    submitted: {
      label: 'تم التسليم',
      icon: Upload,
      color: 'purple',
    },
    to_review: {
      label: 'قيد المراجعة',
      icon: AlertCircle,
      color: 'orange',
    },
    done: {
      label: 'مكتمل',
      icon: CheckCircle2,
      color: 'green',
    },
    cancelled: {
      label: 'ملغي',
      icon: XCircle,
      color: 'gray',
    },
  };

  // إنشاء timeline events
  const currentStatusIndex = STATUS_ORDER.indexOf(currentStatus);
  const isCancelled = currentStatus === 'cancelled';

  const events: TimelineEvent[] = STATUS_ORDER.map((status, index) => {
    const config = statusConfig[status];
    const historyItem = statusHistory.find((h) => h.status === status);

    return {
      status,
      label: config.label,
      timestamp: historyItem?.timestamp,
      icon: config.icon,
      color: config.color,
      isActive: status === currentStatus,
      isCompleted: !isCancelled && index <= currentStatusIndex,
    };
  });

  // إضافة حالة الإلغاء إذا كانت المهمة ملغية
  if (isCancelled) {
    events.push({
      status: 'cancelled',
      label: statusConfig.cancelled.label,
      timestamp: updatedAt,
      icon: statusConfig.cancelled.icon,
      color: statusConfig.cancelled.color,
      isActive: true,
      isCompleted: true,
    });
  }

  return (
    <Card className="border-border bg-surface text-text">
      <CardContent className="pt-6">
        <h3 className="text-lg font-semibold mb-6">سير المهمة</h3>
        <div className="relative">
          {/* الخط الرأسي */}
          <div className="absolute end-[19px] top-0 bottom-0 w-0.5 bg-border" />

          {/* الأحداث */}
          <div className="space-y-6">
            {events.map((event, index) => {
              const Icon = event.icon;
              const colorClasses = {
                blue: {
                  bg: 'bg-info',
                  text: 'text-info',
                  border: 'border-info',
                  bgLight: 'bg-info/10',
                },
                yellow: {
                  bg: 'bg-warning',
                  text: 'text-warning',
                  border: 'border-warning',
                  bgLight: 'bg-warning/10',
                },
                purple: {
                  bg: 'bg-primary',
                  text: 'text-primary',
                  border: 'border-primary',
                  bgLight: 'bg-primary/10',
                },
                orange: {
                  bg: 'bg-warning',
                  text: 'text-warning',
                  border: 'border-warning',
                  bgLight: 'bg-warning/10',
                },
                green: {
                  bg: 'bg-success',
                  text: 'text-success',
                  border: 'border-success',
                  bgLight: 'bg-success/10',
                },
                gray: {
                  bg: 'bg-text-muted',
                  text: 'text-text-muted',
                  border: 'border-text-muted',
                  bgLight: 'bg-surface',
                },
              };

              const colors = colorClasses[event.color as keyof typeof colorClasses];

              return (
                <div key={event.status} className="relative flex items-start gap-4">
                  {/* الأيقونة */}
                  <div
                    className={cn(
                      'relative z-10 flex items-center justify-center w-10 h-10 rounded-full border-4 border-background',
                      event.isCompleted ? colors.bg : 'bg-border'
                    )}
                  >
                    <Icon
                      className={cn(
                        'h-5 w-5',
                        event.isCompleted ? 'text-primary-foreground' : 'text-text-muted'
                      )}
                    />
                  </div>

                  {/* المحتوى */}
                  <div className="flex-1 pb-6">
                    <div
                      className={cn(
                        'p-4 rounded-lg border transition-all',
                        event.isActive
                          ? cn(colors.border, colors.bgLight)
                          : 'border-transparent bg-surface',
                        !event.isCompleted && 'opacity-50'
                      )}
                    >
                      <div className="flex items-center justify-between mb-1">
                        <h4
                          className={cn(
                            'font-semibold',
                            event.isActive && colors.text
                          )}
                        >
                          {event.label}
                        </h4>
                        {event.isActive && (
                          <span
                            className={cn(
                              'text-xs px-2 py-1 rounded-full',
                              colors.bg,
                              'text-primary-foreground'
                            )}
                          >
                            الحالة الحالية
                          </span>
                        )}
                      </div>

                      {/* الوقت */}
                      {event.timestamp && (
                        <p className="text-sm text-text-muted">
                          {formatDateTime(event.timestamp)}
                        </p>
                      )}

                      {/* معلومات إضافية */}
                      {event.status === 'new' && createdAt && !event.timestamp && (
                        <p className="text-sm text-text-muted">
                          {formatDateTime(createdAt)}
                        </p>
                      )}
                      {event.status === 'done' && completedAt && !event.timestamp && (
                        <p className="text-sm text-text-muted">
                          {formatDateTime(completedAt)}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
