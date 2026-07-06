# اعتراضات إضافية — جاهزة للصق في `OBJECTION_PLAYBOOK`

> **المصدر:** الملف 2 (§6 الإغلاق) + الملف 3 (§5-6 إطار الاعتراض + قلب الاعتراض لإغلاق).
> **إزاي توصّلها:** ألصق الـ entries دي في مصفوفة `OBJECTION_PLAYBOOK` داخل
> [`src/lib/objection-playbook.ts`](../../src/lib/objection-playbook.ts) — نفس الـ `interface ObjectionEntry` بالظبط.
> **متكرّرش الموجود:** غالي، خصم، هفكر، محتاج وقت، بقارن، موثوق، ممكن لاحقاً، ميزانية، هسأل أهلي، خمسات — **كلها موجودة**. دي **الجديدة بس**.
> **قواعد النبرة (مطابقة للموجود):** حضرتك/يا فندم · قصير · ❌ أرقام مخترعة · ❌ وعد بوظيفة · ✅ 50/50 للقلق من الدفع · ✅ خصم = «هرجع للإدارة».

```ts
  // ═══ إضافات من سلسلة التدريب (الملف 2 + 3) — اعتراضات مش مغطّاة ═══

  // (1) "معنديش وقت" — اقلبها: إحنا اللي بنعمل الشغل
  {
    id: 'no_time',
    triggerKeywords: ['معنديش وقت', 'مش فاضي', 'مشغول', 'مليش وقت', 'وقتي ضيق', 'مش هلحق'],
    category: 'time',
    recommendedReply:
      'عشان كده بالظبط الخدمة دي هتريّح حضرتك يا فندم — إحنا اللي هنعمل الشغل كله، حضرتك مش محتاج وقت. ابعتلنا البيانات بس وسيب الباقي علينا 🩵',
    rationale: 'Converts the "no time" objection into a reason to buy (done-for-you) instead of arguing — the file-3 "flip the objection" move.',
  },

  // (2) "قدّمت قبل كده ومنفعش" — الفشل السابق = سبب للتغيير
  {
    id: 'tried_before',
    triggerKeywords: ['عملت CV قبل كده', 'قدمت ومنفعش', 'جربت قبل كده', 'عملت واحد قبل', 'اللي عندي منفعش', 'جبت CV ومرديش'],
    category: 'doubt',
    recommendedReply:
      'ده بالظبط سبب إن حضرتك محتاجنا — لو الطريقة القديمة كانت نفعت مكنّاش هنا. خلّينا نعملك CV مختلف فعلاً يعدّي الفلتر الآلي ويوصّلك لمقابلات. تحب نبدأ؟',
    rationale: 'Reframes past failure as the reason to switch (file-3). No fabricated stats; ends with a soft close question.',
  },

  // (3) "هستنى لما أجمّع فلوس" — 50/50 + كلفة الفرصة الصادقة (مفيش ندرة مصطنعة)
  {
    id: 'save_up',
    triggerKeywords: ['لما أجمع فلوس', 'لما أجمّع', 'مش معايا دلوقتي', 'أول ما أجيب فلوس', 'لما يبقى معايا', 'هستنى شوية'],
    category: 'price',
    recommendedReply:
      'تمام يا فندم، أفهمك. بس كل شهر بنستنّى فيه ممكن يكون فرص شغل بتفوت. لو حابب نبدأ خفيف — متاح تدفع 50% دلوقتي و50% بعد ما تشوف المسودة. تحب نبدأ كده؟',
    rationale: 'Honest opportunity-cost framing (no fake scarcity) + the real winning move: 50/50 deposit to lower the barrier. Matches persona rules.',
  },

  // (4) "مش عارف أختار أنهي باقة" — الحيرة فرصة تقود القرار
  {
    id: 'cant_choose',
    triggerKeywords: ['مش عارف أختار', 'محتار', 'أنهي باقة', 'أنهي أحسن', 'مش عارف أنهي', 'اختارلي', 'انت رشحلي'],
    category: 'commitment',
    recommendedReply:
      'عادي خالص يا فندم، عشان كده أنا هنا 🌟 قوللي مجال حضرتك وبتقدّم في مصر ولا برة، وأنا أرشّحلك الأنسب ليك بالظبط. مش محتاج تختار لوحدك.',
    rationale: 'Turns decision paralysis into a diagnostic lead (file-3). Uses the two golden questions; ends helping not pressuring.',
  },

  // (5) "مش متأكد إن ده هينفع" — قلق الجدوى (مختلف عن قلق النصب)
  {
    id: 'doubt_it_works',
    triggerKeywords: ['هينفع فعلا', 'هيفرق معايا', 'مضمون يظبط', 'اتأكد ازاي', 'ده بيجيب نتيجة', 'مش متأكد يفرق'],
    category: 'doubt',
    recommendedReply:
      'سؤال منطقي يا فندم. اللي بنعمله إن الـ CV يعدّي فلتر الـ ATS ويوصل لـ HR بكلمات مجالك — وفيه تعديلات مجانية لحد ما حضرتك ترضى 100% وضمان استرداد. يعني مفيش مخاطرة عليك. تحب أبعتلك نموذج من مجالك؟',
    rationale: 'Efficacy doubt (distinct from is_real/scam). Risk reversal via unlimited edits + refund + concrete sample offer. No guaranteed-job claim.',
  },
```

---

## ملاحظات للـ Flip

- الـ `id`s كلها جديدة ومش موجودة في الـ playbook الحالي — آمنة للإضافة.
- `matchObjection()` بيشتغل بالتطابق الجزئي (score ≥ 0.1) — الكلمات المفتاحية هنا نوعية عشان متعملش false-match مع رسائل عادية.
- لو رسالة العميل طابقت أكتر من entry، الأعلى score بيكسب — خليت كلمات كل entry مميزة عشان مايتزاحموش.
- كل الردود متوافقة مع: ❌ صفر أرقام مخترعة · ❌ صفر وعد بوظيفة · ✅ 50/50 · ✅ نموذج/تقييمات حقيقية بدون أسماء عملاء.
