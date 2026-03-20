# خطة تطوير ميزات واتساب CVeeez — خطة تنفيذ شاملة ومفصلة

> **آخر تحديث:** يونيو 2025  
> **الحالة:** جاهز للتنفيذ — كل ميزة مكتملة بالكود الفعلي وأرقام الأسطر الدقيقة  
> **إجمالي الميزات:** 19 ميزة (ما عدا Location Request)  
> **الأولوية:** مرتبة من الأهم للأقل أهمية للمودريتور  
> **مصادر التوثيق:** Meta WhatsApp Cloud API v22.0 Official Docs + فحص فعلي للكود

---

## ⚠️ باغ موجود لازم يتصلح أول حاجة

**ملف:** `src/lib/whatsapp-firestore.ts` — سطر ~157  
**المشكلة:** `parseMessageContent()` في case `'interactive'` بيقرأ `button_reply` فقط — **مش بيقرأ `list_reply`**.  
لما عميل يختار من Interactive List، الرد بيتحفظ فاضي.

**الإصلاح — استبدال:**
```tsx
// قبل (سطر ~157):
case 'interactive':
  content.buttonReplyId = msg.interactive?.button_reply?.id;
  content.buttonReplyTitle = msg.interactive?.button_reply?.title;
  break;

// بعد:
case 'interactive':
  content.buttonReplyId = msg.interactive?.button_reply?.id || msg.interactive?.list_reply?.id;
  content.buttonReplyTitle = msg.interactive?.button_reply?.title || msg.interactive?.list_reply?.title;
  break;
```

---

## المرجع السريع — الملفات وأرقام الأسطر

| الملف | السطور المهمة | الدور |
|--------|--------------|-------|
| `src/components/whatsapp/chat-panel.tsx` | **~1370 سطر** | واجهة الشات الرئيسية |
| ↳ imports | سطر 1–55 | كل الـ imports |
| ↳ state variables | سطر 356–375 | كل states الـ ChatPanel |
| ↳ messages listener (onSnapshot) | سطر 418–475 | real-time + hasNewInbound detect |
| ↳ handleSend() | سطر 577–614 | إرسال رسالة نص |
| ↳ handleKeyDown | سطر 616 | Enter → send |
| ↳ Header Row 2 (action buttons) | سطر 953–1000 | Bot/Extract/Sparkles/ClientInfo |
| ↳ AI Suggestion Bar | سطر 1002–1030 | شريط اقتراح AI |
| ↳ message bubble rendering | سطر 1090–1145 | فقاعة الرسالة |
| ↳ Compose area + Floating toolbar | سطر 1150–1210 | شريط أدوات + textarea + send |
| `src/lib/whatsapp-api.ts` | **~270 سطر** | دوال WhatsApp Cloud API |
| ↳ callWhatsAppApi() | سطر 20–50 | Core fetch helper |
| ↳ sendTextMessage() | سطر 55–65 | إرسال نص |
| ↳ sendInteractiveButtons() | سطر 130–155 | أزرار تفاعلية |
| `src/app/api/whatsapp/send/route.ts` | **~120 سطر** | API route الإرسال |
| ↳ switch cases | سطر 40–92 | text/template/image/document/interactive |
| ↳ saveOutboundMessage | سطر 94–100 | حفظ بعد الإرسال |
| `src/lib/whatsapp-firestore.ts` | **~1000+ سطر** | Server-side Firestore ops |
| ↳ MessageContent interface | سطر 11–25 | الحقول المعرّفة |
| ↳ parseMessageContent() | سطر 121–175 | تحليل رسائل الـ webhook |
| `src/lib/types.ts` | سطر 1145–1260 | WhatsApp TypeScript types |
| `src/app/api/whatsapp/conversations/route.ts` | **~55 سطر** | GET + PATCH (markRead/assign/toggleAiPause) |
| `src/components/whatsapp/conversation-list.tsx` | **~300 سطر** | القائمة الجانبية + بحث |
| `src/app/dashboard/whatsapp/page.tsx` | **~400 سطر** | الصفحة الرئيسية + إعدادات |
| `src/ai/flows/whatsapp-ai.ts` | **~200 سطر** | extractClientInfo + generateAutoReply |

---

## الحزم المطلوب تثبيتها

```bash
npm install @emoji-mart/react @emoji-mart/data
```

> **ملحوظة:** باقي الميزات لا تحتاج حزم إضافية — كل شيء متاح في المشروع:
> - `lucide-react` (أيقونات — Smile, Reply, Search, ChevronUp, Tag, ArrowRightLeft, Hash, etc.)
> - `@radix-ui/*` (Dialog, Popover, Tabs, Sheet, etc.)
> - `shadcn/ui` 40+ component (Button, Badge, Input, Textarea, ScrollArea, Popover, Sheet, etc.)
> - `firebase/firestore` (client-side real-time — onSnapshot)
> - `firebase-admin/firestore` (server-side — getFirestore, Timestamp, FieldValue)

---

## قاعدة ذهبية: Service Window (نافذة الـ 24 ساعة)

**كل الميزات دي** (ما عدا Templates) محتاجة نافذة خدمة مفتوحة:
- Typing Indicator, Reactions, Reply, Lists, CTA buttons, Text, Image, Document, Interactive

**الكود الحالي بالفعل يتابع** `conversation.isInServiceWindow` (سطر 953 في chat-panel.tsx).  
**القاعدة:** كل زر جديد في الـ toolbar لازم يكون `disabled={!conversation.isInServiceWindow || sending}`

---

## ═══════════════════════════════════════════════════
## المرحلة 1: أساسيات تجربة المستخدم (الأعلى أولوية)
## ═══════════════════════════════════════════════════

---

### ميزة 1: Emoji Picker 😀
**الأولوية:** 🔴 عالية جداً  
**الصعوبة:** سهل  
**التأثير:** كل المودريتورز — يستخدموها في كل رسالة تقريباً

#### الوصف
إضافة زر إيموجي 😀 بجانب مربع الكتابة، يفتح لوحة إيموجي كاملة بالبحث والتصنيفات. الإيموجي يتدرج في مكان الكرسور.

#### الحزمة
```bash
npm install @emoji-mart/react @emoji-mart/data
```

#### التعديلات — ملف واحد فقط: `src/components/whatsapp/chat-panel.tsx`

**الخطوة 1 — إضافة imports (سطر ~3، بعد أول import):**
```tsx
import data from '@emoji-mart/data';
import Picker from '@emoji-mart/react';
```
**و إضافة `Smile` في imports من lucide-react (سطر 9-27):**
```tsx
// أضف Smile في سطر الـ imports من lucide-react:
import { Send, ArrowRight, /* ... الموجودين ... */, Smile } from 'lucide-react';
```

**الخطوة 2 — إضافة state (سطر ~370، بعد `lostReason`):**
```tsx
const [showEmojiPicker, setShowEmojiPicker] = useState(false);
const emojiPickerRef = useRef<HTMLDivElement>(null);
```

**الخطوة 3 — إضافة handler (سطر ~575، قبل `handleSend`):**
```tsx
// Emoji picker
const handleEmojiSelect = (emoji: { native: string }) => {
  const input = inputRef.current;
  if (!input) return;
  const start = input.selectionStart || 0;
  const end = input.selectionEnd || 0;
  const newText = text.slice(0, start) + emoji.native + text.slice(end);
  setText(newText);
  setShowEmojiPicker(false);
  setTimeout(() => {
    input.focus();
    input.setSelectionRange(start + emoji.native.length, start + emoji.native.length);
  }, 0);
};
```

**الخطوة 4 — إضافة click outside listener (سطر ~480، بعد messages useEffect):**
```tsx
// Close emoji picker on click outside
useEffect(() => {
  const handleClickOutside = (e: MouseEvent) => {
    if (emojiPickerRef.current && !emojiPickerRef.current.contains(e.target as Node)) {
      setShowEmojiPicker(false);
    }
  };
  if (showEmojiPicker) document.addEventListener('mousedown', handleClickOutside);
  return () => document.removeEventListener('mousedown', handleClickOutside);
}, [showEmojiPicker]);
```

**الخطوة 5 — إضافة زر الإيموجي في الـ Floating toolbar (سطر ~1165):**

الموقع الدقيق: داخل `<div className="flex items-center gap-0.5 bg-slate-100 ...">` — **بعد** `TemplateSendPicker` و**قبل** الـ separator الأول `<div className="w-px h-5 ...">`:
```tsx
<TemplateSendPicker onSendTemplate={handleSendTemplate} disabled={sending} />
{/* ─── Emoji Picker Button ─── */}
<div className="relative">
  <Button
    variant="ghost"
    size="icon"
    className="shrink-0 h-8 w-8 rounded-full text-amber-500 hover:text-amber-600 hover:bg-amber-100 dark:hover:bg-amber-900/30"
    onClick={() => setShowEmojiPicker(!showEmojiPicker)}
    disabled={sending}
    title="إيموجي"
  >
    <Smile className="h-4 w-4" />
  </Button>
  {showEmojiPicker && (
    <div
      ref={emojiPickerRef}
      className="absolute bottom-full mb-2 right-0 z-50"
    >
      <Picker
        data={data}
        onEmojiSelect={handleEmojiSelect}
        theme="light"
        locale="ar"
        previewPosition="none"
        skinTonePosition="search"
        maxFrequentRows={2}
        set="native"
      />
    </div>
  )}
</div>
{/* ─── end Emoji Picker ─── */}
<div className="w-px h-5 bg-slate-300 dark:bg-slate-600" />
```

#### قائمة التحقق
- [ ] يفتح ويغلق بالضغط
- [ ] يغلق عند الضغط خارجه
- [ ] يُدرج الإيموجي في مكان الكرسور الحالي
- [ ] يشتغل في الـ dark mode
- [ ] لا يحجب الرسائل/الشريط

---

### ميزة 2: الردود السريعة (Canned Replies) 💬
**الأولوية:** 🔴 عالية جداً  
**الصعوبة:** سهل  
**التأثير:** يوفر 70%+ من وقت الكتابة للرسائل المتكررة

#### الوصف
مكتبة رسائل جاهزة (Quick Replies) يقدر المودريتور يختار منها بضغطة واحدة. تشمل: تحيات، ردود أسعار، طلب بيانات، متابعة. الأدمن يقدر يضيف/يعدل/يحذف ردود. كمان اختصار `/` في مربع الكتابة يفتح autocomplete.

#### Firestore Collection
```
whatsapp_settings/quick_replies (document)
{
  replies: [
    {
      id: string,            // crypto.randomUUID() أو nanoid
      title: string,         // "تحية أولى"
      text: string,          // "مرحباً 👋 أهلاً بيك في CVeeez!..."
      category: string,      // "تحيات" | "أسعار" | "متابعة" | "عام"
      shortcut: string,      // "/hi"
      createdBy: string,     // userId
      createdAt: Timestamp,
    }
  ]
}
```

#### الملفات الجديدة المطلوبة

**ملف 1: `src/components/whatsapp/quick-replies.tsx` (جديد)**
```tsx
'use client';

import { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { MessageSquareText, Search, Send } from 'lucide-react';

interface QuickReply {
  id: string;
  title: string;
  text: string;
  category: string;
  shortcut: string;
}

interface QuickRepliesProps {
  onSelect: (text: string) => void;
  onSend: (text: string) => void;
  disabled?: boolean;
}

const CATEGORIES = ['الكل', 'تحيات', 'أسعار', 'متابعة', 'عام'];

export function QuickReplies({ onSelect, onSend, disabled }: QuickRepliesProps) {
  const [replies, setReplies] = useState<QuickReply[]>([]);
  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState('الكل');
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (open) {
      fetch('/api/whatsapp/quick-replies')
        .then(r => r.json())
        .then(data => {
          if (data.replies) setReplies(data.replies);
        })
        .catch(() => {});
    }
  }, [open]);

  const filtered = replies.filter(r => {
    const matchCategory = activeCategory === 'الكل' || r.category === activeCategory;
    const matchSearch = !search ||
      r.title.toLowerCase().includes(search.toLowerCase()) ||
      r.text.toLowerCase().includes(search.toLowerCase()) ||
      r.shortcut.toLowerCase().includes(search.toLowerCase());
    return matchCategory && matchSearch;
  });

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="shrink-0 h-8 w-8 rounded-full text-blue-500 hover:text-blue-600 hover:bg-blue-100 dark:hover:bg-blue-900/30"
          disabled={disabled}
          title="ردود سريعة"
        >
          <MessageSquareText className="h-4 w-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-80 p-0" align="start" side="top">
        <div className="p-2 border-b">
          <div className="relative">
            <Search className="absolute right-2 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              placeholder="بحث بالعنوان أو الاختصار..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="pr-8 h-8 text-sm"
            />
          </div>
          <div className="flex gap-1 mt-2 flex-wrap">
            {CATEGORIES.map(cat => (
              <Badge
                key={cat}
                variant={activeCategory === cat ? 'default' : 'outline'}
                className="cursor-pointer text-[10px] h-5"
                onClick={() => setActiveCategory(cat)}
              >
                {cat}
              </Badge>
            ))}
          </div>
        </div>
        <ScrollArea className="max-h-60">
          {filtered.length === 0 ? (
            <p className="text-xs text-muted-foreground text-center py-4">لا توجد ردود</p>
          ) : (
            <div className="p-1">
              {filtered.map(reply => (
                <div
                  key={reply.id}
                  className="flex items-start gap-2 p-2 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer group"
                  onClick={() => { onSelect(reply.text); setOpen(false); }}
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-medium">{reply.title}</span>
                      <code className="text-[10px] text-muted-foreground bg-slate-100 dark:bg-slate-800 px-1 rounded">
                        {reply.shortcut}
                      </code>
                    </div>
                    <p className="text-[11px] text-muted-foreground truncate mt-0.5">{reply.text}</p>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 opacity-0 group-hover:opacity-100 shrink-0"
                    onClick={(e) => { e.stopPropagation(); onSend(reply.text); setOpen(false); }}
                    title="إرسال مباشر"
                  >
                    <Send className="h-3 w-3" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </ScrollArea>
      </PopoverContent>
    </Popover>
  );
}
```

**ملف 2: `src/app/api/whatsapp/quick-replies/route.ts` (جديد)**
```tsx
import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

// إعادة استخدام نفس pattern الموجود في routes التانية
if (!getApps().length) {
  initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY!)) });
}
const db = getFirestore();

export async function GET() {
  try {
    const doc = await db.doc('whatsapp_settings/quick_replies').get();
    const data = doc.data();
    return NextResponse.json({ replies: data?.replies || [] });
  } catch (error) {
    console.error('Get quick replies error:', error);
    return NextResponse.json({ error: 'فشل جلب الردود' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { replies } = body;
    if (!Array.isArray(replies)) {
      return NextResponse.json({ error: 'replies must be an array' }, { status: 400 });
    }
    await db.doc('whatsapp_settings/quick_replies').set({ replies }, { merge: true });
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Save quick replies error:', error);
    return NextResponse.json({ error: 'فشل حفظ الردود' }, { status: 500 });
  }
}
```

