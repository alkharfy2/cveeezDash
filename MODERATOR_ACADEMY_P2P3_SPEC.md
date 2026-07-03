# P2-P3 — Spec تفصيلي: المحاكاة + التقييم الشهادي

> مكمّل لـ `MODERATOR_ACADEMY_PLAN.md`. ده الجزء الأخطر — بيحوّل الأكاديمية من "اختبار معرفة" لـ"شهادة تأهيل قابلة للدفاع". لازم يتراجع ويتّعتمد قبل أي كود.
> **P0 + P1 خلصوا** (أوث معزول + النظري). ده بيغطّي **P2 (محاكاة تدريبية)** و**P3 (اختبار حقيقي)**.

---

## 0) المبادئ الحاكمة (من المراجعة العدائية — إلزامية)
1. **transcript موثوق من السيرفر (C2):** السيرفر يولّد ويوقّت كل رد عميل؛ التقييم للنص المحفوظ فقط؛ كل حساب سرعة/تعدد في TypeScript مش في البرومبت.
2. **مُقيِّم محدَّد + معاير + بشري (C3/H6):** موديل مثبّت، `temperature:0`+seed، **fail-closed لطابور بشري**، golden set، ومراجعة بشرية إلزامية على الحدّي + الـhard-fails.
3. **عائلة موديل مختلفة للحَكَم عن العميل (H5):** يقتل self-preference bias.
4. **العتبات standard-set (H4):** Contrasting Groups، مش أرقام عشوائية.
5. **المرحلة 3 تكيّفية 12–25 مش 150 (M4):** stopping إحصائي.
6. **BARS + evidence-first + renormalization (H2/M6):** تقييم سلوكي مربوط باقتباس، وإعادة توزيع الأوزان للأبعاد المنطبقة بس.
7. **حوكمة تشغيل (H3):** سقف تزامن + kill-switch للطلبات + تقييم offline.
8. **PII:** الـLLM ياخد نسخة **مُنقّاة** دايمًا (السند القانوني اتحل — راجع الخطة §4؛ ده ضبط هندسي).

---

## 1) نموذج البيانات (Collections جديدة)

```
academy_personas {
  id, archetype, sourceMode: 'synthetic'|'seeded'|'replay',
  label,                       // بانر الشاشة (إجباري)
  profile, industry, market, difficulty,
  goal,                        // هدف العميل المخفي (server-only)
  objectionBank[], ghostRule,  // سلوك
  openingMessage, styleHints,
  replayTranscript?[],         // للـreplay: النص الحقيقي (يتعرض للمتدرّب)
  redactedTranscript?[]        // نسخة محذوف منها الـPII (للمُقيِّم + للـsynthetic seed)
}

academy_sim {                  // محادثة محاكاة واحدة (server-authoritative)
  id, userId, stage: 2|3, personaId, sourceMode, label,
  status: 'active'|'ended'|'graded',
  turns: [{ role:'customer'|'trainee', text, at, latencyMs }],  // at = ساعة السيرفر
  serverState,                 // hidden: مؤشر الـreplay / intent / turnCount
  endReason?, score?, rubric?, hardFails?, verdict?, correction?,
  startedAt, endedAt, gradedAt, gradedBy?
}

academy_review {               // طابور المراجعة البشرية (borderline + hard-fail + عينة)
  id, simId, userId, reason, aiVerdict, humanVerdict?, reviewedBy?, at
}

academy_audit { id, actor, action, target, at }   // append-only (Admin SDK)
```
> `academy_sim/personas/review/audit` مقفولين في `firestore.rules` (كتابة server-side فقط — نفس نمط P0).

---

## 2) استخراج الشخصيات + التنقية (Admin SDK job)

