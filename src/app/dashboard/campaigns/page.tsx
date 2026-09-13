'use client';

import { useState, useEffect, useMemo } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { useCollection, useUser, useFirestore } from '@/firebase';
import { countsAsRevenue } from '@/lib/payroll';
import { 
  collection, 
  addDoc, 
  updateDoc, 
  deleteDoc,
  doc, 
  serverTimestamp, 
  query, 
  orderBy,
  where,
  getDocs,
  Timestamp
} from 'firebase/firestore';
import { 
  Plus, 
  Pencil, 
  Trash2, 
  Megaphone,
  Users,
  DollarSign,
  Calendar,
  Download,
  Search,
  AlertTriangle,
  CheckCircle2,
  XCircle
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { Campaign, Task, User as UserType } from '@/lib/types';
import { WHATSAPP_SOURCES } from '@/lib/constants';

interface CampaignStats {
  campaignId: string;
  totalClients: number;
  totalSales: number;
}

export default function CampaignsPage() {
  const { user } = useUser();
  const firestore = useFirestore();
  const { toast } = useToast();

  // Dialog states
  const [isAddDialogOpen, setIsAddDialogOpen] = useState(false);
  const [isEditDialogOpen, setIsEditDialogOpen] = useState(false);
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [isDeactivateDialogOpen, setIsDeactivateDialogOpen] = useState(false);
  const [selectedCampaign, setSelectedCampaign] = useState<Campaign | null>(null);

  // Form states
  const [campaignName, setCampaignName] = useState('');
  const [welcomeMessage, setWelcomeMessage] = useState('');
  const [whatsappSource, setWhatsappSource] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [loading, setLoading] = useState(false);

  // Filter states
  const [searchQuery, setSearchQuery] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');

  // Stats
  const [campaignStats, setCampaignStats] = useState<CampaignStats[]>([]);
  const [loadingStats, setLoadingStats] = useState(false);

  // Check if current user is admin
  const currentUserQuery = useMemo(() => {
    if (!firestore || !user) return null;
    return query(collection(firestore, 'users'), where('uid', '==', user.uid));
  }, [firestore, user?.uid]);

  const { data: currentUserData } = useCollection<UserType>(currentUserQuery);
  const currentUser = currentUserData?.[0];
  const isAdmin = currentUser?.role === 'admin';

  // Fetch campaigns
  const campaignsQuery = useMemo(() => {
    if (!firestore) return null;
    return query(collection(firestore, 'campaigns'), orderBy('name', 'asc'));
  }, [firestore]);

  const { data: campaigns, loading: campaignsLoading } = useCollection<Campaign>(campaignsQuery);

  // Stable identity for "which campaigns are we looking at", so the stats sweep below re-runs when
  // the SET changes rather than on every snapshot of the campaigns collection.
  const campaignIdsKey = useMemo(() => (campaigns || []).map((c) => c.id).join(','), [campaigns]);

  // Fetch campaign stats
  useEffect(() => {
    const fetchStats = async () => {
      if (!firestore || !campaigns || campaigns.length === 0) return;
      
      setLoadingStats(true);
      try {
        const stats: CampaignStats[] = [];
        
        // Push the date bounds INTO the query. They used to be applied in JS after fetching every
        // task the campaign ever had, so narrowing the range could not reduce reads at all — the
        // expensive case (a wide history, a narrow window) was the one that read the most.
        // Falls back to the unfiltered query if the composite index is not deployed yet, so this
        // is safe to ship ahead of the index.
        // new Date('2026-07-01') = منتصف ليل UTC (03:00 بتوقيت القاهرة صيفاً)، بينما حد
        // النهاية بيتبني بـ setHours المحلية — فمهام الساعات الأولى من أول يوم في النطاق
        // كانت بتسقط. نبني البداية من الأجزاء عشان تبقى منتصف الليل المحلي زي النهاية.
        const fromTs = (() => {
          if (!dateFrom) return null;
          const [fy, fm, fd] = dateFrom.split('-').map(Number);
          return Timestamp.fromDate(new Date(fy, fm - 1, fd, 0, 0, 0, 0));
        })();
        const toTs = (() => {
          if (!dateTo) return null;
          const d = new Date(dateTo);
          d.setHours(23, 59, 59, 999);
          return Timestamp.fromDate(d);
        })();

        for (const campaign of campaigns) {
          const base = [where('campaignId', '==', campaign.id)];
          const bounded = [
            ...base,
            ...(fromTs ? [where('createdAt', '>=', fromTs)] : []),
            ...(toTs ? [where('createdAt', '<=', toTs)] : []),
          ];

          let tasksSnap;
          try {
            tasksSnap = await getDocs(query(collection(firestore, 'tasks'), ...bounded));
          } catch (indexErr) {
            console.warn('[campaigns] date-bounded task query failed, falling back to unfiltered', indexErr);
            tasksSnap = await getDocs(query(collection(firestore, 'tasks'), ...base));
          }
          let filteredTasks = tasksSnap.docs.map(doc => ({ id: doc.id, ...doc.data() } as Task));

          // Filter by date if set
          if (dateFrom) {
            const fromDate = new Date(dateFrom);
            filteredTasks = filteredTasks.filter(task => {
              const taskDate = task.createdAt instanceof Timestamp 
                ? task.createdAt.toDate() 
                : new Date(task.createdAt as any);
              return taskDate >= fromDate;
            });
          }
          if (dateTo) {
            const toDate = new Date(dateTo);
            toDate.setHours(23, 59, 59, 999);
            filteredTasks = filteredTasks.filter(task => {
              const taskDate = task.createdAt instanceof Timestamp 
                ? task.createdAt.toDate() 
                : new Date(task.createdAt as any);
              return taskDate <= toDate;
            });
          }

          stats.push({
            campaignId: campaign.id,
            totalClients: filteredTasks.length,
            // فلوس محصّلة فعلاً (countsAsRevenue + financialPaid) مش مجموع الفواتير:
            // الرقم ده بيقرر أي حملة تاخد ميزانية، وكان بيحسب عروض أسعار ملغية
            // ومهام محدش دفع فيها جنيه كأنها «مبيعات».
            totalSales: filteredTasks.reduce(
              (sum, task) => sum + (countsAsRevenue(task) ? (task.financialPaid || 0) : 0),
              0,
            ),
          });
        }

        setCampaignStats(stats);
      } catch (error) {
        console.error('Error fetching stats:', error);
      } finally {
        setLoadingStats(false);
      }
    };

    fetchStats();
    // `campaignIdsKey`, NOT `campaigns`: useCollection hands back a brand-new array on every
    // snapshot, so depending on the array identity re-ran this whole N+1 sweep whenever anything in
    // the campaigns collection changed, even if the set of campaigns was identical.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firestore, campaignIdsKey, dateFrom, dateTo]);

  // Filter campaigns
  const filteredCampaigns = useMemo((): Campaign[] => {
    if (!campaigns) return [];
    
    return campaigns.filter((campaign: Campaign) => {
      // Search filter
      if (searchQuery) {
        const q = searchQuery.toLowerCase();
        if (!campaign.name.toLowerCase().includes(q) && 
            !campaign.welcomeMessage.toLowerCase().includes(q)) {
          return false;
        }
      }

      // Status filter
      if (statusFilter === 'active' && !campaign.isActive) return false;
      if (statusFilter === 'inactive' && campaign.isActive) return false;

      return true;
    });
  }, [campaigns, searchQuery, statusFilter]);

  // Get stats for a campaign
  const getStatsForCampaign = (campaignId: string) => {
    return campaignStats.find(s => s.campaignId === campaignId) || { totalClients: 0, totalSales: 0 };
  };

  // Reset form
  const resetForm = () => {
    setCampaignName('');
    setWelcomeMessage('');
    setWhatsappSource('');
    setIsActive(true);
  };

  // Open edit dialog
  const openEditDialog = (campaign: Campaign) => {
    setSelectedCampaign(campaign);
    setCampaignName(campaign.name);
    setWelcomeMessage(campaign.welcomeMessage);
    setWhatsappSource(campaign.whatsappSource);
    setIsActive(campaign.isActive);
    setIsEditDialogOpen(true);
  };

  // Open delete dialog
  const openDeleteDialog = (campaign: Campaign) => {
    setSelectedCampaign(campaign);
    setIsDeleteDialogOpen(true);
  };

  // Handle toggle active with confirmation
  const handleToggleActive = (campaign: Campaign) => {
    if (campaign.isActive) {
      // Show confirmation before deactivating
      setSelectedCampaign(campaign);
      setIsDeactivateDialogOpen(true);
    } else {
      // Activate without confirmation
      toggleCampaignStatus(campaign);
    }
  };

  // Toggle campaign status
  const toggleCampaignStatus = async (campaign: Campaign) => {
    try {
      await updateDoc(doc(firestore, 'campaigns', campaign.id), {
        isActive: !campaign.isActive,
        updatedAt: serverTimestamp(),
      });
      toast({
        title: campaign.isActive ? 'تم إيقاف الحملة' : 'تم تفعيل الحملة',
        description: campaign.isActive 
          ? 'الحملة لن تظهر في قائمة الحملات عند إنشاء مهمة جديدة'
          : 'الحملة أصبحت متاحة للاختيار',
      });
    } catch (error: any) {
      toast({ variant: 'destructive', title: 'خطأ', description: error.message });
    }
    setIsDeactivateDialogOpen(false);
  };

  // Add campaign
  const handleAddCampaign = async () => {
    if (!campaignName.trim()) {
      toast({ variant: 'destructive', title: 'خطأ', description: 'اسم الحملة مطلوب' });
      return;
    }
    if (!welcomeMessage.trim()) {
      toast({ variant: 'destructive', title: 'خطأ', description: 'الرسالة الترحيبية مطلوبة' });
      return;
    }
    if (!whatsappSource) {
      toast({ variant: 'destructive', title: 'خطأ', description: 'مصدر الواتساب مطلوب' });
      return;
    }

    setLoading(true);
    try {
      await addDoc(collection(firestore, 'campaigns'), {
        name: campaignName.trim(),
        welcomeMessage: welcomeMessage.trim(),
        whatsappSource,
        isActive,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        createdBy: user?.uid || '',
      });

      toast({ title: 'تم بنجاح', description: 'تم إضافة الحملة الإعلانية' });
      setIsAddDialogOpen(false);
      resetForm();
    } catch (error: any) {
      toast({ variant: 'destructive', title: 'خطأ', description: error.message });
    } finally {
      setLoading(false);
    }
  };

  // Update campaign
  const handleUpdateCampaign = async () => {
    if (!selectedCampaign) return;

    if (!campaignName.trim()) {
      toast({ variant: 'destructive', title: 'خطأ', description: 'اسم الحملة مطلوب' });
      return;
    }
    if (!welcomeMessage.trim()) {
      toast({ variant: 'destructive', title: 'خطأ', description: 'الرسالة الترحيبية مطلوبة' });
      return;
    }
    if (!whatsappSource) {
      toast({ variant: 'destructive', title: 'خطأ', description: 'مصدر الواتساب مطلوب' });
      return;
    }

    setLoading(true);
    try {
      await updateDoc(doc(firestore, 'campaigns', selectedCampaign.id), {
        name: campaignName.trim(),
        welcomeMessage: welcomeMessage.trim(),
        whatsappSource,
        isActive,
        updatedAt: serverTimestamp(),
      });

      toast({ title: 'تم بنجاح', description: 'تم تحديث الحملة الإعلانية' });
      setIsEditDialogOpen(false);
      resetForm();
      setSelectedCampaign(null);
    } catch (error: any) {
      toast({ variant: 'destructive', title: 'خطأ', description: error.message });
    } finally {
      setLoading(false);
    }
  };

  // Delete campaign
  const handleDeleteCampaign = async () => {
    if (!selectedCampaign) return;

    setLoading(true);
    try {
      await deleteDoc(doc(firestore, 'campaigns', selectedCampaign.id));
      toast({ title: 'تم بنجاح', description: 'تم حذف الحملة الإعلانية' });
      setIsDeleteDialogOpen(false);
      setSelectedCampaign(null);
    } catch (error: any) {
      toast({ variant: 'destructive', title: 'خطأ', description: error.message });
    } finally {
      setLoading(false);
    }
  };

  // Export to CSV
  const exportToCSV = () => {
    if (!filteredCampaigns || filteredCampaigns.length === 0) {
      toast({ variant: 'destructive', title: 'خطأ', description: 'لا توجد بيانات للتصدير' });
      return;
    }

    const headers = ['اسم الحملة', 'الرسالة الترحيبية', 'مصدر الواتساب', 'الحالة', 'عدد العملاء', 'إجمالي المبيعات'];
    const rows: string[][] = filteredCampaigns.map((campaign: Campaign) => {
      const stats = getStatsForCampaign(campaign.id);
      return [
        campaign.name,
        campaign.welcomeMessage.replace(/,/g, '،'), // Replace commas to avoid CSV issues
        campaign.whatsappSource,
        campaign.isActive ? 'نشطة' : 'متوقفة',
        stats.totalClients.toString(),
        stats.totalSales.toString(),
      ];
    });

    const csvContent = '\uFEFF' + // BOM for UTF-8
      headers.join(',') + '\n' +
      rows.map((row: string[]) => row.map((cell: string) => `"${cell}"`).join(',')).join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `campaigns-report-${new Date().toISOString().split('T')[0]}.csv`;
    link.click();

    toast({ title: 'تم التصدير', description: 'تم تحميل تقرير الحملات بنجاح' });
  };

  // Check admin access
  if (!isAdmin) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-50 via-white to-blue-50 dark:from-slate-950 dark:via-slate-900 dark:to-slate-950">
        <Card className="max-w-md">
          <CardContent className="pt-6 text-center">
            <AlertTriangle className="h-12 w-12 text-yellow-500 mx-auto mb-4" />
            <h2 className="text-xl font-bold mb-2">غير مصرح</h2>
            <p className="text-muted-foreground">هذه الصفحة متاحة للمدير فقط</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-white to-blue-50 dark:from-slate-950 dark:via-slate-900 dark:to-slate-950 pb-10">
      <div className="max-w-7xl mx-auto space-y-6 px-4 sm:px-6 lg:px-8 py-6">
        {/* Header */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-xl border border-slate-200 dark:border-slate-800 p-4 sm:p-6">
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-3 sm:gap-4">
              <div className="p-2 sm:p-3 bg-gradient-to-br from-purple-500 to-pink-600 rounded-xl shadow-lg">
                <Megaphone className="h-6 w-6 sm:h-8 sm:w-8 text-white" />
              </div>
              <div>
                <h1 className="text-xl sm:text-2xl md:text-3xl font-bold bg-gradient-to-r from-slate-900 to-slate-600 dark:from-slate-100 dark:to-slate-400 bg-clip-text text-transparent">
                  إدارة الحملات الإعلانية
                </h1>
                <p className="text-xs sm:text-sm text-muted-foreground">
                  إضافة وإدارة الحملات الإعلانية وتتبع الإحصائيات
                </p>
              </div>
            </div>
            <div className="flex gap-2 w-full sm:w-auto">
              <Button 
                variant="outline" 
                onClick={exportToCSV}
                disabled={!filteredCampaigns || filteredCampaigns.length === 0}
                className="flex-1 sm:flex-none"
                size="sm"
              >
                <Download className="h-4 w-4 ml-1 sm:mr-2" />
                <span className="hidden sm:inline">تصدير CSV</span>
                <span className="sm:hidden">تصدير</span>
              </Button>
              <Button onClick={() => setIsAddDialogOpen(true)} className="flex-1 sm:flex-none" size="sm">
                <Plus className="h-4 w-4 ml-1 sm:mr-2" />
                <span className="hidden sm:inline">إضافة حملة</span>
                <span className="sm:hidden">إضافة</span>
              </Button>
            </div>
          </div>
        </div>

        {/* Filters */}
        <Card>
          <CardContent className="pt-6">
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
              <div className="sm:col-span-2 md:col-span-1">
                <Label>بحث</Label>
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder="ابحث باسم الحملة..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="pl-10"
                  />
                </div>
              </div>
              <div>
                <Label>الحالة</Label>
                <Select value={statusFilter} onValueChange={(v: any) => setStatusFilter(v)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">الكل</SelectItem>
                    <SelectItem value="active">نشطة</SelectItem>
                    <SelectItem value="inactive">متوقفة</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>من تاريخ</Label>
                <Input
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                />
              </div>
              <div>
                <Label>إلى تاريخ</Label>
                <Input
                  type="date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                />
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Summary Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <Card>
            <CardContent className="pt-6">
              <div className="flex items-center gap-4">
                <div className="p-3 bg-blue-100 dark:bg-blue-900 rounded-xl">
                  <Megaphone className="h-6 w-6 text-blue-600 dark:text-blue-400" />
                </div>
                <div>
                  <p className="text-sm text-muted-foreground">إجمالي الحملات</p>
                  <p className="text-2xl font-bold">{campaigns?.length || 0}</p>
                </div>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-6">
              <div className="flex items-center gap-4">
                <div className="p-3 bg-green-100 dark:bg-green-900 rounded-xl">
                  <Users className="h-6 w-6 text-green-600 dark:text-green-400" />
                </div>
                <div>
                  <p className="text-sm text-muted-foreground">إجمالي العملاء</p>
                  <p className="text-2xl font-bold">
                    {/* من الحملات المعروضة في الجدول تحت — مش كلها: فلترة «نشطة» كانت
                        بتسيب أرقام الموقوفة متجمّعة فوق جدول مش شايفها */}
                    {filteredCampaigns.reduce((sum, c) => sum + getStatsForCampaign(c.id).totalClients, 0)}
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-6">
              <div className="flex items-center gap-4">
                <div className="p-3 bg-emerald-100 dark:bg-emerald-900 rounded-xl">
                  <DollarSign className="h-6 w-6 text-emerald-600 dark:text-emerald-400" />
                </div>
                <div>
                  <p className="text-sm text-muted-foreground">إجمالي المبيعات</p>
                  <p className="text-2xl font-bold">
                    {filteredCampaigns.reduce((sum, c) => sum + getStatsForCampaign(c.id).totalSales, 0).toLocaleString()} ج.م
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Campaigns Table */}
        <Card>
          <CardHeader>
            <CardTitle>قائمة الحملات</CardTitle>
          </CardHeader>
          <CardContent>
            {campaignsLoading ? (
              <div className="text-center py-8 text-muted-foreground">جاري التحميل...</div>
            ) : filteredCampaigns.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground">
                {searchQuery || statusFilter !== 'all' 
                  ? 'لا توجد حملات تطابق معايير البحث'
                  : 'لا توجد حملات بعد. أضف حملة جديدة للبدء.'
                }
              </div>
            ) : (
              <>
                {/* Mobile Cards View */}
                <div className="block md:hidden space-y-4">
                  {filteredCampaigns.map((campaign) => {
                    const stats = getStatsForCampaign(campaign.id);
                    return (
                      <Card key={campaign.id} className="border-2">
                        <CardContent className="pt-4 space-y-3">
                          <div className="flex items-center justify-between gap-2">
                            <h3 className="font-bold text-lg truncate min-w-0 flex-1">{campaign.name}</h3>
                            <div className="flex items-center gap-2">
                              <Switch
                                checked={campaign.isActive}
                                onCheckedChange={() => handleToggleActive(campaign)}
                              />
                              {campaign.isActive ? (
                                <Badge className="bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300">
                                  نشطة
                                </Badge>
                              ) : (
                                <Badge variant="secondary">متوقفة</Badge>
                              )}
                            </div>
                          </div>
                          
                          <div className="p-3 bg-purple-50 dark:bg-purple-950/30 rounded-lg">
                            <p className="text-xs text-muted-foreground mb-1">الرسالة الترحيبية:</p>
                            <p className="text-sm whitespace-pre-wrap">{campaign.welcomeMessage}</p>
                          </div>
                          
                          <div className="flex items-center justify-between text-sm">
                            <span className="text-muted-foreground">مصدر الواتساب:</span>
                            <Badge variant="outline">{campaign.whatsappSource}</Badge>
                          </div>
                          
                          <div className="grid grid-cols-2 gap-3">
                            <div className="bg-slate-50 dark:bg-slate-800 p-3 rounded-lg text-center">
                              <Users className="h-5 w-5 mx-auto mb-1 text-blue-500" />
                              <p className="text-lg font-bold">{loadingStats ? '...' : stats.totalClients}</p>
                              <p className="text-xs text-muted-foreground">عميل</p>
                            </div>
                            <div className="bg-slate-50 dark:bg-slate-800 p-3 rounded-lg text-center">
                              <DollarSign className="h-5 w-5 mx-auto mb-1 text-green-500" />
                              <p className="text-lg font-bold">{loadingStats ? '...' : stats.totalSales.toLocaleString()}</p>
                              <p className="text-xs text-muted-foreground">ج.م</p>
                            </div>
                          </div>
                          
                          <div className="flex gap-2 pt-2">
                            <Button
                              variant="outline"
                              size="sm"
                              className="flex-1"
                              onClick={() => openEditDialog(campaign)}
                            >
                              <Pencil className="h-4 w-4 ml-1" />
                              تعديل
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              className="flex-1 text-destructive hover:text-destructive"
                              onClick={() => openDeleteDialog(campaign)}
                            >
                              <Trash2 className="h-4 w-4 ml-1" />
                              حذف
                            </Button>
                          </div>
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>

                {/* Desktop Table View */}
                <div className="hidden md:block overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>اسم الحملة</TableHead>
                      <TableHead>الرسالة الترحيبية</TableHead>
                      <TableHead>مصدر الواتساب</TableHead>
                      <TableHead>الحالة</TableHead>
                      <TableHead>عدد العملاء</TableHead>
                      <TableHead>إجمالي المبيعات</TableHead>
                      <TableHead>الإجراءات</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredCampaigns.map((campaign) => {
                      const stats = getStatsForCampaign(campaign.id);
                      return (
                        <TableRow key={campaign.id}>
                          <TableCell className="font-medium">{campaign.name}</TableCell>
                          <TableCell>
                            <p className="max-w-xs truncate text-sm text-muted-foreground">
                              {campaign.welcomeMessage}
                            </p>
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline">{campaign.whatsappSource}</Badge>
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-2">
                              <Switch
                                checked={campaign.isActive}
                                onCheckedChange={() => handleToggleActive(campaign)}
                              />
                              {campaign.isActive ? (
                                <Badge className="bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300">
                                  <CheckCircle2 className="h-3 w-3 mr-1" />
                                  نشطة
                                </Badge>
                              ) : (
                                <Badge variant="secondary">
                                  <XCircle className="h-3 w-3 mr-1" />
                                  متوقفة
                                </Badge>
                              )}
                            </div>
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-1">
                              <Users className="h-4 w-4 text-muted-foreground" />
                              <span>{loadingStats ? '...' : stats.totalClients}</span>
                            </div>
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-1">
                              <DollarSign className="h-4 w-4 text-muted-foreground" />
                              <span>{loadingStats ? '...' : stats.totalSales.toLocaleString()} ج.م</span>
                            </div>
                          </TableCell>
                          <TableCell>
                            <div className="flex gap-2">
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => openEditDialog(campaign)}
                              >
                                <Pencil className="h-4 w-4" />
                              </Button>
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => openDeleteDialog(campaign)}
                                className="text-destructive hover:text-destructive"
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Add Campaign Dialog */}
      <Dialog open={isAddDialogOpen} onOpenChange={setIsAddDialogOpen}>
        <DialogContent className="max-w-[95vw] sm:max-w-md">
          <DialogHeader>
            <DialogTitle>إضافة حملة جديدة</DialogTitle>
            <DialogDescription>
              أضف حملة إعلانية جديدة مع الرسالة الترحيبية
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label htmlFor="campaignName">اسم الحملة *</Label>
              <Input
                id="campaignName"
                value={campaignName}
                onChange={(e) => setCampaignName(e.target.value)}
                placeholder="مثال: حملة رمضان 2026"
              />
            </div>
            <div>
              <Label htmlFor="welcomeMessage">الرسالة الترحيبية *</Label>
              <Textarea
                id="welcomeMessage"
                value={welcomeMessage}
                onChange={(e) => setWelcomeMessage(e.target.value)}
                placeholder="الرسالة التي سيتم عرضها للتأكد من اختيار الحملة الصحيحة..."
                rows={4}
              />
            </div>
            <div>
              <Label htmlFor="whatsappSource">مصدر الواتساب *</Label>
              <Select value={whatsappSource} onValueChange={setWhatsappSource}>
                <SelectTrigger>
                  <SelectValue placeholder="اختر مصدر الواتساب..." />
                </SelectTrigger>
                <SelectContent>
                  {WHATSAPP_SOURCES.map((source) => (
                    <SelectItem key={source} value={source}>
                      {source}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center justify-between">
              <Label htmlFor="isActive">تفعيل الحملة</Label>
              <Switch
                id="isActive"
                checked={isActive}
                onCheckedChange={setIsActive}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setIsAddDialogOpen(false); resetForm(); }}>
              إلغاء
            </Button>
            <Button onClick={handleAddCampaign} disabled={loading}>
              {loading ? 'جاري الإضافة...' : 'إضافة'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Campaign Dialog */}
      <Dialog open={isEditDialogOpen} onOpenChange={setIsEditDialogOpen}>
        <DialogContent className="max-w-[95vw] sm:max-w-md">
          <DialogHeader>
            <DialogTitle>تعديل الحملة</DialogTitle>
            <DialogDescription>
              تعديل بيانات الحملة الإعلانية
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label htmlFor="editCampaignName">اسم الحملة *</Label>
              <Input
                id="editCampaignName"
                value={campaignName}
                onChange={(e) => setCampaignName(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="editWelcomeMessage">الرسالة الترحيبية *</Label>
              <Textarea
                id="editWelcomeMessage"
                value={welcomeMessage}
                onChange={(e) => setWelcomeMessage(e.target.value)}
                rows={4}
              />
            </div>
            <div>
              <Label htmlFor="editWhatsappSource">مصدر الواتساب *</Label>
              <Select value={whatsappSource} onValueChange={setWhatsappSource}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {WHATSAPP_SOURCES.map((source) => (
                    <SelectItem key={source} value={source}>
                      {source}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center justify-between">
              <Label htmlFor="editIsActive">تفعيل الحملة</Label>
              <Switch
                id="editIsActive"
                checked={isActive}
                onCheckedChange={setIsActive}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setIsEditDialogOpen(false); resetForm(); setSelectedCampaign(null); }}>
              إلغاء
            </Button>
            <Button onClick={handleUpdateCampaign} disabled={loading}>
              {loading ? 'جاري الحفظ...' : 'حفظ التغييرات'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation Dialog */}
      <AlertDialog open={isDeleteDialogOpen} onOpenChange={setIsDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>هل أنت متأكد من الحذف؟</AlertDialogTitle>
            <AlertDialogDescription>
              سيتم حذف الحملة "{selectedCampaign?.name}" نهائياً. هذا الإجراء لا يمكن التراجع عنه.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>إلغاء</AlertDialogCancel>
            <AlertDialogAction onClick={handleDeleteCampaign} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              {loading ? 'جاري الحذف...' : 'حذف'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Deactivate Confirmation Dialog */}
      <AlertDialog open={isDeactivateDialogOpen} onOpenChange={setIsDeactivateDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-yellow-500" />
              تأكيد إيقاف الحملة
            </AlertDialogTitle>
            <AlertDialogDescription>
              سيتم إيقاف الحملة "{selectedCampaign?.name}" ولن تظهر في قائمة الحملات عند إنشاء مهمة جديدة.
              <br />
              يمكنك إعادة تفعيلها في أي وقت.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>إلغاء</AlertDialogCancel>
            <AlertDialogAction 
              onClick={() => selectedCampaign && toggleCampaignStatus(selectedCampaign)}
              className="bg-yellow-600 text-white hover:bg-yellow-700"
            >
              إيقاف الحملة
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