#### التعديلات على ملفات موجودة

**ملف: `src/components/whatsapp/chat-panel.tsx`**

1. **إضافة import (سطر ~37، بعد import ClientInfoPanel):**
```tsx
import { QuickReplies } from './quick-replies';
```

2. **إضافة الزر في Floating toolbar (سطر ~1165، بعد Emoji Picker وقبل Paperclip separator):**
```tsx
<QuickReplies
  onSelect={(t) => setText(t)}
  onSend={(t) => handleSend(t)}
  disabled={sending}
/>
```

3. **اختصار `/` في مربع الكتابة — في onChange الـ textarea (سطر ~1200):**
> **ملاحظة:** هذا اختياري ويمكن تنفيذه في ميزة 17 (اختصارات كيبورد). الـ Popover كافي كنقطة بداية.

#### الردود الافتراضية — تُحفظ في Firestore عند أول تشغيل
```json
[
  { "id": "1", "title": "تحية أولى", "text": "مرحباً 👋 أهلاً بيك في CVeeez! كيف أقدر أساعدك؟", "category": "تحيات", "shortcut": "/hi" },
  { "id": "2", "title": "الأسعار", "text": "أسعارنا تبدأ من 100 جنيه للسيرة الذاتية البسيطة. حسب نوع الخدمة:\n• ATS CV: 150-300 ج\n• Standard CV: 100-250 ج\n• LinkedIn Profile: 200-400 ج\n• تقديم 1000 وظيفة: 400-600 ج\nحابب تعرف تفاصيل أكتر عن خدمة معينة؟", "category": "أسعار", "shortcut": "/prices" },
  { "id": "3", "title": "طلب بيانات", "text": "عشان نبدأ في السيرة الذاتية محتاجين منك:\n1️⃣ الاسم بالكامل\n2️⃣ المسمى الوظيفي\n3️⃣ الخبرات العملية\n4️⃣ المؤهل الدراسي\n5️⃣ المهارات\n6️⃣ رقم الموبايل والإيميل\nممكن تبعتهم في رسالة واحدة أو ملف 📄", "category": "عام", "shortcut": "/data" },
  { "id": "4", "title": "متابعة", "text": "أهلاً! 👋 بنتابع معاك — هل مازلت مهتم بخدمة السيرة الذاتية؟", "category": "متابعة", "shortcut": "/follow" },
  { "id": "5", "title": "تم الانتهاء", "text": "تم الانتهاء من السيرة الذاتية ✅ هنبعتهالك دلوقتي.", "category": "عام", "shortcut": "/done" },
  { "id": "6", "title": "شكراً", "text": "شكراً لثقتك في CVeeez! 🙏 لو احتجت أي حاجة تانية تواصل معانا.", "category": "عام", "shortcut": "/thanks" }
]
```

#### قائمة التحقق
- [ ] عرض الردود في Popover
- [ ] بحث بالنص أو الاختصار
- [ ] فلتر بالفئات
- [ ] ضغطة واحدة تملأ الحقل
- [ ] زر إرسال مباشر يعمل
- [ ] الأدمن يقدر يضيف/يعدل/يحذف (عبر API)

---

### ميزة 3: الرد على رسالة معينة (Quote Reply) ↩️
**الأولوية:** 🔴 عالية جداً  
**الصعوبة:** متوسط  
**التأثير:** ميزة أساسية في أي شات — تربط الرد بالسياق

#### الوصف
المودريتور يقدر يعمل "رد" على رسالة معينة من العميل. الرد يظهر في فقاعة مقتبسة زي الواتس العادي. **مدعوم رسمياً من WhatsApp Cloud API.**

#### WhatsApp API — Contextual Reply (من التوثيق الرسمي)
**المصدر:** `developers.facebook.com/documentation/business-messaging/whatsapp/messages/contextual-replies`

```json
POST /{PHONE_NUMBER_ID}/messages
{
  "messaging_product": "whatsapp",
  "recipient_type": "individual",
  "to": "+201012345678",
  "context": {
    "message_id": "wamid.HBgLMTY0NjcwN..."
  },
  "type": "text",
  "text": {
    "body": "نص الرد"
  }
}
```

**حدود مهمة:**
- يعمل مع **كل** أنواع الرسائل (text, image, document, audio, interactive) — فقط أضف `context` block
- **لا يعمل** مع reaction messages — لا تقدر تبعت reaction كـ contextual reply
- **لا يعمل** مع template messages
- الفقاعة المقتبسة **لا تظهر** لو الرسالة الأصلية أقدم من 30 يوم أو محذوفة
- **لا تظهر** لو رديت بـ audio/image/video والعميل على KaiOS

#### التعديلات المطلوبة

**ملف 1: `src/lib/whatsapp-api.ts` — سطر 55 (تعديل `sendTextMessage`)**

استبدال الدالة الحالية:
```tsx
// قبل:
export async function sendTextMessage(to: string, text: string): Promise<string> {
  const data = await callWhatsAppApi(`${getPhoneNumberId()}/messages`, 'POST', {
    messaging_product: 'whatsapp',
    to,
    type: 'text',
    text: { body: text },
  });
  return data.messages?.[0]?.id || '';
}

// بعد:
export async function sendTextMessage(
  to: string,
  text: string,
  replyToMessageId?: string
): Promise<string> {
  const payload: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'text',
    text: { body: text },
  };
  if (replyToMessageId) {
    payload.context = { message_id: replyToMessageId };
  }
  const data = await callWhatsAppApi(`${getPhoneNumberId()}/messages`, 'POST', payload);
  return data.messages?.[0]?.id || '';
}
```

> **نفس التعديل** لـ `sendImageMessage`, `sendDocumentMessage`, `sendInteractiveButtons` — إضافة `replyToMessageId?: string` parameter وإضافة `context` block لو موجود.

**ملف 2: `src/lib/whatsapp-firestore.ts` — سطر 11-25 (تعديل `MessageContent` interface)**
```tsx
// أضف الحقول دي في نهاية الـ interface:
  replyToMessageId?: string;   // wamid الرسالة الأصلية
  replyToPreview?: string;     // نص أو وصف الرسالة الأصلية
  replyToDirection?: string;   // 'inbound' | 'outbound'
```

**ملف 3: `src/lib/whatsapp-firestore.ts` — سطر ~175 (بعد switch في `parseMessageContent`)**
```tsx
// أضف قبل الـ return:
// حفظ context من رسائل العميل (لما عميل يرد على رسالة)
if (msg.context?.id) {
  content.replyToMessageId = msg.context.id;
}
```

**ملف 4: `src/app/api/whatsapp/send/route.ts` — سطر 17 (تعديل body destructuring)**
```tsx
// قبل:
const { to, type, content, sentBy } = body;
// بعد:
const { to, type, content, sentBy, replyToMessageId } = body;
```
**وفي case 'text' — سطر ~44:**
```tsx
// قبل:
waMessageId = await sendTextMessage(to, content.text);
// بعد:
waMessageId = await sendTextMessage(to, content.text, replyToMessageId);
```

**ملف 5: `src/components/whatsapp/chat-panel.tsx`**

**5a. إضافة `Reply` في imports من lucide-react (سطر 9):**
```tsx
import { Send, ArrowRight, /* ... */, Reply } from 'lucide-react';
```

**5b. إضافة state (سطر ~370):**
```tsx
const [replyingTo, setReplyingTo] = useState<MessageItem | null>(null);
```

**5c. تعديل handleSend لتمرير `replyToMessageId` (سطر ~585):**
```tsx
body: JSON.stringify({
  to: phoneDigits,
  type: 'text',
  content: { text: trimmed },
  sentBy: userId,
  replyToMessageId: replyingTo?.id || undefined,
}),
```
**وبعد `if (res.ok)` — إضافة:**
```tsx
setReplyingTo(null);
```

**5d. تعديل message bubble لإضافة `group` class و`data-msg-id` وزر الرد (سطر ~1090):**

استبدال الـ message `<div>` الخارجي:
```tsx
// قبل:
<div
  key={msg.id}
  className={cn(
    'flex mb-1 items-end gap-1.5',
    msg.direction === 'inbound' ? 'justify-start' : 'justify-end'
  )}
>

// بعد:
<div
  key={msg.id}
  data-msg-id={msg.id}
  className={cn(
    'flex mb-1 items-end gap-1.5 group relative',
    msg.direction === 'inbound' ? 'justify-start' : 'justify-end'
  )}
>
```

**5e. إضافة زر "رد" — بعد فقاعة الرسالة وقبل `</div>` الإغلاق (سطر ~1140):**
```tsx
{/* Reply button — يظهر عند hover */}
<button
  onClick={() => setReplyingTo(msg)}
  className="opacity-0 group-hover:opacity-100 transition-opacity absolute -top-1 ltr:right-2 rtl:left-2 bg-white dark:bg-slate-800 rounded-full shadow-md p-1 hover:bg-slate-100 dark:hover:bg-slate-700 z-10"
  title="رد على هذه الرسالة"
>
  <Reply className="h-3 w-3 text-slate-500" />
</button>
```

**5f. إضافة فقاعة اقتباس داخل bubble (قبل `<MessageContent msg={msg} />`):**
```tsx
{msg.content.replyToMessageId && (
  <div
    className="bg-black/5 dark:bg-white/5 rounded px-2 py-1 mb-1 border-r-2 border-emerald-500 text-[11px] cursor-pointer hover:bg-black/10"
    onClick={() => {
      const el = document.querySelector(`[data-msg-id="${msg.content.replyToMessageId}"]`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }}
  >
    <span className="font-medium text-emerald-600 dark:text-emerald-400">
      {msg.content.replyToDirection === 'inbound' ? conversation.clientName : 'أنت'}
    </span>
    <p className="truncate text-muted-foreground">{msg.content.replyToPreview || '...'}</p>
  </div>
)}
```

**5g. إضافة شريط "الرد على..." فوق مربع الكتابة (قبل `{/* Floating toolbar */}` — سطر ~1152):**
```tsx
{replyingTo && (
  <div className="flex items-center gap-2 px-3 py-2 border-b bg-emerald-50/50 dark:bg-emerald-900/10 animate-in slide-in-from-bottom-2">
    <div className="w-1 h-8 bg-emerald-500 rounded-full shrink-0" />
    <div className="flex-1 min-w-0">
      <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
        {replyingTo.direction === 'inbound' ? conversation.clientName : 'أنت'}
      </span>
      <p className="text-xs text-muted-foreground truncate">
        {replyingTo.content.text || replyingTo.content.caption || (replyingTo.type === 'image' ? '📷 صورة' : replyingTo.type === 'document' ? '📄 مستند' : replyingTo.type === 'audio' ? '🎤 رسالة صوتية' : '...')}
      </p>
    </div>
    <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0" onClick={() => setReplyingTo(null)}>
      <X className="h-3 w-3" />
    </Button>
  </div>
)}
```

#### قائمة التحقق
- [ ] زر الرد يظهر على hover فوق كل رسالة
- [ ] شريط "الرد على..." يظهر فوق حقل الكتابة
- [ ] الضغط على X يلغي الرد
- [ ] الرسالة المرسلة تتضمن `context.message_id` في الـ API call
- [ ] ردود العميل تظهر بفقاعة مقتبسة (العميل اللي بيرد على رسالتنا)
- [ ] الضغط على الفقاعة المقتبسة يعمل scroll للرسالة الأصلية
- [ ] يشتغل مع كل أنواع الرسائل (نص، صورة، مستند)

---

### ميزة 4: Reaction بإيموجي 👍❤️😂
**الأولوية:** 🔴 عالية  
**الصعوبة:** سهل  
**التأثير:** تفاعل سريع بدون كتابة

#### الوصف
المودريتور يقدر يعمل Reaction على أي رسالة واردة بإيموجي. الكود الحالي **بالفعل يستقبل** reactions من العميل ويعرضها (case 'reaction' في MessageContent + parseMessageContent) — محتاج فقط إضافة **إرسال** reactions من الداشبورد.

#### WhatsApp API — Reaction (من التوثيق الرسمي)
**المصدر:** `developers.facebook.com/documentation/business-messaging/whatsapp/messages/reaction-messages`

```json
POST /{PHONE_NUMBER_ID}/messages
{
  "messaging_product": "whatsapp",
  "recipient_type": "individual",
  "to": "+201012345678",
  "type": "reaction",
  "reaction": {
    "message_id": "wamid.HBgLMTY0NjcwN...",
    "emoji": "👍"
  }
}
```

**حدود مهمة:**
- **إزالة reaction:** أرسل `emoji: ""` (string فاضي)
- **الرسالة الأصلية لازم تكون أقل من 30 يوم** — لو أقدم يرجع error code `131009`
- **Webhook:** Reactions بتولّد `sent` status فقط — **مفيش** `delivered` أو `read` status
- يدعم Unicode emoji أو Unicode escapes (مثلاً `"\uD83D\uDE00"`)

#### التعديلات المطلوبة

**ملف 1: `src/lib/whatsapp-api.ts` — بعد `sendInteractiveButtons` (سطر ~155)**
```tsx
// ====== Reactions ======

export async function sendReaction(
  to: string,
  messageId: string,
  emoji: string  // "👍" أو "" لإزالة الـ reaction
): Promise<string> {
  const data = await callWhatsAppApi(`${getPhoneNumberId()}/messages`, 'POST', {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'reaction',
    reaction: { message_id: messageId, emoji },
  });
  return data.messages?.[0]?.id || '';
}
```

**ملف 2: `src/app/api/whatsapp/send/route.ts` — إضافة case قبل `default:` (سطر ~92)**
```tsx
case 'reaction':
  if (!content?.messageId || content?.emoji === undefined) {
    return NextResponse.json(
      { error: 'messageId و emoji مطلوبان لإرسال reaction' },
      { status: 400 }
    );
  }
  waMessageId = await sendReaction(to, content.messageId, content.emoji);
  break;
```
**و إضافة `sendReaction` في الـ imports (سطر 2-5):**
```tsx
import {
  sendTextMessage,
  sendTemplateMessage,
  sendImageMessage,
  sendDocumentMessage,
  sendInteractiveButtons,
  sendReaction,  // ← أضف
} from '@/lib/whatsapp-api';
```

**ملف 3: `src/components/whatsapp/chat-panel.tsx`**

**3a. إضافة handler (سطر ~575):**
```tsx
const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];

const handleSendReaction = async (messageId: string, emoji: string) => {
  if (!conversation) return;
  const phoneDigits = conversation.clientPhone.replace(/\+/g, '');
  try {
    await fetch('/api/whatsapp/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        to: phoneDigits,
        type: 'reaction',
        content: { messageId, emoji },
        sentBy: userId,
      }),
    });
  } catch (error) {
    console.error('Reaction error:', error);
  }
};
```

