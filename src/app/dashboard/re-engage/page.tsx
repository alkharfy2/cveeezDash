'use client';

import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { getAuth, onAuthStateChanged } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import { useFirestore } from '@/firebase';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  RefreshCw,
  Send,
  Users,
  Calendar,
  MessageSquare,
  Loader2,
  CheckCircle2,
  XCircle,
  Phone,
  Filter,
  UserCheck,
  AlertCircle,
  Upload,
  ImageIcon,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useToast } from '@/hooks/use-toast';
import { apiFetch } from "@/lib/api-client";

interface Conversation {
  id: string;
  clientName: string;
  clientPhone: string;
  lastMessage: string;
  lastMessageAt: { _seconds: number };
  messageCount: number;
  assignedModeratorName: string;
  tags: string[];
  source: string;
}

interface DayGroup {
  date: string;
  label: string;
  conversations: Conversation[];
}

interface WhatsAppTemplate {
  id: string;
  name: string;
  language: string;
  status: string;
  category: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  components: any[];
  quality_score?: { score: string };
}

const DAY_OPTIONS = [
  { value: '0', label: 'النهاردة' },
  { value: '1', label: 'إمبارح' },
  { value: '2', label: 'من يومين' },
  { value: '3', label: 'من 3 أيام' },
  { value: '4', label: 'من 4 أيام' },
  { value: '5', label: 'من 5 أيام' },
  { value: '6', label: 'من 6 أيام' },
  { value: '7', label: 'أسبوع' },
];

