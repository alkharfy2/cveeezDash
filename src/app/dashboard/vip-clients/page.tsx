'use client';

import React, { useState, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { useUser, useFirestore } from '@/firebase';
import { collection, query, doc, updateDoc, serverTimestamp, where } from 'firebase/firestore';
import { useCollection } from '@/firebase/firestore/use-collection';
import {
  Search,
  Crown,
  Users,
  TrendingUp,
  Star,
  Medal,
  Gem,
  Filter,
  Edit2,
  Save,
  ExternalLink,
} from 'lucide-react';
import type { User as UserType, Client, ClientTier } from '@/lib/types';
import { CLIENT_TIERS, calculateClientTier } from '@/lib/types';
import { ClientTierBadge, TierSelector, TierProgress } from '@/components/dashboard/client-tier-badge';
import { cn } from '@/lib/utils';
import { useToast } from '@/hooks/use-toast';

function PageSkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-12 w-full" />
      <div className="grid grid-cols-1 sm:grid-cols-3 md:grid-cols-5 gap-4">
        {[...Array(5)].map((_, i) => (
          <Skeleton key={i} className="h-24" />
        ))}
      </div>
      <Skeleton className="h-96" />
    </div>
  );
}

export default function VIPClientsPage() {
  const { user } = useUser();
  const firestore = useFirestore();
  const { toast } = useToast();
  const router = useRouter();

  const [searchQuery, setSearchQuery] = useState('');
  const [tierFilter, setTierFilter] = useState<string>('all');
  const [editingClient, setEditingClient] = useState<Client | null>(null);
  const [selectedTier, setSelectedTier] = useState<ClientTier>('regular');
  const [isManualTier, setIsManualTier] = useState(false);
  const [savingTier, setSavingTier] = useState(false);

  // جلب بيانات المستخدم الحالي
  const currentUserQuery = useMemo(() => {
    if (!firestore || !user) return null;
    return query(collection(firestore, 'users'), where('uid', '==', user.uid));
  }, [firestore, user]);

  // جلب جميع العملاء
  const clientsQuery = useMemo(() => {
    if (!firestore) return null;
    return query(collection(firestore, 'clients'));
  }, [firestore]);

  const { data: clients, loading: clientsLoading } = useCollection<Client>(clientsQuery);

  // حساب التصنيفات لجميع العملاء
  const clientsWithTiers = useMemo(() => {
    if (!clients) return [];
    return clients.map(client => ({
      ...client,
      calculatedTier: calculateClientTier(client.totalSpent || 0, client.completedTasks || 0),
      displayTier: client.manualTier ? (client.tier || 'regular') : calculateClientTier(client.totalSpent || 0, client.completedTasks || 0),
    }));
  }, [clients]);

  // تصفية العملاء
  const filteredClients = useMemo(() => {
    let filtered = [...clientsWithTiers];

    // البحث
    if (searchQuery.trim()) {
      const query = searchQuery.toLowerCase();
      filtered = filtered.filter(
        client =>
          client.name?.toLowerCase().includes(query) ||
          client.phone?.includes(query) ||
          client.email?.toLowerCase().includes(query)
      );
    }

    // تصفية حسب التصنيف
    if (tierFilter !== 'all') {
      filtered = filtered.filter(client => client.displayTier === tierFilter);
    }

    // ترتيب حسب المبلغ الكلي
    filtered.sort((a, b) => (b.totalSpent || 0) - (a.totalSpent || 0));

    return filtered;
  }, [clientsWithTiers, searchQuery, tierFilter]);

  // إحصائيات التصنيفات
  const tierStats = useMemo(() => {
    const stats = {
      total: clientsWithTiers.length,
      regular: 0,
      silver: 0,
      gold: 0,
      vip: 0,
      platinum: 0,
    };

    clientsWithTiers.forEach(client => {
      stats[client.displayTier]++;
    });

    return stats;
  }, [clientsWithTiers]);

  // حفظ تغيير التصنيف
  const saveTierChange = async () => {
    if (!editingClient || !firestore) return;

    setSavingTier(true);
    try {
      const clientRef = doc(firestore, 'clients', editingClient.id);
      await updateDoc(clientRef, {
        tier: selectedTier,
        manualTier: isManualTier,
        tierUpdatedAt: serverTimestamp(),
      });

      toast({
        title: 'تم التحديث',
        description: `تم تحديث تصنيف العميل ${editingClient.name} إلى ${CLIENT_TIERS[selectedTier].labelAr}`,
      });

      setEditingClient(null);
    } catch (error) {
      console.error('Error updating tier:', error);
      toast({
        title: 'خطأ',
        description: 'حدث خطأ أثناء تحديث التصنيف',
        variant: 'destructive',
      });
    } finally {
      setSavingTier(false);
    }
  };

  // فتح نافذة تعديل التصنيف
  const openEditDialog = (client: Client & { displayTier: ClientTier }) => {
    setEditingClient(client);
    setSelectedTier(client.displayTier);
    setIsManualTier(client.manualTier || false);
  };

  if (clientsLoading) {
    return (
      <div className="p-4 sm:p-6 space-y-6">
        <PageSkeleton />
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-headline font-bold flex items-center gap-2">
            <Crown className="h-8 w-8 text-yellow-500" />
            تصنيف العملاء VIP
          </h1>
          <p className="text-sm sm:text-base text-muted-foreground">
            إدارة وتتبع مستويات العملاء حسب إنفاقهم ومهامهم
          </p>
        </div>
      </div>

      {/* Tier Statistics */}
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-3">
        <Card className="cursor-pointer hover:shadow-md transition-shadow" onClick={() => setTierFilter('all')}>
          <CardContent className="p-4">
            <div className="text-center">
              <Users className="h-6 w-6 mx-auto mb-2 text-gray-600" />
              <p className="text-2xl font-bold">{tierStats.total}</p>
              <p className="text-xs text-muted-foreground">الكل</p>
            </div>
          </CardContent>
        </Card>

        {Object.entries(CLIENT_TIERS).map(([key, info]) => (
          <Card 
            key={key}
            className={cn(
              "cursor-pointer hover:shadow-md transition-shadow",
              tierFilter === key && "ring-2 ring-primary"
            )}
            onClick={() => setTierFilter(key)}
          >
            <CardContent className="p-4">
              <div className="text-center">
                <span className="text-2xl block mb-1">{info.icon}</span>
                <p className="text-xl font-bold">{tierStats[key as ClientTier]}</p>
                <p className="text-xs text-muted-foreground">{info.labelAr}</p>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Tier Legend */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-lg">معايير التصنيف</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-4">
            {Object.entries(CLIENT_TIERS).map(([key, info]) => (
              <div key={key} className={cn("p-3 rounded-lg", info.bgColor)}>
                <div className="flex items-center gap-2 mb-2">
                  <span className="text-xl">{info.icon}</span>
                  <span className={cn("font-bold", info.color)}>{info.labelAr}</span>
                </div>
                <div className="text-xs text-muted-foreground space-y-1">
                  <p>💰 {info.minSpent}+ جنيه</p>
                  <p>✅ {info.minTasks}+ مهمة</p>
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Search & Filters */}
      <Card>
        <CardContent className="p-4">
          <div className="flex flex-col sm:flex-row gap-4">
            <div className="flex-1 relative">
              <Search className="absolute right-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="البحث بالاسم، الهاتف، أو البريد..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pr-10"
              />
            </div>
            <Select value={tierFilter} onValueChange={setTierFilter}>
              <SelectTrigger className="w-full sm:w-48">
                <Filter className="h-4 w-4 ml-2" />
                <SelectValue placeholder="تصفية حسب التصنيف" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">جميع التصنيفات</SelectItem>
                {Object.entries(CLIENT_TIERS).map(([key, info]) => (
                  <SelectItem key={key} value={key}>
                    {info.icon} {info.labelAr}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {/* Clients Table */}
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">
            قائمة العملاء ({filteredClients.length})
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0 sm:p-4">
          {filteredClients.length === 0 ? (
            <div className="text-center py-12 text-muted-foreground">
              <Users className="h-12 w-12 mx-auto mb-4 opacity-50" />
              <p>لا يوجد عملاء</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table className="min-w-[600px]">
                <TableHeader>
                  <TableRow>
                    <TableHead>العميل</TableHead>
                    <TableHead>التصنيف</TableHead>
                    <TableHead className="text-center">المهام المكتملة</TableHead>
                    <TableHead className="text-center">إجمالي الإنفاق</TableHead>
                    <TableHead className="text-center">التقدم</TableHead>
                    <TableHead className="text-center">إجراءات</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredClients.map((client) => (
                    <TableRow 
                      key={client.id} 
                      className="cursor-pointer hover:bg-muted/50"
                      onClick={() => openEditDialog(client)}
                    >
                      <TableCell>
                        <div className="space-y-1">
                          <p className="font-medium">{client.name}</p>
                          <p className="text-xs text-muted-foreground">{client.phone}</p>
                          {client.email && (
                            <p className="text-xs text-muted-foreground">{client.email}</p>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <ClientTierBadge tier={client.displayTier} />
                          {client.manualTier && (
                            <Badge variant="outline" className="text-xs">يدوي</Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="text-center">
                        <span className="font-bold">{client.completedTasks || 0}</span>
                        <span className="text-muted-foreground text-xs"> / {client.totalTasks || 0}</span>
                      </TableCell>
                      <TableCell className="text-center">
                        <span className="font-bold text-green-600 dark:text-green-400">
                          {(client.totalSpent || 0).toLocaleString()}
                        </span>
                        <span className="text-xs text-muted-foreground"> جنيه</span>
                      </TableCell>
                      <TableCell>
                        <TierProgress
                          totalSpent={client.totalSpent || 0}
                          completedTasks={client.completedTasks || 0}
                          currentTier={client.displayTier}
                        />
                      </TableCell>
                      <TableCell className="text-center">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            router.push(`/dashboard/tasks?clientPhone=${client.phone}`);
                          }}
                          title="عرض مهام العميل"
                        >
                          <ExternalLink className="h-4 w-4" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Edit Tier Dialog */}
      <Dialog open={!!editingClient} onOpenChange={() => setEditingClient(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>تعديل تصنيف العميل</DialogTitle>
          </DialogHeader>

          {editingClient && (
            <div className="space-y-4">
              <div className="p-4 bg-muted rounded-lg">
                <p className="font-bold text-lg">{editingClient.name}</p>
                <p className="text-sm text-muted-foreground">{editingClient.phone}</p>
                <div className="mt-2 flex items-center gap-4 text-sm">
                  <span>💰 {(editingClient.totalSpent || 0).toLocaleString()} جنيه</span>
                  <span>✅ {editingClient.completedTasks || 0} مهمة</span>
                </div>
              </div>

              <div>
                <p className="text-sm font-medium mb-2">اختر التصنيف:</p>
                <TierSelector
                  currentTier={selectedTier}
                  onSelect={setSelectedTier}
                  disabled={savingTier}
                />
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id="manualTier"
                  checked={isManualTier}
                  onChange={(e) => setIsManualTier(e.target.checked)}
                  className="rounded"
                />
                <label htmlFor="manualTier" className="text-sm">
                  تصنيف يدوي (لن يتغير تلقائياً)
                </label>
              </div>

              <p className="text-xs text-muted-foreground">
                التصنيف التلقائي بناءً على البيانات:{' '}
                <ClientTierBadge
                  totalSpent={editingClient.totalSpent || 0}
                  completedTasks={editingClient.completedTasks || 0}
                  size="sm"
                />
              </p>
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => setEditingClient(null)}>
              إلغاء
            </Button>
            <Button onClick={saveTierChange} disabled={savingTier}>
              <Save className="h-4 w-4 ml-2" />
              {savingTier ? 'جاري الحفظ...' : 'حفظ'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
