'use client';

import React, { useState, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useUser, useFirestore } from '@/firebase';
import { collection, query, orderBy } from 'firebase/firestore';
import { useCollection } from '@/firebase/firestore/use-collection';
import type { Invoice, InvoiceStatus } from '@/lib/types';
import {
  FileText,
  Search,
  Plus,
  Eye,
  Download,
  Mail,
  Trash2,
  TrendingUp,
  DollarSign,
  Clock,
  CheckCircle2,
} from 'lucide-react';
import { toDate } from '@/lib/date-utils';
import { useToast } from '@/hooks/use-toast';
import { deleteInvoice } from '@/lib/invoice-service';

function PageSkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-96" />
    </div>
  );
}

export default function InvoicesPage() {
  const { user, loading: userLoading } = useUser();
  const firestore = useFirestore();
  const router = useRouter();
  const { toast } = useToast();

  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<InvoiceStatus | 'all'>('all');
  const [deleting, setDeleting] = useState<string | null>(null);

  // التحقق من الصلاحيات
  const hasAccess = user?.role === 'admin' || user?.role === 'moderator' || user?.role === 'team_leader' || user?.role === 'designer_manager' || user?.role === 'moderator_manager';

  // جلب جميع الفواتير
  const invoicesQuery = useMemo(() => {
    if (!firestore || !hasAccess) return null;
    return query(collection(firestore, 'invoices'), orderBy('createdAt', 'desc'));
  }, [firestore, hasAccess]);

  const { data: invoices, loading: invoicesLoading } = useCollection<Invoice>(invoicesQuery);

  // تصفية وبحث
  const filteredInvoices = useMemo(() => {
    if (!invoices) return [];

    return invoices.filter(invoice => {
      // فلتر الحالة
      if (statusFilter !== 'all' && invoice.status !== statusFilter) {
        return false;
      }

      // البحث
      if (searchTerm) {
        const search = searchTerm.toLowerCase();
        return (
          invoice.invoiceNumber.toLowerCase().includes(search) ||
          invoice.clientName.toLowerCase().includes(search) ||
          invoice.clientPhone.includes(search) ||
          invoice.taskRef?.toLowerCase().includes(search)
        );
      }

      return true;
    });
  }, [invoices, statusFilter, searchTerm]);

  // حساب الإحصائيات
  const stats = useMemo(() => {
    if (!invoices) return {
      total: 0,
      draft: 0,
      sent: 0,
      paid: 0,
      cancelled: 0,
      totalRevenue: 0,
      totalPaid: 0,
      totalRemaining: 0,
    };

    // الفواتير الملغية برة كل المجاميع المالية: العدّاد فوق بيعرفها وبرضه كانت بتتجمع —
    // 3 فواتير ملغية بـ5,000 كانت بتضيف 15,000 «إيراد» و«متبقي» محدش مدين بيه فعلاً.
    const active = invoices.filter(i => i.status !== 'cancelled');
    return {
      total: invoices.length,
      draft: invoices.filter(i => i.status === 'draft').length,
      sent: invoices.filter(i => i.status === 'sent').length,
      paid: invoices.filter(i => i.status === 'paid').length,
      cancelled: invoices.filter(i => i.status === 'cancelled').length,
      totalRevenue: active.reduce((sum, i) => sum + i.total, 0),
      totalPaid: active.reduce((sum, i) => sum + i.paidAmount, 0),
      totalRemaining: active.reduce((sum, i) => sum + i.remainingAmount, 0),
    };
  }, [invoices]);

  const handleDelete = async (invoiceId: string) => {
    if (!confirm('هل أنت متأكد من حذف هذه الفاتورة؟')) return;

    setDeleting(invoiceId);
    try {
      await deleteInvoice(firestore, invoiceId);
      toast({
        title: 'تم الحذف',
        description: 'تم حذف الفاتورة بنجاح',
      });
    } catch (error) {
      console.error('Error deleting invoice:', error);
      toast({
        variant: 'destructive',
        title: 'خطأ',
        description: 'فشل حذف الفاتورة',
      });
    } finally {
      setDeleting(null);
    }
  };

  const getStatusBadge = (status: InvoiceStatus) => {
    const badges: Record<InvoiceStatus, { label: string; variant: 'secondary' | 'default' | 'destructive'; className?: string }> = {
      draft: { label: 'مسودة', variant: 'secondary' },
      sent: { label: 'مرسلة', variant: 'default' },
      paid: { label: 'مدفوعة', variant: 'default', className: 'bg-green-500' },
      cancelled: { label: 'ملغاة', variant: 'destructive' },
    };

    const badge = badges[status];
    return (
      <Badge variant={badge.variant} className={badge.className}>
        {badge.label}
      </Badge>
    );
  };

  const formatCurrency = (amount: number, currency: string) => {
    const symbols = { EGP: 'ج.م', USD: '$', SAR: 'ر.س' };
    return `${amount.toLocaleString()} ${symbols[currency as keyof typeof symbols]}`;
  };

  const formatDate = (timestamp: any) => {
    if (!timestamp) return '';
    const date = toDate(timestamp);
    return date.toLocaleDateString('ar-EG');
  };

  if (userLoading || invoicesLoading) {
    return <PageSkeleton />;
  }

  if (!user || !hasAccess) {
    router.push('/dashboard');
    return <PageSkeleton />;
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl sm:text-2xl md:text-3xl font-headline font-bold">الفواتير</h1>
          <p className="text-muted-foreground">إدارة الفواتير الإلكترونية</p>
        </div>
        <Button onClick={() => router.push('/dashboard/invoices/create')}>
          <Plus className="h-4 w-4 mr-2" />
          فاتورة جديدة
        </Button>
      </div>

      {/* إحصائيات */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
        <Card>
          <CardContent className="p-4 sm:p-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">إجمالي الفواتير</p>
                <p className="text-2xl font-bold">{stats.total}</p>
              </div>
              <FileText className="h-8 w-8 text-blue-500" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4 sm:p-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">مدفوعة</p>
                <p className="text-2xl font-bold text-green-600">{stats.paid}</p>
              </div>
              <CheckCircle2 className="h-8 w-8 text-green-500" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4 sm:p-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">قيد الانتظار</p>
                <p className="text-2xl font-bold text-yellow-600">{stats.sent}</p>
              </div>
              <Clock className="h-8 w-8 text-yellow-500" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4 sm:p-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">إجمالي الإيرادات</p>
                <p className="text-2xl font-bold">{stats.totalRevenue.toLocaleString()}</p>
                <p className="text-xs text-muted-foreground">ج.م</p>
              </div>
              <TrendingUp className="h-8 w-8 text-purple-500" />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* البحث والفلترة */}
      <Card>
        <CardContent className="p-4 sm:p-6">
          <div className="flex flex-col md:flex-row gap-3 sm:gap-4">
            <div className="flex-1 relative">
              <Search className="absolute right-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="البحث برقم الفاتورة، اسم العميل، رقم الهاتف، أو رقم المهمة..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="pr-10"
              />
            </div>
            <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as any)}>
              <SelectTrigger className="w-full md:w-48">
                <SelectValue placeholder="جميع الحالات" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">جميع الحالات</SelectItem>
                <SelectItem value="draft">مسودة</SelectItem>
                <SelectItem value="sent">مرسلة</SelectItem>
                <SelectItem value="paid">مدفوعة</SelectItem>
                <SelectItem value="cancelled">ملغاة</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {/* جدول الفواتير */}
      <Card>
        <CardHeader>
          <CardTitle>
            الفواتير ({filteredInvoices.length})
          </CardTitle>
        </CardHeader>
        <CardContent>
          {filteredInvoices.length === 0 ? (
            <div className="text-center py-12 text-muted-foreground">
              <FileText className="h-12 w-12 mx-auto mb-4 opacity-50" />
              <p>لا توجد فواتير</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table className="min-w-[700px]">
                <TableHeader>
                  <TableRow>
                    <TableHead>رقم الفاتورة</TableHead>
                    <TableHead>العميل</TableHead>
                    <TableHead>التاريخ</TableHead>
                    <TableHead>المبلغ</TableHead>
                    <TableHead>المدفوع</TableHead>
                    <TableHead>المتبقي</TableHead>
                    <TableHead>الحالة</TableHead>
                    <TableHead className="text-left">إجراءات</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredInvoices.map((invoice) => (
                    <TableRow key={invoice.id}>
                      <TableCell className="font-mono font-semibold">
                        {invoice.invoiceNumber}
                        {invoice.taskRef && (
                          <div className="text-xs text-muted-foreground">
                            مهمة: {invoice.taskRef}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <div>
                          <p className="font-medium">{invoice.clientName}</p>
                          <p className="text-xs text-muted-foreground">{invoice.clientPhone}</p>
                        </div>
                      </TableCell>
                      <TableCell>{formatDate(invoice.issueDate)}</TableCell>
                      <TableCell className="font-semibold">
                        {formatCurrency(invoice.total, invoice.currency)}
                      </TableCell>
                      <TableCell className="text-green-600">
                        {formatCurrency(invoice.paidAmount, invoice.currency)}
                      </TableCell>
                      <TableCell className={invoice.remainingAmount > 0 ? 'text-red-600' : ''}>
                        {formatCurrency(invoice.remainingAmount, invoice.currency)}
                      </TableCell>
                      <TableCell>{getStatusBadge(invoice.status)}</TableCell>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => router.push(`/dashboard/invoices/${invoice.id}`)}
                          >
                            <Eye className="h-4 w-4" />
                          </Button>
                          {user.role === 'admin' && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleDelete(invoice.id)}
                              disabled={deleting === invoice.id}
                            >
                              <Trash2 className="h-4 w-4 text-red-500" />
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
