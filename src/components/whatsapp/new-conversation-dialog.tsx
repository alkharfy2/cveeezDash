'use client';
import { apiFetch } from '@/lib/api-client';

import { useState, useEffect, useCallback } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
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
import { Search, Send, Loader2, MessageSquarePlus, AlertCircle } from 'lucide-react';
import { CHANNELS, type WhatsAppChannel } from '@/lib/channel-config';
import { useFirestore } from '@/firebase';
import { doc, getDoc } from 'firebase/firestore';

interface TemplateComponent {
  type: string;
  text?: string;
  format?: string;
}

interface Template {
  id: string;
  name: string;
  language: string;
  status: string;
  category: string;
  components: TemplateComponent[];
}

interface NewConversationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultChannel: WhatsAppChannel;
  userId: string;
  onConversationCreated: (conversationId: string, channel: WhatsAppChannel) => void;
}

function getCategoryLabel(category: string): string {
  switch (category) {
    case 'MARKETING': return 'تسويق';
    case 'UTILITY': return 'خدمة';
    case 'AUTHENTICATION': return 'مصادقة';
    default: return category;
  }
}

function getCategoryColor(category: string): string {
  switch (category) {
    case 'MARKETING': return 'bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-300';
    case 'UTILITY': return 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300';
    case 'AUTHENTICATION': return 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300';
    default: return 'bg-slate-100 text-slate-800';
  }
}

function getTemplatePreview(components: TemplateComponent[]): string {
  const body = components.find(c => c.type === 'BODY');
  return body?.text || '';
}

function getTemplateParams(components: TemplateComponent[]): number {
  const body = components.find(c => c.type === 'BODY');
  if (!body?.text) return 0;
  const matches = body.text.match(/\{\{\d+\}\}/g);
  return matches ? matches.length : 0;
}

// Build components array for Meta API — exact same approach as broadcast
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function buildSendComponents(templateComponents: TemplateComponent[], paramValues: string[]): any[] {
  if (!paramValues.length) return [];
  const sendComponents: { type: string; parameters: { type: string; text: string }[] }[] = [];
  for (const comp of templateComponents) {
    const compType = (comp.type || '').toUpperCase();
    if (compType === 'BODY') {
      const text = comp.text || '';
      const matches = text.match(/\{\{\d+\}\}/g);
      if (matches && matches.length > 0) {
        const parameters = matches.map((_: string, index: number) => ({
          type: 'text',
          text: paramValues[index] || ' ',
        }));
        sendComponents.push({ type: 'body', parameters });
      }
    }
  }
  return sendComponents;
}

function normalizePhone(input: string): string {
  return input.replace(/[\s\-\(\)\+]/g, '');
}

// Normalize Egyptian numbers: 01xxxxxxxxx → 201xxxxxxxxx
function normalizePhoneForWA(phone: string): string {
  let cleaned = phone.replace(/[^0-9]/g, '');
  if (cleaned.startsWith('0') && cleaned.length === 11) {
    cleaned = '2' + cleaned;
  }
  return cleaned;
}

