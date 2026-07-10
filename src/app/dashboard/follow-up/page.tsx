'use client';

import { useState, useEffect, useMemo, useCallback } from 'react';
import { Plus, Filter, Users, TrendingUp, Clock, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Textarea } from '@/components/ui/textarea';
import { PipelineBoard } from '@/components/follow-up/PipelineBoard';
import { useFirebaseApp, useUser } from '@/firebase';
import { getFirestore } from 'firebase/firestore';
import {
  getAllLeads,
  createLead,
  updateLead,
  moveLead,
  deleteLead,
} from '@/lib/follow-up-service';
import { LEAD_STAGES, LEAD_SOURCES } from '@/lib/types';
import type { Lead, LeadStage, LeadSource, ServiceType } from '@/lib/types';
import { useQuickCreate } from '@/contexts/QuickCreateContext';
import { useToast } from '@/hooks/use-toast';
import { collection, query, where, getDocs } from 'firebase/firestore';
import type { User } from '@/lib/types';
import { filterActiveUsers } from '@/lib/users';

const SERVICE_TYPES: ServiceType[] = [
  'سيرة ذاتية (ATS)',
  'سيرة ذاتية (Standard)',
  'تحسين بروفايل لينكدإن',
  'سيرة ذاتية بنمط Europass',
  'بورتفوليو أعمال',
  'تنسيق وتجهيز 10 مواقع توظيف',
  'تعديل/تحسين السيرة',
  'سيرة ذاتية بنمط الخليج',
];

const LOST_REASONS = [
  'السعر مرتفع',
  'عدم الرد',
  'اختار منافس',
  'لم يعد مهتماً',
  'أخرى',
];