**3b. إضافة Quick Reaction Bar على كل رسالة واردة (داخل message loop — سطر ~1090):**

أضف داخل الـ `<div key={msg.id} data-msg-id={msg.id} className="... group relative">` — بعد فقاعة الرسالة:
```tsx
{/* Quick Reactions — visible on hover for inbound messages */}
{msg.direction === 'inbound' && msg.type !== 'reaction' && (
  <div className="absolute -bottom-3 left-10 opacity-0 group-hover:opacity-100 transition-opacity z-10 flex gap-0.5 bg-white dark:bg-slate-800 rounded-full shadow-lg border px-1 py-0.5">
    {QUICK_REACTIONS.map((emoji) => (
      <button
        key={emoji}
        onClick={() => handleSendReaction(msg.id, emoji)}
        className="hover:scale-125 transition-transform text-sm px-0.5 rounded hover:bg-slate-100 dark:hover:bg-slate-700"
        title={`React with ${emoji}`}
      >
        {emoji}
      </button>
    ))}
  </div>
)}
```

> **ملاحظة:** Reactions من العميل بالفعل بتظهر في الداشبورد — الكود الحالي فيه `case 'reaction': return <p className="text-2xl">{msg.content.reactionEmoji || msg.content.text || '👍'}</p>;` في `MessageContent`.

#### قائمة التحقق
- [ ] شريط الريأكشن يظهر عند hover على رسالة واردة
- [ ] الضغط على إيموجي يبعت reaction عبر الـ API
- [ ] العميل يشوف الريأكشن على الواتس بتاعه
- [ ] ريأكشن العميل يظهر في الداشبورد (بالفعل شغال)
- [ ] مفيش reaction على reactions (type check)

---

### ميزة 5: ملاحظات داخلية 📝
**الأولوية:** 🔴 عالية  
**الصعوبة:** سهل  
**التأثير:** تواصل بين المودريتورز بدون إزعاج العميل

#### الوصف
المودريتور يكتب ملاحظة خاصة على المحادثة (مش بتتبعت للعميل). باقي الفريق يشوفها. مفيدة جداً لما مودريتور يسلم لآخر أو لتوثيق معلومات مهمة.

#### Firestore Schema
```
whatsapp_conversations/{conversationId}/notes (subcollection)
{
  id: string,
  text: string,
  createdBy: string,       // userId
  createdByName: string,   // اسم المودريتور
  createdAt: Timestamp,
  isPinned: boolean,       // false by default
}
```

#### الملفات الجديدة