export function NewConversationDialog({
  open,
  onOpenChange,
  defaultChannel,
  userId,
  onConversationCreated,
}: NewConversationDialogProps) {
  const firestore = useFirestore();

  const [channel, setChannel] = useState<WhatsAppChannel>(defaultChannel);
  const [phone, setPhone] = useState('');
  const [clientName, setClientName] = useState('');
  const [templates, setTemplates] = useState<Template[]>([]);
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [templateSearch, setTemplateSearch] = useState('');
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [existingConv, setExistingConv] = useState<{ exists: boolean; hasCSW: boolean } | null>(null);
  const [checkingExisting, setCheckingExisting] = useState(false);
  const [selectedTemplate, setSelectedTemplate] = useState<Template | null>(null);
  const [paramValues, setParamValues] = useState<string[]>([]);

  // Reset state when dialog opens
  useEffect(() => {
    if (open) {
      setChannel(defaultChannel === 'cveeez' || defaultChannel === 'promptmaster' ? defaultChannel : 'cveeez');
      setPhone('');
      setClientName('');
      setTemplateSearch('');
      setError('');
      setExistingConv(null);
      setSending(null);
      setSelectedTemplate(null);
      setParamValues([]);
    }
  }, [open, defaultChannel]);

  // Fetch templates when channel changes
  useEffect(() => {
    if (!open) return;
    setTemplatesLoading(true);
    apiFetch(`/api/whatsapp/templates?channel=${channel}`)
      .then(r => r.json())
      .then(data => setTemplates(data.templates || []))
      .catch(() => setTemplates([]))
      .finally(() => setTemplatesLoading(false));
  }, [open, channel]);

  // Check for existing conversation when phone changes
  const checkExisting = useCallback(async (phoneDigits: string) => {
    if (!firestore || phoneDigits.length < 10) {
      setExistingConv(null);
      return;
    }
    setCheckingExisting(true);
    try {
      const normalized = normalizePhoneForWA(phoneDigits);
      const chConfig = CHANNELS[channel];
      const convRef = doc(firestore, chConfig.conversationsCollection, normalized);
      const convSnap = await getDoc(convRef);
      if (convSnap.exists()) {
        const data = convSnap.data();
        setExistingConv({
          exists: true,
          hasCSW: data?.isInServiceWindow === true,
        });
      } else {
        setExistingConv(null);
      }
    } catch {
      setExistingConv(null);
    }
    setCheckingExisting(false);
  }, [firestore, channel]);

  useEffect(() => {
    const digits = normalizePhone(phone);
    const timer = setTimeout(() => {
      if (digits.length >= 10) {
        checkExisting(digits);
      } else {
        setExistingConv(null);
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [phone, channel, checkExisting]);

  const phoneDigits = normalizePhone(phone);
  const phoneForWA = normalizePhoneForWA(phoneDigits);
  const isPhoneValid = /^\d{10,15}$/.test(phoneDigits);

  const filteredTemplates = templates.filter(t =>
    t.name.toLowerCase().includes(templateSearch.toLowerCase())
  );

  const handleSelectTemplate = (template: Template) => {
    const paramCount = getTemplateParams(template.components);
    if (paramCount === 0) {
      // No parameters — send directly
      handleSendTemplate(template, []);
    } else {
      // Has parameters — show input fields
      setSelectedTemplate(template);
      // Pre-fill first param with client name if available
      const defaults = Array(paramCount).fill('');
      if (clientName.trim()) defaults[0] = clientName.trim();
      setParamValues(defaults);
    }
  };

  const handleSendTemplate = async (template: Template, params: string[]) => {
    if (!isPhoneValid) {
      setError('رقم الهاتف غير صالح — يجب أن يكون 10-15 رقم بصيغة دولية');
      return;
    }

    setError('');
    setSending(template.id);

    try {
      const chConfig = CHANNELS[channel];

      // Build components using same approach as broadcast
      const components = buildSendComponents(template.components, params);

      const res = await apiFetch(chConfig.sendEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: phoneForWA,
          type: 'template',
          content: {
            templateName: template.name,
            languageCode: template.language,
            components: components.length > 0 ? components : undefined,
          },
          sentBy: userId,
          clientName: clientName.trim() || undefined,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'فشل في إرسال الرسالة');
        setSending(null);
        return;
      }

      onConversationCreated(phoneForWA, channel);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطأ غير متوقع');
    }
    setSending(null);
  };

  const handleGoToExisting = () => {
    if (existingConv?.exists) {
      onConversationCreated(phoneForWA, channel);
      onOpenChange(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[95vw] max-w-lg max-h-[85dvh] overflow-hidden flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <MessageSquarePlus className="h-5 w-5 text-emerald-600" />
            محادثة جديدة
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 overflow-y-auto flex-1 px-1">
          {/* Channel selector */}
          <div className="space-y-1.5">
            <label className="text-sm font-medium">القناة</label>
            <Select value={channel} onValueChange={(v) => setChannel(v as WhatsAppChannel)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="cveeez">🔵 سيفيز (Cveeez)</SelectItem>
                <SelectItem value="promptmaster">🟠 برومبت ماستر (PromptMaster)</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Phone number */}
          <div className="space-y-1.5">
            <label className="text-sm font-medium">رقم الهاتف</label>
            <Input
              placeholder="201012345678"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              dir="ltr"
              className="text-left"
            />
            <p className="text-[11px] text-muted-foreground">
              بالصيغة الدولية بدون + (مثال: 201012345678)
            </p>
            {checkingExisting && (
              <p className="text-[11px] text-muted-foreground flex items-center gap-1">
                <Loader2 className="h-3 w-3 animate-spin" />
                جاري التحقق...
              </p>
            )}
          </div>

          {/* Existing conversation warning */}
          {existingConv?.exists && (
            <div className="rounded-md border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 space-y-2">
              <p className="text-sm text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                <AlertCircle className="h-4 w-4 shrink-0" />
                توجد محادثة بالفعل مع هذا الرقم
              </p>
              {existingConv.hasCSW ? (
                <p className="text-xs text-amber-700 dark:text-amber-400">
                  نافذة الخدمة مفتوحة — يمكنك الانتقال للمحادثة الموجودة وإرسال أي نوع رسالة.
                </p>
              ) : (
                <p className="text-xs text-amber-700 dark:text-amber-400">
                  نافذة الخدمة مغلقة — يمكنك إرسال Template جديد أو الانتقال للمحادثة الموجودة.
                </p>
              )}
              <Button
                variant="outline"
                size="sm"
                className="text-xs"
                onClick={handleGoToExisting}
              >
                الانتقال للمحادثة الموجودة
              </Button>
            </div>
          )}

          {/* Client name (optional) */}
          <div className="space-y-1.5">
            <label className="text-sm font-medium">اسم العميل <span className="text-muted-foreground font-normal">(اختياري)</span></label>
            <Input
              placeholder="اسم العميل..."
              value={clientName}
              onChange={(e) => setClientName(e.target.value)}
            />
          </div>

          {/* Error */}
          {error && (
            <div className="rounded-md bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 p-2">
              <p className="text-sm text-red-700 dark:text-red-400">{error}</p>
            </div>
          )}

          {/* Template picker */}
          <div className="space-y-2">
            <label className="text-sm font-medium">اختر قالب الرسالة الأولى</label>
            <p className="text-[11px] text-muted-foreground">
              Meta تتطلب إرسال قالب (Template) كأول رسالة لأي رقم جديد
            </p>

            {/* Selected template with parameters */}
            {selectedTemplate ? (
              <div className="border rounded-md p-3 space-y-3 bg-slate-50 dark:bg-slate-800/50">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium">{selectedTemplate.name}</span>
                    <Badge variant="outline" className={getCategoryColor(selectedTemplate.category) + ' text-[10px] px-1.5 py-0'}>
                      {getCategoryLabel(selectedTemplate.category)}
                    </Badge>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-xs h-6"
                    onClick={() => { setSelectedTemplate(null); setParamValues([]); }}
                  >
                    تغيير
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  {getTemplatePreview(selectedTemplate.components)}
                </p>
                <div className="space-y-2">
                  <p className="text-xs font-medium">أدخل قيم المتغيرات:</p>
                  {paramValues.map((val, i) => (
                    <div key={i} className="space-y-1">
                      <label className="text-[11px] text-muted-foreground">{`{{${i + 1}}}`}</label>
                      <Input
                        placeholder={i === 0 ? 'مثال: اسم العميل' : `قيمة المتغير ${i + 1}`}
                        value={val}
                        onChange={(e) => {
                          const newVals = [...paramValues];
                          newVals[i] = e.target.value;
                          setParamValues(newVals);
                        }}
                        className="h-8 text-sm"
                      />
                    </div>
                  ))}
                </div>
                <Button
                  size="sm"
                  className="w-full gap-1"
                  disabled={!isPhoneValid || sending !== null || paramValues.some(v => !v.trim())}
                  onClick={() => handleSendTemplate(selectedTemplate, paramValues)}
                >
                  {sending === selectedTemplate.id ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Send className="h-3 w-3" />
                  )}
                  إرسال وبدء المحادثة
                </Button>
              </div>
            ) : (
              <>
                {/* Template search */}
                <div className="relative">
                  <Search className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder="بحث في القوالب..."
                    value={templateSearch}
                    onChange={(e) => setTemplateSearch(e.target.value)}
                    className="pr-9"
                  />
                </div>

                {/* Plain overflow div — Radix ScrollArea doesn't scroll with max-h on root */}
                <div className="max-h-[250px] overflow-y-auto overscroll-contain border rounded-md">
                  {templatesLoading ? (
                    <div className="flex items-center justify-center py-8">
                      <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                    </div>
                  ) : filteredTemplates.length === 0 ? (
                    <div className="text-center py-8 text-sm text-muted-foreground">
                      {templateSearch ? 'لا توجد نتائج' : 'لا توجد قوالب'}
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100 dark:divide-slate-800">
                      {filteredTemplates.map((t) => (
                        <div
                          key={t.id}
                          className="p-3 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                        >
                          <div className="flex items-center justify-between gap-2 mb-1">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-sm font-medium truncate">{t.name}</span>
                              <Badge variant="outline" className={getCategoryColor(t.category) + ' text-[10px] px-1.5 py-0'}>
                                {getCategoryLabel(t.category)}
                              </Badge>
                              {getTemplateParams(t.components) > 0 && (
                                <span className="text-[10px] text-muted-foreground">
                                  ({getTemplateParams(t.components)} متغير)
                                </span>
                              )}
                            </div>
                            <Button
                              size="sm"
                              className="shrink-0 h-7 text-xs gap-1"
                              disabled={!isPhoneValid || sending !== null}
                              onClick={() => handleSelectTemplate(t)}
                            >
                              {sending === t.id ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Send className="h-3 w-3" />
                              )}
                              إرسال
                            </Button>
                          </div>
                          <p className="text-xs text-muted-foreground line-clamp-2 leading-relaxed">
                            {getTemplatePreview(t.components) || `(${t.language})`}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
