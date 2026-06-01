'use client';

import { useEffect, useState } from 'react';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import {
  User, Phone, Mail, MapPin, GraduationCap, Briefcase, Globe, Linkedin,
  FileText, Award, Image as ImageIcon, Package, Loader2,
} from 'lucide-react';
import { useFirestore } from '@/firebase';
import { loadClientDossier, type ClientDossier } from '@/lib/client-dossier';
import { CompletenessRing } from '@/components/clients/completeness-ring';
import type { Task, Experience } from '@/lib/types';
import Link from 'next/link';

interface Props {
  task: Task;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function Row({ icon: Icon, label, value }: { icon: any; label: string; value?: string | number | null }) {
  if (value === undefined || value === null || value === '') return null;
  return (
    <div className="flex items-start gap-3">
      <Icon className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="font-medium break-words">{value}</p>
      </div>
    </div>
  );
}

function AttachmentGroup({ icon: Icon, label, urls }: { icon: any; label: string; urls: string[] }) {
  if (!urls.length) return null;
  return (
    <div>
      <p className="text-xs text-muted-foreground mb-2 flex items-center gap-1.5">
        <Icon className="h-3.5 w-3.5" /> {label} ({urls.length})
      </p>
      <div className="flex flex-wrap gap-2">
        {urls.map((url, i) => (
          <a
            key={i}
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs px-2 py-1 rounded-md border bg-muted/50 hover:bg-muted transition-colors"
          >
            ملف {i + 1}
          </a>
        ))}
      </div>
    </div>
  );
}

export function ClientDossierPanel({ task, open, onOpenChange }: Props) {
  const firestore = useFirestore();
  const [dossier, setDossier] = useState<ClientDossier | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open || dossier || !firestore) return;
    let cancelled = false;
    setLoading(true);
    loadClientDossier(firestore, task)
      .then((d) => { if (!cancelled) setDossier(d); })
      .catch(() => { if (!cancelled) setDossier(null); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open, dossier, firestore, task]);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="left" className="w-full sm:max-w-md p-0 flex flex-col">
        <SheetHeader className="p-4 sm:p-6 border-b">
          <SheetTitle className="flex items-center gap-2">
            <User className="h-5 w-5" />
            ملف العميل — {task.clientName}
          </SheetTitle>
        </SheetHeader>

        <ScrollArea className="flex-1">
          <div className="p-4 sm:p-6 space-y-6">
            {loading && (
              <div className="space-y-4">
                <Skeleton className="h-20 w-full" />
                <Skeleton className="h-40 w-full" />
                <Skeleton className="h-24 w-full" />
              </div>
            )}