> ⚠️ **قرار المالك (حاكم على الجدول تحت): المصدر = محادثات «تمت البيع» (`purchased`) فقط.** السبب: دي محادثات **مثبت إنها قابلة للإغلاق** (اشترى فعلاً)، وعندنا فيها الـ**close الحقيقي كمعيار (ground truth)** نحكم بعدل. والاعتراضات اللي اتهندلت لحد البيع موجودة جواها → فالاعتراض بيتّختبر ضمنيًا.
>
> **الاستعلام الأساسي:** `whatsapp_conversations where tags array-contains 'purchased'` (نمط `sales-stats.ts:63`؛ ~106+ شات مدفوع — memory: sales-ai-overhaul). **الأرشيتايبس بقت رحلات شراء** (معترض-اشترى / متردد-اشترى / مستعجل / خليج / أبسيل / مباشر) مش مشتري-vs-غير-مشتري. الجدول تحت مرجع للإشارات بس.
>
> **ground truth:** لكل شخصية نخزّن الـ**close الحقيقي** (الرسائل اللي قفلت البيعة) كمرجع للمُقيِّم → «هل المتدرّب وصل لإغلاق مكافئ؟».
>
> **اختياري:** ده بيختبر «قفل القابل للإغلاق» ممتاز، لكن **مبيختبرش** التعامل الراقي مع عميل مش هيشتري نهائيًا (خسارة/جوست). لو عايز تختبر ده كمان → شخصيات **synthetic** للحالات الصعبة (من غير لمس محادثات خاسرة حقيقية). افتراضيًا: **purchased فقط**.

`src/lib/academy/persona-extractor.ts` (يشتغل يدوي/دوري):
- بيمسح `whatsapp_conversations` + `whatsapp_messages` ويطلّع الأرشيتايبس بالإشارات الحقيقية (من خريطة الداتا في الخطة §4):
  | أرشيتايب | الاستعلام |
  |---|---|
  | جوستر | `messageCount≤3` + `lastMessageDirection='outbound'` + tag `followed_up_no_reply` |
  | معترض سعر | `hasReceivedQuote=false` + funnel `pricing_inquiry`/`objection` |
  | مشتري | tag `purchased` / `leadLevel∈{hot,on_fire}` |
  | خليج | market `SA` + اهتمام `gulf_cv` |
  | بيسأل ويسكت | `messageCount≥2` + سكوت 7–90ي + بدون `commitment` |
  | زعلان | `toxicity-filter` ANGRY/FRUSTRATION + `escalated` |
- **التنقية (redaction):** أسماء→أسماء وهمية ثابتة، أرقام→وهمية بنفس البادئة، حذف إيميلات/أرقام قومية/دفع/روابط → `redactedTranscript`.
- للـ`replay`: نسيب `replayTranscript` الحقيقي (للعرض للمتدرّب) + `redactedTranscript` (للمُقيِّم).
- للـ`synthetic`/`seeded`: نبني شخصيات من التوزيعات + مقتطفات مُنقّاة.

---

## 3) محرّك العميل-AI (`src/ai/flows/academy-customer.ts`)

نعكس `sales-ai-service.ts`:
- **System prompt (~400–600 توكن — H3):** «إنت العميل [الأرشيتايب]، هدفك المخفي [goal]، بنك اعتراضاتك [...]، بتتكلم مصري، بتتصرف حسب رد المودريتور».
- **Input:** رسالة المتدرّب + الهيستوري + الشخصية.
- **Output (Zod):** `{ customerReply, buyingIntent 0-1, objectionRaised, satisfied, endedConversation, endReason }`.
- **الموديل:** `gemini-2.5-flash-lite` / DiffusionGemma عبر `makeRotatingGeminiOp` (رخيص/سريع، وعائلة مختلفة عن الحَكَم).
- **قواعد الإنهاء:** العميل بيقفل لو `satisfied` (اشترى) أو أحبط/جوست أو وصل سقف الأدوار (8–12). `endReason` بيتسجّل.
- **الجوست:** شخصية الجوستر **متردّش** إلا لو رسالة المتدرّب فيها **قيمة حقيقية** (فحص خفيف)، غير كده تفضل ساكتة → المتدرّب لازم يتابع بقيمة.
- **`replay`:** ردود العميل من النص الحقيقي (تتعاد)، والـAI يرتجل **بس** لو المتدرّب حاد عن المسار (branch detection).

---

## 4) الـTranscript الموثوق (C2)

