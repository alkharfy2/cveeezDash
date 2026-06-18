'use client';

import { useState, useEffect } from 'react';
import { apiFetch } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { LayoutTemplate, Search, Send, Loader2 } from 'lucide-react';

interface TemplateComponent {
  type: string;
  text?: string;
  format?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  buttons?: any[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  example?: any;
}

interface Template {
  id: string;
  name: string;
  language: string;
  status: string;
  category: string;
  components: TemplateComponent[];
}

interface TemplateSendPickerProps {
  onSendTemplate: (templateName: string, languageCode: string, components?: { type: string; parameters: { type: string; text: string }[] }[]) => Promise<void>;
  disabled?: boolean;
  channel?: string;
}

function getTemplatePreview(components: TemplateComponent[]): string {
  const body = components.find(c => c.type === 'BODY');
  return body?.text || '';
}

function getTemplateParamCount(components: TemplateComponent[]): number {
  const body = components.find(c => c.type === 'BODY');
  if (!body?.text) return 0;
  const matches = body.text.match(/\{\{\d+\}\}/g);
  return matches ? matches.length : 0;
}

function getCategoryLabel(category: string): string {
  switch (category) {
    case 'MARKETING': return 'تسويق';
    case 'UTILITY': return 'خدمة';
    case 'AUTHENTICATION': return 'مصادقة';
    default: return category;
  }
}

// Build components array for Meta API — same approach as broadcast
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

export function TemplateSendPicker({ onSendTemplate, disabled, channel }: TemplateSendPickerProps) {
  const [open, setOpen] = useState(false);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [selectedTemplate, setSelectedTemplate] = useState<Template | null>(null);
  const [paramValues, setParamValues] = useState<string[]>([]);
  const [warning, setWarning] = useState<string>('');

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    const url = channel ? `/api/whatsapp/templates?channel=${channel}` : '/api/whatsapp/templates';
    apiFetch(url)
      .then(r => r.json())
      .then(data => {
        setTemplates(data.templates || []);
        let msg = data.warning || data.error || '';
        if (data.diagnostic && data.diagnostic.hasWaba === false) {
          msg += (msg ? ' ' : '') + '⚠️ WHATSAPP_BUSINESS_ACCOUNT_ID مش متظبط على السيرفر.';
        }
        setWarning(msg);
      })
      .catch(console.error)
      .finally(() => setLoading(false));
  }, [open, channel]);

  const filtered = templates.filter(t =>
    t.name.toLowerCase().includes(search.toLowerCase())
  );

  const handleSelect = (template: Template) => {
    const paramCount = getTemplateParamCount(template.components);
    if (paramCount === 0) {
      handleSend(template, []);
    } else {
      setSelectedTemplate(template);
      setParamValues(Array(paramCount).fill(''));
    }
  };

  const handleSend = async (template: Template, params: string[]) => {
    setSending(template.id);
    try {
      const components = buildSendComponents(template.components, params);
      await onSendTemplate(template.name, template.language, components.length > 0 ? components : undefined);
      setOpen(false);
      setSelectedTemplate(null);
      setParamValues([]);
    } catch (error) {
      console.error('Send template error:', error);
    }
    setSending(null);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="shrink-0 h-8 w-8 rounded-full text-emerald-600 hover:text-emerald-700 hover:bg-emerald-100 dark:text-emerald-400 dark:hover:bg-emerald-900/30"
          disabled={disabled}
          title="إرسال قالب"
        >
          <LayoutTemplate className="h-4 w-4" />
        </Button>
      </DialogTrigger>
      <DialogContent className="w-[95vw] max-w-md max-h-[85dvh] flex flex-col p-4 sm:p-6">
        <DialogHeader className="shrink-0">
          <DialogTitle>إرسال قالب واتساب</DialogTitle>
        </DialogHeader>

        <div className="relative shrink-0">
          <Search className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="بحث عن قالب..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="pr-9"
          />
        </div>

        <ScrollArea className="flex-1 min-h-0 max-h-[60dvh]">
          {loading ? (
            <div className="flex items-center justify-center py-10">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : selectedTemplate ? (
            <div className="p-3 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-sm">{selectedTemplate.name}</span>
                  <Badge variant="outline" className="text-[10px] h-4">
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
                  <div key={i}>
                    <label className="text-[11px] text-muted-foreground">{`{{${i + 1}}}`}</label>
                    <Input
                      placeholder={`قيمة المتغير ${i + 1}`}
                      value={val}
                      onChange={(e) => {
                        const newVals = [...paramValues];
                        newVals[i] = e.target.value;
                        setParamValues(newVals);
                      }}
                      className="h-8 text-sm mt-1"
                    />
                  </div>
                ))}
              </div>
              <Button
                size="sm"
                className="w-full h-7 text-xs bg-emerald-600 hover:bg-emerald-700"
                disabled={sending === selectedTemplate.id || disabled || paramValues.some(v => !v.trim())}
                onClick={() => handleSend(selectedTemplate, paramValues)}
              >
                {sending === selectedTemplate.id ? (
                  <Loader2 className="h-3 w-3 animate-spin ml-1" />
                ) : (
                  <Send className="h-3 w-3 ml-1" />
                )}
                إرسال
              </Button>
            </div>
          ) : filtered.length === 0 ? (
            <div className="text-center py-10 text-muted-foreground text-sm px-4 leading-relaxed">
              {search ? 'لا توجد قوالب مطابقة' : (warning || 'لا توجد قوالب معتمدة')}
            </div>
          ) : (
            <div className="space-y-2 p-1">
              {filtered.map(template => {
                const preview = getTemplatePreview(template.components);
                const hasButtons = template.components.some(c => c.type === 'BUTTONS');
                return (
                  <div
                    key={template.id}
                    className="border rounded-lg p-3 hover:bg-accent/50 transition-colors"
                  >
                    <div className="flex items-center justify-between mb-1">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-sm">{template.name}</span>
                        <Badge variant="outline" className="text-[10px] h-4">
                          {getCategoryLabel(template.category)}
                        </Badge>
                      </div>
                      <span className="text-[10px] text-muted-foreground">{template.language}</span>
                    </div>
                    {preview && (
                      <p className="text-xs text-muted-foreground line-clamp-2 mb-2">{preview}</p>
                    )}
                    {hasButtons && (
                      <div className="flex flex-wrap gap-1 mb-2">
                        {template.components
                          .filter(c => c.type === 'BUTTONS')
                          .flatMap(c => c.buttons || [])
                          .map((btn: { text?: string }, i: number) => (
                            <Badge key={i} variant="secondary" className="text-[10px]">
                              {btn.text || 'زر'}
                            </Badge>
                          ))}
                      </div>
                    )}
                    <Button
                      size="sm"
                      className="w-full h-7 text-xs bg-emerald-600 hover:bg-emerald-700"
                      onClick={() => handleSelect(template)}
                      disabled={sending === template.id || disabled}
                    >
                      {sending === template.id ? (
                        <Loader2 className="h-3 w-3 animate-spin ml-1" />
                      ) : (
                        <Send className="h-3 w-3 ml-1" />
                      )}
                      إرسال
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