**ملف 1: `src/components/whatsapp/internal-notes.tsx` (جديد)**
```tsx
'use client';

import { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { StickyNote, Trash2, Loader2, Pin } from 'lucide-react';

interface Note {
  id: string;
  text: string;
  createdBy: string;
  createdByName: string;
  createdAt: { _seconds: number };
  isPinned: boolean;
}

interface InternalNotesProps {
  conversationId: string;
  userId: string;
  userName?: string;
}

export function InternalNotes({ conversationId, userId, userName }: InternalNotesProps) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [newNote, setNewNote] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(false);

  const loadNotes = async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/whatsapp/notes?conversationId=${conversationId}`);
      const data = await res.json();
      if (data.notes) setNotes(data.notes);
    } catch {}
    setLoading(false);
  };

  useEffect(() => {
    if (open && conversationId) loadNotes();
  }, [open, conversationId]);

  const handleAdd = async () => {
    if (!newNote.trim()) return;
    setSaving(true);
    try {
      await fetch('/api/whatsapp/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId,
          text: newNote.trim(),
          createdBy: userId,
          createdByName: userName || 'مودريتور',
        }),
      });
      setNewNote('');
      await loadNotes();
    } catch {}
    setSaving(false);
  };

  const handleDelete = async (noteId: string) => {
    try {
      await fetch('/api/whatsapp/notes', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId, noteId }),
      });
      setNotes(prev => prev.filter(n => n.id !== noteId));
    } catch {}
  };

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 text-amber-600 dark:text-amber-400"
          title="ملاحظات داخلية"
        >
          <StickyNote className="h-3.5 w-3.5" />
        </Button>
      </SheetTrigger>
      <SheetContent side="left" className="w-80 sm:w-96">
        <SheetHeader>
          <SheetTitle>📝 ملاحظات داخلية</SheetTitle>
        </SheetHeader>
        <div className="mt-4 space-y-3">
          {/* Add note */}
          <div className="space-y-2">
            <Textarea
              placeholder="أكتب ملاحظة للفريق..."
              value={newNote}
              onChange={e => setNewNote(e.target.value)}
              rows={2}
              className="resize-none text-sm"
            />
            <Button
              size="sm"
              className="w-full"
              onClick={handleAdd}
              disabled={!newNote.trim() || saving}
            >
              {saving ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : null}
              إضافة ملاحظة
            </Button>
          </div>
          {/* Notes list */}
          <ScrollArea className="h-[calc(100vh-200px)]">
            {loading ? (
              <div className="flex justify-center py-8">
                <Loader2 className="h-4 w-4 animate-spin" />
              </div>
            ) : notes.length === 0 ? (
              <p className="text-xs text-muted-foreground text-center py-8">لا توجد ملاحظات بعد</p>
            ) : (
              <div className="space-y-2">
                {notes.map(note => (
                  <div
                    key={note.id}
                    className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg p-3 text-sm"
                  >
                    <p className="whitespace-pre-wrap text-slate-800 dark:text-slate-200">{note.text}</p>
                    <div className="flex items-center justify-between mt-2 text-[10px] text-muted-foreground">
                      <span>{note.createdByName} — {new Date(note.createdAt._seconds * 1000).toLocaleDateString('ar-EG', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                      {note.createdBy === userId && (
                        <button onClick={() => handleDelete(note.id)} className="text-red-400 hover:text-red-600">
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </ScrollArea>
        </div>
      </SheetContent>
    </Sheet>
  );
}
```

**ملف 2: `src/app/api/whatsapp/notes/route.ts` (جديد)**
```tsx
import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

if (!getApps().length) {
  initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY!)) });
}
const db = getFirestore();

export async function GET(request: NextRequest) {
  const conversationId = request.nextUrl.searchParams.get('conversationId');
  if (!conversationId) {
    return NextResponse.json({ error: 'conversationId مطلوب' }, { status: 400 });
  }
  try {
    const snapshot = await db
      .collection(`whatsapp_conversations/${conversationId}/notes`)
      .orderBy('createdAt', 'desc')
      .limit(50)
      .get();
    const notes = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    return NextResponse.json({ notes });
  } catch (error) {
    console.error('Get notes error:', error);
    return NextResponse.json({ error: 'فشل جلب الملاحظات' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const { conversationId, text, createdBy, createdByName } = await request.json();
    if (!conversationId || !text || !createdBy) {
      return NextResponse.json({ error: 'الحقول المطلوبة ناقصة' }, { status: 400 });
    }
    const ref = await db.collection(`whatsapp_conversations/${conversationId}/notes`).add({
      text,
      createdBy,
      createdByName: createdByName || 'مودريتور',
      createdAt: Timestamp.now(),
      isPinned: false,
    });
    return NextResponse.json({ success: true, id: ref.id });
  } catch (error) {
    console.error('Add note error:', error);
    return NextResponse.json({ error: 'فشل إضافة الملاحظة' }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const { conversationId, noteId } = await request.json();
    if (!conversationId || !noteId) {
      return NextResponse.json({ error: 'conversationId و noteId مطلوبان' }, { status: 400 });
    }
    await db.doc(`whatsapp_conversations/${conversationId}/notes/${noteId}`).delete();
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Delete note error:', error);
    return NextResponse.json({ error: 'فشل حذف الملاحظة' }, { status: 500 });
  }
}
```

#### التعديلات على ملفات موجودة

**ملف: `src/components/whatsapp/chat-panel.tsx`**

1. **إضافة import (سطر ~37):**
```tsx
import { InternalNotes } from './internal-notes';
```

2. **إضافة زر في Row 2 — بعد `<ClientInfoPanel>` (سطر ~1000):**
```tsx
<InternalNotes conversationId={conversation.id} userId={userId} />
```

#### قائمة التحقق
- [ ] إضافة ملاحظة وحفظها في Firestore
- [ ] ظهور الملاحظات لمودريتور آخر يفتح نفس المحادثة
- [ ] حذف الملاحظة (المالك فقط)
- [ ] الملاحظات **لا تتبعت** للعميل أبداً
- [ ] Sheet يفتح ويغلق بشكل سليم

---

### ميزة 6: بحث في الرسائل 🔍
**الأولوية:** 🟠 عالية  
**الصعوبة:** متوسط  
**التأثير:** إيجاد رسائل قديمة في محادثات طويلة

#### الوصف
بحث نصي داخل المحادثة الحالية. يظهر النتائج مع تمييز (highlight) والانتقال للرسالة. البحث يشتغل client-side على الرسائل المحملة بالفعل في الـ state.

#### التعديلات — ملف واحد فقط: `src/components/whatsapp/chat-panel.tsx`

**الخطوة 1 — إضافة `Search, ChevronUp` في imports من lucide-react (سطر 9):**
```tsx
import { Send, ArrowRight, /* ... الموجودين ... */, Search, ChevronUp } from 'lucide-react';
```
> **ملاحظة:** `ChevronDown` و `X` بالفعل مستوردين.

**الخطوة 2 — إضافة states (سطر ~370):**
```tsx
const [searchOpen, setSearchOpen] = useState(false);
const [searchQuery, setSearchQuery] = useState('');
const [searchResults, setSearchResults] = useState<MessageItem[]>([]);
const [activeResultIdx, setActiveResultIdx] = useState(0);
```

**الخطوة 3 — إضافة زر بحث في Row 2 (سطر ~980، قبل `<ClientInfoPanel>`):**
```tsx
<Button
  variant="ghost"
  size="icon"
  className="h-7 w-7"
  onClick={() => setSearchOpen(!searchOpen)}
  title="بحث في الرسائل"
>
  <Search className="h-3.5 w-3.5" />
</Button>
```

**الخطوة 4 — شريط البحث (بعد `{/* AI Suggestion Bar */}` — سطر ~1035، وقبل الـ ScrollArea):**
```tsx
{/* Message Search Bar */}
{searchOpen && (
  <div className="flex items-center gap-2 px-3 py-2 border-b bg-slate-50 dark:bg-slate-900 shrink-0 animate-in slide-in-from-top-2">
    <Search className="h-4 w-4 text-muted-foreground shrink-0" />
    <input
      type="text"
      placeholder="بحث في الرسائل..."
      value={searchQuery}
      onChange={(e) => {
        const q = e.target.value;
        setSearchQuery(q);
        if (!q.trim()) {
          setSearchResults([]);
          setActiveResultIdx(0);
          return;
        }
        const lower = q.toLowerCase();
        const results = messages.filter(m =>
          m.content.text?.toLowerCase().includes(lower) ||
          m.content.caption?.toLowerCase().includes(lower) ||
          m.content.fileName?.toLowerCase().includes(lower)
        );
        setSearchResults(results);
        setActiveResultIdx(0);
      }}
      autoFocus
      className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
    />
    {searchQuery && (
      <span className="text-[10px] text-muted-foreground whitespace-nowrap">
        {searchResults.length > 0 ? `${activeResultIdx + 1}/${searchResults.length}` : '0 نتائج'}
      </span>
    )}
    <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0"
      disabled={searchResults.length === 0}
      onClick={() => setActiveResultIdx(Math.max(0, activeResultIdx - 1))}>
      <ChevronUp className="h-3 w-3" />
    </Button>
    <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0"
      disabled={searchResults.length === 0}
      onClick={() => setActiveResultIdx(Math.min(searchResults.length - 1, activeResultIdx + 1))}>
      <ChevronDown className="h-3 w-3" />
    </Button>
    <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0"
      onClick={() => { setSearchOpen(false); setSearchQuery(''); setSearchResults([]); setActiveResultIdx(0); }}>
      <X className="h-3 w-3" />
    </Button>
  </div>
)}
```

**الخطوة 5 — Auto-scroll للنتيجة (useEffect بعد الـ states — سطر ~480):**
```tsx
// Search: auto-scroll to active result
useEffect(() => {
  if (searchResults.length > 0 && searchResults[activeResultIdx]) {
    const targetId = searchResults[activeResultIdx].id;
    const el = document.querySelector(`[data-msg-id="${CSS.escape(targetId)}"]`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}, [activeResultIdx, searchResults]);
```

**الخطوة 6 — تمييز الرسالة (تعديل message bubble className — سطر ~1115):**

في فقاعة الرسالة `<div className={cn('rounded-lg px-3 py-1.5 ...')}>`:
```tsx
// أضف بعد الـ dark mode classes:
searchResults.some(r => r.id === msg.id) && 'ring-2 ring-amber-400/50',
searchResults[activeResultIdx]?.id === msg.id && 'ring-2 ring-amber-500 bg-amber-50/30 dark:bg-amber-900/20',
```

> **تذكير:** `data-msg-id={msg.id}` لازم يكون موجود على الـ wrapper div (تم إضافته في ميزة 3).

#### قائمة التحقق
- [ ] بحث يفلتر الرسائل بالنص والعنوان والوصف
- [ ] نتائج البحث مميزة بحلقة ذهبية (ring)
- [ ] النتيجة الحالية لها highlight أقوى
- [ ] التنقل بين النتائج (ChevronUp/Down) يعمل
- [ ] Auto-scroll للنتيجة الحالية
- [ ] إغلاق البحث يمسح كل الـ state
- [ ] Ctrl+K يفتح البحث (يتنفذ في ميزة 17)

---

## ═══════════════════════════════════════════════════
## المرحلة 2: ميزات WhatsApp API رسمية
## ═══════════════════════════════════════════════════

---

### ميزة 7: Typing Indicator ⌨️
**الأولوية:** 🟠 عالية  
**الصعوبة:** سهل  
**التأثير:** العميل يعرف إن المودريتور شاف الرسالة وبيكتب

#### الوصف
لما المودريتور يبدأ يكتب رد، الواتس يعرض "جاري الكتابة..." للعميل.

#### WhatsApp API — Typing Indicator (من التوثيق الرسمي)
**المصدر:** `developers.facebook.com/docs/whatsapp/cloud-api/typing-indicators`

```bash
curl 'https://graph.facebook.com/v25.0/{PHONE_NUMBER_ID}/messages' \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer {ACCESS_TOKEN}' \
  -d '{
    "messaging_product": "whatsapp",
    "status": "read",
    "message_id": "wamid.HBgLMTY1MDM4Nzk0MzkV...",
    "typing_indicator": {
      "type": "text"
    }
  }'
```

**حدود مهمة:**
- **يحتاج `message_id`** لآخر رسالة واردة من العميل (مش أي message id)
- **يختفي بعد 25 ثانية** أو بعد ما ترد — اللي ييجي الأول
- **لازم ترد فعلاً** — لو عرضت typing indicator ومردتش، تجربة المستخدم تبقى سيئة
- الـ response بيكون `{ "success": true }` (مش messages array)

#### التعديلات المطلوبة

**ملف 1: `src/lib/whatsapp-api.ts` — بعد `sendReaction` (سطر ~170)**
```tsx
// ====== Typing Indicator ======

export async function sendTypingIndicator(messageId: string): Promise<void> {
  await callWhatsAppApi(`${getPhoneNumberId()}/messages`, 'POST', {
    messaging_product: 'whatsapp',
    status: 'read',
    message_id: messageId,
    typing_indicator: { type: 'text' },
  });
}
```

**ملف 2: `src/app/api/whatsapp/send/route.ts` — إضافة case قبل `default:` (سطر ~92)**
```tsx
case 'typing':
  if (!content?.messageId) {
    return NextResponse.json({ error: 'messageId مطلوب لإرسال typing indicator' }, { status: 400 });
  }
  await sendTypingIndicator(content.messageId);
  return NextResponse.json({ success: true });  // ← return مباشرةً — مش محتاج saveOutboundMessage
```
**و إضافة `sendTypingIndicator` في الـ imports (سطر 2-5):**
```tsx
import {
  // ... الموجودين
  sendTypingIndicator,  // ← أضف
} from '@/lib/whatsapp-api';
```

**ملف 3: `src/components/whatsapp/chat-panel.tsx`**

**3a. إضافة debounce utility (في أعلى الملف أو inline):**
```tsx
// Simple debounce — ممكن تستخدم useRef + setTimeout بدل حزمة خارجية
```

**3b. إضافة typing handler (سطر ~575):**
```tsx
// Typing indicator
const typingTimeoutRef = useRef<NodeJS.Timeout | null>(null);

const sendTyping = useCallback(async () => {
  if (!conversation || !messages.length) return;
  // آخر رسالة واردة من العميل
  const lastInbound = [...messages].reverse().find(m => m.direction === 'inbound');
  if (!lastInbound) return;
  try {
    await fetch('/api/whatsapp/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        to: conversation.clientPhone.replace(/\+/g, ''),
        type: 'typing',
        content: { messageId: lastInbound.id },
        sentBy: userId,
      }),
    });
  } catch {
    // silent — typing is best-effort
  }
}, [conversation?.id, messages]);
```

**3c. تعديل onChange الـ textarea (سطر ~1200):**
```tsx
onChange={(e) => {
  setText(e.target.value);
  // Auto-resize
  e.target.style.height = 'auto';
  e.target.style.height = Math.min(e.target.scrollHeight, 120) + 'px';
  // Typing indicator — مرة كل 5 ثواني
  if (typingTimeoutRef.current) return;
  sendTyping();
  typingTimeoutRef.current = setTimeout(() => {
    typingTimeoutRef.current = null;
  }, 5000);
}}
```

#### قائمة التحقق
- [ ] الكتابة تفعّل typing indicator
- [ ] لا يتكرر أكتر من مرة كل 5 ثواني (debounce)
- [ ] العميل يشوف "جاري الكتابة..." في الواتس
- [ ] يختفي تلقائياً بعد الإرسال أو 25 ثانية

---

### ميزة 8: Interactive List Messages 📋
**الأولوية:** 🟠 عالية  
**الصعوبة:** متوسط  
**التأثير:** إرسال قوائم خدمات/خيارات للعميل بشكل احترافي

#### الوصف
إرسال رسالة تفاعلية فيها قائمة خيارات يقدر العميل يختار منها. مدعوم رسمياً من WhatsApp API.

#### WhatsApp API — Interactive List (من التوثيق الرسمي)
**المصدر:** `developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-list-messages`

```json
{
  "messaging_product": "whatsapp",
  "to": "+201012345678",
  "type": "interactive",
  "interactive": {
    "type": "list",
    "header": { "type": "text", "text": "خدمات CVeeez" },
    "body": { "text": "اختر الخدمة اللي محتاجها:" },
    "footer": { "text": "CVeeez — خبراء السير الذاتية" },
    "action": {
      "button": "عرض الخدمات",
      "sections": [
        {
          "title": "السير الذاتية",
          "rows": [
            { "id": "ats_cv", "title": "سيرة ذاتية ATS", "description": "150-300 جنيه" },
            { "id": "standard_cv", "title": "سيرة Standard", "description": "100-250 جنيه" }
          ]
        }
      ]
    }
  }
}
```

**حدود مهمة (مؤكدة من Meta Docs):**
| العنصر | الحد الأقصى |
|--------|-------------|
| عدد الأقسام (sections) | **10** |
| عدد الصفوف (rows) إجمالي **كل الأقسام** | **10** |
| نص الزر (button text) | **20 حرف** |
| عنوان الصف (row title) | **24 حرف** |
| وصف الصف (row description) | **72 حرف** |
| عنوان القسم (section title) | **24 حرف** |
| Header text | **60 حرف** |
| Body text | **4096 حرف** |
| Footer text | **60 حرف** |

**Webhook response من العميل:**
```json
{
  "interactive": {
    "type": "list_reply",
    "list_reply": {
      "id": "ats_cv",
      "title": "سيرة ذاتية ATS",
      "description": "150-300 جنيه"
    }
  }
}
```

#### التعديلات المطلوبة

**ملف 1: `src/lib/whatsapp-api.ts` — بعد `sendTypingIndicator` (سطر ~180)**
```tsx
// ====== Interactive List ======

export async function sendInteractiveList(
  to: string,
  header: string,
  body: string,
  footer: string,
  buttonText: string,
  sections: Array<{
    title: string;
    rows: Array<{ id: string; title: string; description?: string }>;
  }>
): Promise<string> {
  const data = await callWhatsAppApi(`${getPhoneNumberId()}/messages`, 'POST', {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'interactive',
    interactive: {
      type: 'list',
      header: { type: 'text', text: header },
      body: { text: body },
      footer: { text: footer },
      action: { button: buttonText, sections },
    },
  });
  return data.messages?.[0]?.id || '';
}
```

**ملف 2: `src/app/api/whatsapp/send/route.ts` — إضافة case (سطر ~92)**
```tsx
case 'interactive_list':
  if (!content?.header || !content?.body || !content?.buttonText || !content?.sections?.length) {
    return NextResponse.json({ error: 'header, body, buttonText, sections مطلوبة' }, { status: 400 });
  }
  waMessageId = await sendInteractiveList(
    to,
    content.header,
    content.body,
    content.footer || '',
    content.buttonText,
    content.sections
  );
  msgType = 'interactive';
  break;
```
**و إضافة `sendInteractiveList` في الـ imports.**

**ملف 3: `src/lib/whatsapp-firestore.ts` — سطر ~157 (إصلاح الباغ المذكور أعلاه)**
```tsx
case 'interactive':
  content.buttonReplyId = msg.interactive?.button_reply?.id || msg.interactive?.list_reply?.id;
  content.buttonReplyTitle = msg.interactive?.button_reply?.title || msg.interactive?.list_reply?.title;
  break;
```
> هذا الإصلاح **حرج** — بدونه ردود العميل من Interactive List لا تتحفظ.

**ملف 4: `src/components/whatsapp/list-message-builder.tsx` (جديد)**
```tsx
'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import { List, Plus, Trash2, Loader2 } from 'lucide-react';

interface Section {
  title: string;
  rows: Array<{ id: string; title: string; description: string }>;
}

// قوالب جاهزة
const TEMPLATES: Record<string, { header: string; body: string; footer: string; buttonText: string; sections: Section[] }> = {
  services: {
    header: 'خدمات CVeeez',
    body: 'اختر الخدمة اللي محتاجها:',
    footer: 'CVeeez — خبراء السير الذاتية',
    buttonText: 'عرض الخدمات',
    sections: [
      {
        title: 'السير الذاتية',
        rows: [
          { id: 'ats_cv', title: 'سيرة ذاتية ATS', description: '150-300 جنيه' },
          { id: 'standard_cv', title: 'سيرة Standard', description: '100-250 جنيه' },
          { id: 'gulf_cv', title: 'سيرة خليجية', description: '200-400 جنيه' },
          { id: 'europass', title: 'Europass CV', description: '200-350 جنيه' },
        ],
      },
      {
        title: 'خدمات أخرى',
        rows: [
          { id: 'linkedin', title: 'تحسين لينكدإن', description: '200-400 جنيه' },
          { id: 'portfolio', title: 'بورتفوليو', description: '300-500 جنيه' },
          { id: 'apply', title: 'تقديم 1000 وظيفة', description: '400-600 جنيه' },
        ],
      },
    ],
  },
  delivery: {
    header: 'مدة التسليم',
    body: 'اختر سرعة التسليم المناسبة:',
    footer: 'CVeeez',
    buttonText: 'اختر',
    sections: [
      {
        title: 'خيارات التسليم',
        rows: [
          { id: 'normal', title: 'عادي (3-5 أيام)', description: 'بدون رسوم إضافية' },
          { id: 'express', title: 'مستعجل (24 ساعة)', description: '+50% من السعر' },
          { id: 'urgent', title: 'فوري (6 ساعات)', description: '+100% من السعر' },
        ],
      },
    ],
  },
};

interface ListMessageBuilderProps {
  onSend: (data: { header: string; body: string; footer: string; buttonText: string; sections: Section[] }) => Promise<void>;
  disabled?: boolean;
}

export function ListMessageBuilder({ onSend, disabled }: ListMessageBuilderProps) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [header, setHeader] = useState('');
  const [body, setBody] = useState('');
  const [footer, setFooter] = useState('');
  const [buttonText, setButtonText] = useState('');
  const [sections, setSections] = useState<Section[]>([{ title: '', rows: [{ id: '', title: '', description: '' }] }]);

  const totalRows = sections.reduce((sum, s) => sum + s.rows.length, 0);

  const loadTemplate = (key: string) => {
    const t = TEMPLATES[key];
    if (!t) return;
    setHeader(t.header);
    setBody(t.body);
    setFooter(t.footer);
    setButtonText(t.buttonText);
    setSections(t.sections);
  };

  const handleSend = async () => {
    setSending(true);
    try {
      await onSend({ header, body, footer, buttonText, sections });
      setOpen(false);
    } catch {}
    setSending(false);
  };

  const isValid = header.trim() && body.trim() && buttonText.trim() &&
    buttonText.length <= 20 && header.length <= 60 && footer.length <= 60 &&
    sections.length > 0 && totalRows > 0 && totalRows <= 10 &&
    sections.every(s => s.title.trim() && s.rows.every(r => r.id.trim() && r.title.trim() && r.title.length <= 24));

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="shrink-0 h-8 w-8 rounded-full text-teal-500 hover:text-teal-600 hover:bg-teal-100 dark:hover:bg-teal-900/30"
          disabled={disabled}
          title="إرسال قائمة تفاعلية"
        >
          <List className="h-4 w-4" />
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>📋 إرسال قائمة تفاعلية</DialogTitle>
        </DialogHeader>
        {/* القوالب */}
        <div className="flex gap-2 mb-3">
          <Badge variant="outline" className="cursor-pointer hover:bg-slate-100" onClick={() => loadTemplate('services')}>قائمة الخدمات</Badge>
          <Badge variant="outline" className="cursor-pointer hover:bg-slate-100" onClick={() => loadTemplate('delivery')}>خيارات التسليم</Badge>
        </div>
        {/* الحقول */}
        <div className="space-y-3">
          <div>
            <Label className="text-xs">العنوان (Header) — حد {header.length}/60</Label>
            <Input value={header} onChange={e => setHeader(e.target.value)} maxLength={60} placeholder="خدمات CVeeez" />
          </div>
          <div>
            <Label className="text-xs">المحتوى (Body)</Label>
            <Textarea value={body} onChange={e => setBody(e.target.value)} maxLength={4096} rows={2} placeholder="اختر الخدمة..." />
          </div>
          <div>
            <Label className="text-xs">الفوتر — حد {footer.length}/60</Label>
            <Input value={footer} onChange={e => setFooter(e.target.value)} maxLength={60} placeholder="CVeeez" />
          </div>
          <div>
            <Label className="text-xs">نص الزر — حد {buttonText.length}/20</Label>
            <Input value={buttonText} onChange={e => setButtonText(e.target.value)} maxLength={20} placeholder="عرض الخدمات" />
          </div>
          {/* Sections & Rows */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <Label className="text-xs">الأقسام والصفوف ({totalRows}/10 صف)</Label>
              {sections.length < 10 && (
                <Button variant="ghost" size="sm" className="h-6 text-xs" onClick={() => setSections([...sections, { title: '', rows: [{ id: '', title: '', description: '' }] }])}>
                  <Plus className="h-3 w-3 mr-1" /> قسم
                </Button>
              )}
            </div>
            {sections.map((section, si) => (
              <div key={si} className="border rounded-md p-2 mb-2 bg-slate-50 dark:bg-slate-900">
                <div className="flex gap-2 mb-1">
                  <Input
                    value={section.title}
                    onChange={e => { const s = [...sections]; s[si].title = e.target.value; setSections(s); }}
                    placeholder="عنوان القسم"
                    maxLength={24}
                    className="h-7 text-xs"
                  />
                  <Button variant="ghost" size="icon" className="h-7 w-7 text-red-400" onClick={() => setSections(sections.filter((_, i) => i !== si))}>
                    <Trash2 className="h-3 w-3" />
                  </Button>
                </div>
                {section.rows.map((row, ri) => (
                  <div key={ri} className="flex gap-1 mb-1 ml-3">
                    <Input value={row.id} onChange={e => { const s = [...sections]; s[si].rows[ri].id = e.target.value; setSections(s); }} placeholder="ID" className="h-6 text-[10px] w-16" />
                    <Input value={row.title} onChange={e => { const s = [...sections]; s[si].rows[ri].title = e.target.value; setSections(s); }} placeholder="العنوان (24 حرف)" maxLength={24} className="h-6 text-[10px]" />
                    <Input value={row.description} onChange={e => { const s = [...sections]; s[si].rows[ri].description = e.target.value; setSections(s); }} placeholder="الوصف (72 حرف)" maxLength={72} className="h-6 text-[10px]" />
                    <Button variant="ghost" size="icon" className="h-6 w-6 text-red-400 shrink-0" onClick={() => { const s = [...sections]; s[si].rows.splice(ri, 1); setSections(s); }}>
                      <Trash2 className="h-2.5 w-2.5" />
                    </Button>
                  </div>
                ))}
                {totalRows < 10 && (
                  <Button variant="ghost" size="sm" className="h-5 text-[10px] ml-3" onClick={() => { const s = [...sections]; s[si].rows.push({ id: '', title: '', description: '' }); setSections(s); }}>
                    + صف
                  </Button>
                )}
              </div>
            ))}
          </div>
        </div>
        <DialogFooter>
          <Button onClick={handleSend} disabled={!isValid || sending}>
            {sending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
            إرسال القائمة
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
```

**ملف 5: `src/components/whatsapp/chat-panel.tsx`**

1. **إضافة import (سطر ~37):**
```tsx
import { ListMessageBuilder } from './list-message-builder';
```

2. **إضافة handler (سطر ~575):**
```tsx
const handleSendList = async (data: { header: string; body: string; footer: string; buttonText: string; sections: Array<{ title: string; rows: Array<{ id: string; title: string; description?: string }> }> }) => {
  if (!conversation) return;
  const phoneDigits = conversation.clientPhone.replace(/\+/g, '');
  await fetch('/api/whatsapp/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      to: phoneDigits,
      type: 'interactive_list',
      content: data,
      sentBy: userId,
    }),
  });
};
```

3. **إضافة الزر في Floating toolbar (سطر ~1165، بعد QuickReplies وقبل Paperclip):**
```tsx
<ListMessageBuilder onSend={handleSendList} disabled={sending || !conversation?.isInServiceWindow} />
```

#### قائمة التحقق
- [ ] Dialog يعرض حقول بناء القائمة
- [ ] القوالب الجاهزة تملأ الحقول تلقائياً
- [ ] Validation يمنع تجاوز الحدود (10 rows, 20 char button, etc.)
- [ ] الإرسال عبر API يعمل
- [ ] رد العميل (list_reply) يتحفظ ويظهر في الداشبورد
- [ ] الباغ في parseMessageContent مصلح

---

### ميزة 9: CTA URL Buttons 🔗
**الأولوية:** 🟡 متوسطة  
**الصعوبة:** سهل  
**التأثير:** إرسال روابط بأزرار بدل روابط خام

#### الوصف
بعت رسالة فيها زر يفتح رابط (مثلاً: "اضغط هنا لرفع السيرة الذاتية" أو "شوف البورتفوليو").

#### WhatsApp API — CTA URL Button (من التوثيق الرسمي)
**المصدر:** `developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-cta-url-messages`

```json
{
  "messaging_product": "whatsapp",
  "recipient_type": "individual",
  "to": "+201012345678",
  "type": "interactive",
  "interactive": {
    "type": "cta_url",
    "header": { "type": "text", "text": "CVeeez Portfolio" },
    "body": { "text": "شوف نماذج أعمالنا" },
    "footer": { "text": "اضغط الزر للزيارة" },
    "action": {
      "name": "cta_url",
      "parameters": {
        "display_text": "فتح الموقع",
        "url": "https://cveeez.com/portfolio"
      }
    }
  }
}
```

**حدود مهمة:**
| العنصر | الحد |
|--------|------|
| Body text | **1024 حرف** |
| Button label (display_text) | **20 حرف** |
| Footer text | **60 حرف** |
| Header text | **60 حرف** |
| Header types | text **أو** image **أو** document |

#### التعديلات المطلوبة

**ملف 1: `src/lib/whatsapp-api.ts` — بعد `sendInteractiveList`**
```tsx
// ====== CTA URL Button ======

export async function sendCtaUrlButton(
  to: string,
  bodyText: string,
  buttonText: string,
  url: string,
  headerText?: string,
  footerText?: string
): Promise<string> {
  const interactive: Record<string, unknown> = {
    type: 'cta_url',
    body: { text: bodyText },
    action: {
      name: 'cta_url',
      parameters: { display_text: buttonText, url },
    },
  };
  if (headerText) interactive.header = { type: 'text', text: headerText };
  if (footerText) interactive.footer = { text: footerText };

  const data = await callWhatsAppApi(`${getPhoneNumberId()}/messages`, 'POST', {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'interactive',
    interactive,
  });
  return data.messages?.[0]?.id || '';
}
```

**ملف 2: `src/app/api/whatsapp/send/route.ts` — إضافة case:**
```tsx
case 'cta_url':
  if (!content?.text || !content?.buttonText || !content?.url) {
    return NextResponse.json({ error: 'text, buttonText, url مطلوبة' }, { status: 400 });
  }
  waMessageId = await sendCtaUrlButton(
    to, content.text, content.buttonText, content.url,
    content.header, content.footer
  );
  msgType = 'interactive';
  break;
```

**ملف 3: `src/components/whatsapp/chat-panel.tsx`**

إضافة handler + Dialog بسيط في الـ toolbar (أو Popover):
```tsx
// Handler:
const handleSendCtaUrl = async () => {
  if (!conversation) return;
  // يستخدم state variables: ctaBody, ctaButtonText, ctaUrl
  await fetch('/api/whatsapp/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      to: conversation.clientPhone.replace(/\+/g, ''),
      type: 'cta_url',
      content: { text: ctaBody, buttonText: ctaButtonText, url: ctaUrl },
      sentBy: userId,
    }),
  });
};
```

> **ملاحظة:** يمكن إضافة Dialog مشابه لـ ListMessageBuilder لكن أبسط — 3 حقول فقط (نص الرسالة، نص الزر، الرابط) + حقلين اختياريين (header, footer).

#### قائمة التحقق
- [ ] إرسال رابط بزر CTA عبر API
- [ ] الزر يفتح الرابط عند العميل في browser
- [ ] Body text لا يتعدى 1024 حرف
- [ ] Button label لا يتعدى 20 حرف

---

## ═══════════════════════════════════════════════════
## المرحلة 3: إدارة المحادثات و CRM
## ═══════════════════════════════════════════════════

---

### ميزة 10: تصنيف/تاغات المحادثات 🏷️
**الأولوية:** 🟡 متوسطة  
**الصعوبة:** متوسط  
**التأثير:** تنظيم المحادثات وتصنيفها حسب الفئة

#### الوصف
إضافة labels/tags على كل محادثة (VIP, عاجل, مبيعات, دعم, استفسار). مع فلتر في قائمة المحادثات. التاغات مُعرّفة مسبقاً في Firestore لسهولة التعديل من الأدمن.

#### Firestore Schema
```
// حقل جديد في كل whatsapp_conversations document:
tags: string[]   // مثال: ["vip", "urgent", "sales"]

// Collection جديد (أو document واحد):
whatsapp_settings/tags → {
  tags: [
    { id: "vip", label: "VIP", color: "#FFD700", icon: "⭐" },
    { id: "urgent", label: "عاجل", color: "#FF4444", icon: "🔥" },
    { id: "sales", label: "مبيعات", color: "#4CAF50", icon: "💰" },
    { id: "support", label: "دعم", color: "#2196F3", icon: "🛟" },
    { id: "inquiry", label: "استفسار", color: "#9C27B0", icon: "❓" },
  ]
}
```

#### التعديلات المطلوبة

**ملف 1: `src/components/whatsapp/conversation-list.tsx`**

**1a. تعديل ConversationItem interface (سطر 12-25) — إضافة حقل:**
```tsx
export interface ConversationItem {
  // ... الحقول الموجودة (L13-L24)
  tags?: string[];  // ← أضف هنا
}
```

**1b. إضافة state + filter chips (بعد `const [search, setSearch]` — سطر ~63):**
```tsx
const [activeTag, setActiveTag] = useState<string | null>(null);

// عدّل filteredConversations (سطر ~66-75):
const filteredConversations = useMemo(() => {
  let result = conversations;
  if (activeTag) {
    result = result.filter(c => c.tags?.includes(activeTag));
  }
  if (!search.trim()) return result;
  const q = search.toLowerCase();
  return result.filter(c =>
    c.clientName.toLowerCase().includes(q) ||
    c.clientPhone.includes(q)
  );
}, [conversations, search, activeTag]);
```

**1c. إضافة filter chips UI (بعد Search input — سطر ~107):**
```tsx
{/* Tag Filters */}
<div className="flex gap-1 px-3 pb-2 overflow-x-auto">
  {[
    { id: 'vip', label: '⭐ VIP', color: 'bg-yellow-100 text-yellow-800' },
    { id: 'urgent', label: '🔥 عاجل', color: 'bg-red-100 text-red-800' },
    { id: 'sales', label: '💰 مبيعات', color: 'bg-green-100 text-green-800' },
    { id: 'support', label: '🛟 دعم', color: 'bg-blue-100 text-blue-800' },
  ].map(tag => (
    <button
      key={tag.id}
      onClick={() => setActiveTag(activeTag === tag.id ? null : tag.id)}
      className={cn(
        'px-2 py-0.5 rounded-full text-[10px] whitespace-nowrap border transition-all',
        activeTag === tag.id ? tag.color + ' border-current font-medium' : 'bg-transparent border-slate-200 text-muted-foreground hover:bg-slate-50'
      )}
    >
      {tag.label}
    </button>
  ))}
</div>
```

**1d. عرض التاغات على كل محادثة (داخل conversation card — سطر ~156، بعد moderator badge):**
```tsx
{conv.tags && conv.tags.length > 0 && (
  <div className="flex gap-0.5 mt-0.5">
    {conv.tags.slice(0, 3).map(t => (
      <span key={t} className="text-[8px] px-1 rounded bg-slate-100 dark:bg-slate-800">
        {t === 'vip' ? '⭐' : t === 'urgent' ? '🔥' : t === 'sales' ? '💰' : t === 'support' ? '🛟' : '❓'}
      </span>
    ))}
  </div>
)}
```

**ملف 2: `src/app/api/whatsapp/conversations/route.ts` — إضافة case (سطر ~39):**
```tsx
case 'updateTags': {
  const { tags } = body;  // string[]
  if (!Array.isArray(tags)) {
    return NextResponse.json({ error: 'tags must be array' }, { status: 400 });
  }
  const db = getFirestore();
  await db.doc(`whatsapp_conversations/${conversationId}`).update({ tags });
  return NextResponse.json({ success: true });
}
```
**و إضافة `getFirestore` في الـ imports (سطر 2) أو استخدام الـ import الموجود من whatsapp-firestore.**

**ملف 3: `src/components/whatsapp/chat-panel.tsx`**

**3a. إضافة Popover لتعديل التاغات في Row 2 (سطر ~980):**
```tsx
<Popover>
  <PopoverTrigger asChild>
    <Button variant="ghost" size="icon" className="h-7 w-7" title="تاغات">
      <Tag className="h-3.5 w-3.5" />
    </Button>
  </PopoverTrigger>
  <PopoverContent className="w-48 p-2">
    <p className="text-xs font-medium mb-2">تصنيف المحادثة</p>
    {['vip', 'urgent', 'sales', 'support', 'inquiry'].map(tag => (
      <button
        key={tag}
        onClick={async () => {
          const current = conversation?.tags || [];
          const next = current.includes(tag) ? current.filter(t => t !== tag) : [...current, tag];
          await fetch('/api/whatsapp/conversations', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ conversationId: conversation?.id, action: 'updateTags', tags: next }),
          });
        }}
        className={cn('w-full text-left text-xs px-2 py-1 rounded hover:bg-slate-100 flex items-center gap-2',
          conversation?.tags?.includes(tag) && 'bg-slate-100 font-medium'
        )}
      >
        {tag === 'vip' ? '⭐ VIP' : tag === 'urgent' ? '🔥 عاجل' : tag === 'sales' ? '💰 مبيعات' : tag === 'support' ? '🛟 دعم' : '❓ استفسار'}
      </button>
    ))}
  </PopoverContent>
