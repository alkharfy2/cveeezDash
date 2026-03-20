'use client';

import { CheckCircle2, Circle, Clock, Play, Upload, Eye, Sparkles } from 'lucide-react';
import type { TaskStatus } from '@/lib/types';

const WORKFLOW_STEPS: { status: TaskStatus; label: string; icon: typeof Clock }[] = [
  { status: 'new', label: 'جديد', icon: Clock },
  { status: 'in_progress', label: 'قيد التنفيذ', icon: Play },
  { status: 'submitted', label: 'تم التسليم', icon: Upload },
  { status: 'to_review', label: 'مراجعة', icon: Eye },
  { status: 'done', label: 'مكتمل', icon: Sparkles },
];

const STATUS_INDEX: Record<string, number> = {
  new: 0,
  in_progress: 1,
  submitted: 2,
  to_review: 3,
  done: 4,
};

interface WorkflowProgressBarProps {
  currentStatus: TaskStatus;
}

export function WorkflowProgressBar({ currentStatus }: WorkflowProgressBarProps) {
  const isCancelled = currentStatus === 'cancelled';
  const isRejected = currentStatus === 'rejected' || currentStatus === 'revision';
  const currentIdx = STATUS_INDEX[currentStatus] ?? -1;

  if (isCancelled) {
    return (
      <div className="flex items-center justify-center py-3 px-4 rounded-lg bg-gray-100 dark:bg-gray-800 text-gray-500">
        <span className="text-sm font-medium">تم إلغاء المهمة</span>
      </div>
    );
  }

  return (
    <div className="flex items-center w-full py-3 px-2 sm:px-4 rounded-lg bg-slate-50 dark:bg-slate-900/50 overflow-x-auto">
      {WORKFLOW_STEPS.map((step, idx) => {
        const StepIcon = step.icon;
        const isCompleted = currentIdx > idx;
        const isCurrent = currentIdx === idx;
        const isPending = currentIdx < idx;

        // For revision/rejected, highlight current step differently
        const isRevisionStep = isRejected && idx === (STATUS_INDEX['in_progress'] ?? 1);

        return (
          <div key={step.status} className="flex items-center flex-1 min-w-0">
            {/* Step */}
            <div className="flex flex-col items-center gap-1 min-w-0">
              <div
                className={`flex items-center justify-center h-8 w-8 rounded-full border-2 transition-colors shrink-0 ${
                  isCompleted
                    ? 'bg-green-500 border-green-500 text-white'
                    : isCurrent && !isRejected
                    ? 'bg-primary border-primary text-primary-foreground'
                    : isRevisionStep
                    ? 'bg-red-500 border-red-500 text-white'
                    : 'bg-background border-muted-foreground/30 text-muted-foreground'
                }`}
              >
                {isCompleted ? (
                  <CheckCircle2 className="h-4 w-4" />
                ) : (
                  <StepIcon className="h-4 w-4" />
                )}
              </div>
              <span
                className={`text-[10px] sm:text-xs text-center truncate max-w-[60px] sm:max-w-none ${
                  isCompleted || isCurrent ? 'font-semibold text-foreground' : 'text-muted-foreground'
                }`}
              >
                {isRevisionStep ? 'مراجعة ↩' : step.label}
              </span>
            </div>

            {/* Connector */}
            {idx < WORKFLOW_STEPS.length - 1 && (
              <div
                className={`flex-1 h-0.5 mx-1 sm:mx-2 ${
                  isCompleted ? 'bg-green-500' : 'bg-muted-foreground/20'
                }`}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
