'use client';

import { useState, useEffect } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Filter, X, Save, Trash2 } from 'lucide-react';
import type { TaskStatus, TaskPriority, PaymentStatus } from '@/lib/types';
import { useFirestore } from '@/firebase';
import { collection, query, where, getDocs } from 'firebase/firestore';
import { filterActiveUsers } from '@/lib/users';

export interface FilterCriteria {
  status?: TaskStatus;
  priority?: TaskPriority;
  paymentStatus?: PaymentStatus;
  designerId?: string;
  moderatorId?: string;
  serviceType?: string;
  dueDateFrom?: string;
  dueDateTo?: string;
  searchTerm?: string;
}

interface AdvancedFiltersProps {
  onFiltersChange: (filters: FilterCriteria) => void;
  currentFilters: FilterCriteria;
  showDesignerFilter?: boolean;
  showModeratorFilter?: boolean;
}

const STATUS_OPTIONS: { value: TaskStatus; label: string }[] = [
  { value: 'new', label: 'جديد' },
  { value: 'in_progress', label: 'قيد التنفيذ' },
  { value: 'submitted', label: 'مُسلم' },
  { value: 'to_review', label: 'للمراجعة' },
  { value: 'done', label: 'مكتمل' },
  { value: 'cancelled', label: 'ملغي' },
];

const PRIORITY_OPTIONS: { value: TaskPriority; label: string; color: string }[] = [
  { value: 'low', label: 'منخفضة', color: 'bg-blue-500' },
  { value: 'medium', label: 'متوسطة', color: 'bg-yellow-500' },
  { value: 'high', label: 'عالية', color: 'bg-red-500' },
];

const PAYMENT_STATUS_OPTIONS: { value: PaymentStatus; label: string }[] = [
  { value: 'unpaid', label: 'غير مدفوع' },
  { value: 'partial', label: 'مدفوع جزئياً' },
  { value: 'paid', label: 'مدفوع كاملاً' },
];

const SERVICE_TYPES = [
  'سيرة ذاتية (ATS)',
  'سيرة ذاتية (Standard)',
  'تحسين بروفايل لينكدإن',
  'سيرة ذاتية بنمط Europass',
  'بورتفوليو أعمال',
  'تنسيق وتجهيز 10 مواقع توظيف',
  'تعديل/تحسين السيرة',
  'سيرة ذاتية بنمط الخليج',
];