</Popover>
```

**3b. إضافة `Tag` في imports من lucide-react (سطر 9):**
```tsx
import { /* الموجودين */, Tag } from 'lucide-react';
```

> **ملاحظة:** Popover بالفعل مستورد في الملف.

#### قائمة التحقق
- [ ] إضافة `tags` field في ConversationItem interface
- [ ] filter chips تظهر فوق قائمة المحادثات
- [ ] ضغط tag في الفلتر يصفّي القائمة
- [ ] tags تظهر كـ mini badges على كل محادثة
- [ ] Popover في chat header لتعديل tags
- [ ] PATCH updateTags يحدّث Firestore
- [ ] real-time update (onSnapshot هيجيب الـ tags تلقائياً)

---

### ميزة 11: تحويل المحادثة 🔄
**الأولوية:** 🟡 متوسطة  
**الصعوبة:** متوسط  
**التأثير:** نقل المحادثة لمودريتور تاني مع توثيق السبب

#### الوصف
زر "تحويل" يفتح dialog — المودريتور يختار مودريتور تاني + يكتب ملاحظة سبب التحويل. التحويل يتسجل في activity log + يتحفظ كـ internal note.

#### التعديلات المطلوبة

**ملف 1: `src/components/whatsapp/transfer-dialog.tsx` (جديد)**
```tsx
'use client';

import { useState, useEffect } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { ScrollArea } from '@/components/ui/scroll-area';
import { ArrowRightLeft, Loader2 } from 'lucide-react';
import { collection, getDocs, getFirestore } from 'firebase/firestore';

interface Moderator {
  id: string;
  name: string;
  email: string;
}

interface TransferDialogProps {
  conversationId: string;
  currentModeratorId?: string;
  userId: string;
  userName: string;
  disabled?: boolean;
}

