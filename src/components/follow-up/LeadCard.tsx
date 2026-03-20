'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Phone, MessageCircle, Clock, Edit2, Trash2, MoreVertical } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { Lead } from '@/lib/types';
import { LEAD_STAGES, LEAD_SOURCES } from '@/lib/types';

interface LeadCardProps {
  lead: Lead;
  onEdit: (lead: Lead) => void;
  onDelete: (leadId: string) => void;
  onMove: (leadId: string, stage: Lead['stage']) => void;
  onCreateTask: (lead: Lead) => void;
  isDragging?: boolean;
}

export function LeadCard({ lead, onEdit, onDelete, onMove, onCreateTask, isDragging }: LeadCardProps) {
  const router = useRouter();
  const stageInfo = LEAD_STAGES[lead.stage];
  const sourceName = LEAD_SOURCES[lead.source] || lead.source;

  const whatsappLink = `https://wa.me/${lead.clientPhone.replace(/[^0-9]/g, '')}`;

  const handleCardClick = () => {
    const convId = (lead as any).whatsappConversationId || lead.clientPhone.replace(/[^0-9]/g, '');
    router.push(`/dashboard/whatsapp?conversation=${convId}`);
  };

  const formatDate = (ts: any) => {
    if (!ts) return null;
    const date = ts.toDate ? ts.toDate() : new Date(ts);
    return date.toLocaleDateString('ar-EG', { month: 'short', day: 'numeric' });
  };

  return (
    <div
      className={`rounded-lg border bg-card p-3 space-y-2 cursor-grab active:cursor-grabbing transition-shadow ${
        isDragging ? 'shadow-lg ring-2 ring-primary/30 opacity-90' : 'hover:shadow-md'
      }`}
      draggable
      onClick={handleCardClick}
      onDragStart={(e) => {
        e.dataTransfer.setData('leadId', lead.id);
        e.dataTransfer.setData('fromStage', lead.stage);
      }}
    >
      {/* Header: Name + Actions */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-sm truncate">{lead.clientName}</p>
          <p className="text-xs text-muted-foreground direction-ltr text-right">{lead.clientPhone}</p>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="h-9 w-9 shrink-0" onClick={(e) => e.stopPropagation()}>
              <MoreVertical className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => onEdit(lead)}>
              <Edit2 className="h-4 w-4 ml-2" /> تعديل
            </DropdownMenuItem>
            {lead.stage !== 'sold' && (
              <DropdownMenuItem onClick={() => onCreateTask(lead)}>
                <Phone className="h-4 w-4 ml-2" /> إنشاء مهمة
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              onClick={() => onDelete(lead.id)}
              className="text-destructive focus:text-destructive"
            >
              <Trash2 className="h-4 w-4 ml-2" /> حذف
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Info row */}
      <div className="flex items-center gap-2 flex-wrap">
        <Badge variant="outline" className="text-xs px-1.5 py-0">
          {sourceName}
        </Badge>
        {lead.expectedAmount && (
          <Badge variant="secondary" className="text-xs px-1.5 py-0">
            {lead.expectedAmount} ج.م
          </Badge>
        )}
        {lead.followUpCount > 0 && (
          <span className="text-xs text-muted-foreground flex items-center gap-0.5">
            <Clock className="h-3 w-3" /> {lead.followUpCount}
          </span>
        )}
      </div>

      {/* Notes preview */}
      {lead.notes && (
        <p className="text-xs text-muted-foreground line-clamp-2">{lead.notes}</p>
      )}

      {/* Footer: dates + WhatsApp */}
      <div className="flex items-center justify-between pt-1 border-t">
        <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
          {lead.nextFollowUpDate && (
            <span className="flex items-center gap-0.5">
              <Clock className="h-3 w-3" />
              {formatDate(lead.nextFollowUpDate)}
            </span>
          )}
          {lead.assignedModeratorName && (
            <span className="truncate max-w-[80px]">{lead.assignedModeratorName}</span>
          )}
        </div>
        <a
          href={whatsappLink}
          target="_blank"
          rel="noopener noreferrer"
          className="text-green-600 hover:text-green-700 dark:text-green-400"
          onClick={(e) => e.stopPropagation()}
        >
          <MessageCircle className="h-4 w-4" />
        </a>
      </div>
    </div>
  );
}
