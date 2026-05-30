'use client';
import { apiFetch } from '@/lib/api-client';

import { useState, useEffect, useCallback } from 'react';
import { useUser } from '@/firebase';
import { useRouter } from 'next/navigation';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { collection, query, orderBy, limit, onSnapshot } from 'firebase/firestore';
import { useFirestore } from '@/firebase';
import {
  CheckCircle2,
  XCircle,
  Copy,
  Send,
  RefreshCw,
  MessageSquare,
  Wifi,
  WifiOff,
  Loader2,
} from 'lucide-react';

interface StatusData {
  phoneNumberId: string;
  connected: boolean;
  conversationCount: number;
  messageCount: number;
}

interface RecentMessage {
  id: string;
  from: string;
  type: string;
  direction: string;
  content: {
    text?: string;
    caption?: string;
    fileName?: string;
  };
  metadata?: {
    profileName?: string;
  };
  timestamp: { seconds: number };
  createdAt: { seconds: number };
}

export default function WhatsAppTestPage() {
  const { user, loading: userLoading } = useUser();
  const router = useRouter();
  const firestore = useFirestore();

  // Connection status
  const [status, setStatus] = useState<StatusData | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);

  // Recent messages
  const [messages, setMessages] = useState<RecentMessage[]>([]);

  // Send test
  const [sendTo, setSendTo] = useState('');
  const [sendText, setSendText] = useState('');
  const [sendLoading, setSendLoading] = useState(false);
  const [sendResult, setSendResult] = useState<{ success: boolean; message: string } | null>(null);

  // Copied
  const [copied, setCopied] = useState<string | null>(null);

  // Auth check — Admin only
  useEffect(() => {
    if (!userLoading && (!user || (user as { role?: string }).role !== 'admin')) {
      router.push('/dashboard');
    }
  }, [user, userLoading, router]);

  // Fetch connection status
  const fetchStatus = useCallback(async () => {
    setStatusLoading(true);
    try {
      const res = await apiFetch('/api/whatsapp/status');
      const data = await res.json();
      setStatus(data);
    } catch {
      setStatus(null);
    }
    setStatusLoading(false);
  }, []);

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  // Real-time messages listener
  useEffect(() => {
    if (!firestore) return;

    const q = query(
      collection(firestore, 'whatsapp_messages'),
      orderBy('createdAt', 'desc'),
      limit(10)
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const msgs = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data(),
      })) as RecentMessage[];
      setMessages(msgs);
    }, (error) => {
      console.error('Error listening to messages:', error);
    });

    return () => unsubscribe();
  }, [firestore]);

  // Send message
  const handleSend = async (type: 'text' | 'template') => {
    if (type === 'text' && (!sendTo || !sendText)) return;
    if (type === 'template' && !sendTo) return;

    setSendLoading(true);
    setSendResult(null);

    try {
      const body = type === 'text'
        ? {
            to: sendTo,
            type: 'text',
            content: { text: sendText },
            sentBy: (user as { uid?: string })?.uid || 'admin',
          }
        : {
            to: sendTo,
            type: 'template',
            content: { templateName: 'hello_world', languageCode: 'en_US' },
            sentBy: (user as { uid?: string })?.uid || 'admin',
          };

      const res = await apiFetch('/api/whatsapp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      const data = await res.json();

      if (res.ok && data.success) {
        setSendResult({
          success: true,
          message: `تم الإرسال ✅ — Message ID: ${data.messageId}`,
        });
        setSendText('');
      } else {
        setSendResult({
          success: false,
          message: `فشل ❌ — ${data.error || 'خطأ غير معروف'}`,
        });
      }
    } catch (error) {
      setSendResult({
        success: false,
        message: `فشل ❌ — ${error instanceof Error ? error.message : 'خطأ في الاتصال'}`,
      });
    }

    setSendLoading(false);
  };

  // Copy to clipboard
  const handleCopy = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    setCopied(label);
    setTimeout(() => setCopied(null), 2000);
  };

  // Format timestamp
  const formatTime = (ts: { seconds: number } | undefined) => {
    if (!ts?.seconds) return '—';
    return new Date(ts.seconds * 1000).toLocaleString('ar-EG', {
      timeZone: 'Africa/Cairo',
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: '2-digit',
    });
  };

  // Message type display
  const getTypeDisplay = (type: string) => {
    const map: Record<string, string> = {
      text: 'نص',
      image: '📷 صورة',
      document: '📄 مستند',
      audio: '🎵 صوتي',
      video: '🎥 فيديو',
      location: '📍 موقع',
      template: '📋 قالب',
      interactive: '🔘 تفاعلي',
      reaction: '👍 ريأكشن',
    };
    return map[type] || type;
  };

  // Content preview
  const getContentPreview = (msg: RecentMessage) => {
    if (msg.content?.text) return msg.content.text.slice(0, 80);
    if (msg.content?.caption) return msg.content.caption.slice(0, 80);
    if (msg.content?.fileName) return msg.content.fileName;
    return '—';
  };

  if (userLoading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <Loader2 className="h-8 w-8 animate-spin" />
      </div>
    );
  }

  if (!user || (user as { role?: string }).role !== 'admin') {
    return null;
  }

  const WEBHOOK_URL = 'https://cveeez-dashboard.vercel.app/api/whatsapp/webhook';
  const VERIFY_TOKEN = 'cveeez_wh_2026';

  return (
    <div className="space-y-6" dir="rtl">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold">🔧 اختبار WhatsApp API</h1>
        <p className="text-muted-foreground mt-1">
          صفحة مؤقتة للتأكد من إعداد WhatsApp Cloud API
        </p>
      </div>

      {/* القسم 1 — حالة الاتصال */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            {status?.connected ? (
              <Wifi className="h-5 w-5 text-green-500" />
            ) : (
              <WifiOff className="h-5 w-5 text-red-500" />
            )}
            حالة الاتصال
          </CardTitle>
          <CardDescription>فحص الاتصال بـ WhatsApp Cloud API</CardDescription>
        </CardHeader>
        <CardContent>
          {statusLoading ? (
            <div className="flex items-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>جاري الفحص...</span>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground">Phone Number ID:</span>
                <code className="bg-muted px-2 py-0.5 rounded text-sm">
                  {status?.phoneNumberId || '—'}
                </code>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground">حالة الـ API:</span>
                {status?.connected ? (
                  <Badge variant="default" className="bg-green-500">
                    <CheckCircle2 className="h-3 w-3 ml-1" /> متصل
                  </Badge>
                ) : (
                  <Badge variant="destructive">
                    <XCircle className="h-3 w-3 ml-1" /> غير متصل
                  </Badge>
                )}
              </div>
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground">المحادثات:</span>
                <Badge variant="outline">{status?.conversationCount ?? 0}</Badge>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground">الرسائل:</span>
                <Badge variant="outline">{status?.messageCount ?? 0}</Badge>
              </div>
            </div>
          )}
          <Button
            variant="outline"
            size="sm"
            className="mt-4"
            onClick={fetchStatus}
            disabled={statusLoading}
          >
            <RefreshCw className={`h-4 w-4 ml-1 ${statusLoading ? 'animate-spin' : ''}`} />
            تحديث
          </Button>
        </CardContent>
      </Card>

      {/* القسم 2 — آخر 10 رسائل */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <MessageSquare className="h-5 w-5" />
            آخر الرسائل
          </CardTitle>
          <CardDescription>تحديث تلقائي (Real-time)</CardDescription>
        </CardHeader>
        <CardContent>
          {messages.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">
              <MessageSquare className="h-12 w-12 mx-auto mb-3 opacity-30" />
              <p>لم يتم استقبال أي رسائل بعد.</p>
              <p className="text-sm mt-1">تأكد من إعداد الـ Webhook في Meta Developer Console.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table className="min-w-[600px]">
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-right">الوقت</TableHead>
                    <TableHead className="text-right">الاتجاه</TableHead>
                    <TableHead className="text-right">الرقم</TableHead>
                    <TableHead className="text-right">الاسم</TableHead>
                    <TableHead className="text-right">النوع</TableHead>
                    <TableHead className="text-right">المحتوى</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {messages.map((msg) => (
                    <TableRow key={msg.id}>
                      <TableCell className="text-sm whitespace-nowrap">
                        {formatTime(msg.createdAt || msg.timestamp)}
                      </TableCell>
                      <TableCell>
                        <Badge variant={msg.direction === 'inbound' ? 'default' : 'secondary'}>
                          {msg.direction === 'inbound' ? '⬇️ وارد' : '⬆️ صادر'}
                        </Badge>
                      </TableCell>
                      <TableCell className="font-mono text-sm" dir="ltr">
                        {msg.from}
                      </TableCell>
                      <TableCell>{msg.metadata?.profileName || '—'}</TableCell>
                      <TableCell>{getTypeDisplay(msg.type)}</TableCell>
                      <TableCell className="max-w-[200px] truncate">
                        {getContentPreview(msg)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* القسم 3 — إرسال رسالة اختبار */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Send className="h-5 w-5" />
            إرسال رسالة اختبار
          </CardTitle>
          <CardDescription>اختبر إرسال رسائل عبر WhatsApp Cloud API</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <label className="text-sm font-medium">رقم المستلم (بصيغة دولية بدون +)</label>
              <Input
                placeholder="مثال: 201012345678"
                value={sendTo}
                onChange={(e) => setSendTo(e.target.value)}
                dir="ltr"
                className="font-mono"
              />
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium">نص الرسالة</label>
              <Textarea
                placeholder="اكتب رسالتك هنا..."
                value={sendText}
                onChange={(e) => setSendText(e.target.value)}
                rows={2}
              />
            </div>
          </div>

          <div className="flex gap-2">
            <Button
              onClick={() => handleSend('text')}
              disabled={sendLoading || !sendTo || !sendText}
            >
              {sendLoading ? (
                <Loader2 className="h-4 w-4 ml-1 animate-spin" />
              ) : (
                <Send className="h-4 w-4 ml-1" />
              )}
              إرسال نص
            </Button>
            <Button
              variant="outline"
              onClick={() => handleSend('template')}
              disabled={sendLoading || !sendTo}
            >
              {sendLoading ? (
                <Loader2 className="h-4 w-4 ml-1 animate-spin" />
              ) : (
                <MessageSquare className="h-4 w-4 ml-1" />
              )}
              إرسال hello_world template
            </Button>
          </div>

          {sendResult && (
            <div
              className={`p-3 rounded-lg text-sm ${
                sendResult.success
                  ? 'bg-green-500/10 text-green-700 dark:text-green-400 border border-green-500/20'
                  : 'bg-red-500/10 text-red-700 dark:text-red-400 border border-red-500/20'
              }`}
            >
              {sendResult.message}
            </div>
          )}
        </CardContent>
      </Card>

      {/* القسم 4 — إعداد الـ Webhook */}
      <Card>
        <CardHeader>
          <CardTitle>⚙️ إعداد الـ Webhook</CardTitle>
          <CardDescription>انسخ البيانات التالية لإعداد الـ Webhook في Meta Developer Console</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-3">
            <div className="flex items-center justify-between p-3 bg-muted rounded-lg">
              <div>
                <span className="text-sm text-muted-foreground block">Callback URL:</span>
                <code className="text-sm break-all" dir="ltr">{WEBHOOK_URL}</code>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => handleCopy(WEBHOOK_URL, 'url')}
              >
                <Copy className="h-4 w-4" />
                {copied === 'url' ? ' تم النسخ' : ''}
              </Button>
            </div>

            <div className="flex items-center justify-between p-3 bg-muted rounded-lg">
              <div>
                <span className="text-sm text-muted-foreground block">Verify Token:</span>
                <code className="text-sm" dir="ltr">{VERIFY_TOKEN}</code>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => handleCopy(VERIFY_TOKEN, 'token')}
              >
                <Copy className="h-4 w-4" />
                {copied === 'token' ? ' تم النسخ' : ''}
              </Button>
            </div>
          </div>

          <div className="p-4 border rounded-lg space-y-2">
            <h4 className="font-medium">خطوات الإعداد:</h4>
            <ol className="list-decimal list-inside space-y-1 text-sm text-muted-foreground">
              <li>افتح <strong>Meta Developer Console</strong> {'>'} WhatsApp {'>'} Configuration</li>
              <li>في قسم &quot;Webhook&quot; اضغط <strong>Edit</strong></li>
              <li>الصق الـ <strong>Callback URL</strong> و <strong>Verify Token</strong></li>
              <li>اضغط <strong>Verify and Save</strong></li>
              <li>بعد التحقق → تحت &quot;Webhook fields&quot; اضغط <strong>Manage</strong></li>
              <li>فعّل ✅ <strong>messages</strong></li>
              <li>اضغط <strong>Done</strong></li>
              <li>ابعت رسالة واتساب واتأكد إنها ظهرت في الجدول فوق ⬆️</li>
            </ol>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
