'use client';

import { useState, useCallback } from 'react';
import { LeadCard } from './LeadCard';
import { LEAD_STAGES } from '@/lib/types';
import type { Lead, LeadStage } from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { useIsMobile } from '@/hooks/use-mobile';

const STAGE_ORDER: LeadStage[] = ['new', 'in_conversation', 'thinking', 'sold', 'lost'];

interface PipelineBoardProps {
  leads: Lead[];
  onMoveLead: (leadId: string, newStage: LeadStage, extra?: { lostReason?: string }) => void;
  onEditLead: (lead: Lead) => void;
  onDeleteLead: (leadId: string) => void;
  onCreateTask: (lead: Lead) => void;
  lostReasonPrompt: (leadId: string) => void;
}

export function PipelineBoard({
  leads,
  onMoveLead,
  onEditLead,
  onDeleteLead,
  onCreateTask,
  lostReasonPrompt,
}: PipelineBoardProps) {
  const isMobile = useIsMobile();
  const [dragOverStage, setDragOverStage] = useState<LeadStage | null>(null);

  const getLeadsByStage = useCallback(
    (stage: LeadStage) => leads.filter((l) => l.stage === stage),
    [leads]
  );

  const handleDrop = (e: React.DragEvent, targetStage: LeadStage) => {
    e.preventDefault();
    setDragOverStage(null);
    const leadId = e.dataTransfer.getData('leadId');
    const fromStage = e.dataTransfer.getData('fromStage');
    if (!leadId || fromStage === targetStage) return;

    if (targetStage === 'lost') {
      lostReasonPrompt(leadId);
      return;
    }

    if (targetStage === 'sold') {
      const lead = leads.find((l) => l.id === leadId);
      if (lead) {
        onCreateTask(lead);
        onMoveLead(leadId, 'sold');
        return;
      }
    }

    onMoveLead(leadId, targetStage);
  };

  const handleDragOver = (e: React.DragEvent, stage: LeadStage) => {
    e.preventDefault();
    setDragOverStage(stage);
  };

  const handleDragLeave = () => {
    setDragOverStage(null);
  };

  // Mobile: tabs view
  if (isMobile) {
    return (
      <Tabs defaultValue="new" dir="rtl">
        <TabsList className="w-full overflow-x-auto justify-start">
          {STAGE_ORDER.map((stage) => {
            const info = LEAD_STAGES[stage];
            const count = getLeadsByStage(stage).length;
            return (
              <TabsTrigger key={stage} value={stage} className="text-xs gap-1">
                {info.label}
                {count > 0 && (
                  <Badge variant="secondary" className="h-5 min-w-[20px] text-[10px]">
                    {count}
                  </Badge>
                )}
              </TabsTrigger>
            );
          })}
        </TabsList>
        {STAGE_ORDER.map((stage) => (
          <TabsContent key={stage} value={stage} className="space-y-3 mt-3">
            {getLeadsByStage(stage).length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-8">لا توجد عناصر</p>
            ) : (
              getLeadsByStage(stage).map((lead) => (
                <LeadCard
                  key={lead.id}
                  lead={lead}
                  onEdit={onEditLead}
                  onDelete={onDeleteLead}
                  onMove={onMoveLead}
                  onCreateTask={onCreateTask}
                />
              ))
            )}
          </TabsContent>
        ))}
      </Tabs>
    );
  }

  // Desktop: Kanban columns
  return (
    <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-2 md:gap-3 min-h-[60vh]">
      {STAGE_ORDER.map((stage) => {
        const info = LEAD_STAGES[stage];
        const stageLeads = getLeadsByStage(stage);
        const isOver = dragOverStage === stage;

        return (
          <div
            key={stage}
            className={`flex flex-col rounded-lg border ${info.bgColor} transition-colors ${
              isOver ? 'ring-2 ring-primary/50 bg-primary/5' : ''
            }`}
            onDrop={(e) => handleDrop(e, stage)}
            onDragOver={(e) => handleDragOver(e, stage)}
            onDragLeave={handleDragLeave}
          >
            {/* Column header */}
            <div className="flex items-center justify-between p-3 border-b">
              <span className={`font-semibold text-sm ${info.color}`}>{info.label}</span>
              <Badge variant="secondary" className="text-xs">
                {stageLeads.length}
              </Badge>
            </div>

            {/* Cards */}
            <div className="flex-1 p-2 space-y-2 overflow-y-auto max-h-[calc(100vh-320px)] md:max-h-[calc(100vh-280px)]">
              {stageLeads.length === 0 ? (
                <p className="text-xs text-muted-foreground text-center py-6">اسحب العنصر هنا</p>
              ) : (
                stageLeads.map((lead) => (
                  <LeadCard
                    key={lead.id}
                    lead={lead}
                    onEdit={onEditLead}
                    onDelete={onDeleteLead}
                    onMove={onMoveLead}
                    onCreateTask={onCreateTask}
                  />
                ))
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
