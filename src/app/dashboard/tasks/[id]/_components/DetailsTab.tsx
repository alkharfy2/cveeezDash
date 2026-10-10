'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  User, Mail, Phone, MapPin, Briefcase, GraduationCap,
  FileText, Clock, AlertCircle, Loader2, MessageCircle, Star, Send, FolderOpen,
} from 'lucide-react';
import { TimeTracker } from '@/components/dashboard/time-tracker';
import { DeadlineBadge } from '@/components/tasks/deadline-badge';
import { effectiveDueMs } from '@/lib/sla';
import { CompletenessRing } from '@/components/clients/completeness-ring';
import { ClientDossierPanel } from './ClientDossierPanel';
import { createNotification } from '@/lib/notifications';
import { useFirestore } from '@/firebase';
import { useToast } from '@/hooks/use-toast';
import type { Service, Experience } from '@/lib/types';

/** Deadline shown to the user — LinkedIn tasks use the real 10-day window (derived
 *  from taskDate), so a pre-fix stored dueDate doesn't display the wrong date. */
function linkedInAwareDue(task: any) {
  const ms = effectiveDueMs({ dueDate: task?.dueDate, taskDate: task?.taskDate, services: task?.services });
  return ms != null ? new Date(ms) : task?.dueDate;
}

interface DetailsTabProps {
  task: any;
  designer: any;
  moderator: any;
  user: any;
  newStatus: string;
  setNewStatus: (v: string) => void;
  updating: boolean;
  canUpdateStatus: boolean;
  handleUpdateStatus: () => void;
  formatDate: (date: any) => string;
  getPriorityText: (p: string) => string;
  getPriorityColor: (p: string) => string;
  whatsappConvId?: string | null;
  whatsappConvSearched?: boolean;
  onOpenConversation?: () => void;
}

