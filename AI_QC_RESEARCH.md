# بحث: استخدام الذكاء الاصطناعي في فحص جودة السيَر الذاتية (QC)
# AI-Powered CV Quality Control — Research & Reference Document

> **الخلاصة**: نعم، ينفع نستخدم AI يساعد في فحص الجودة بشكل كبير. المشروع بالفعل فيه `auto-qc.ts` بيقارن البيانات النصية، لكن ممكن نوسعه ليشمل فحص ملف الـ PDF/التصميم نفسه باستخدام Vision AI. أرخص طريقة هي **Google Gemini 2.5 Flash-Lite** (في تير مجاني!) أو **Gemini 2.5 Flash** اللي بالفعل مستخدم في المشروع.

---

## 📋 جدول المحتويات

1. [الوضع الحالي](#1-الوضع-الحالي)
2. [مقارنة مقدمي خدمات الـ AI](#2-مقارنة-مقدمي-خدمات-الـ-ai)
3. [تقدير التكلفة لـ CVeeez](#3-تقدير-التكلفة-لـ-cveeez)
4. [الطريقة الأرخص للتنفيذ](#4-الطريقة-الأرخص-للتنفيذ)
5. [خطة التنفيذ](#5-خطة-التنفيذ)
6. [البرومبت المقترح](#6-البرومبت-المقترح)
7. [معمارية الكود](#7-معمارية-الكود)
8. [المخاطر والقيود](#8-المخاطر-والقيود)

---

## 1. الوضع الحالي

### ✅ ما هو موجود بالفعل (`src/ai/flows/auto-qc.ts`)

المشروع فيه Phase 1 من الـ Auto-QC:
- **Provider**: Google Gemini 2.5 Flash عبر Genkit
- **ما يفعله**: يقارن البيانات الأصلية للعميل (اسم، وظيفة، تعليم، خبرات) بالنص اللي الـ AI ولّده
- **النتيجة**: `passed` (boolean) + `score` (0-100) + `issues[]` مع severity levels
- **الحالة**: Informational only — لا يمنع التسليم

### ❌ ما لا يفعله حاليًا

| الفحص | موجود؟ | ملاحظة |
|--------|--------|--------|
| مقارنة النصوص (بيانات عميل ↔ CV text) | ✅ | يعمل بالفعل |
| فحص ملف PDF الفعلي (التصميم) | ❌ | يحتاج Vision AI |
| فحص التنسيق على Canva (خطوط، ألوان، محاذاة) | ❌ | يحتاج Vision AI |
| فحص ATS Keywords في الملف النهائي | ❌ | يحتاج PDF parsing أو Vision |
| فحص جودة التصدير PDF | ❌ | يحتاج Vision AI |

### 📋 الـ 10 بنود اللي في الـ QC Checklist

| # | البند | الفئة | هل الـ AI يقدر يفحصه؟ |
|---|--------|--------|----------------------|
| 1 | اسم العميل مكتوب صح ومطابق | data | ✅ نعم (موجود) |
| 2 | رقم الموبايل / الإيميل مطابق | data | ✅ نعم (موجود) |
| 3 | المسمى الوظيفي مطابق | data | ✅ نعم (موجود) |
| 4 | أسماء الشركات والتواريخ مطابقة | data | ✅ نعم (موجود) |
| 5 | اسم الجامعة والدرجة العلمية مطابقين | data | ✅ نعم (موجود) |
| 6 | مفيش مهارات الـ AI ضافها من عنده | ai | ✅ نعم (موجود) |
| 7 | مفيش أرقام الـ AI اخترعها | ai | ✅ نعم (موجود) |
| 8 | التنسيق على Canva سليم | design | 🆕 يحتاج Vision AI |
| 9 | ملف PDF شكله سليم | design | 🆕 يحتاج Vision AI |
| 10 | Keywords المهمة موجودة (ATS) | ats | 🆕 يحتاج Vision/OCR |

**الخلاصة**: 7 من 10 بنود **بالفعل ممكن يتفحصوا بالكود الموجود**. الـ 3 المتبقية تحتاج Vision AI لفحص ملف الـ PDF مباشرة.

---

## 2. مقارنة مقدمي خدمات الـ AI

### 📊 جدول مقارنة الأسعار (لكل مليون Token)

| Provider | Model | Input | Output | Vision? | ملاحظات |
|----------|-------|-------|--------|---------|---------|
| **🏆 Google** | Gemini 2.5 Flash-Lite | $0.10 | $0.40 | ✅ | **فيه تير مجاني!** |
| **🏆 Google** | Gemini 2.5 Flash | $0.30 | $2.50 | ✅ | **مستخدم بالفعل في المشروع + تير مجاني** |
| Google | Gemini 2.5 Pro | $1.25 | $10.00 | ✅ | غالي — مش محتاجينه |
| OpenAI | GPT-4.1-nano | $0.20 | $0.80 | ✅ | أرخص OpenAI |
| OpenAI | GPT-4.1-mini | $0.80 | $3.20 | ✅ | - |
| OpenAI | GPT-4.1 | $3.00 | $12.00 | ✅ | غالي |
| Anthropic | Claude Haiku 4.5 | $1.00 | $5.00 | ✅ | - |
| Anthropic | Claude Sonnet 4.6 | $3.00 | $15.00 | ✅ | - |
| **DeepSeek OCR** | (via Vertex AI) | $0.30/MTok | $1.20/MTok | ✅ OCR | $0.0003/صفحة |
| **Mistral OCR** | (via Vertex AI) | - | - | ✅ OCR | $0.0005/صفحة |

### 🆓 Google Gemini Free Tier

> **أهم معلومة**: Google بتوفر تير مجاني لـ Gemini API!

- **Free tier للاستخدام القياسي** (عبر `ai.google.dev`)
- يشمل: text + image + PDF input
- مناسب جدًا لحجم CVeeez (~500 task/شهر)
- الـ PDF بيتحسب كـ image input (كل صفحة = صورة واحدة)

### 📐 طريقة حساب التكلفة للصور/PDF

| Provider | طريقة الحساب |
|----------|-------------|
| **Google Gemini** | كل صفحة PDF = صورة واحدة → ~258 token/صورة |
| **OpenAI GPT-4.1** | Tile-based: ~170 token لكل tile (512×512) |
| **Claude** | ~1,600 token لكل صورة ~1MP (1092×1092) |

---

## 3. تقدير التكلفة لـ CVeeez

### الافتراضات
- **~500 task/شهر** (تقدير من الداشبورد)
- **~1-2 صفحة لكل CV** (متوسط)  
- **كل صفحة PDF ≈ 258 token** (input — Gemini)
- **Output ≈ 500 token** لكل QC response (JSON مع النتائج)

### حساب التكلفة الشهرية

| Provider | Model | تكلفة شهرية تقديرية | ملاحظات |
|----------|-------|---------------------|---------|
| **🏆 Google Gemini** | 2.5 Flash-Lite | **$0.00 (مجاني!)** | Free tier يغطي الحجم |
| **🏆 Google Gemini** | 2.5 Flash | **$0.00 (مجاني!)** | Free tier يغطي الحجم |
| Google Gemini | 2.5 Flash (لو اتخطى Free tier) | **~$0.77/شهر** | رخيص جدًا |
| OpenAI | GPT-4.1-nano | **~$0.30/شهر** | بدون free tier |
| OpenAI | GPT-4.1-mini | **~$1.10/شهر** | - |
| Claude | Haiku 4.5 | **~$2.60/شهر** | - |
| DeepSeek OCR | via Vertex | **~$0.30/شهر** | $0.0003 × 1000 صفحة |
| Mistral OCR | via Vertex | **~$0.50/شهر** | $0.0005 × 1000 صفحة |

### 🎯 الخلاصة

> **باستخدام Gemini 2.5 Flash (المستخدم بالفعل في المشروع): التكلفة = صفر تقريبًا!**
> 
> حتى لو اتخطى الـ Free tier، التكلفة أقل من دولار في الشهر.

---

## 4. الطريقة الأرخص للتنفيذ

### 🏆 الخيار الأفضل: توسيع الـ Auto-QC الحالي مع Vision

**ليه ده الأفضل؟**

1. **مجاني**: Gemini 2.5 Flash بالفعل مستخدم + Free tier يغطي
2. **بدون dependencies جديدة**: Genkit و Google AI plugin بالفعل مثبتين
3. **بدون API keys جديدة**: نفس الـ credentials الحالية
4. **Vision مدمج**: Gemini 2.5 Flash يدعم PDF/Image input مباشرة

### المقاربة

```
Phase 1 (موجود): Text Comparison  ← auto-qc.ts
Phase 2 (جديد):  Visual QC        ← visual-qc.ts (يفحص PDF مباشرة)
Phase 3 (مستقبلي): Full Auto       ← يدمج Phase 1 + 2 ويعطي تقرير شامل
```

| Phase | ما يفحصه | التكلفة |
|-------|----------|---------|
| Phase 1 (موجود) | بنود 1-7 (بيانات + AI) | ~$0/شهر |
| Phase 2 (جديد) | بنود 8-10 (تصميم + ATS) | ~$0/شهر (Free tier) |
| Phase 3 | كل البنود مع تقرير موحد | ~$0/شهر |

---

## 5. خطة التنفيذ

### Phase 2: Visual QC (التصميم + ATS)

#### الخطوات:

1. **إنشاء `src/ai/flows/visual-qc.ts`**:
   - Input: URL الـ PDF + بيانات العميل الأصلية
   - يحمّل الـ PDF كـ buffer
   - يبعته لـ Gemini مع prompt مخصص
   - Output: JSON مع نتائج فحص التصميم و ATS

2. **إضافة API route** `src/app/api/visual-qc/route.ts`:
   - يستقبل task ID
   - يجيب الـ delivery PDF URL من Firestore
   - يشغل الـ visual-qc flow
   - يرجع النتائج

3. **تحديث الـ QC Tab** `src/components/qc-checklist/qc-checklist-tab.tsx`:
   - زر "فحص AI تلقائي" 🤖
   - يبعت request للـ API
   - يعرض النتائج جنب كل بند

4. **حفظ النتائج في Firestore**:
   - حقل `autoVisualQC` في الـ task document
   - تاريخ الفحص + النتائج

### Timeline تقديري:

```
الخطوة 1: visual-qc.ts flow          → ملف واحد
الخطوة 2: API route                  → ملف واحد  
الخطوة 3: تعديل QC Tab UI           → تعديل ملف موجود
الخطوة 4: Firestore integration      → تعديلات بسيطة
```

---

## 6. البرومبت المقترح

### Visual QC Prompt (لفحص ملف PDF)

```
أنت مراجع جودة محترف للسير الذاتية (CVs/Resumes).

سأرسل لك ملف PDF لسيرة ذاتية.
افحص الملف وأعطني تقرير جودة بناءً على المعايير التالية:

**1. فحص التصميم والتنسيق (design):**
- هل التنسيق العام متناسق ومحترف؟
- هل الخطوط موحدة ومقروءة؟
- هل الألوان متناسقة؟
- هل المحاذاة (alignment) سليمة في كل الأقسام؟
- هل فيه أي نص مقطوع أو خارج الصفحة؟
- هل المسافات بين الأقسام متناسقة؟
- هل الـ PDF تم تصديره بشكل سليم (مفيش artifacts أو مشاكل)؟

**2. فحص المحتوى (data matching):**
لدي البيانات الأصلية للعميل:
- الاسم: {{clientName}}
- المسمى الوظيفي: {{clientJobTitle}}
- الإيميل: {{clientEmail}}
- الموبايل: {{clientPhone}}

تأكد من أن هذه البيانات تظهر بشكل صحيح في الـ PDF.

**3. فحص ATS (Applicant Tracking System):**
- هل الكلمات المفتاحية (keywords) المهمة للوظيفة "{{clientJobTitle}}" موجودة؟
- هل تنسيق الملف قابل للقراءة بواسطة أنظمة الـ ATS؟
- هل العناوين واضحة ومنظمة (Experience, Education, Skills)؟

**Output Format (JSON):**
{
  "overallScore": 0-100,
  "passed": true/false,
  "designCheck": {
    "score": 0-100,
    "issues": [{ "description": "...", "severity": "critical|warning|info" }]
  },
  "dataCheck": {
    "score": 0-100,
    "issues": [{ "description": "...", "severity": "critical|warning|info" }]
  },
  "atsCheck": {
    "score": 0-100,
    "issues": [{ "description": "...", "severity": "critical|warning|info" }]
  },
  "suggestions": ["اقتراح 1", "اقتراح 2"]
}

اكتب كل الأوصاف والاقتراحات بالعربية.
```

---

## 7. معمارية الكود

### ملف `src/ai/flows/visual-qc.ts` المقترح

```typescript
'use server';
import { ai } from '@/ai/genkit';
import { z } from 'genkit';

const VisualQcInputSchema = z.object({
  pdfUrl: z.string().describe('URL of the delivery PDF'),
  clientName: z.string(),
  clientJobTitle: z.string(),
  clientEmail: z.string().optional(),
  clientPhone: z.string().optional(),
});

const VisualQcOutputSchema = z.object({
  overallScore: z.number(),
  passed: z.boolean(),
  designCheck: z.object({
    score: z.number(),
    issues: z.array(z.object({
      description: z.string(),
      severity: z.enum(['critical', 'warning', 'info']),
    })),
  }),
  dataCheck: z.object({
    score: z.number(),
    issues: z.array(z.object({
      description: z.string(),
      severity: z.enum(['critical', 'warning', 'info']),
    })),
  }),
  atsCheck: z.object({
    score: z.number(),
    issues: z.array(z.object({
      description: z.string(),
      severity: z.enum(['critical', 'warning', 'info']),
    })),
  }),
  suggestions: z.array(z.string()),
});

export type VisualQcOutput = z.infer<typeof VisualQcOutputSchema>;

export async function runVisualQc(input: z.infer<typeof VisualQcInputSchema>): Promise<VisualQcOutput> {
  // 1. Fetch PDF as buffer
  const response = await fetch(input.pdfUrl);
  const pdfBuffer = Buffer.from(await response.arrayBuffer());
  const pdfBase64 = pdfBuffer.toString('base64');

  // 2. Send to Gemini with Vision
  const { output } = await ai.generate({
    model: 'googleai/gemini-2.5-flash',
    prompt: [
      {
        media: {
          contentType: 'application/pdf',
          url: `data:application/pdf;base64,${pdfBase64}`,
        },
      },
      {
        text: VISUAL_QC_PROMPT
          .replace('{{clientName}}', input.clientName)
          .replace('{{clientJobTitle}}', input.clientJobTitle)
          .replace('{{clientEmail}}', input.clientEmail || 'N/A')
          .replace('{{clientPhone}}', input.clientPhone || 'N/A'),
      },
    ],
    output: { schema: VisualQcOutputSchema },
  });

  return output!;
}

const VISUAL_QC_PROMPT = `أنت مراجع جودة محترف للسير الذاتية...`; // البرومبت الكامل من القسم السابق
```

### API Route: `src/app/api/visual-qc/route.ts`

```typescript
import { NextRequest, NextResponse } from 'next/server';
import { runVisualQc } from '@/ai/flows/visual-qc';
// ... auth validation, fetch task data, call runVisualQc, save results
```

### تعديل الـ QC Tab

```
[زر 🤖 "فحص AI تلقائي"]
     ↓
  Loading spinner
     ↓
  ✅ نتيجة الفحص:
  ├── التصميم: 85/100 ✅
  ├── البيانات: 100/100 ✅
  ├── ATS: 70/100 ⚠️
  └── اقتراحات: [...]
```

---

## 8. المخاطر والقيود

### ⚠️ قيود يجب الانتباه لها

| القيد | التفاصيل | الحل |
|-------|----------|------|
| **Free tier limits** | Google قد تغير حدود الـ Free tier | مراقبة الاستهلاك شهريًا |
| **دقة الـ AI** | ممكن يغلط في بعض الفحوصات | الـ AI يساعد فقط — القرار النهائي للمراجع البشري |
| **Rate limits** | Free tier له حد requests/دقيقة | إضافة retry logic + queue لو لزم |
| **حجم الـ PDF** | ملفات كبيرة تاخد وقت أطول | حد أقصى 10MB + timeout مناسب |
| **تصميمات معقدة** | بعض التنسيقات صعب الـ AI يقيمها | التنسيق الـ Canva غالبًا standard |
| **Hallucination** | الـ AI ممكن يخترع مشاكل مش موجودة | المراجعة البشرية ضرورية |

### 🛡️ توصيات أمنية

1. **لا ترسل بيانات حساسة** بدون تشفير
2. **استخدم service account** بدلاً من API key عادي
3. **Rate limit** على الـ API route لمنع الإساءة
4. **لا تحفظ** الـ PDF content في logs

---

## 📌 الخلاصة النهائية

| السؤال | الإجابة |
|--------|---------|
| هل ينفع نستخدم AI في الـ QC؟ | **نعم، 100%** |
| هل المشروع جاهز لده؟ | **أيوه، 70% جاهز (auto-qc.ts موجود)** |
| أرخص طريقة؟ | **Gemini 2.5 Flash (مجاني!) — بالفعل مستخدم** |
| التكلفة الشهرية؟ | **$0 (Free tier) إلى ~$0.77/شهر** |
| هل يحتاج provider جديد؟ | **لا! نفس الـ Google AI الحالي** |
| هل يحتاج API keys جديدة؟ | **لا! نفس الـ credentials** |
| أكتر حاجة هتفرق؟ | **Phase 2: Visual QC — فحص ملف PDF بالـ Vision** |

### ⚡ Quick Win

الطريقة الأسرع لإضافة Visual QC:
1. ملف واحد جديد: `visual-qc.ts` 
2. API route واحد
3. زر واحد في الـ QC Tab
4. **صفر تكلفة إضافية**

---

*تم إعداد هذا المستند بتاريخ: يناير 2025*  
*المصادر: ai.google.dev/pricing, openai.com/api/pricing, anthropic.com/pricing, cloud.google.com/vertex-ai/pricing*