export function TransferDialog({ conversationId, currentModeratorId, userId, userName, disabled }: TransferDialogProps) {
  const [open, setOpen] = useState(false);
  const [moderators, setModerators] = useState<Moderator[]>([]);
  const [selectedMod, setSelectedMod] = useState('');
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(false);
  const [transferring, setTransferring] = useState(false);

  // جلب قائمة المودريتورز
  useEffect(() => {
    if (!open) return;
    setLoading(true);
    const db = getFirestore();
    getDocs(collection(db, 'users')).then(snap => {
      const mods = snap.docs
        .map(d => ({ id: d.id, ...d.data() } as Moderator))
        .filter(m => m.id !== currentModeratorId);
      setModerators(mods);
      setLoading(false);
    });
  }, [open, currentModeratorId]);

  const handleTransfer = async () => {
    if (!selectedMod) return;
    setTransferring(true);
    const mod = moderators.find(m => m.id === selectedMod);
    try {
      await fetch('/api/whatsapp/conversations', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId,
          action: 'transfer',
          moderatorId: selectedMod,
          moderatorName: mod?.name || '',
          transferNote: note,
          transferredBy: userName,
        }),
      });
      setOpen(false);
      setSelectedMod('');
      setNote('');
    } catch {}
    setTransferring(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon" className="h-7 w-7" disabled={disabled} title="تحويل المحادثة">
          <ArrowRightLeft className="h-3.5 w-3.5" />
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>🔄 تحويل المحادثة</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div>
            <Label className="text-xs mb-2 block">اختر المودريتور</Label>
            {loading ? (
              <div className="flex justify-center py-4"><Loader2 className="h-4 w-4 animate-spin" /></div>
            ) : (
              <RadioGroup value={selectedMod} onValueChange={setSelectedMod}>
                <ScrollArea className="max-h-40">
                  {moderators.map(mod => (
                    <label key={mod.id} className="flex items-center gap-2 p-2 rounded hover:bg-slate-50 cursor-pointer text-sm">
                      <RadioGroupItem value={mod.id} />
                      <div>
                        <p className="font-medium text-xs">{mod.name}</p>
                        <p className="text-[10px] text-muted-foreground">{mod.email}</p>
                      </div>
                    </label>
                  ))}
                </ScrollArea>
              </RadioGroup>
            )}
          </div>
          <div>
            <Label className="text-xs">سبب التحويل (اختياري)</Label>
            <Textarea value={note} onChange={e => setNote(e.target.value)} rows={2} placeholder="مثلاً: العميل محتاج متخصص في السير الذاتية الخليجية" className="text-sm mt-1" />
          </div>
        </div>
        <DialogFooter>
          <Button onClick={handleTransfer} disabled={!selectedMod || transferring} size="sm">
            {transferring ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : null}
            تحويل
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
```

**ملف 2: `src/app/api/whatsapp/conversations/route.ts` — إضافة case (سطر ~39):**
```tsx
case 'transfer': {
  const { transferNote, transferredBy } = body;
  // 1. تغيير المودريتور المعين (يستخدم assignModerator الموجود)
  await assignModerator(conversationId, moderatorId!, moderatorName!);
  // 2. حفظ ملاحظة التحويل كـ internal note  
  const db = getFirestore();
  if (transferNote) {
    await db.collection(`whatsapp_conversations/${conversationId}/notes`).add({
      text: `🔄 تم التحويل بواسطة ${transferredBy}: ${transferNote}`,
      createdBy: 'system',
      createdByName: 'نظام',
      createdAt: Timestamp.now(),
      isPinned: false,
    });
  }
  return NextResponse.json({ success: true });
}
```
**و إضافة `getFirestore, Timestamp` في الـ imports.**

**ملف 3: `src/components/whatsapp/chat-panel.tsx`**

**3a. إضافة import (سطر ~37):**
```tsx
import { TransferDialog } from './transfer-dialog';
```

**3b. إضافة في Row 2 — بعد InternalNotes (سطر ~1000):**
```tsx
<TransferDialog
  conversationId={conversation.id}
  currentModeratorId={conversation.assignedModeratorId}
  userId={userId}
  userName={userName || 'مودريتور'}
/>
```

#### قائمة التحقق
- [ ] Dialog يعرض قائمة المودريتورز (بدون الحالي)
- [ ] اختيار مودريتور + ملاحظة اختيارية
- [ ] PATCH transfer يغير assignedModerator
- [ ] ملاحظة التحويل تتحفظ في internal notes
- [ ] UI يتحدث real-time بعد التحويل (onSnapshot)

---

### ميزة 12: حالة المحادثة (مفتوحة/انتظار/محلولة) 📊
**الأولوية:** 🟡 متوسطة  
**الصعوبة:** سهل  
**التأثير:** تنظيم وتصنيف حالة كل محادثة

#### الوصف
أزرار: مفتوحة / في انتظار / محلولة — لتنظيم الشغل.
- **`status` field موجود بالفعل في Firestore** (`'active' | 'waiting' | 'resolved'`)
- **`status` field موجود في ConversationItem interface** (سطر 20)
- المطلوب فقط: UI لتغييرها + فلتر في القائمة

#### التعديلات المطلوبة

**ملف 1: `src/lib/whatsapp-firestore.ts` — إضافة function جديدة:**
```tsx
export async function updateConversationStatus(
  conversationId: string,
  status: 'active' | 'waiting' | 'resolved'
): Promise<void> {
  const db = getAdminFirestore();
  await db.doc(`whatsapp_conversations/${conversationId}`).update({
    status,
    updatedAt: Timestamp.now(),
  });
}
```

**ملف 2: `src/app/api/whatsapp/conversations/route.ts` — إضافة case (سطر ~39):**
```tsx
case 'updateStatus': {
  const { status } = body;
  if (!['active', 'waiting', 'resolved'].includes(status)) {
    return NextResponse.json({ error: 'Invalid status' }, { status: 400 });
  }
  await updateConversationStatus(conversationId, status);
  return NextResponse.json({ success: true });
}
```
**و إضافة `updateConversationStatus` في imports (سطر 2).**

**ملف 3: `src/components/whatsapp/chat-panel.tsx` — في Row 2 (سطر ~980):**
```tsx
{/* Status Selector */}
<Select
  value={conversation?.status || 'active'}
  onValueChange={async (val) => {
    await fetch('/api/whatsapp/conversations', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: conversation?.id, action: 'updateStatus', status: val }),
    });
  }}
>
  <SelectTrigger className="h-7 w-auto text-[10px] border-none shadow-none gap-1 px-2">
    <span className={cn(
      'w-2 h-2 rounded-full',
      conversation?.status === 'active' ? 'bg-green-500' :
      conversation?.status === 'waiting' ? 'bg-amber-500' : 'bg-slate-400'
    )} />
    <SelectValue />
  </SelectTrigger>
  <SelectContent>
    <SelectItem value="active"><span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-green-500" /> مفتوحة</span></SelectItem>
    <SelectItem value="waiting"><span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-amber-500" /> في انتظار</span></SelectItem>
    <SelectItem value="resolved"><span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-slate-400" /> محلولة</span></SelectItem>
  </SelectContent>
</Select>
```
> **ملاحظة:** `Select, SelectTrigger, SelectContent, SelectItem, SelectValue` بالفعل مستوردين في chat-panel.tsx (سطر ~20).

**ملف 4: `src/components/whatsapp/conversation-list.tsx` — فلتر بالحالة**

**4a. إضافة filter tabs UI (قبل أو بعد tag filters — سطر ~107):**
```tsx
{/* Status Filter Tabs */}
<div className="flex gap-1 px-3 pb-1">
  {[
    { id: null, label: 'الكل' },
    { id: 'active', label: 'مفتوحة', dot: 'bg-green-500' },
    { id: 'waiting', label: 'انتظار', dot: 'bg-amber-500' },
    { id: 'resolved', label: 'محلولة', dot: 'bg-slate-400' },
  ].map(st => (
    <button
      key={st.id || 'all'}
      onClick={() => setActiveStatus(activeStatus === st.id ? null : st.id)}
      className={cn(
        'px-2 py-0.5 rounded text-[10px] transition-all',
        activeStatus === st.id ? 'bg-slate-200 dark:bg-slate-700 font-medium' : 'text-muted-foreground hover:bg-slate-100'
      )}
    >
      {st.dot && <span className={cn('inline-block w-1.5 h-1.5 rounded-full mr-1', st.dot)} />}
      {st.label}
    </button>
  ))}
</div>
```

**4b. إضافة state (سطر ~63):**
```tsx
const [activeStatus, setActiveStatus] = useState<string | null>(null);
```

**4c. إضافة في filteredConversations useMemo:**
```tsx
if (activeStatus) {
  result = result.filter(c => c.status === activeStatus);
}
```

**4d. عرض نقطة الحالة على كل محادثة card (سطر ~125، بجانب الـ Avatar):**
```tsx
<span className={cn(
  'absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full border-2 border-white dark:border-slate-900',
  conv.status === 'active' ? 'bg-green-500' :
  conv.status === 'waiting' ? 'bg-amber-500' : 'bg-slate-400'
)} />
```

#### قائمة التحقق
- [ ] Select في chat header يغير حالة المحادثة
- [ ] نقطة ملونة على كل محادثة في القائمة
- [ ] filter tabs تصفي حسب الحالة
- [ ] Firestore `status` يتحدث عبر PATCH
- [ ] real-time update عبر onSnapshot

---

## ═══════════════════════════════════════════════════
## المرحلة 4: ميزات AI متقدمة
## ═══════════════════════════════════════════════════

---

### ميزة 13: ملخص المحادثة 🤖
**الأولوية:** 🟡 متوسطة  
**الصعوبة:** سهل  
**التأثير:** فهم سريع لمحادثة طويلة — مهم جداً عند تحويل المحادثة لمودريتور جديد

#### الوصف
زر "لخّص" يستخدم الـ AI لتلخيص المحادثة في 3-5 نقاط + مزاج العميل + الإجراء المطلوب القادم.

#### الملفات الموجودة حالياً
- `src/ai/flows/whatsapp-ai.ts` (173 سطر) — فيه بالفعل:
  - `extractClientInfo` (سطر 40-44): يستخرج بيانات العميل من الرسائل
  - `generateAutoReply` (سطر 117-121): يولد رد مقترح
  - الملف يستخدم `'use server'` + `ai` من `@/ai/genkit` + `z` من `genkit`

#### التعديلات المطلوبة

**ملف 1: `src/ai/flows/whatsapp-ai.ts` — إضافة في آخر الملف (بعد سطر 173):**

```tsx
// ====== Summarize Conversation ======

const SummarizeInputSchema = z.object({
  messages: z.string().describe('آخر 50 رسالة مفصولة بسطور'),
  clientName: z.string().optional().describe('اسم العميل لو معروف'),
});

const SummarizeOutputSchema = z.object({
  summary: z.string().describe('ملخص المحادثة في سطر أو سطرين بالعربي'),
  keyPoints: z.array(z.string()).describe('3-5 نقاط أساسية'),
  clientMood: z.enum(['إيجابي', 'محايد', 'سلبي', 'مستعجل']).describe('مزاج العميل العام'),
  nextAction: z.string().describe('الإجراء المطلوب القادم من المودريتور'),
});

export type SummarizeInput = z.infer<typeof SummarizeInputSchema>;
export type SummarizeOutput = z.infer<typeof SummarizeOutputSchema>;

const summarizePrompt = ai.definePrompt(
  {
    name: 'summarizeConversationPrompt',
    model: 'googleai/gemini-2.0-flash',
    input: { schema: SummarizeInputSchema },
    output: { schema: SummarizeOutputSchema, format: 'json' },
  },
  `أنت مساعد ذكي لشركة CVeeez لكتابة السير الذاتية.

لخص المحادثة التالية:
{{#if clientName}}العميل: {{clientName}}{{/if}}

المحادثات:
{{messages}}

المطلوب:
1. ملخص مختصر (سطر أو سطرين)
2. 3-5 نقاط أساسية من المحادثة
3. مزاج العميل (إيجابي/محايد/سلبي/مستعجل)
4. الإجراء المطلوب القادم من المودريتور

رد بالعربي. ركز على المعلومات المهمة للمودريتور.`
);

const summarizeFlow = ai.defineFlow(
  { name: 'summarizeConversation', inputSchema: SummarizeInputSchema, outputSchema: SummarizeOutputSchema },
  async (input) => {
    const { output } = await summarizePrompt(input);
    return output!;
  }
);

export async function summarizeConversation(input: SummarizeInput): Promise<SummarizeOutput> {
  return summarizeFlow(input);
}
```

**ملف 2: `src/app/api/whatsapp/ai/route.ts` — إضافة case:**

> **ملاحظة:** لو الملف مش موجود، أنشئ API route جديد. لو موجود، أضف case.

```tsx
// API route for AI features
import { NextRequest, NextResponse } from 'next/server';
import { summarizeConversation } from '@/ai/flows/whatsapp-ai';
import { getConversationMessages } from '@/lib/whatsapp-firestore';

export async function POST(request: NextRequest) {
  try {
    const { action, conversationId, clientName } = await request.json();

    switch (action) {
      case 'summarize': {
        if (!conversationId) {
          return NextResponse.json({ error: 'conversationId مطلوب' }, { status: 400 });
        }
        // جلب آخر 50 رسالة
        const messages = await getConversationMessages(conversationId, 50);
        const messagesText = messages
          .map(m => `[${m.direction === 'inbound' ? 'عميل' : 'مودريتور'}] ${m.content.text || m.content.caption || '[ميديا]'}`)
          .join('\n');
        
        const result = await summarizeConversation({ messages: messagesText, clientName });
        return NextResponse.json(result);
      }
      default:
        return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
    }
  } catch (error) {
    console.error('AI route error:', error);
    return NextResponse.json({ error: 'فشل العملية' }, { status: 500 });
  }
}
```

**ملف 3: `src/components/whatsapp/chat-panel.tsx`**

**3a. إضافة states (سطر ~370):**
```tsx
const [conversationSummary, setConversationSummary] = useState<{
  summary: string;
  keyPoints: string[];
  clientMood: string;
  nextAction: string;
} | null>(null);
const [summaryLoading, setSummaryLoading] = useState(false);
```

**3b. إضافة handler (سطر ~575):**
```tsx
const handleSummarize = async () => {
  if (!conversation || summaryLoading) return;
  setSummaryLoading(true);
  try {
    const res = await fetch('/api/whatsapp/ai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'summarize',
        conversationId: conversation.id,
        clientName: conversation.clientName,
      }),
    });
    const data = await res.json();
    setConversationSummary(data);
  } catch {}
  setSummaryLoading(false);
};
```

**3c. إضافة زر في Row 2 (سطر ~980):**
```tsx
<Button
  variant="ghost"
  size="icon"
  className="h-7 w-7 text-indigo-500"
  onClick={handleSummarize}
  disabled={summaryLoading || !messages.length}
  title="ملخص المحادثة"
>
  {summaryLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileText className="h-3.5 w-3.5" />}
</Button>
```
> **ملاحظة:** `FileText` و `Loader2` بالفعل مستوردين.

**3d. عرض الملخص (بعد AI Suggestion Bar — سطر ~1035):**
```tsx
{/* Conversation Summary Panel */}
{conversationSummary && (
  <div className="mx-3 my-2 p-3 bg-indigo-50 dark:bg-indigo-900/20 border border-indigo-200 dark:border-indigo-800 rounded-lg text-sm animate-in fade-in slide-in-from-top-2">
    <div className="flex items-center justify-between mb-2">
      <span className="font-medium text-indigo-700 dark:text-indigo-300 text-xs">📋 ملخص المحادثة</span>
      <div className="flex items-center gap-2">
        <Badge variant="outline" className="text-[10px]">
          {conversationSummary.clientMood === 'إيجابي' ? '😊' : conversationSummary.clientMood === 'سلبي' ? '😠' : conversationSummary.clientMood === 'مستعجل' ? '⚡' : '😐'} {conversationSummary.clientMood}
        </Badge>
        <button onClick={() => setConversationSummary(null)} className="text-muted-foreground hover:text-foreground">
          <X className="h-3 w-3" />
        </button>
      </div>
    </div>
    <p className="text-xs text-slate-700 dark:text-slate-300 mb-2">{conversationSummary.summary}</p>
    <ul className="space-y-0.5 mb-2">
      {conversationSummary.keyPoints.map((point, i) => (
        <li key={i} className="text-[11px] text-slate-600 dark:text-slate-400 flex gap-1">
          <span className="text-indigo-500">•</span> {point}
        </li>
      ))}
    </ul>
    <div className="text-[10px] text-indigo-600 dark:text-indigo-400 font-medium">
      ⚡ الإجراء القادم: {conversationSummary.nextAction}
    </div>
  </div>
)}
```

#### قائمة التحقق
- [ ] زر "ملخص" يستدعي AI flow
- [ ] النقاط الرئيسية تظهر في panel
- [ ] مزاج العميل يظهر كـ badge
- [ ] الإجراء القادم واضح
- [ ] زر إغلاق الملخص يعمل
- [ ] Loading spinner أثناء تحميل الملخص

---

### ميزة 14: ترجمة تلقائية 🌍
**الأولوية:** 🟡 متوسطة  
**الصعوبة:** متوسط  
**التأثير:** التعامل مع عملاء يكتبون بلغات مختلفة

#### الوصف
لو العميل بيكتب بلغة غير العربي → زر "ترجم" صغير يظهر على الرسالة → الترجمة تظهر تحت الرسالة بخط أصغر. كمان المودريتور يقدر يترجم رده قبل الإرسال.

#### التعديلات المطلوبة

**ملف 1: `src/ai/flows/whatsapp-ai.ts` — إضافة في آخر الملف:**

```tsx
// ====== Translate Message ======