export default function FollowUpPage() {
  const app = useFirebaseApp();
  const firestore = getFirestore(app);
  const { user } = useUser();
  const { toast } = useToast();
  const { openQuickCreate } = useQuickCreate();

  const [leads, setLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(true);
  const [moderators, setModerators] = useState<User[]>([]);

  // Filters
  const [filterModerator, setFilterModerator] = useState<string>('all');
  const [filterSource, setFilterSource] = useState<string>('all');

  // Add/Edit dialog
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingLead, setEditingLead] = useState<Lead | null>(null);
  const [formData, setFormData] = useState({
    clientName: '',
    clientPhone: '',
    clientEmail: '',
    source: 'facebook' as LeadSource,
    assignedModerator: '',
    expectedPackage: '' as string,
    expectedAmount: '',
    notes: '',
  });
  const [formLoading, setFormLoading] = useState(false);

  // Lost reason dialog
  const [lostDialogLeadId, setLostDialogLeadId] = useState<string | null>(null);
  const [lostReason, setLostReason] = useState('');

  // Fetch leads
  const fetchLeads = useCallback(async () => {
    try {
      const data = await getAllLeads(firestore);
      setLeads(data);
    } catch (err) {
      console.error('Error fetching leads:', err);
    } finally {
      setLoading(false);
    }
  }, [firestore]);

  useEffect(() => {
    fetchLeads();
  }, [fetchLeads]);

  // Fetch moderators
  useEffect(() => {
    const fetchModerators = async () => {
      try {
        const q = query(
          collection(firestore, 'users'),
          where('role', 'in', ['moderator', 'admin', 'team_leader', 'moderator_manager'])
        );
        const snap = await getDocs(q);
        setModerators(filterActiveUsers(snap.docs.map((d) => ({ id: d.id, ...d.data() } as User))));
      } catch (err) {
        console.error('Error fetching moderators:', err);
      }
    };
    fetchModerators();
  }, [firestore]);

  // Filtered leads
  const filteredLeads = useMemo(() => {
    return leads.filter((l) => {
      if (filterModerator !== 'all' && l.assignedModerator !== filterModerator) return false;
      if (filterSource !== 'all' && l.source !== filterSource) return false;
      return true;
    });
  }, [leads, filterModerator, filterSource]);

  // Summary stats
  const stats = useMemo(() => {
    const total = filteredLeads.length;
    const newCount = filteredLeads.filter((l) => l.stage === 'new').length;
    const inConv = filteredLeads.filter((l) => l.stage === 'in_conversation').length;
    const sold = filteredLeads.filter((l) => l.stage === 'sold').length;
    const lost = filteredLeads.filter((l) => l.stage === 'lost').length;
    const conversionRate = total > 0 ? Math.round((sold / total) * 100) : 0;
    return { total, newCount, inConv, sold, lost, conversionRate };
  }, [filteredLeads]);

  // --- Handlers ---

  const handleOpenAdd = () => {
    setEditingLead(null);
    setFormData({
      clientName: '',
      clientPhone: '',
      clientEmail: '',
      source: 'facebook',
      assignedModerator: user?.uid || '',
      expectedPackage: '',
      expectedAmount: '',
      notes: '',
    });
    setDialogOpen(true);
  };

  const handleOpenEdit = (lead: Lead) => {
    setEditingLead(lead);
    setFormData({
      clientName: lead.clientName,
      clientPhone: lead.clientPhone,
      clientEmail: lead.clientEmail || '',
      source: lead.source,
      assignedModerator: lead.assignedModerator,
      expectedPackage: lead.expectedPackage || '',
      expectedAmount: lead.expectedAmount ? String(lead.expectedAmount) : '',
      notes: lead.notes || '',
    });
    setDialogOpen(true);
  };

  const handleSave = async () => {
    if (!formData.clientName.trim() || !formData.clientPhone.trim()) {
      toast({ variant: 'destructive', title: 'الاسم ورقم الهاتف مطلوبان' });
      return;
    }
    setFormLoading(true);
    try {
      const moderatorUser = moderators.find((m) => m.uid === formData.assignedModerator);
      if (editingLead) {
        await updateLead(firestore, editingLead.id, {
          clientName: formData.clientName.trim(),
          clientPhone: formData.clientPhone.trim(),
          clientEmail: formData.clientEmail.trim() || undefined,
          source: formData.source,
          assignedModerator: formData.assignedModerator,
          assignedModeratorName: moderatorUser?.name,
          expectedPackage: (formData.expectedPackage as ServiceType) || undefined,
          expectedAmount: formData.expectedAmount ? Number(formData.expectedAmount) : undefined,
          notes: formData.notes.trim() || undefined,
        });
        toast({ title: 'تم تحديث العميل المحتمل' });
      } else {
        await createLead(firestore, {
          clientName: formData.clientName.trim(),
          clientPhone: formData.clientPhone.trim(),
          clientEmail: formData.clientEmail.trim() || undefined,
          source: formData.source,
          assignedModerator: formData.assignedModerator || user?.uid || '',
          assignedModeratorName: moderatorUser?.name || user?.name,
          expectedPackage: formData.expectedPackage || undefined,
          expectedAmount: formData.expectedAmount ? Number(formData.expectedAmount) : undefined,
          notes: formData.notes.trim() || undefined,
          createdBy: user?.uid || '',
        });
        toast({ title: 'تم إضافة عميل محتمل جديد' });
      }
      setDialogOpen(false);
      await fetchLeads();
    } catch (err) {
      console.error('Error saving lead:', err);
      toast({ variant: 'destructive', title: 'حدث خطأ أثناء الحفظ' });
    } finally {
      setFormLoading(false);
    }
  };

  const handleMoveLead = async (leadId: string, newStage: LeadStage, extra?: { lostReason?: string }) => {
    try {
      await moveLead(firestore, leadId, newStage, extra);
      setLeads((prev) =>
        prev.map((l) =>
          l.id === leadId
            ? { ...l, stage: newStage, ...(extra?.lostReason ? { lostReason: extra.lostReason } : {}) }
            : l
        )
      );
    } catch (err) {
      console.error('Error moving lead:', err);
      toast({ variant: 'destructive', title: 'حدث خطأ أثناء نقل العميل' });
    }
  };

  const handleDeleteLead = async (leadId: string) => {
    try {
      await deleteLead(firestore, leadId);
      setLeads((prev) => prev.filter((l) => l.id !== leadId));
      toast({ title: 'تم حذف العميل المحتمل' });
    } catch (err) {
      console.error('Error deleting lead:', err);
      toast({ variant: 'destructive', title: 'حدث خطأ أثناء الحذف' });
    }
  };

  const handleCreateTask = (lead: Lead) => {
    openQuickCreate({
      clientName: lead.clientName,
      clientPhone: lead.clientPhone,
      expectedAmount: lead.expectedAmount,
      serviceType: lead.expectedPackage,
    });
  };

  const handleLostReasonSubmit = async () => {
    if (!lostDialogLeadId || !lostReason) return;
    await handleMoveLead(lostDialogLeadId, 'lost', { lostReason });
    setLostDialogLeadId(null);
    setLostReason('');
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
      </div>
    );
  }

  return (
    <div className="space-y-6 p-4 md:p-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold">متابعة العملاء</h1>
          <p className="text-sm text-muted-foreground">إدارة العملاء المحتملين ومتابعة المبيعات</p>
        </div>
        <Button onClick={handleOpenAdd}>
          <Plus className="h-4 w-4 ml-2" />
          عميل محتمل جديد
        </Button>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-3">
        <Card>
          <CardContent className="p-3 text-center">
            <Users className="h-5 w-5 mx-auto mb-1 text-blue-500" />
            <p className="text-2xl font-bold">{stats.total}</p>
            <p className="text-xs text-muted-foreground">إجمالي</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3 text-center">
            <Clock className="h-5 w-5 mx-auto mb-1 text-amber-500" />
            <p className="text-2xl font-bold">{stats.newCount + stats.inConv}</p>
            <p className="text-xs text-muted-foreground">نشط</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3 text-center">
            <TrendingUp className="h-5 w-5 mx-auto mb-1 text-green-500" />
            <p className="text-2xl font-bold">{stats.sold}</p>
            <p className="text-xs text-muted-foreground">تم البيع</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3 text-center">
            <XCircle className="h-5 w-5 mx-auto mb-1 text-red-500" />
            <p className="text-2xl font-bold">{stats.lost}</p>
            <p className="text-xs text-muted-foreground">خسارة</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3 text-center">
            <TrendingUp className="h-5 w-5 mx-auto mb-1 text-purple-500" />
            <p className="text-2xl font-bold">{stats.conversionRate}%</p>
            <p className="text-xs text-muted-foreground">معدل التحويل</p>
          </CardContent>
        </Card>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2">
          <Filter className="h-4 w-4 text-muted-foreground" />
          <Select value={filterModerator} onValueChange={setFilterModerator}>
            <SelectTrigger className="w-[160px] h-8 text-xs">
              <SelectValue placeholder="المودريتور" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">الكل</SelectItem>
              {moderators.map((m) => (
                <SelectItem key={m.uid} value={m.uid}>
                  {m.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Select value={filterSource} onValueChange={setFilterSource}>
          <SelectTrigger className="w-[140px] h-8 text-xs">
            <SelectValue placeholder="المصدر" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">كل المصادر</SelectItem>
            {(Object.entries(LEAD_SOURCES) as [LeadSource, string][]).map(([key, label]) => (
              <SelectItem key={key} value={key}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Pipeline Board */}
      <PipelineBoard
        leads={filteredLeads}
        onMoveLead={handleMoveLead}
        onEditLead={handleOpenEdit}
        onDeleteLead={handleDeleteLead}
        onCreateTask={handleCreateTask}
        lostReasonPrompt={(id) => {
          setLostDialogLeadId(id);
          setLostReason('');
        }}
      />

      {/* Add/Edit Lead Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-md" dir="rtl">
          <DialogHeader>
            <DialogTitle>{editingLead ? 'تعديل عميل محتمل' : 'عميل محتمل جديد'}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <Label>الاسم *</Label>
                <Input
                  value={formData.clientName}
                  onChange={(e) => setFormData((p) => ({ ...p, clientName: e.target.value }))}
                  placeholder="اسم العميل"
                />
              </div>
              <div>
                <Label>رقم الهاتف *</Label>
                <Input
                  value={formData.clientPhone}
                  onChange={(e) => setFormData((p) => ({ ...p, clientPhone: e.target.value }))}
                  placeholder="01xxxxxxxxx"
                  dir="ltr"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <Label>المصدر</Label>
                <Select
                  value={formData.source}
                  onValueChange={(v) => setFormData((p) => ({ ...p, source: v as LeadSource }))}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {(Object.entries(LEAD_SOURCES) as [LeadSource, string][]).map(([key, label]) => (
                      <SelectItem key={key} value={key}>{label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>المودريتور</Label>
                <Select
                  value={formData.assignedModerator}
                  onValueChange={(v) => setFormData((p) => ({ ...p, assignedModerator: v }))}
                >
                  <SelectTrigger><SelectValue placeholder="اختر" /></SelectTrigger>
                  <SelectContent>
                    {moderators.map((m) => (
                      <SelectItem key={m.uid} value={m.uid}>{m.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <Label>الباقة المتوقعة</Label>
                <Select
                  value={formData.expectedPackage}
                  onValueChange={(v) => setFormData((p) => ({ ...p, expectedPackage: v }))}
                >
                  <SelectTrigger><SelectValue placeholder="اختياري" /></SelectTrigger>
                  <SelectContent>
                    {SERVICE_TYPES.map((s) => (
                      <SelectItem key={s} value={s}>{s}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>المبلغ المتوقع</Label>
                <Input
                  type="number"
                  value={formData.expectedAmount}
                  onChange={(e) => setFormData((p) => ({ ...p, expectedAmount: e.target.value }))}
                  placeholder="ج.م"
                  dir="ltr"
                />
              </div>
            </div>
            <div>
              <Label>ملاحظات</Label>
              <Textarea
                value={formData.notes}
                onChange={(e) => setFormData((p) => ({ ...p, notes: e.target.value }))}
                placeholder="ملاحظات..."
                rows={2}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>إلغاء</Button>
            <Button onClick={handleSave} disabled={formLoading}>
              {formLoading ? 'جاري الحفظ...' : editingLead ? 'تحديث' : 'إضافة'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Lost Reason Dialog */}
      <Dialog open={!!lostDialogLeadId} onOpenChange={(v) => { if (!v) setLostDialogLeadId(null); }}>
        <DialogContent className="max-w-sm" dir="rtl">
          <DialogHeader>
            <DialogTitle>سبب الخسارة</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            {LOST_REASONS.map((reason) => (
              <Button
                key={reason}
                variant={lostReason === reason ? 'default' : 'outline'}
                className="w-full justify-start"
                onClick={() => setLostReason(reason)}
              >
                {reason}
              </Button>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setLostDialogLeadId(null)}>إلغاء</Button>
            <Button onClick={handleLostReasonSubmit} disabled={!lostReason}>تأكيد</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