export default function ReEngagePage() {
  const router = useRouter();
  const firestore = useFirestore();
  const { toast } = useToast();

  // Auth
  const [user, setUser] = useState<{ uid: string; role: string; name: string } | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  // Data
  const [days, setDays] = useState<DayGroup[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [loading, setLoading] = useState(false);

  // Filters
  const [selectedDays, setSelectedDays] = useState<Set<string>>(new Set());
  const [selectedConversations, setSelectedConversations] = useState<Set<string>>(new Set());

  // Template sending
  const [showSendDialog, setShowSendDialog] = useState(false);
  const [templates, setTemplates] = useState<WhatsAppTemplate[]>([]);
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [selectedTemplate, setSelectedTemplate] = useState<WhatsAppTemplate | null>(null);
  const [sending, setSending] = useState(false);
  const [sendResult, setSendResult] = useState<{ sent: number; failed: number; errors?: string[] } | null>(null);
  const [headerMediaUrl, setHeaderMediaUrl] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadedFileName, setUploadedFileName] = useState('');

  // Auth check
  useEffect(() => {
    const auth = getAuth();
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      if (!fbUser) { router.push('/login'); return; }
      if (!firestore) return;
      const snap = await getDoc(doc(firestore, 'users', fbUser.uid));
      if (snap.exists()) {
        const data = snap.data();
        setUser({ uid: fbUser.uid, role: data.role || 'moderator', name: data.name || '' });
      }
      setAuthLoading(false);
    });
    return () => unsub();
  }, [router, firestore]);

  // Fetch conversations
  const fetchData = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      const params = new URLSearchParams({
        moderatorId: user.uid,
        role: user.role,
        daysBack: '8',
      });
      const res = await apiFetch(`/api/whatsapp/re-engage?${params}`);
      const data = await res.json();
      setDays(data.days || []);
      setTotalCount(data.totalCount || 0);
    } catch (err) {
      console.error('Fetch error:', err);
      toast({ variant: 'destructive', title: 'خطأ', description: 'فشل تحميل البيانات' });
    } finally {
      setLoading(false);
    }
  }, [user, toast]);

  useEffect(() => { fetchData(); }, [fetchData]);

  // Filter conversations by selected days
  const filteredDays = days.filter(d => selectedDays.size === 0 || selectedDays.has(d.date));
  const filteredConversations = filteredDays.flatMap(d => d.conversations);

  // Toggle day filter
  const toggleDay = (date: string) => {
    setSelectedDays(prev => {
      const next = new Set(prev);
      if (next.has(date)) next.delete(date); else next.add(date);
      return next;
    });
    setSelectedConversations(new Set()); // Reset selection on filter change
  };

  // Select/deselect all in a day group
  const toggleDaySelection = (dayConversations: Conversation[]) => {
    const ids = dayConversations.map(c => c.id);
    const allSelected = ids.every(id => selectedConversations.has(id));
    setSelectedConversations(prev => {
      const next = new Set(prev);
      if (allSelected) {
        ids.forEach(id => next.delete(id));
      } else {
        ids.forEach(id => next.add(id));
      }
      return next;
    });
  };

  // Select all filtered
  const selectAll = () => {
    const ids = filteredConversations.map(c => c.id);
    setSelectedConversations(new Set(ids));
  };

  const deselectAll = () => setSelectedConversations(new Set());

  // Fetch templates
  const fetchTemplates = useCallback(async () => {
    setTemplatesLoading(true);
    try {
      const res = await apiFetch('/api/whatsapp/templates?category=MARKETING');
      const data = await res.json();
      setTemplates(data.templates || []);
    } catch {
      toast({ variant: 'destructive', title: 'خطأ', description: 'فشل تحميل القوالب' });
    } finally {
      setTemplatesLoading(false);
    }
  }, [toast]);

  // Open send dialog
  const openSendDialog = () => {
    if (selectedConversations.size === 0) {
      toast({ variant: 'destructive', title: 'تنبيه', description: 'اختر محادثة واحدة على الأقل' });
      return;
    }
    setShowSendDialog(true);
    setSendResult(null);
    setSelectedTemplate(null);
    setHeaderMediaUrl('');
    setUploadedFileName('');
    fetchTemplates();
  };

  // Send template
  const handleSend = async () => {
    if (!selectedTemplate || !user) return;
    setSending(true);

    try {
      const res = await apiFetch('/api/whatsapp/re-engage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationIds: Array.from(selectedConversations),
          templateName: selectedTemplate.name,
          languageCode: selectedTemplate.language,
          templateComponents: selectedTemplate.components,
          headerMediaUrl: headerMediaUrl || undefined,
          sentBy: user.uid,
          sentByName: user.name,
        }),
      });
      const data = await res.json();
      const errors = data.results?.filter((r: { success: boolean }) => !r.success).map((r: { error?: string; phone?: string }) => r.error || 'خطأ غير معروف') || [];
      setSendResult({ sent: data.sent || 0, failed: data.failed || 0, errors });
      if (data.sent > 0) {
        toast({ title: `تم إرسال ${data.sent} رسالة بنجاح ✅` });
      }
    } catch {
      toast({ variant: 'destructive', title: 'خطأ', description: 'فشل في الإرسال' });
    } finally {
      setSending(false);
    }
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const getTemplateBody = (template: WhatsAppTemplate) => {
    const body = template.components?.find((c: { type: string }) => c.type === 'BODY');
    return body?.text || '';
  };

  // Check if template has media header (IMAGE/VIDEO/DOCUMENT)
  const getHeaderMediaType = (template: WhatsAppTemplate | null): string | null => {
    if (!template) return null;
    const header = template.components?.find((c: { type: string }) => c.type === 'HEADER');
    if (!header) return null;
    const format = (header.format || '').toUpperCase();
    if (['IMAGE', 'VIDEO', 'DOCUMENT'].includes(format)) return format;
    return null;
  };

  const selectedMediaType = getHeaderMediaType(selectedTemplate);

  const getQualityColor = (score?: string) => {
    if (score === 'GREEN') return 'bg-green-600';
    if (score === 'YELLOW') return 'bg-yellow-500 text-black';
    if (score === 'RED') return 'bg-red-600';
    return 'bg-slate-500';
  };

  if (authLoading) {
    return (
      <div className="p-6 space-y-4" dir="rtl">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6 space-y-4" dir="rtl">
      {/* Header */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl md:text-2xl font-bold flex items-center gap-2">
            <RefreshCw className="h-6 w-6 text-orange-500" />
            إعادة التواصل
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            ابعت عروض للعملاء اللي اتكلمت معاهم ومشتروش — مجمّعين بالأيام
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={fetchData} disabled={loading}>
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            <span className="mr-1">تحديث</span>
          </Button>
          <Button
            size="sm"
            className="bg-green-600 hover:bg-green-700"
            onClick={openSendDialog}
            disabled={selectedConversations.size === 0}
          >
            <Send className="h-4 w-4" />
            <span className="mr-1">إرسال ({selectedConversations.size})</span>
          </Button>
        </div>
      </div>

      {/* Stats Bar */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Card>
          <CardContent className="p-3 flex items-center gap-3">
            <div className="p-2 rounded-lg bg-orange-100 dark:bg-orange-900/30">
              <Users className="h-5 w-5 text-orange-600" />
            </div>
            <div>
              <p className="text-lg font-bold">{totalCount}</p>
              <p className="text-xs text-muted-foreground">إجمالي لم يشتروا</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3 flex items-center gap-3">
            <div className="p-2 rounded-lg bg-blue-100 dark:bg-blue-900/30">
              <Calendar className="h-5 w-5 text-blue-600" />
            </div>
            <div>
              <p className="text-lg font-bold">{days.length}</p>
              <p className="text-xs text-muted-foreground">أيام نشطة</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3 flex items-center gap-3">
            <div className="p-2 rounded-lg bg-green-100 dark:bg-green-900/30">
              <Filter className="h-5 w-5 text-green-600" />
            </div>
            <div>
              <p className="text-lg font-bold">{filteredConversations.length}</p>
              <p className="text-xs text-muted-foreground">بعد الفلترة</p>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-3 flex items-center gap-3">
            <div className="p-2 rounded-lg bg-purple-100 dark:bg-purple-900/30">
              <CheckCircle2 className="h-5 w-5 text-purple-600" />
            </div>
            <div>
              <p className="text-lg font-bold">{selectedConversations.size}</p>
              <p className="text-xs text-muted-foreground">مختارة للإرسال</p>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Day Filters — Multi-select chips */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2">
            <Calendar className="h-4 w-4" />
            اختر الأيام (اختيار متعدد)
          </CardTitle>
        </CardHeader>
        <CardContent className="pb-3">
          <div className="flex flex-wrap gap-2">
            {days.map(day => (
              <button
                key={day.date}
                onClick={() => toggleDay(day.date)}
                className={cn(
                  'px-3 py-1.5 rounded-full text-sm font-medium border transition-all',
                  selectedDays.has(day.date)
                    ? 'bg-orange-600 text-white border-orange-600'
                    : 'bg-background hover:bg-muted border-border'
                )}
              >
                {day.label}
                <Badge variant="secondary" className="mr-1.5 text-[10px] h-4 px-1.5">
                  {day.conversations.length}
                </Badge>
              </button>
            ))}
            {days.length === 0 && !loading && (
              <p className="text-sm text-muted-foreground">لا توجد محادثات في الفترة المحددة</p>
            )}
          </div>
          {selectedDays.size > 0 && (
            <div className="flex items-center gap-2 mt-3">
              <Button variant="outline" size="sm" className="h-7 text-xs" onClick={selectAll}>
                تحديد الكل ({filteredConversations.length})
              </Button>
              <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={deselectAll}>
                إلغاء التحديد
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 text-xs"
                onClick={() => { setSelectedDays(new Set()); setSelectedConversations(new Set()); }}
              >
                مسح الفلتر
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Conversation Groups */}
      {loading ? (
        <div className="space-y-4">
          {[1, 2, 3].map(i => <Skeleton key={i} className="h-40 w-full" />)}
        </div>
      ) : (
        <div className="space-y-4">
          {filteredDays.map(day => (
            <Card key={day.date}>
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <Calendar className="h-4 w-4 text-muted-foreground" />
                    {day.label}
                    <Badge variant="outline">{day.conversations.length} محادثة</Badge>
                  </CardTitle>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 text-xs"
                    onClick={() => toggleDaySelection(day.conversations)}
                  >
                    {day.conversations.every(c => selectedConversations.has(c.id))
                      ? 'إلغاء تحديد الكل'
                      : 'تحديد الكل'}
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="pb-3">
                <ScrollArea className={cn(day.conversations.length > 6 ? 'h-[300px]' : '')}>
                  <div className="space-y-1.5">
                    {day.conversations.map(conv => (
                      <label
                        key={conv.id}
                        className={cn(
                          'flex items-center gap-3 p-2 rounded-lg cursor-pointer border transition-colors',
                          selectedConversations.has(conv.id)
                            ? 'bg-orange-50 dark:bg-orange-900/20 border-orange-200 dark:border-orange-800'
                            : 'hover:bg-muted/50 border-transparent'
                        )}
                      >
                        <Checkbox
                          checked={selectedConversations.has(conv.id)}
                          onCheckedChange={() => {
                            setSelectedConversations(prev => {
                              const next = new Set(prev);
                              if (next.has(conv.id)) next.delete(conv.id);
                              else next.add(conv.id);
                              return next;
                            });
                          }}
                        />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-sm truncate">
                              {conv.clientName || 'بدون اسم'}
                            </span>
                            {conv.assignedModeratorName && (
                              <Badge variant="outline" className="text-[10px] h-4 shrink-0">
                                <UserCheck className="h-2.5 w-2.5 ml-0.5" />
                                {conv.assignedModeratorName}
                              </Badge>
                            )}
                            {conv.source && (
                              <Badge variant="secondary" className="text-[10px] h-4 shrink-0">
                                {conv.source === 'ad' ? '📣 إعلان' : conv.source}
                              </Badge>
                            )}
                          </div>
                          <div className="flex items-center gap-2 text-xs text-muted-foreground mt-0.5">
                            <Phone className="h-3 w-3" />
                            <span dir="ltr">{conv.clientPhone}</span>
                            <span>•</span>
                            <MessageSquare className="h-3 w-3" />
                            <span>{conv.messageCount} رسالة</span>
                          </div>
                          {conv.lastMessage && (
                            <p className="text-xs text-muted-foreground truncate mt-0.5 max-w-md">
                              {conv.lastMessage}
                            </p>
                          )}
                        </div>
                        <div className="flex flex-col items-end gap-1 shrink-0">
                          <span className="text-[10px] text-muted-foreground">
                            {new Date(conv.lastMessageAt._seconds * 1000).toLocaleTimeString('ar-EG', {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                          {conv.tags?.length > 0 && (
                            <div className="flex gap-0.5">
                              {conv.tags.map(t => (
                                <span key={t} className="text-[9px] px-1 rounded bg-muted">
                                  {t}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </label>
                    ))}
                  </div>
                </ScrollArea>
              </CardContent>
            </Card>
          ))}

          {filteredDays.length === 0 && !loading && (
            <Card>
              <CardContent className="py-12 text-center">
                <CheckCircle2 className="h-12 w-12 text-green-500 mx-auto mb-3" />
                <p className="text-lg font-medium">ممتاز! 🎉</p>
                <p className="text-sm text-muted-foreground mt-1">
                  {selectedDays.size > 0
                    ? 'لا توجد محادثات لم تشترِ في الأيام المحددة'
                    : 'كل المحادثات إما اشترت أو لم يتم تواصل كافٍ'}
                </p>
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {/* Send Template Dialog */}
      <Dialog open={showSendDialog} onOpenChange={setShowSendDialog}>
        <DialogContent className="max-w-lg" dir="rtl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Send className="h-5 w-5" />
              إرسال عرض لـ {selectedConversations.size} عميل
            </DialogTitle>
          </DialogHeader>

          {sendResult ? (
            <div className="text-center space-y-4 py-4">
              {sendResult.sent > 0 ? (
                <CheckCircle2 className="h-12 w-12 text-green-500 mx-auto" />
              ) : (
                <XCircle className="h-12 w-12 text-red-500 mx-auto" />
              )}
              <div>
                <p className="text-lg font-bold">
                  {sendResult.sent > 0 ? 'تم الإرسال! ✅' : 'فشل الإرسال ❌'}
                </p>
                <div className="flex items-center justify-center gap-4 mt-2 text-sm">
                  <span className="text-green-600">✅ نجح: {sendResult.sent}</span>
                  <span className="text-red-600">❌ فشل: {sendResult.failed}</span>
                </div>
                {sendResult.errors && sendResult.errors.length > 0 && (
                  <div className="mt-3 p-3 bg-red-500/10 rounded-lg text-right max-h-40 overflow-y-auto">
                    <p className="text-xs font-bold text-red-400 mb-1">تفاصيل الأخطاء:</p>
                    {sendResult.errors.slice(0, 5).map((err, i) => (
                      <p key={i} className="text-xs text-red-300 truncate">{err}</p>
                    ))}
                  </div>
                )}
              </div>
              <Button onClick={() => { setShowSendDialog(false); fetchData(); }}>
                إغلاق
              </Button>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Template selection */}
              <div>
                <p className="text-sm font-medium mb-2">اختر القالب:</p>
                {templatesLoading ? (
                  <div className="space-y-2">
                    {[1, 2, 3].map(i => <Skeleton key={i} className="h-16 w-full" />)}
                  </div>
                ) : templates.length === 0 ? (
                  <div className="text-center py-4 text-sm text-muted-foreground">
                    <AlertCircle className="h-8 w-8 mx-auto mb-2 text-amber-500" />
                    لا توجد قوالب تسويقية. أنشئ واحدة من business.facebook.com
                  </div>
                ) : (
                  <ScrollArea className="h-[300px]">
                    <div className="space-y-2 pr-2">
                      {templates
                        .filter(t => t.status === 'APPROVED')
                        .map(template => (
                        <button
                          key={template.id}
                          onClick={() => setSelectedTemplate(template)}
                          className={cn(
                            'w-full text-right p-3 rounded-lg border transition-colors',
                            selectedTemplate?.id === template.id
                              ? 'border-orange-500 bg-orange-50 dark:bg-orange-900/20'
                              : 'hover:bg-muted/50'
                          )}
                        >
                          <div className="flex items-center justify-between mb-1">
                            <span className="font-medium text-sm">{template.name}</span>
                            <Badge className={cn('text-[10px]', getQualityColor(template.quality_score?.score))}>
                              {template.quality_score?.score || '—'}
                            </Badge>
                          </div>
                          <p className="text-xs text-muted-foreground line-clamp-2">
                            {getTemplateBody(template) || 'بدون نص'}
                          </p>
                        </button>
                      ))}
                    </div>
                  </ScrollArea>
                )}
              </div>

              {/* Media upload for templates with IMAGE/VIDEO/DOCUMENT header */}
              {selectedTemplate && selectedMediaType && (
                <div className="p-3 rounded-lg border border-amber-500/30 bg-amber-50 dark:bg-amber-900/10 space-y-2">
                  <p className="text-xs font-medium text-amber-700 dark:text-amber-400 flex items-center gap-1">
                    <AlertCircle className="h-3.5 w-3.5" />
                    القالب يحتاج {selectedMediaType === 'IMAGE' ? 'صورة' : selectedMediaType === 'VIDEO' ? 'فيديو' : 'ملف'} في الهيدر
                  </p>
                  {headerMediaUrl ? (
                    <div className="flex items-center gap-2 p-2 rounded-md bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800">
                      {selectedMediaType === 'IMAGE' ? (
                        <img src={headerMediaUrl} alt="" className="h-12 w-12 rounded object-cover" />
                      ) : (
                        <ImageIcon className="h-8 w-8 text-green-600" />
                      )}
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-medium text-green-700 dark:text-green-400 truncate">
                          {uploadedFileName || 'تم الرفع ✅'}
                        </p>
                        <p className="text-[10px] text-muted-foreground truncate" dir="ltr">{headerMediaUrl}</p>
                      </div>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 text-xs text-red-500 hover:text-red-700"
                        onClick={() => { setHeaderMediaUrl(''); setUploadedFileName(''); }}
                      >
                        تغيير
                      </Button>
                    </div>
                  ) : (
                    <div>
                      <input
                        type="file"
                        id="header-media-upload"
                        className="hidden"
                        accept={selectedMediaType === 'IMAGE' ? 'image/png,image/jpeg,image/webp' : selectedMediaType === 'VIDEO' ? 'video/mp4' : '*/*'}
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          setUploading(true);
                          try {
                            // Compress image client-side to stay under Vercel's 4.5MB limit
                            let uploadFile: File | Blob = file;
                            if (file.type.startsWith('image/') && file.size > 1 * 1024 * 1024) {
                              const compressed = await new Promise<Blob>((resolve) => {
                                const img = new Image();
                                img.onload = () => {
                                  const canvas = document.createElement('canvas');
                                  let { width, height } = img;
                                  // Scale down if too large (max 1200px width)
                                  const MAX = 1200;
                                  if (width > MAX) { height = (height * MAX) / width; width = MAX; }
                                  canvas.width = width;
                                  canvas.height = height;
                                  const ctx = canvas.getContext('2d')!;
                                  ctx.drawImage(img, 0, 0, width, height);
                                  canvas.toBlob((blob) => resolve(blob!), 'image/jpeg', 0.85);
                                };
                                img.src = URL.createObjectURL(file);
                              });
                              uploadFile = compressed;
                            }

                            const formData = new FormData();
                            formData.append('file', uploadFile, file.name);
                            const res = await fetch('/api/upload-media', {
                              method: 'POST',
                              body: formData,
                            });
                            const data = await res.json();
                            if (data.error) {
                              toast({ variant: 'destructive', title: 'خطأ', description: data.error });
                            } else {
                              setHeaderMediaUrl(data.url);
                              setUploadedFileName(file.name);
                              toast({ title: 'تم رفع الملف بنجاح ✅' });
                            }
                          } catch {
                            toast({ variant: 'destructive', title: 'خطأ', description: 'فشل رفع الملف' });
                          } finally {
                            setUploading(false);
                            e.target.value = '';
                          }
                        }}
                      />
                      <Button
                        variant="outline"
                        className="w-full h-16 border-dashed border-2 hover:border-amber-500"
                        onClick={() => document.getElementById('header-media-upload')?.click()}
                        disabled={uploading}
                      >
                        {uploading ? (
                          <span className="flex items-center gap-2">
                            <Loader2 className="h-5 w-5 animate-spin" />
                            جاري الرفع...
                          </span>
                        ) : (
                          <span className="flex flex-col items-center gap-1">
                            <Upload className="h-5 w-5 text-amber-600" />
                            <span className="text-xs">
                              اضغط لرفع {selectedMediaType === 'IMAGE' ? 'صورة' : selectedMediaType === 'VIDEO' ? 'فيديو' : 'ملف'}
                            </span>
                            <span className="text-[10px] text-muted-foreground">
                              {selectedMediaType === 'IMAGE' ? 'PNG, JPG, WEBP — حتى 5MB' : 'حتى 5MB'}
                            </span>
                          </span>
                        )}
                      </Button>
                    </div>
                  )}
                </div>
              )}

              {/* Send button */}
              <div className="flex items-center justify-between pt-2 border-t">
                <p className="text-xs text-muted-foreground">
                  سيتم إرسال القالب لـ {selectedConversations.size} عميل
                </p>
                <Button
                  className="bg-green-600 hover:bg-green-700"
                  onClick={handleSend}
                  disabled={!selectedTemplate || sending || (!!selectedMediaType && !headerMediaUrl)}
                >
                  {sending ? (
                    <><Loader2 className="h-4 w-4 animate-spin ml-1" /> جاري الإرسال...</>
                  ) : (
                    <><Send className="h-4 w-4 ml-1" /> إرسال</>
                  )}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