const TranslateInputSchema = z.object({
  text: z.string().describe('النص المطلوب ترجمته'),
  targetLanguage: z.string().describe('اللغة المستهدفة: ar أو en أو fr أو de'),
});

const TranslateOutputSchema = z.object({
  translatedText: z.string().describe('النص المترجم'),
  detectedLanguage: z.string().describe('اللغة الأصلية المكتشفة'),
});

export type TranslateInput = z.infer<typeof TranslateInputSchema>;
export type TranslateOutput = z.infer<typeof TranslateOutputSchema>;

const translatePrompt = ai.definePrompt(
  {
    name: 'translateMessagePrompt',
    model: 'googleai/gemini-2.0-flash',
    input: { schema: TranslateInputSchema },
    output: { schema: TranslateOutputSchema, format: 'json' },
  },
  `ترجم النص التالي إلى {{targetLanguage}}.

النص: {{text}}

أرجع:
1. translatedText: النص المترجم
2. detectedLanguage: اسم اللغة الأصلية (بالعربي)

ملاحظات:
- حافظ على نفس النبرة والأسلوب
- لو النص فيه مصطلحات سير ذاتية، استخدم المصطلحات المهنية المعتمدة
- لو النص بالفعل باللغة المطلوبة، أرجعه كما هو`
);

const translateFlow = ai.defineFlow(
  { name: 'translateMessage', inputSchema: TranslateInputSchema, outputSchema: TranslateOutputSchema },
  async (input) => {
    const { output } = await translatePrompt(input);
    return output!;
  }
);

export async function translateMessage(input: TranslateInput): Promise<TranslateOutput> {
  return translateFlow(input);
}
```

**ملف 2: `src/app/api/whatsapp/ai/route.ts` — إضافة case:**
```tsx
case 'translate': {
  const { text, targetLanguage } = body;
  if (!text) return NextResponse.json({ error: 'text مطلوب' }, { status: 400 });
  const result = await translateMessage({ text, targetLanguage: targetLanguage || 'ar' });
  return NextResponse.json(result);
}
```
**و إضافة `translateMessage` في الـ imports.**

**ملف 3: `src/components/whatsapp/chat-panel.tsx`**

**3a. إضافة state لتخزين الترجمات (سطر ~370):**
```tsx
const [translations, setTranslations] = useState<Record<string, string>>({});  // msgId → translated text
```

**3b. إضافة handler:**
```tsx
const handleTranslate = async (msgId: string, text: string) => {
  try {
    const res = await fetch('/api/whatsapp/ai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'translate', text, targetLanguage: 'ar' }),
    });
    const data = await res.json();
    setTranslations(prev => ({ ...prev, [msgId]: data.translatedText }));
  } catch {}
};
```

**3c. إضافة زر ترجمة على كل رسالة inbound (في message bubble — سطر ~1115):**
```tsx
{/* Translate button — only on inbound messages with non-Arabic text */}
{msg.direction === 'inbound' && msg.content.text && /[a-zA-Z]{3,}/.test(msg.content.text) && (
  <button
    onClick={() => handleTranslate(msg.id, msg.content.text!)}
    className="text-[9px] text-blue-500 hover:text-blue-700 mt-0.5"
  >
    🌍 ترجم
  </button>
)}
{translations[msg.id] && (
  <p className="text-[10px] text-blue-600 dark:text-blue-400 mt-1 border-t border-blue-100 pt-1 italic">
    {translations[msg.id]}
  </p>
)}
```

> **ملاحظة:** اختبار `/[a-zA-Z]{3,}/` بسيط ومش دقيق 100% — لكنه كافي لتحديد الرسائل اللي بالإنجليزي. لو العميل بيكتب فرانكو (3araby) مش هيتحقق ده.

#### قائمة التحقق
- [ ] زر ترجمة يظهر على رسائل إنجليزية
- [ ] الترجمة تظهر تحت الرسالة
- [ ] الترجمة تتم بالعربي بشكل احترافي
- [ ] مصطلحات السير الذاتية تُترجم بدقة
- [ ] الترجمة cached في state (مش بيطلب كل مرة)

---

### ميزة 15: تحليل المشاعر 📊
**الأولوية:** 🟢 منخفضة  
**الصعوبة:** سهل (مدمج مع ميزة 13)  
**التأثير:** فهم مزاج العميل بسرعة

#### الوصف
بادج صغير يعرض مزاج العميل (إيجابي 😊 / سلبي 😠 / محايد 😐 / مستعجل ⚡).

> **الميزة مدمجة بالفعل مع ميزة 13 (ملخص المحادثة):** الـ `SummarizeOutputSchema` بيرجع `clientMood`. لا حاجة لـ AI call منفصل.

#### التعديلات المطلوبة (إضافية فقط)

**البيانات المتاحة بالفعل من ميزة 13:**
- `conversationSummary.clientMood` → إيجابي / محايد / سلبي / مستعجل
- الـ `generateAutoReply` (الموجود حالياً) بيرجّع `intent` → greeting/inquiry/pricing/complaint/etc.

**ملف 1: `src/components/whatsapp/conversation-list.tsx` — سطر ~156:**

لو عايز تعرض مزاج العميل في القائمة:
1. أضف `mood?: string` في `ConversationItem` interface
2. بعد ما الملخص يتعمل (ميزة 13)، خزّن الـ `clientMood` في Firestore
3. اعرضه كبادج على المحادثة:
```tsx
{conv.mood && (
  <span className="text-[8px]">
    {conv.mood === 'إيجابي' ? '😊' : conv.mood === 'سلبي' ? '😠' : conv.mood === 'مستعجل' ? '⚡' : '😐'}
  </span>
)}
```

**ملف 2: API لحفظ الـ mood (اختياري):**
```tsx
// في summarize case بتاع ملف api/whatsapp/ai/route.ts:
// بعد ما تجيب الملخص، خزّن mood في Firestore:
await db.doc(`whatsapp_conversations/${conversationId}`).update({
  mood: result.clientMood,
  lastSummaryAt: Timestamp.now(),
});
```

#### قائمة التحقق
- [ ] مزاج العميل يتخزّن مع الملخص في Firestore
- [ ] بادج المزاج يظهر في chat header (ميزة 13)
- [ ] بادج المزاج يظهر في conversation list (اختياري)

---

## ═══════════════════════════════════════════════════
## المرحلة 5: إنتاجية المودريتور
## ═══════════════════════════════════════════════════

---

### ميزة 16: إشعارات صوتية 🔔
**الأولوية:** 🟡 متوسطة  
**الصعوبة:** سهل  
**التأثير:** المودريتور لا يفوته رسالة حتى لو مشغول في تاب تاني

#### الوصف
صوت تنبيه لما رسالة جديدة inbound توصل. المشروع فيه بالفعل `notification.mp3.txt` و `create-notification-sound.sh` في `/public/` لكن مش مفعّل.

#### التعديلات المطلوبة

**ملف 1: `public/notification.mp3`**
- أضف ملف صوتي حقيقي (قصير 0.5-1 ثانية). ممكن:
  - تحويل `notification.mp3.txt` لملف صوتي (الملف يحتوي base64)
  - أو استخدم Web Audio API لتوليد beep

**بديل بدون ملف صوتي — Web Audio API beep:**
```tsx
function playNotificationSound() {
  try {
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.frequency.value = 800;
    osc.type = 'sine';
    gain.gain.value = 0.3;
    osc.start();
    gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.3);
    osc.stop(ctx.currentTime + 0.3);
  } catch {}
}
```

**ملف 2: `src/components/whatsapp/chat-panel.tsx` — سطر ~444 (في useEffect الـ messages listener):**

الكود الحالي في سطر ~444 فيه `hasNewInbound` detection. أضف بعده:
```tsx
// Sound notification for new inbound messages
if (hasNewInbound) {
  playNotificationSound();  // أو:
  // try { new Audio('/notification.mp3').play().catch(() => {}); } catch {}
}
```

**ملف 3: `src/app/dashboard/whatsapp/page.tsx` — إضافة toggle (سطر ~237، داخل الـ Settings Popover):**
```tsx
{/* Sound Notifications Toggle */}
<div className="flex items-center justify-between py-2">
  <Label className="text-sm">🔔 إشعارات صوتية</Label>
  <Switch
    checked={soundEnabled}
    onCheckedChange={(val) => {
      setSoundEnabled(val);
      localStorage.setItem('wa-sound-enabled', val ? 'true' : 'false');
    }}
  />
</div>
```

**و إضافة state (سطر ~36):**
```tsx
const [soundEnabled, setSoundEnabled] = useState(true);

// في useEffect (مرة واحدة):
useEffect(() => {
  const saved = localStorage.getItem('wa-sound-enabled');
  if (saved !== null) setSoundEnabled(saved === 'true');
}, []);
```

**و تمرير `soundEnabled` كـ prop لـ ChatPanel:**
```tsx
<ChatPanel ... soundEnabled={soundEnabled} />
```

#### قائمة التحقق
- [ ] صوت يشتغل عند رسالة inbound جديدة
- [ ] Toggle إشعارات صوتية في الإعدادات
- [ ] الإعداد يتحفظ في localStorage
- [ ] مفيش صوت لو المحادثة نفسها مفتوحة ومقروءة (اختياري)
- [ ] يشتغل حتى لو المستخدم في تاب تاني (Web Audio API)

---

### ميزة 17: اختصارات كيبورد ⌨️
**الأولوية:** 🟢 منخفضة  
**الصعوبة:** سهل  
**التأثير:** تسريع العمل للـ power users

#### الوصف
اختصارات كيبورد عامة:
| الاختصار | الوظيفة | مرتبط بميزة |
|----------|---------|-------------|
| `Ctrl+K` | بحث في الرسائل | ميزة 6 |
| `Ctrl+Shift+E` | Emoji picker | ميزة 1 |
| `/` في textarea فاضي | الردود السريعة | ميزة 2 |
| `Esc` | إغلاق أي panel مفتوح | — |

#### التعديلات — ملف واحد: `src/components/whatsapp/chat-panel.tsx`

**إضافة useEffect (سطر ~480):**
```tsx
// Global keyboard shortcuts
useEffect(() => {
  const handleGlobalKeyDown = (e: KeyboardEvent) => {
    // التأكد إن مفيش dialog مفتوح
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
      // Esc فقط يعمل داخل inputs
      if (e.key === 'Escape') {
        setSearchOpen(false);
        setShowEmojiPicker?.(false);
        setReplyingTo?.(null);
      }
      return;
    }

    // Ctrl+K → بحث
    if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
      e.preventDefault();
      setSearchOpen(prev => !prev);
    }

    // Ctrl+Shift+E → emoji
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'E') {
      e.preventDefault();
      setShowEmojiPicker?.(prev => !prev);
    }

    // Esc → إغلاق الكل
    if (e.key === 'Escape') {
      setSearchOpen(false);
      setShowEmojiPicker?.(false);
      setReplyingTo?.(null);
      setConversationSummary?.(null);
    }
  };

  document.addEventListener('keydown', handleGlobalKeyDown);
  return () => document.removeEventListener('keydown', handleGlobalKeyDown);
}, []);
```

**اختصار `/` (في textarea الـ onChange callback المحدّث — سطر ~1200):**
```tsx
// لو المستخدم كتب "/" في textarea فاضي، افتح الردود السريعة
if (e.target.value === '/' && quickRepliesRef.current) {
  setText('');
  // trigger quick replies (depends on implementation from Feature 2)
}
```

#### قائمة التحقق
- [ ] Ctrl+K يفتح/يغلق البحث
- [ ] Ctrl+Shift+E يفتح/يغلق emoji picker
- [ ] Esc يغلق أي panel
- [ ] الاختصارات لا تتعارض مع browser shortcuts
- [ ] لا تشتغل داخل text inputs (ما عدا Esc)

---

### ميزة 18: تسجيل صوتي 🎙️
**الأولوية:** 🟢 منخفضة  
**الصعوبة:** متوسط  
**التأثير:** إرسال رسائل صوتية من المتصفح

#### الوصف
زر ميكروفون — يسجل رسالة صوتية من المتصفح ويبعتها مباشرة. يظهر لما مربع الكتابة فاضي (بدل زر Send).

#### WhatsApp Audio Format
- **المتصفح:** يسجل بـ `audio/webm; codecs=opus` (Chrome) أو `audio/ogg; codecs=opus` (Firefox)
- **WhatsApp:** يقبل `audio/aac, audio/mp4, audio/mpeg, audio/amr, audio/ogg; codecs=opus`
- **التوصية:** استخدم `audio/ogg; codecs=opus` — مدعوم في المتصفح والواتس

#### التعديلات المطلوبة

**ملف 1: `src/components/whatsapp/voice-recorder.tsx` (جديد)**
```tsx
'use client';