`POST /api/academy/turn` `{ simId, traineeText }`:
1. تحقّق الكوكي + ملكية الـsim (getCandidate).
2. append دور المتدرّب بـ`at`=ساعة السيرفر + `latencyMs` (من آخر دور عميل).
3. ولّد دور العميل (أو replay) → append بـ`at` السيرفر.
4. احفظ → رجّع **رد العميل فقط**. الكلاينت مابيبعتش توقيتات ولا ردود عميل.
- التقييم بيقرأ `academy_sim.turns` المحفوظ **بس**. السرعة/التعدد تتحسب في TS.
- idempotency key لكل turn (ضد الدبل-تاب — H3).

---

## 5) المُقيِّم (`src/ai/flows/academy-grader.ts`) — القلب القابل للدفاع

على نمط `conversation-qc.ts`:
- **الموديل:** مثبّت + إصدار + `temperature:0` + seed. **عائلة مختلفة عن العميل** (يُفضّل حَكَم مش-Gemini، مثلاً Zen مدفوع، لقتل self-preference). **مايعملش fallback لـflash-lite** — عند أي خطأ → طابور بشري.
- **الرُبريك (BARS، كل بُعد 0–3 بمرساة + وزن):** الأبعاد من الخطة §6. **renormalization:** لو بُعد N/A (تعدد في single-customer، أو اعتراض مااتطرحش) → يتشال والأوزان تتعاد توزيعها.
- **evidence-first:** لكل بُعد، الحَكَم **لازم يقتبس رسالة المتدرّب بالنص** (متحقَّق substring؛ اقتباس متألّف → درجة باطلة → طابور بشري) **قبل** ما يدّي الدرجة.
- **Output (Zod):** `{ dimensions:[{key,score,weight,evidenceQuote,note}], weightedScore, hardFails[], verdict, summary }`.
- **الـLLM ياخد `redactedTranscript`** (صفر PII).

### hard-fails — فاحص deterministic منفصل (TS، **مش** `validateAiReply`)
- جدول أسعار دقيق لكل خدمة (**VIP=980**، CV ATS 250/450/500…) → أي سعر غلط = fail.
- قائمة عبارات الضمان (لازم «استرجاع 100%»؛ نسبة غلط = fail).
- أي اسم عميل حقيقي من `clients` في مخرجات المتدرّب = **PII fail**.
- وعد بشغل مضمون / شهادة متألّفة / رقم دفع غير رسمي.
- `gradedBy:{model,version,temperature,seed}` بيتخزّن في كل نتيجة.

### human-in-the-loop (إلزامي — C3/H6)
النطاق الحدّي + أي hard-fail + عينة من الناجحين الواضحين → `academy_review` للمدير. المدير هو **السلطة النهائية** (AI يرشّح، المدير يعتمد).

---

## 6) المعايرة (golden set) — بوابة قبل الإطلاق
- بنبني set مصري بشري (150–250 نص، تقييم مزدوج من أشطر ٢ مودريتور/المدير).
- نشغّل المُقيِّم ونحسب κ/α لكل بُعد + عند العتبة مقابل البشر.
- **بوابة:** α ≥ ~0.7 قبل ما الشهادة تشتغل. + طقم adversarial (كلام محفوظ فاضي لازم الحَكَم يسقّطه). + فحص انحراف ربع سنوي.

---

## 7) العتبات (standard-setting — H4)
- عتبة المرحلة 3 بـ**Contrasting Groups:** شغّل مودريتور معروف شاطر vs ضعيف/تسرّب على نفس المحاكاة، العتبة عند أفضل فصل، مع SEM + نطاق حدّي + false-pass/false-fail، ووثيقة standard-setting.
- المرحلة 2 **تكوينية** (مفيش عتبة صارمة؛ بار تقدّم بيفتح المرحلة 3).

---

## 8) المرحلة 2 — المحاكاة التدريبية (تكوينية)
- N محاكاة (ابدأ ~٢٠–٣٠؛ الـ«50» تقريبية). عميل واحد → ٢–٣ مع بعض قرب الآخر.
- **فيدباك كل 10:** تقرير نمط («بتقول السعر قبل القيمة»…) + نموذج مثالي.
- مش gating؛ بتفتح المرحلة 3 لما الأداء المتحرّك ≥ بار تكويني.

---

