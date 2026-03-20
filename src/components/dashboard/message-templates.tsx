'use client';

import React, { useState, useMemo } from 'react';
import { 
  MessageSquare, Copy, Check, Search, Plus, Edit2, Trash2, 
  Send, User, CreditCard, Package, Clock, Sparkles, X
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';
import { MessageTemplate, MessageCategory, DEFAULT_MESSAGE_TEMPLATES } from '@/lib/types';
import { useToast } from '@/hooks/use-toast';

// معلومات الفئات
const CATEGORY_INFO: Record<MessageCategory, { label: string; icon: React.ReactNode; color: string }> = {
  greeting: { label: 'ترحيب', icon: <User className="h-4 w-4" />, color: 'bg-blue-500' },
  status_update: { label: 'تحديث الحالة', icon: <Clock className="h-4 w-4" />, color: 'bg-amber-500' },
  payment: { label: 'الدفع', icon: <CreditCard className="h-4 w-4" />, color: 'bg-emerald-500' },
  delivery: { label: 'التسليم', icon: <Package className="h-4 w-4" />, color: 'bg-purple-500' },
  follow_up: { label: 'متابعة', icon: <MessageSquare className="h-4 w-4" />, color: 'bg-cyan-500' },
  custom: { label: 'مخصص', icon: <Sparkles className="h-4 w-4" />, color: 'bg-pink-500' },
};

interface TemplateVariables {
  clientName?: string;
  taskId?: string;
  moderatorName?: string;
  designerName?: string;
  deliveryTime?: string;
  amount?: string;
  remainingAmount?: string;
  deliveryLink?: string;
}

// دالة استبدال المتغيرات
const replaceVariables = (content: string, variables: TemplateVariables): string => {
  let result = content;
  Object.entries(variables).forEach(([key, value]) => {
    if (value) {
      result = result.replace(new RegExp(`\\{${key}\\}`, 'g'), value);
    }
  });
  return result;
};

interface MessageTemplateCardProps {
  template: MessageTemplate | Omit<MessageTemplate, 'id' | 'createdAt' | 'usageCount'>;
  variables?: TemplateVariables;
  onCopy?: (content: string) => void;
  onEdit?: () => void;
  onDelete?: () => void;
  showActions?: boolean;
}

// بطاقة القالب
export function MessageTemplateCard({ 
  template, 
  variables = {}, 
  onCopy, 
  onEdit, 
  onDelete,
  showActions = true 
}: MessageTemplateCardProps) {
  const [copied, setCopied] = useState(false);
  const categoryInfo = CATEGORY_INFO[template.category];
  
  const processedContent = replaceVariables(template.content, variables);
  
  const handleCopy = async () => {
    await navigator.clipboard.writeText(processedContent);
    setCopied(true);
    onCopy?.(processedContent);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <Card className="group hover:shadow-md transition-all">
      <CardContent className="p-4">
        {/* Header */}
        <div className="flex items-start justify-between mb-3">
          <div className="flex items-center gap-2">
            <div className={cn("p-1.5 rounded-lg text-white", categoryInfo.color)}>
              {categoryInfo.icon}
            </div>
            <div>
              <h3 className="font-medium text-sm">{template.title}</h3>
              <Badge variant="secondary" className="text-[10px] mt-0.5">
                {categoryInfo.label}
              </Badge>
            </div>
          </div>
          
          {showActions && (
            <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
              {onEdit && !template.isDefault && (
                <Button variant="ghost" size="icon" className="h-7 w-7" onClick={onEdit}>
                  <Edit2 className="h-3.5 w-3.5" />
                </Button>
              )}
              {onDelete && !template.isDefault && (
                <Button variant="ghost" size="icon" className="h-7 w-7 text-red-500 hover:text-red-600" onClick={onDelete}>
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          )}
        </div>

        {/* Content Preview */}
        <div className="bg-slate-50 dark:bg-slate-900/50 rounded-lg p-3 text-sm whitespace-pre-wrap mb-3 max-h-32 overflow-y-auto">
          {processedContent}
        </div>

        {/* Variables */}
        {template.variables.length > 0 && (
          <div className="flex flex-wrap gap-1 mb-3">
            {template.variables.map(v => (
              <Badge key={v} variant="outline" className="text-[10px]">
                {`{${v}}`}
              </Badge>
            ))}
          </div>
        )}

        {/* Copy Button */}
        <Button 
          onClick={handleCopy}
          variant={copied ? "default" : "outline"}
          className={cn("w-full", copied && "bg-emerald-500 hover:bg-emerald-600")}
          size="sm"
        >
          {copied ? (
            <>
              <Check className="h-4 w-4 ml-2" />
              تم النسخ!
            </>
          ) : (
            <>
              <Copy className="h-4 w-4 ml-2" />
              نسخ الرسالة
            </>
          )}
        </Button>
      </CardContent>
    </Card>
  );
}

interface QuickMessageSelectorProps {
  templates: (MessageTemplate | Omit<MessageTemplate, 'id' | 'createdAt' | 'usageCount'>)[];
  variables?: TemplateVariables;
  onSelect?: (content: string) => void;
  triggerButton?: React.ReactNode;
}

// منتقي الرسائل السريع
export function QuickMessageSelector({ 
  templates, 
  variables = {},
  onSelect,
  triggerButton
}: QuickMessageSelectorProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<MessageCategory | 'all'>('all');
  const { toast } = useToast();

  const filteredTemplates = useMemo(() => {
    return templates.filter(t => {
      const matchesSearch = search === '' || 
        t.title.toLowerCase().includes(search.toLowerCase()) ||
        t.content.toLowerCase().includes(search.toLowerCase());
      const matchesCategory = selectedCategory === 'all' || t.category === selectedCategory;
      return matchesSearch && matchesCategory;
    });
  }, [templates, search, selectedCategory]);

  const handleCopy = (content: string) => {
    onSelect?.(content);
    toast({
      title: '✅ تم النسخ',
      description: 'تم نسخ الرسالة للحافظة',
    });
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {triggerButton || (
          <Button variant="outline" size="sm">
            <MessageSquare className="h-4 w-4 ml-2" />
            رسالة جاهزة
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="max-w-[95vw] sm:max-w-3xl max-h-[85vh] overflow-hidden flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <MessageSquare className="h-5 w-5 text-emerald-500" />
            قوالب الرسائل الجاهزة
          </DialogTitle>
          <DialogDescription>
            اختر قالب رسالة للنسخ والإرسال للعميل
          </DialogDescription>
        </DialogHeader>

        {/* Search & Filter */}
        <div className="flex gap-2 mb-4">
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
            <SelectTrigger className="w-[140px]">
              <SelectValue placeholder="الفئة" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">جميع الفئات</SelectItem>
              {Object.entries(CATEGORY_INFO).map(([key, info]) => (
                <SelectItem key={key} value={key}>
                  <span className="flex items-center gap-2">
                    {info.icon}
                    {info.label}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* Templates Grid */}
        <div className="flex-1 overflow-y-auto">
          {filteredTemplates.length === 0 ? (
            <div className="text-center py-8 text-slate-500">
              <MessageSquare className="h-12 w-12 mx-auto mb-2 opacity-20" />
              <p>لا توجد قوالب مطابقة</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {filteredTemplates.map((template, index) => (
                <MessageTemplateCard
                  key={'id' in template ? template.id : index}
                  template={template}
                  variables={variables}
                  onCopy={handleCopy}
                  showActions={false}
                />
              ))}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface CreateTemplateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (template: Omit<MessageTemplate, 'id' | 'createdAt' | 'usageCount' | 'isDefault'>) => void;
  editTemplate?: MessageTemplate;
}

// نافذة إنشاء/تعديل قالب
export function CreateTemplateDialog({ open, onOpenChange, onSave, editTemplate }: CreateTemplateDialogProps) {
  const [title, setTitle] = useState(editTemplate?.title || '');
  const [content, setContent] = useState(editTemplate?.content || '');
  const [category, setCategory] = useState<MessageCategory>(editTemplate?.category || 'custom');

  // استخراج المتغيرات من المحتوى
  const extractedVariables = useMemo(() => {
    const matches = content.match(/\{(\w+)\}/g) || [];
    return [...new Set(matches.map(m => m.slice(1, -1)))];
  }, [content]);

  const handleSave = () => {
    if (!title.trim() || !content.trim()) return;
    
    onSave({
      title: title.trim(),
      content: content.trim(),
      category,
      variables: extractedVariables,
    });
    
    setTitle('');
    setContent('');
    setCategory('custom');
    onOpenChange(false);
  };

  const insertVariable = (varName: string) => {
    setContent(prev => prev + `{${varName}}`);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {editTemplate ? 'تعديل القالب' : 'إنشاء قالب جديد'}
          </DialogTitle>
          <DialogDescription>
            أنشئ قالب رسالة مخصص للاستخدام السريع
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {/* Title */}
          <div>
            <label className="text-sm font-medium mb-1.5 block">عنوان القالب</label>
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="مثال: رسالة ترحيب VIP"
            />
          </div>

          {/* Category */}
          <div>
            <label className="text-sm font-medium mb-1.5 block">الفئة</label>
            <Select value={category} onValueChange={(v) => setCategory(v as MessageCategory)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(CATEGORY_INFO).map(([key, info]) => (
                  <SelectItem key={key} value={key}>
                    <span className="flex items-center gap-2">
                      {info.icon}
                      {info.label}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Content */}
          <div>
            <label className="text-sm font-medium mb-1.5 block">محتوى الرسالة</label>
            <Textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="اكتب نص الرسالة هنا..."
              rows={5}
            />
          </div>

          {/* Quick Variables */}
          <div>
            <label className="text-sm font-medium mb-1.5 block">إضافة متغير</label>
            <div className="flex flex-wrap gap-1">
              {['clientName', 'taskId', 'amount', 'deliveryLink', 'moderatorName', 'designerName'].map(v => (
                <Button
                  key={v}
                  variant="outline"
                  size="sm"
                  className="text-xs h-7"
                  onClick={() => insertVariable(v)}
                >
                  {`{${v}}`}
                </Button>
              ))}
            </div>
          </div>

          {/* Extracted Variables */}
          {extractedVariables.length > 0 && (
            <div className="p-3 bg-slate-50 dark:bg-slate-900/50 rounded-lg">
              <p className="text-xs text-slate-500 mb-2">المتغيرات المستخدمة:</p>
              <div className="flex flex-wrap gap-1">
                {extractedVariables.map(v => (
                  <Badge key={v} variant="secondary" className="text-xs">
                    {`{${v}}`}
                  </Badge>
                ))}
              </div>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            إلغاء
          </Button>
          <Button onClick={handleSave} disabled={!title.trim() || !content.trim()}>
            {editTemplate ? 'حفظ التغييرات' : 'إنشاء القالب'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default MessageTemplateCard;