export function DetailsTab({
  task, designer, moderator, user,
  newStatus, setNewStatus, updating, canUpdateStatus,
  handleUpdateStatus, formatDate, getPriorityText, getPriorityColor,
  whatsappConvId, whatsappConvSearched, onOpenConversation,
}: DetailsTabProps) {
  const router = useRouter();
  const firestore = useFirestore();
  const { toast } = useToast();
  const [requesting, setRequesting] = useState(false);
  const [showDossier, setShowDossier] = useState(false);

  const requestCompletion = async () => {
    if (!task?.moderatorId) {
      toast({ variant: 'destructive', title: 'تعذّر', description: 'لا يوجد مشرف مرتبط بالمهمة' });
      return;
    }
    setRequesting(true);
    try {
      await createNotification({
        firestore,
        userId: task.moderatorId,
        title: '📝 طلب إكمال بيانات عميل',
        message: `المصمم يطلب إكمال بيانات العميل ${task.clientName || ''}`,
        body: 'بعض الحقول المطلوبة لكتابة السيرة ناقصة.',
        link: `/dashboard/tasks/${task.id}`,
        type: 'task',
        taskId: task.id,
      });
      toast({ title: 'تم الإرسال', description: 'تم إخطار المشرف بطلب إكمال البيانات' });
    } catch (e: any) {
      toast({ variant: 'destructive', title: 'فشل', description: e.message });
    } finally {
      setRequesting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* بيانات العميل */}
      <Card className="border-border bg-surface text-text">
        <CardHeader>
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2">
              <User className="h-5 w-5" />
              بيانات العميل
            </CardTitle>
            <Button size="sm" variant="outline" onClick={() => setShowDossier(true)} className="gap-1.5 whitespace-nowrap">
              <FolderOpen className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">كل بيانات العميل</span>
              <span className="sm:hidden">الملف</span>
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="flex items-center gap-3">
              <User className="h-4 w-4 text-text-muted" />
              <div>
                <p className="text-sm text-text-muted">الاسم الكامل</p>
                <p className="font-medium">{task.clientName}</p>
              </div>
            </div>

            {task.clientJobTitle && (
              <div className="flex items-center gap-3">
                <Briefcase className="h-4 w-4 text-text-muted" />
                <div>
                  <p className="text-sm text-text-muted">المسمى الوظيفي</p>
                  <p className="font-medium">{task.clientJobTitle}</p>
                </div>
              </div>
            )}

            <div className="flex items-center gap-3">
              <Phone className="h-4 w-4 text-text-muted" />
              <div>
                <p className="text-sm text-text-muted">رقم التليفون</p>
                <p className="font-medium">{task.clientPhone}</p>
              </div>
            </div>

            {task.clientEmail && (
              <div className="flex items-center gap-3">
                <Mail className="h-4 w-4 text-text-muted" />
                <div>
                  <p className="text-sm text-text-muted">البريد الإلكتروني</p>
                  <p className="font-medium">{task.clientEmail}</p>
                </div>
              </div>
            )}

            {task.clientWhatsapp && (
              <div className="flex items-center gap-3">
                <Phone className="h-4 w-4 text-text-muted" />
                <div>
                  <p className="text-sm text-text-muted">واتساب</p>
                  <p className="font-medium">{task.clientWhatsapp}</p>
                </div>
              </div>
            )}

            {task.clientAddress && (
              <div className="flex items-center gap-3">
                <MapPin className="h-4 w-4 text-text-muted" />
                <div>
                  <p className="text-sm text-text-muted">العنوان</p>
                  <p className="font-medium">{task.clientAddress}</p>
                </div>
              </div>
            )}

            {task.clientEducation && (
              <div className="flex items-center gap-3">
                <GraduationCap className="h-4 w-4 text-text-muted" />
                <div>
                  <p className="text-sm text-text-muted">التعليم</p>
                  <p className="font-medium">{task.clientEducation}</p>
                </div>
              </div>
            )}
          </div>

          {/* Data completeness (designer-facing) */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t">
            <CompletenessRing services={task.services} data={task} />
            {user?.role === 'designer' && (
              <Button
                size="sm"
                variant="outline"
                onClick={requestCompletion}
                disabled={requesting}
                className="gap-1.5 whitespace-nowrap"
              >
                {requesting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                اطلب من المشرف إكمال البيانات
              </Button>
            )}
          </div>

          {/* Client Rating + WhatsApp Button */}
          <div className="flex flex-wrap items-center gap-3 pt-3 border-t">
            <Badge className={`text-sm px-3 py-1 ${
              task.clientFeedback?.rating
                ? (task.clientFeedback.rating >= 5
                  ? 'bg-success/10 text-success hover:bg-success/10'
                  : task.clientFeedback.rating >= 3
                  ? 'bg-warning/10 text-warning hover:bg-warning/10'
                  : 'bg-danger/10 text-danger hover:bg-danger/10')
                : 'bg-surface text-text-muted hover:bg-surface'
            }`}>
              <Star className="h-3.5 w-3.5 me-1" />
              {task.clientFeedback?.rating
                ? (task.clientFeedback.rating >= 5 ? 'تقييم: ممتاز' : task.clientFeedback.rating >= 3 ? 'تقييم: جيد' : 'تقييم: ضعيف')
                : 'لم يتم التقييم'}
            </Badge>
            {task.isExternalTask ? (
              <Badge className="bg-warning/10 text-warning hover:bg-warning/10 gap-1">
                <Phone className="h-3.5 w-3.5" />
                رقم خارجي
              </Badge>
            ) : whatsappConvId ? (
              <Badge className="bg-success/10 text-success hover:bg-success/10 gap-1">
                <MessageCircle className="h-3.5 w-3.5" />
                مربوطة بمحادثة
              </Badge>
            ) : null}
            {whatsappConvId ? (
              <Button
                size="sm"
                variant="outline"
                className="text-xs gap-1.5 text-success border-success/30 hover:bg-success/10"
                onClick={() => (onOpenConversation ? onOpenConversation() : router.push(`/dashboard/whatsapp?conversation=${whatsappConvId}`))}
              >
                <MessageCircle className="h-3.5 w-3.5" />
                محادثة واتساب
              </Button>
            ) : !task.isExternalTask && whatsappConvSearched && (task.clientPhone || task.clientWhatsapp) ? (
              <span title="لا توجد محادثة واتساب مرتبطة بهذا العميل">
                <Button size="sm" variant="outline" disabled className="text-xs gap-1.5 text-text-muted">
                  <MessageCircle className="h-3.5 w-3.5" />
                  لا توجد محادثة
                </Button>
              </span>
            ) : null}
          </div>

          {task.clientSkillsList && task.clientSkillsList.length > 0 && (
            <div>
              <p className="text-sm text-text-muted mb-2">المهارات</p>
              <div className="flex flex-wrap gap-2">
                {task.clientSkillsList.map((skill: string, index: number) => (
                  <Badge key={index} variant="secondary">{skill}</Badge>
                ))}
              </div>
            </div>
          )}

          {task.clientExperience && (
            <div>
              <p className="text-sm text-text-muted mb-2">الخبرات</p>
              <p className="text-sm whitespace-pre-wrap">{task.clientExperience}</p>
            </div>
          )}

          {task.clientExperienceList && task.clientExperienceList.length > 0 && (
            <div>
              <p className="text-sm text-text-muted mb-3">الخبرات التفصيلية</p>
              <div className="space-y-3">
                {task.clientExperienceList.map((exp: Experience, index: number) => (
                  <Card className="border-border bg-surface text-text" key={index}>
                    <CardContent className="pt-4">
                      <h4 className="font-semibold">{exp.jobTitle}</h4>
                      <p className="text-sm text-text-muted">{exp.companyName}</p>
                      <p className="text-xs text-text-muted mt-1">
                        {exp.startMonth}/{exp.startYear} -{' '}
                        {exp.isCurrent ? 'حالياً' : `${exp.endMonth}/${exp.endYear}`}
                      </p>
                      {exp.notes && <p className="text-sm mt-2">{exp.notes}</p>}
                    </CardContent>
                  </Card>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* معلومات الفريق */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {designer && (
          <Card className="border-border bg-surface text-text">
            <CardHeader>
              <CardTitle className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <User className="h-5 w-5" />
                  المصمم
                </div>
                <Badge className={getPriorityColor(task.priority)}>
                  <AlertCircle className="h-3 w-3 me-1" />
                  {getPriorityText(task.priority)}
                </Badge>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex items-center gap-3">
                <User className="h-4 w-4 text-text-muted" />
                <div>
                  <p className="text-sm text-text-muted">الاسم</p>
                  <p className="font-medium">{designer.name}</p>
                </div>
              </div>
              {designer.phoneNumber && (
                <div className="flex items-center gap-3">
                  <Phone className="h-4 w-4 text-text-muted" />
                  <div>
                    <p className="text-sm text-text-muted">رقم التليفون</p>
                    <p className="font-medium">{designer.phoneNumber}</p>
                  </div>
                </div>
              )}
              {designer.email && (
                <div className="flex items-center gap-3">
                  <Mail className="h-4 w-4 text-text-muted" />
                  <div>
                    <p className="text-sm text-text-muted">البريد الإلكتروني</p>
                    <p className="font-medium">{designer.email}</p>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {moderator && (
          <Card className="border-border bg-surface text-text">
            <CardHeader>
              <CardTitle className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <User className="h-5 w-5" />
                  المشرف
                </div>
                <Badge className={getPriorityColor(task.priority)}>
                  <AlertCircle className="h-3 w-3 me-1" />
                  {getPriorityText(task.priority)}
                </Badge>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex items-center gap-3">
                <User className="h-4 w-4 text-text-muted" />
                <div>
                  <p className="text-sm text-text-muted">الاسم</p>
                  <p className="font-medium">{moderator.name}</p>
                </div>
              </div>
              {moderator.phoneNumber && (
                <div className="flex items-center gap-3">
                  <Phone className="h-4 w-4 text-text-muted" />
                  <div>
                    <p className="text-sm text-text-muted">رقم التليفون</p>
                    <p className="font-medium">{moderator.phoneNumber}</p>
                  </div>
                </div>
              )}
              {moderator.email && (
                <div className="flex items-center gap-3">
                  <Mail className="h-4 w-4 text-text-muted" />
                  <div>
                    <p className="text-sm text-text-muted">البريد الإلكتروني</p>
                    <p className="font-medium">{moderator.email}</p>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        )}
      </div>

      <TimeTracker
        taskId={task.id}
        taskName={task.clientName}
        designerId={task.designerId}
        isDesigner={user?.uid === task.designerId}
      />

      {/* الخدمات */}
      <Card className="border-border bg-surface text-text">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <FileText className="h-5 w-5" />
            الخدمات المطلوبة
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="space-y-3">
            {task.services?.map((service: Service, index: number) => (
              <Card className="border-border bg-surface text-text" key={index}>
                <CardContent className="pt-4">
                  <div className="flex items-start justify-between">
                    <div className="space-y-1">
                      <h4 className="font-semibold">{service.type}</h4>
                      <div className="flex gap-4 text-sm text-text-muted">
                        <span>اللغة: {service.language}</span>
                        <span>التسليم: {service.deliveryTime}</span>
                      </div>
                      {service.notes && <p className="text-sm mt-2">{service.notes}</p>}
                    </div>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* التواريخ */}
      <Card className="border-border bg-surface text-text">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Clock className="h-5 w-5" />
            التواريخ المهمة
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-text-muted">تاريخ المهمة:</span>
            <span className="font-medium">{formatDate(task.taskDate)}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-text-muted">تاريخ الإنشاء:</span>
            <span className="font-medium">{formatDate(task.createdAt)}</span>
          </div>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-text-muted">موعد التسليم:</span>
            <div className="flex items-center gap-2">
              <DeadlineBadge dueDate={task.dueDate} taskDate={task.taskDate} status={task.status} services={task.services} size="md" showNeutral />
              <span className="font-medium">{formatDate(linkedInAwareDue(task))}</span>
            </div>
          </div>
          {task.completedAt && (
            <div className="flex items-center justify-between">
              <span className="text-text-muted">تاريخ الاكتمال:</span>
              <span className="font-medium text-success">{formatDate(task.completedAt)}</span>
            </div>
          )}
        </CardContent>
      </Card>

      {task.notes && (
        <Card className="border-border bg-surface text-text">
          <CardHeader><CardTitle>ملاحظات</CardTitle></CardHeader>
          <CardContent>
            <p className="text-sm whitespace-pre-wrap">{task.notes}</p>
          </CardContent>
        </Card>
      )}

      {canUpdateStatus && (
        <Card className="border-border bg-surface text-text">
          <CardHeader><CardTitle>تحديث حالة المهمة</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            <Select value={newStatus} onValueChange={setNewStatus}>
              <SelectTrigger className="bg-surface border-border text-text"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="new">جديد</SelectItem>
                <SelectItem value="in_progress">قيد التنفيذ</SelectItem>
                <SelectItem value="submitted">{user?.role === 'designer' ? 'مرسل للمراجعة' : 'تم التسليم'}</SelectItem>
                {/* قيد المراجعة — صلاحية مشرف/أدمن فقط */}
                {user?.role !== 'designer' && (
                  <SelectItem value="to_review">قيد المراجعة</SelectItem>
                )}
                <SelectItem value="done">مكتمل</SelectItem>
                {/* مطلوب تعديل — صلاحية مشرف/أدمن فقط */}
                {user?.role !== 'designer' && (
                  <SelectItem value="revision">مطلوب تعديل</SelectItem>
                )}
                {/* مرفوض — صلاحية مشرف/أدمن فقط: كانت من غير حارس، فالمصمم كان يقدر
                    يرفض مهمته بنفسه — الرفض يتسجّل عليه هو في متتبع الرفض، والمهمة
                    تخرج من عدّاد الحمل بتاعه (حالة rejected مش ضمن استعلام السعة). */}
                {user?.role !== 'designer' && (
                  <SelectItem value="rejected">مرفوض</SelectItem>
                )}
                {/* ملغي — صلاحية مشرف/أدمن فقط */}
                {user?.role !== 'designer' && (
                  <SelectItem value="cancelled">ملغي</SelectItem>
                )}
              </SelectContent>
            </Select>
            <Button
              onClick={handleUpdateStatus}
              disabled={updating || newStatus === task.status}
              className="w-full"
            >
              {updating ? (
                <><Loader2 className="h-4 w-4 animate-spin me-2" />جاري التحديث...</>
              ) : (
                'تحديث الحالة'
              )}
            </Button>
          </CardContent>
        </Card>
      )}

      {/* Consolidated client dossier (load-on-open) */}
      <ClientDossierPanel task={task} open={showDossier} onOpenChange={setShowDossier} />
    </div>
  );
}