export function AdvancedFilters({
  onFiltersChange,
  currentFilters,
  showDesignerFilter = true,
  showModeratorFilter = true,
}: AdvancedFiltersProps) {
  const firestore = useFirestore();
  const [isExpanded, setIsExpanded] = useState(false);
  const [designers, setDesigners] = useState<any[]>([]);
  const [moderators, setModerators] = useState<any[]>([]);
  const [localFilters, setLocalFilters] = useState<FilterCriteria>(currentFilters);

  // Load designers and moderators
  useEffect(() => {
    const loadUsers = async () => {
      try {
        if (showDesignerFilter) {
          const designersQuery = query(
            collection(firestore, 'users'),
            where('role', '==', 'designer')
          );
          const designersSnap = await getDocs(designersQuery);
          setDesigners(
            filterActiveUsers(
              designersSnap.docs.map((doc) => ({
                id: doc.id,
                uid: doc.data().uid,
                name: doc.data().name,
                isActive: doc.data().isActive as boolean | undefined,
              })),
            ),
          );
        }

        if (showModeratorFilter) {
          const moderatorsQuery = query(
            collection(firestore, 'users'),
            where('role', '==', 'moderator')
          );
          const moderatorsSnap = await getDocs(moderatorsQuery);
          setModerators(
            filterActiveUsers(
              moderatorsSnap.docs.map((doc) => ({
                id: doc.id,
                uid: doc.data().uid,
                name: doc.data().name,
                isActive: doc.data().isActive as boolean | undefined,
              })),
            ),
          );
        }
      } catch (error) {
        console.error('Error loading users:', error);
      }
    };

    loadUsers();
  }, [firestore, showDesignerFilter, showModeratorFilter]);

  const handleFilterChange = (key: keyof FilterCriteria, value: any) => {
    const newFilters = { ...localFilters, [key]: value || undefined };
    setLocalFilters(newFilters);
  };

  const applyFilters = () => {
    onFiltersChange(localFilters);
    setIsExpanded(false);
  };

  const clearFilters = () => {
    const emptyFilters: FilterCriteria = {};
    setLocalFilters(emptyFilters);
    onFiltersChange(emptyFilters);
  };

  const getActiveFiltersCount = () => {
    return Object.values(currentFilters).filter((value) => value !== undefined && value !== '').length;
  };

  const activeCount = getActiveFiltersCount();

  return (
    <div className="space-y-3">
      {/* Filter Toggle Button */}
      <div className="flex items-center justify-between">
        <Button
          variant="outline"
          onClick={() => setIsExpanded(!isExpanded)}
          className="gap-2"
        >
          <Filter className="h-4 w-4" />
          فلترة متقدمة
          {activeCount > 0 && (
            <Badge variant="secondary" className="ml-1">
              {activeCount}
            </Badge>
          )}
        </Button>

        {activeCount > 0 && (
          <Button variant="ghost" size="sm" onClick={clearFilters} className="gap-1">
            <Trash2 className="h-4 w-4" />
            مسح الكل
          </Button>
        )}
      </div>

      {/* Active Filters Display */}
      {activeCount > 0 && !isExpanded && (
        <div className="flex flex-wrap gap-2">
          {currentFilters.status && (
            <Badge variant="secondary" className="gap-1">
              الحالة: {STATUS_OPTIONS.find((s) => s.value === currentFilters.status)?.label}
              <X
                className="h-3 w-3 cursor-pointer hover:text-destructive"
                onClick={() => {
                  const newFilters = { ...currentFilters };
                  delete newFilters.status;
                  onFiltersChange(newFilters);
                }}
              />
            </Badge>
          )}
          {currentFilters.priority && (
            <Badge variant="secondary" className="gap-1">
              الأولوية: {PRIORITY_OPTIONS.find((p) => p.value === currentFilters.priority)?.label}
              <X
                className="h-3 w-3 cursor-pointer hover:text-destructive"
                onClick={() => {
                  const newFilters = { ...currentFilters };
                  delete newFilters.priority;
                  onFiltersChange(newFilters);
                }}
              />
            </Badge>
          )}
          {currentFilters.paymentStatus && (
            <Badge variant="secondary" className="gap-1">
              الدفع: {PAYMENT_STATUS_OPTIONS.find((p) => p.value === currentFilters.paymentStatus)?.label}
              <X
                className="h-3 w-3 cursor-pointer hover:text-destructive"
                onClick={() => {
                  const newFilters = { ...currentFilters };
                  delete newFilters.paymentStatus;
                  onFiltersChange(newFilters);
                }}
              />
            </Badge>
          )}
          {currentFilters.designerId && (
            <Badge variant="secondary" className="gap-1">
              المصمم: {designers.find((d) => d.uid === currentFilters.designerId)?.name || 'غير معروف'}
              <X
                className="h-3 w-3 cursor-pointer hover:text-destructive"
                onClick={() => {
                  const newFilters = { ...currentFilters };
                  delete newFilters.designerId;
                  onFiltersChange(newFilters);
                }}
              />
            </Badge>
          )}
          {currentFilters.moderatorId && (
            <Badge variant="secondary" className="gap-1">
              المشرف: {moderators.find((m) => m.uid === currentFilters.moderatorId)?.name || 'غير معروف'}
              <X
                className="h-3 w-3 cursor-pointer hover:text-destructive"
                onClick={() => {
                  const newFilters = { ...currentFilters };
                  delete newFilters.moderatorId;
                  onFiltersChange(newFilters);
                }}
              />
            </Badge>
          )}
          {currentFilters.serviceType && (
            <Badge variant="secondary" className="gap-1">
              الخدمة: {currentFilters.serviceType}
              <X
                className="h-3 w-3 cursor-pointer hover:text-destructive"
                onClick={() => {
                  const newFilters = { ...currentFilters };
                  delete newFilters.serviceType;
                  onFiltersChange(newFilters);
                }}
              />
            </Badge>
          )}
        </div>
      )}

      {/* Expanded Filters Panel */}
      {isExpanded && (
        <Card>
          <CardContent className="pt-6 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {/* Status Filter */}
              <div>
                <Label>الحالة</Label>
                <Select
                  value={localFilters.status || ''}
                  onValueChange={(v) => handleFilterChange('status', v)}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="جميع الحالات" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="">جميع الحالات</SelectItem>
                    {STATUS_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Priority Filter */}
              <div>
                <Label>الأولوية</Label>
                <Select
                  value={localFilters.priority || ''}
                  onValueChange={(v) => handleFilterChange('priority', v)}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="جميع الأولويات" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="">جميع الأولويات</SelectItem>
                    {PRIORITY_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        <span className="flex items-center gap-2">
                          <span className={`w-2 h-2 rounded-full ${option.color}`}></span>
                          {option.label}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Payment Status Filter */}
              <div>
                <Label>حالة الدفع</Label>
                <Select
                  value={localFilters.paymentStatus || ''}
                  onValueChange={(v) => handleFilterChange('paymentStatus', v)}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="جميع حالات الدفع" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="">جميع حالات الدفع</SelectItem>
                    {PAYMENT_STATUS_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Designer Filter */}
              {showDesignerFilter && (
                <div>
                  <Label>المصمم</Label>
                  <Select
                    value={localFilters.designerId || ''}
                    onValueChange={(v) => handleFilterChange('designerId', v)}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="جميع المصممين" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="">جميع المصممين</SelectItem>
                      {designers.map((designer) => (
                        <SelectItem key={designer.id} value={designer.uid}>
                          {designer.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              {/* Moderator Filter */}
              {showModeratorFilter && (
                <div>
                  <Label>المشرف</Label>
                  <Select
                    value={localFilters.moderatorId || ''}
                    onValueChange={(v) => handleFilterChange('moderatorId', v)}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="جميع المشرفين" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="">جميع المشرفين</SelectItem>
                      {moderators.map((moderator) => (
                        <SelectItem key={moderator.id} value={moderator.uid}>
                          {moderator.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              {/* Service Type Filter */}
              <div>
                <Label>نوع الخدمة</Label>
                <Select
                  value={localFilters.serviceType || ''}
                  onValueChange={(v) => handleFilterChange('serviceType', v)}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="جميع الخدمات" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="">جميع الخدمات</SelectItem>
                    {SERVICE_TYPES.map((type) => (
                      <SelectItem key={type} value={type}>
                        {type}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Due Date From */}
              <div>
                <Label>موعد التسليم من</Label>
                <Input
                  type="date"
                  value={localFilters.dueDateFrom || ''}
                  onChange={(e) => handleFilterChange('dueDateFrom', e.target.value)}
                />
              </div>

              {/* Due Date To */}
              <div>
                <Label>موعد التسليم إلى</Label>
                <Input
                  type="date"
                  value={localFilters.dueDateTo || ''}
                  onChange={(e) => handleFilterChange('dueDateTo', e.target.value)}
                />
              </div>

              {/* Search Term */}
              <div className="md:col-span-2 lg:col-span-3">
                <Label>بحث (اسم العميل، رقم المهمة، إلخ)</Label>
                <Input
                  placeholder="ابحث..."
                  value={localFilters.searchTerm || ''}
                  onChange={(e) => handleFilterChange('searchTerm', e.target.value)}
                />
              </div>
            </div>

            {/* Action Buttons */}
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setIsExpanded(false)}>
                إلغاء
              </Button>
              <Button onClick={applyFilters} className="gap-2">
                <Filter className="h-4 w-4" />
                تطبيق الفلتر
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