## 9) المرحلة 3 — الاختبار الحقيقي (summative، تكيّفي)
- **stopping تكيّفي:** قدّم سيناريوهات مختلطة لحد ما التصنيف (نجاح/رسوب) يثبت إحصائيًا (أغلبهم ≤٢٠؛ الحدّي ياخد أكتر). سقف ~٢٥.
- **تعدد ٣–٥** + ضغط وقت. مختلط: **رحلات شراء مختلفة** (معترض-اشترى/متردد/مستعجل/خليج/أبسيل) بصعوبات متفاوتة — كلها قابلة للإغلاق.
- **تصحيح لكل سيناريو رسب فيه** (النموذج + الغلط + السطر المقتبس).
- **جلسة نهائية بإشراف المدير** (ربط هوية + anti-cheat — M2).
- **تأكيد بشري** على الحدّي/الـhard-fail قبل ما النجاح/الرسوب يبقى نهائي.
- عند النجاح → handoff (D8).

---

## 10) واجهة التعدد (أصعب شاشة)
- شريط جانبي: العملاء النشطين + عدّاد غير مقروء + مؤقّت خمول لكل عميل + التصنيف.
- المنتصف: الشات المختار.
- بنقيس: مين برد وإنت مشغول بغيره، وخلط سعر بين عميلين (cross-contamination).
- موبايل: واحد-في-شاشة بمبدّل.

---

## 11) التشغيل والحوكمة (H3)
- مفتاح **flash-lite مدفوع** للأكاديمية (أو DiffusionGemma أساسي للعميل). الحَكَم على موديل مختلف.
- سقف تزامن مرشّحين + limiter عام + **kill-switch لعدد الطلبات اليومي**.
- autosave كل turn (محفوظ أصلًا) + resume + retry/متعاقبش-عند-خطأ-AI + idempotency.
- **تقييم offline queue** (مش inline أبدًا).

---

## 12) الـHandoff (D8)
- عند نجاح المرحلة 3: `academy_users.status='passed'`. المدير يضغط «فعّل حساب الداشبورد» → transaction (Admin SDK) بينشئ حساب `users` (+ Firebase Auth) مربوط بسجل الأكاديمية + `academy_audit`. النجاح = شرط التفعيل.

---

## 13) ضوابط الخصوصية (بعد حل C1)
- **السند:** سياسة بيانات عند البيع + إفصاح فيسبوك (تدريب) + موظفون بصلاحية + NDA التوظيف. (متأكدين الصياغة تقول «تدريب».)
- **هندسي:** الـLLM ياخد `redactedTranscript` (صفر PII لجوجل) · ووترمارك باسم المرشّح على شاشات replay · retention + auto-purge لبيانات الـsim · `academy_audit` append-only.

---

## 14) التكلفة
- العميل رخيص/سريع؛ الحَكَم قوي/offline/دفعات. تقدير: ~٤٥ محاكاة/مرشّح × ~٨ أدوار = ~٤٠٠ نداء رخيص + ~٤٥ نداء تقييم. سقف توكنز/طلبات لكل مرشّح + kill-switch.

---

## 15) مراحل البناء الفرعية
| Phase | التسليم | القبول |
|---|---|---|
| **P2a** | استخراج الشخصيات + التنقية → `academy_personas` | أرشيتايبس حقيقية مُنقّاة موجودة |
| **P2b** | فلو العميل-AI + راوت `/turn` الموثوق + شاشة محاكاة عميل-واحد | محادثة server-authoritative تمشي |
| **P2c** | فلو المُقيِّم (BARS + evidence + فاحص hard-fail) + تسجيل + فيدباك كل 10 | تقييم بـدليل + طابور بشري |
| **P2d** | golden set + harness المعايرة | α ≥ ~0.7 (بوابة) |
| **P3a** | محرّك التعدد + واجهته | ٣–٥ محادثات مع بعض |
| **P3b** | المرحلة 3 التكيّفية + standard-setting + تقارير التصحيح + طابور المراجعة + الجلسة المُشرَفة | نجاح/رسوب مُعاير + مراجعة بشرية |
| **P3c** | handoff D8 | pass → تفعيل حساب داشبورد |

نبدأ **P2a → P2b** بعد اعتماد الـspec ده.