            {!loading && dossier && (
              <>
                {/* Completeness + totals */}
                <div className="space-y-3">
                  <CompletenessRing services={task.services} data={task} />
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-lg bg-muted/50 p-2">
                      <p className="text-lg font-bold">{dossier.totals.taskCount}</p>
                      <p className="text-[11px] text-muted-foreground">إجمالي الطلبات</p>
                    </div>
                    <div className="rounded-lg bg-muted/50 p-2">
                      <p className="text-lg font-bold text-green-600">{dossier.totals.completedCount}</p>
                      <p className="text-[11px] text-muted-foreground">مكتملة</p>
                    </div>
                    <div className="rounded-lg bg-muted/50 p-2">
                      <p className="text-lg font-bold">{dossier.totals.totalSpent}</p>
                      <p className="text-[11px] text-muted-foreground">إجمالي المنفَق</p>
                    </div>
                  </div>
                </div>

                {/* Client fields */}
                <div className="space-y-3 border-t pt-4">
                  <Row icon={User} label="الاسم" value={task.clientName} />
                  <Row icon={Briefcase} label="المسمى الوظيفي" value={task.clientJobTitle} />
                  <Row icon={Phone} label="رقم الهاتف" value={task.clientPhone} />
                  <Row icon={Mail} label="البريد الإلكتروني" value={task.clientEmail} />
                  <Row icon={Phone} label="واتساب" value={task.clientWhatsapp} />
                  <Row icon={MapPin} label="العنوان" value={task.clientAddress} />
                  <Row icon={GraduationCap} label="التعليم" value={task.clientEducation} />
                  <Row icon={Globe} label="الدولة" value={task.clientCountry} />
                  <Row icon={Linkedin} label="لينكدإن" value={task.clientLinkedIn} />
                </div>

                {/* Skills */}
                {task.clientSkillsList && task.clientSkillsList.length > 0 && (
                  <div className="border-t pt-4">
                    <p className="text-xs text-muted-foreground mb-2">المهارات</p>
                    <div className="flex flex-wrap gap-1.5">
                      {task.clientSkillsList.map((s: any, i: number) => (
                        <Badge key={i} variant="secondary" className="text-xs">{typeof s === 'string' ? s : s?.name}</Badge>
                      ))}
                    </div>
                  </div>
                )}

                {/* Experience */}
                {task.clientExperience && (
                  <div className="border-t pt-4">
                    <p className="text-xs text-muted-foreground mb-2">الخبرات</p>
                    <p className="text-sm whitespace-pre-wrap">{task.clientExperience}</p>
                  </div>
                )}
                {task.clientExperienceList && task.clientExperienceList.length > 0 && (
                  <div className="border-t pt-4 space-y-2">
                    <p className="text-xs text-muted-foreground mb-1">الخبرات التفصيلية</p>
                    {task.clientExperienceList.map((exp: Experience, i: number) => (
                      <div key={i} className="rounded-lg border p-2">
                        <p className="font-medium text-sm">{exp.jobTitle}</p>
                        <p className="text-xs text-muted-foreground">{exp.companyName}</p>
                      </div>
                    ))}
                  </div>
                )}

                {/* Attachments (current + past tasks) */}
                <div className="border-t pt-4 space-y-3">
                  <p className="text-sm font-semibold">المرفقات (كل الطلبات)</p>
                  <AttachmentGroup icon={FileText} label="سيرة ذاتية قديمة" urls={dossier.attachments.oldCv} />
                  <AttachmentGroup icon={Award} label="شهادات" urls={dossier.attachments.certificates} />
                  <AttachmentGroup icon={ImageIcon} label="صور" urls={dossier.attachments.images} />
                  <AttachmentGroup icon={Package} label="ملفات تسليم سابقة" urls={dossier.attachments.delivery} />
                  {dossier.attachments.oldCv.length === 0 &&
                    dossier.attachments.certificates.length === 0 &&
                    dossier.attachments.images.length === 0 &&
                    dossier.attachments.delivery.length === 0 && (
                      <p className="text-xs text-muted-foreground">لا توجد مرفقات</p>
                    )}
                </div>

                {/* Past tasks */}
                {dossier.pastTasks.length > 0 && (
                  <div className="border-t pt-4 space-y-2">
                    <p className="text-sm font-semibold">طلبات سابقة لنفس العميل</p>
                    {dossier.pastTasks.map((pt) => (
                      <Link
                        key={pt.id}
                        href={`/dashboard/tasks/${pt.id}`}
                        className="flex items-center justify-between rounded-lg border p-2 hover:bg-muted/50 transition-colors"
                      >
                        <span className="text-sm">#{(pt.taskId || pt.id).slice(-8)}</span>
                        <Badge variant="secondary" className="text-[11px]">{pt.status}</Badge>
                      </Link>
                    ))}
                  </div>
                )}
              </>
            )}

            {!loading && !dossier && (
              <div className="flex flex-col items-center justify-center py-12 text-muted-foreground gap-2">
                <Loader2 className="h-6 w-6" />
                <p className="text-sm">تعذّر تحميل بيانات العميل</p>
              </div>
            )}
          </div>
        </ScrollArea>
      </SheetContent>
    </Sheet>
  );
}