import { useState, useRef, useCallback } from 'react';
import { Button } from '@/components/ui/button';
import { Mic, Square, Trash2, Send, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

interface VoiceRecorderProps {
  onSend: (audioBlob: Blob) => Promise<void>;
  disabled?: boolean;
}

export function VoiceRecorder({ onSend, disabled }: VoiceRecorderProps) {
  const [recording, setRecording] = useState(false);
  const [duration, setDuration] = useState(0);
  const [sending, setSending] = useState(false);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<NodeJS.Timeout | null>(null);

  const startRecording = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/ogg; codecs=opus')
        ? 'audio/ogg; codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm; codecs=opus')
        ? 'audio/webm; codecs=opus'
        : 'audio/webm';

      const recorder = new MediaRecorder(stream, { mimeType });
      mediaRecorderRef.current = recorder;
      chunksRef.current = [];

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };

      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: mimeType });
        setAudioBlob(blob);
        stream.getTracks().forEach(t => t.stop());
        if (timerRef.current) clearInterval(timerRef.current);
      };

      recorder.start();
      setRecording(true);
      setDuration(0);
      setAudioBlob(null);

      timerRef.current = setInterval(() => {
        setDuration(d => d + 1);
      }, 1000);
    } catch (err) {
      console.error('Microphone access denied:', err);
    }
  }, []);

  const stopRecording = useCallback(() => {
    mediaRecorderRef.current?.stop();
    setRecording(false);
  }, []);

  const cancelRecording = useCallback(() => {
    mediaRecorderRef.current?.stop();
    setRecording(false);
    setAudioBlob(null);
    setDuration(0);
  }, []);

  const handleSend = useCallback(async () => {
    if (!audioBlob) return;
    setSending(true);
    try {
      await onSend(audioBlob);
    } catch {}
    setSending(false);
    setAudioBlob(null);
    setDuration(0);
  }, [audioBlob, onSend]);

  const formatDuration = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toString().padStart(2, '0')}`;

  // حالة 1: مش بيسجل ومفيش تسجيل → زر ميكروفون
  if (!recording && !audioBlob) {
    return (
      <Button
        variant="ghost"
        size="icon"
        className="h-10 w-10 rounded-full text-slate-500 hover:text-emerald-600 hover:bg-emerald-50"
        onClick={startRecording}
        disabled={disabled}
        title="تسجيل رسالة صوتية"
      >
        <Mic className="h-5 w-5" />
      </Button>
    );
  }

  // حالة 2: بيسجل → مؤقت + وقف + إلغاء
  if (recording) {
    return (
      <div className="flex items-center gap-2 bg-red-50 dark:bg-red-900/20 rounded-full px-3 py-1 animate-in fade-in">
        <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
        <span className="text-xs font-mono text-red-600 min-w-[40px]">{formatDuration(duration)}</span>
        <Button variant="ghost" size="icon" className="h-7 w-7 text-red-500" onClick={cancelRecording} title="إلغاء">
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
        <Button variant="ghost" size="icon" className="h-7 w-7 text-red-600" onClick={stopRecording} title="وقف التسجيل">
          <Square className="h-3.5 w-3.5" />
        </Button>
      </div>
    );
  }

  // حالة 3: وقف التسجيل → معاينة + إرسال + إلغاء
  return (
    <div className="flex items-center gap-2 bg-emerald-50 dark:bg-emerald-900/20 rounded-full px-3 py-1 animate-in fade-in">
      <span className="text-xs text-emerald-600">{formatDuration(duration)}</span>
      <Button variant="ghost" size="icon" className="h-7 w-7 text-red-400" onClick={cancelRecording} title="حذف">
        <Trash2 className="h-3.5 w-3.5" />
      </Button>
      <Button
        size="icon"
        className="h-8 w-8 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white"
        onClick={handleSend}
        disabled={sending}
        title="إرسال"
      >
        {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
      </Button>
    </div>
  );
}
```

**ملف 2: `src/components/whatsapp/chat-panel.tsx`**

**2a. إضافة import (سطر ~37):**
```tsx
import { VoiceRecorder } from './voice-recorder';
```

**2b. إضافة handler (سطر ~575):**
```tsx
const handleVoiceMessage = async (audioBlob: Blob) => {
  if (!conversation || sending) return;
  setSending(true);
  const phoneDigits = conversation.clientPhone.replace(/\+/g, '');
  const formData = new FormData();
  formData.append('file', new File([audioBlob], 'voice.ogg', { type: audioBlob.type }));
  formData.append('to', phoneDigits);
  formData.append('mediaType', 'audio');
  formData.append('sentBy', userId);
  try {
    await fetch('/api/whatsapp/upload-send', { method: 'POST', body: formData });
  } catch (error) {
    console.error('Voice send error:', error);
  }
  setSending(false);
};
```

**2c. تعديل زر Send (سطر ~1210) — يتبدل مع VoiceRecorder لما textarea فاضي:**
```tsx
{/* Send / Voice toggle */}
{text.trim() ? (
  <Button
    onClick={() => handleSend()}
    disabled={sending || !conversation?.isInServiceWindow}
    className="bg-emerald-600 hover:bg-emerald-700 text-white shrink-0 h-10 w-10 rounded-full shadow-md"
  >
    {sending ? <Loader2 className="h-5 w-5 animate-spin" /> : <Send className="h-5 w-5" />}
  </Button>
) : (
  <VoiceRecorder
    onSend={handleVoiceMessage}
    disabled={sending || !conversation?.isInServiceWindow}
  />
)}
```

> **ملاحظة:** الملف بالفعل فيه `/api/whatsapp/upload-send` route اللي بيرفع الملفات لـ R2 ويبعتها. مش محتاج route جديد.

#### قائمة التحقق
- [ ] زر Mic يظهر لما textarea فاضي
- [ ] التسجيل يبدأ ويوقف بسلاسة
- [ ] مؤقت يعرض مدة التسجيل
- [ ] زر إلغاء يحذف التسجيل
- [ ] بعد الوقف يعرض خيار إرسال/حذف
- [ ] الإرسال يرفع الملف عبر upload-send
- [ ] العميل يسمع الرسالة الصوتية في الواتس
- [ ] Browser asks for microphone permission

---

### ميزة 19: WhatsApp Flows 📱
**الأولوية:** 🟢 منخفضة  
**الصعوبة:** صعب  
**التأثير:** نماذج تفاعلية كاملة داخل الواتس

#### الوصف
WhatsApp Flows يسمح بإنشاء نماذج تفاعلية (screens + inputs + buttons) داخل الواتس. مثال: نموذج طلب خدمة، حجز موعد، استبيان رضا.

> **ملاحظة مهمة:** هذه الميزة متقدمة وتحتاج إعداد على Meta Business Manager + endpoint خارجي. يُنفّذ آخر شيء.

#### المتطلبات المسبقة (خارج الكود)
1. دخول Meta Business Manager → WhatsApp Manager → Account Tools → Flows
2. إنشاء Flow جديد (مثلاً "طلب خدمة CVeeez")
3. تصميم الـ screens (screen 1: اختيار خدمة, screen 2: بيانات شخصية, screen 3: تأكيد)
4. نشر الـ Flow (status: PUBLISHED)
5. الحصول على الـ `flow_id`

#### WhatsApp API — Send Flow Message
```json
{
  "messaging_product": "whatsapp",
  "to": "+201012345678",
  "type": "interactive",
  "interactive": {
    "type": "flow",
    "header": { "type": "text", "text": "طلب خدمة CVeeez" },
    "body": { "text": "املأ النموذج التالي لطلب خدمتك" },
    "footer": { "text": "CVeeez" },
    "action": {
      "name": "flow",
      "parameters": {
        "flow_message_version": "3",
        "flow_token": "unique-token-per-request",
        "flow_id": "YOUR_FLOW_ID",
        "flow_cta": "ابدأ الطلب",
        "flow_action": "navigate",
        "flow_action_payload": {
          "screen": "FIRST_SCREEN_ID"
        }
      }
    }
  }
}
```

#### التعديلات المطلوبة (مستوى عالي)

**ملف 1: `src/lib/whatsapp-api.ts`**
```tsx
export async function sendFlowMessage(
  to: string,
  flowId: string,
  headerText: string,
  bodyText: string,
  footerText: string,
  ctaText: string,
  firstScreenId: string
): Promise<string> {
  const data = await callWhatsAppApi(`${getPhoneNumberId()}/messages`, 'POST', {
    messaging_product: 'whatsapp',
    to,
    type: 'interactive',
    interactive: {
      type: 'flow',
      header: { type: 'text', text: headerText },
      body: { text: bodyText },
      footer: { text: footerText },
      action: {
        name: 'flow',
        parameters: {
          flow_message_version: '3',
          flow_token: crypto.randomUUID(),
          flow_id: flowId,
          flow_cta: ctaText,
          flow_action: 'navigate',
          flow_action_payload: { screen: firstScreenId },
        },
      },
    },
  });
  return data.messages?.[0]?.id || '';
}
```

**ملف 2: `src/app/api/whatsapp/flows/route.ts` (جديد)**
```tsx
// POST — Endpoint لاستقبال بيانات الـ Flow من Meta (webhook)
// Meta بيبعت response_json لما العميل يكمل الـ Flow
// لازم ترجع 200 OK مع decrypted response

// GET — جلب قائمة الـ Flows المتاحة من Meta API
// GET https://graph.facebook.com/v22.0/{WABA_ID}/flows
```

**ملف 3: UI**
- زر "إرسال نموذج" في toolbar
- Dialog لاختيار الـ Flow

> **هذه الميزة تُنفّذ بعد اكتمال الميزات 1-18 وتحتاج تنسيق مع إعدادات Meta.**

#### قائمة التحقق
- [ ] إنشاء Flow في Meta Business Manager
- [ ] API function لإرسال Flow message
- [ ] Webhook endpoint لاستقبال completions
- [ ] UI لاختيار وإرسال Flow
- [ ] بيانات الـ Flow تتحفظ في Firestore

---

## ═══════════════════════════════════════════════════
## جدول التنفيذ المقترح
## ═══════════════════════════════════════════════════

```
المرحلة 1 — الأساسيات (ينفذ أولاً):
┌─────────────────────────────────────────────────────┐
│ ميزة 1: Emoji Picker .............. [سهل]     ⬜   │
│ ميزة 2: الردود السريعة ............ [سهل]     ⬜   │
│ ميزة 3: الرد على رسالة (Quote) .... [متوسط]   ⬜   │
│ ميزة 4: Reaction .................. [سهل]     ⬜   │
│ ميزة 5: ملاحظات داخلية ........... [سهل]     ⬜   │
│ ميزة 6: بحث في الرسائل ........... [متوسط]   ⬜   │
└─────────────────────────────────────────────────────┘

المرحلة 2 — WhatsApp API رسمية:
┌─────────────────────────────────────────────────────┐
│ ميزة 7: Typing Indicator .......... [سهل]     ⬜   │
│ ميزة 8: Interactive Lists ......... [متوسط]   ⬜   │
│ ميزة 9: CTA URL Buttons .......... [سهل]     ⬜   │
└─────────────────────────────────────────────────────┘

المرحلة 3 — إدارة المحادثات:
┌─────────────────────────────────────────────────────┐
│ ميزة 10: Tags/Labels .............. [متوسط]   ⬜   │
│ ميزة 11: تحويل المحادثة .......... [متوسط]   ⬜   │
│ ميزة 12: حالة المحادثة ........... [سهل]     ⬜   │
└─────────────────────────────────────────────────────┘

المرحلة 4 — AI:
┌─────────────────────────────────────────────────────┐
│ ميزة 13: ملخص المحادثة ........... [سهل]     ⬜   │
│ ميزة 14: ترجمة تلقائية ........... [متوسط]   ⬜   │
│ ميزة 15: تحليل المشاعر ........... [سهل]     ⬜   │
└─────────────────────────────────────────────────────┘

المرحلة 5 — إنتاجية:
┌─────────────────────────────────────────────────────┐
│ ميزة 16: إشعارات صوتية ........... [سهل]     ⬜   │
│ ميزة 17: اختصارات كيبورد ......... [سهل]     ⬜   │
│ ميزة 18: تسجيل صوتي .............. [متوسط]   ⬜   │
│ ميزة 19: WhatsApp Flows ........... [صعب]     ⬜   │
└─────────────────────────────────────────────────────┘
```

### الأولويات الحرجة (ينفذ فوراً)
1. **إصلاح باغ `list_reply`** في `parseMessageContent` (ميزة 8 / باغ مذكور في المقدمة)
2. **ميزة 1 + 2 + 3** — الأكثر تأثيراً على إنتاجية المودريتور اليومية
3. **ميزة 7** — Typing Indicator بسيط ويفرق كتير في الـ UX

---

## ═══════════════════════════════════════════════════
## ملاحظات تقنية مهمة
## ═══════════════════════════════════════════════════

### 1. حزمة واحدة مطلوبة (ميزة 1 فقط)
```bash
npm install @emoji-mart/react @emoji-mart/data
```
**كل الميزات الباقية (2-19)** تستخدم أدوات موجودة في المشروع. لا حاجة لـ npm install إضافي.

### 2. Firestore Collections جديدة
| Collection Path | تُستخدم في |
|----------------|------------|
| `whatsapp_conversations/{id}/notes` | ميزة 5 + 11 |
| `whatsapp_settings/quick_replies` | ميزة 2 |
| `whatsapp_settings/tags` | ميزة 10 (اختياري) |

### 3. API Routes جديدة
| Route | Methods | تُستخدم في |
|-------|---------|------------|
| `/api/whatsapp/quick-replies` | GET, POST, PATCH, DELETE | ميزة 2 |
| `/api/whatsapp/notes` | GET, POST, DELETE | ميزة 5 |
| `/api/whatsapp/ai` | POST | ميزة 13, 14 |
| `/api/whatsapp/flows` | GET, POST | ميزة 19 |

### 4. كمبوننتات جديدة
| Component | حجم تقريبي | تُستخدم في |
|-----------|-----------|------------|
| `quick-replies.tsx` | ~100 سطر | ميزة 2 |
| `internal-notes.tsx` | ~140 سطر | ميزة 5 |
| `list-message-builder.tsx` | ~200 سطر | ميزة 8 |
| `transfer-dialog.tsx` | ~120 سطر | ميزة 11 |
| `voice-recorder.tsx` | ~130 سطر | ميزة 18 |

### 5. مشكلة حجم chat-panel.tsx 🔴
**الملف حالياً ~1370 سطر وهيكبر أكتر مع الميزات الجديدة.**  
**التقسيم المقترح (ينفذ بعد اكتمال المرحلة 1):**
```
src/components/whatsapp/
├── chat-panel.tsx          # الهيكل + state + layout (~500 سطر)
├── message-bubble.tsx      # عرض رسالة واحدة + reactions + quote (~300 سطر)
├── compose-bar.tsx         # شريط الكتابة + emoji + voice + attachments (~250 سطر)
├── chat-header.tsx         # Header + lead dropdown + all action buttons (~200 سطر)
└── [الملفات الجديدة أعلاه]
```

### 6. env vars إضافية
**لا يوجد env vars جديدة مطلوبة.** كل الميزات تستخدم نفس WhatsApp API credentials الموجودة.

### 7. قاعدة ذهبية: Service Window (24 ساعة) ⏰
| نوع الرسالة | يحتاج نافذة خدمة؟ |
|-------------|-------------------|
| Text, Image, Document, Audio, Video | ✅ نعم |
| Typing Indicator, Reaction, Reply, Interactive List, CTA URL | ✅ نعم |
| Template Messages | ❌ لا — ينفع في أي وقت |

**الكود الحالي بالفعل يتابع `isInServiceWindow`.** لازم كل الأزرار الجديدة تكون `disabled` لو النافذة مغلقة.

### 8. WhatsApp API Version
المشروع يستخدم **v22.0**. كل الميزات (typing indicators, CTA URL, interactive lists, reactions, contextual replies) مدعومة من v22.0+.

### 9. تذكير — `.trim()` في env vars
كل env vars محتاجة `.trim()` عند القراءة بسبب مشكلة `\r\n` معروفة في Vercel.
