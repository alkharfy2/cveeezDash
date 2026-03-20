'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { collection, query, orderBy, onSnapshot, addDoc, updateDoc, deleteDoc, doc, Timestamp } from 'firebase/firestore';
import { MessageSquare, Plus, Search, Info } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useFirestore, useUser } from '@/firebase';
import { MessageTemplate, MessageCategory, DEFAULT_MESSAGE_TEMPLATES } from '@/lib/types';
import { 
  MessageTemplateCard, 
  CreateTemplateDialog,
} from '@/components/dashboard/message-templates';
import { useToast } from '@/hooks/use-toast';

// معلومات الفئات
const CATEGORY_INFO: Record<MessageCategory, { label: string; color: string }> = {
  greeting: { label: 'ترحيب', color: 'bg-blue-500' },
  status_update: { label: 'تحديث الحالة', color: 'bg-amber-500' },
  payment: { label: 'الدفع', color: 'bg-emerald-500' },
  delivery: { label: 'التسليم', color: 'bg-purple-500' },
  follow_up: { label: 'متابعة', color: 'bg-cyan-500' },
  custom: { label: 'مخصص', color: 'bg-pink-500' },
};

export default function MessageTemplatesPage() {
  const db = useFirestore();
  const { user } = useUser();
  const { toast } = useToast();
  
  const [customTemplates, setCustomTemplates] = useState<MessageTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<MessageCategory | 'all'>('all');
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<MessageTemplate | undefined>();

  // جلب القوالب المخصصة
  useEffect(() => {
    if (!db) return;

    const q = query(
      collection(db, 'messageTemplates'),
      orderBy('createdAt', 'desc')
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const templatesData = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      })) as MessageTemplate[];
      setCustomTemplates(templatesData);
      setLoading(false);
    }, (error) => {
      console.error('Error fetching templates:', error);
      setLoading(false);
    });

    return () => unsubscribe();
  }, [db]);

  // دمج القوالب الافتراضية مع المخصصة
  const allTemplates = useMemo(() => {
    const defaultWithIds = DEFAULT_MESSAGE_TEMPLATES.map((t, i) => ({
      ...t,
      id: `default-${i}`,
      createdAt: Timestamp.now(),
      usageCount: 0,
    }));
    return [...defaultWithIds, ...customTemplates];
  }, [customTemplates]);

  // فلترة القوالب
  const filteredTemplates = useMemo(() => {
    return allTemplates.filter(t => {
      const matchesSearch = search === '' || 
        t.title.toLowerCase().includes(search.toLowerCase()) ||
        t.content.toLowerCase().includes(search.toLowerCase());
      const matchesCategory = selectedCategory === 'all' || t.category === selectedCategory;
      return matchesSearch && matchesCategory;
    });
  }, [allTemplates, search, selectedCategory]);

  // القوالب حسب الفئة
  const templatesByCategory = useMemo(() => {
    const grouped: Record<MessageCategory, typeof filteredTemplates> = {
      greeting: [],
      status_update: [],
      payment: [],
      delivery: [],
      follow_up: [],
      custom: [],
    };
    
    filteredTemplates.forEach(t => {
      grouped[t.category].push(t);
    });
    
    return grouped;
  }, [filteredTemplates]);

  // إنشاء قالب جديد
  const handleCreateTemplate = async (template: Omit<MessageTemplate, 'id' | 'createdAt' | 'usageCount' | 'isDefault'>) => {
    if (!db || !user) return;

    try {
      await addDoc(collection(db, 'messageTemplates'), {
        ...template,
        isDefault: false,
        createdBy: user.uid,
        createdAt: Timestamp.now(),
        usageCount: 0,
      });

      toast({
        title: '✅ تم إنشاء القالب',
        description: `تم إنشاء قالب "${template.title}" بنجاح`,
      });
    } catch (error) {
      console.error('Error creating template:', error);
      toast({
        title: 'خطأ',
        description: 'حدث خطأ أثناء إنشاء القالب',
        variant: 'destructive',
      });
    }
  };

  // تعديل قالب
  const handleEditTemplate = async (template: Omit<MessageTemplate, 'id' | 'createdAt' | 'usageCount' | 'isDefault'>) => {
    if (!db || !editingTemplate) return;

    try {
      await updateDoc(doc(db, 'messageTemplates', editingTemplate.id), {
        ...template,
      });

      toast({
        title: '✅ تم التحديث',
        description: 'تم تحديث القالب بنجاح',
      });
      setEditingTemplate(undefined);
    } catch (error) {
      console.error('Error updating template:', error);
      toast({
        title: 'خطأ',
        description: 'حدث خطأ أثناء تحديث القالب',
        variant: 'destructive',
      });
    }
  };

  // حذف قالب
  const handleDeleteTemplate = async (templateId: string) => {
    if (!db) return;

    try {
      await deleteDoc(doc(db, 'messageTemplates', templateId));

      toast({
        title: '🗑️ تم الحذف',
        description: 'تم حذف القالب بنجاح',
      });
    } catch (error) {
      console.error('Error deleting template:', error);
      toast({
        title: 'خطأ',
        description: 'حدث خطأ أثناء حذف القالب',
        variant: 'destructive',
      });
    }
  };

  // نسخ قالب
  const handleCopyTemplate = (content: string) => {
    toast({
      title: '📋 تم النسخ',
      description: 'تم نسخ الرسالة للحافظة',
    });
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-emerald-500 mx-auto mb-4"></div>
          <p className="text-slate-500">جاري تحميل القوالب...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold flex items-center gap-2">
            <MessageSquare className="h-7 w-7 text-emerald-500" />
            قوالب الرسائل
          </h1>
          <p className="text-slate-500 text-sm mt-1">
            رسائل جاهزة للتواصل السريع مع العملاء
          </p>
        </div>

        <Button onClick={() => setCreateDialogOpen(true)}>
          <Plus className="h-4 w-4 ml-2" />
          قالب جديد
        </Button>
      </div>

      {/* Info Alert */}
      <Alert className="bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800">
        <Info className="h-4 w-4 text-blue-500" />
        <AlertDescription className="text-blue-700 dark:text-blue-300">
          <strong>نصيحة:</strong> استخدم المتغيرات مثل {'{clientName}'} و {'{taskId}'} وسيتم استبدالها تلقائياً ببيانات العميل عند النسخ من صفحة المهمة.
        </AlertDescription>
      </Alert>

      {/* Search & Filter */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <Input
            placeholder="بحث في القوالب..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pr-10"
          />
        </div>
        <Select value={selectedCategory} onValueChange={(v) => setSelectedCategory(v as MessageCategory | 'all')}>
          <SelectTrigger className="w-full sm:w-[180px]">
            <SelectValue placeholder="جميع الفئات" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">جميع الفئات</SelectItem>
            {Object.entries(CATEGORY_INFO).map(([key, info]) => (
              <SelectItem key={key} value={key}>
                {info.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Card>
          <CardContent className="p-4 text-center">
            <div className="text-2xl font-bold text-slate-900 dark:text-slate-100">
              {allTemplates.length}
            </div>
            <div className="text-xs text-slate-500">إجمالي القوالب</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 text-center">
            <div className="text-2xl font-bold text-blue-600 dark:text-blue-400">
              {DEFAULT_MESSAGE_TEMPLATES.length}
            </div>
            <div className="text-xs text-slate-500">قوالب افتراضية</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 text-center">
            <div className="text-2xl font-bold text-purple-600 dark:text-purple-400">
              {customTemplates.length}
            </div>
            <div className="text-xs text-slate-500">قوالب مخصصة</div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 text-center">
            <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400">
              {Object.keys(CATEGORY_INFO).length}
            </div>
            <div className="text-xs text-slate-500">فئات</div>
          </CardContent>
        </Card>
      </div>

      {/* Templates by Category */}
      <Tabs defaultValue="all" className="space-y-4">
        <TabsList className="flex-wrap h-auto gap-1">
          <TabsTrigger value="all" className="text-xs">
            الكل ({filteredTemplates.length})
          </TabsTrigger>
          {Object.entries(CATEGORY_INFO).map(([key, info]) => (
            <TabsTrigger key={key} value={key} className="text-xs">
              {info.label} ({templatesByCategory[key as MessageCategory].length})
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="all">
          {filteredTemplates.length === 0 ? (
            <Card>
              <CardContent className="p-4 sm:p-8 text-center text-slate-500">
                <MessageSquare className="h-12 w-12 mx-auto mb-2 opacity-20" />
                <p>لا توجد قوالب مطابقة</p>
              </CardContent>
            </Card>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredTemplates.map((template) => (
                <MessageTemplateCard
                  key={template.id}
                  template={template}
                  onCopy={handleCopyTemplate}
                  onEdit={() => {
                    if (!template.isDefault) {
                      setEditingTemplate(template as MessageTemplate);
                    }
                  }}
                  onDelete={() => {
                    if (!template.isDefault && 'id' in template) {
                      handleDeleteTemplate(template.id);
                    }
                  }}
                />
              ))}
            </div>
          )}
        </TabsContent>

        {Object.entries(CATEGORY_INFO).map(([key, info]) => (
          <TabsContent key={key} value={key}>
            {templatesByCategory[key as MessageCategory].length === 0 ? (
              <Card>
                <CardContent className="p-4 sm:p-8 text-center text-slate-500">
                  <MessageSquare className="h-12 w-12 mx-auto mb-2 opacity-20" />
                  <p>لا توجد قوالب في هذه الفئة</p>
                </CardContent>
              </Card>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {templatesByCategory[key as MessageCategory].map((template) => (
                  <MessageTemplateCard
                    key={template.id}
                    template={template}
                    onCopy={handleCopyTemplate}
                    onEdit={() => {
                      if (!template.isDefault) {
                        setEditingTemplate(template as MessageTemplate);
                      }
                    }}
                    onDelete={() => {
                      if (!template.isDefault && 'id' in template) {
                        handleDeleteTemplate(template.id);
                      }
                    }}
                  />
                ))}
              </div>
            )}
          </TabsContent>
        ))}
      </Tabs>

      {/* Create Dialog */}
      <CreateTemplateDialog
        open={createDialogOpen}
        onOpenChange={setCreateDialogOpen}
        onSave={handleCreateTemplate}
      />

      {/* Edit Dialog */}
      {editingTemplate && (
        <CreateTemplateDialog
          open={!!editingTemplate}
          onOpenChange={(open) => !open && setEditingTemplate(undefined)}
          onSave={handleEditTemplate}
          editTemplate={editingTemplate}
        />
      )}
    </div>
  );
}
