/**
 * The default WhatsApp funnel, seeded on first load of the settings page.
 *
 * This is a STARTING POINT, not a fixed script — the whole point of the engine
 * is that the owner rewrites it from /dashboard/settings/funnel without a
 * deploy. It is authored in code so a fresh environment has something coherent
 * to run and so the shape is reviewable in git.
 *
 * Design constraints baked in (CVEEEZ_WHATSAPP_FUNNEL_PLAN.md):
 *
 *  - ⏱️ Must finish inside the 72-hour CTWA free window. Meta starts billing
 *    service messages on 1 Oct 2026 and only the ad-entry window stays free, so
 *    the flow asks the FEWEST questions that still clear the completeness gate.
 *    Everything optional is deferred to the generated draft.
 *
 *  - 📄 Only the CV path is automated. LinkedIn, Portfolio and the career
 *    packages hand off to a human immediately (owner decision) — the AI cannot
 *    produce them, and pretending otherwise burns the lead.
 *
 *  - 🪜 Data collection follows the agreed ladder: upload an old CV first (30
 *    seconds, fills most fields), fall back to answering questions.
 *
 *  - 🚫 "وظيفتك علينا" is NOT here. That package was retired — we never promise
 *    a job. The employment packages are named باقات التوظيف.
 */

import type { FunnelFlow } from './schema';

export const DEFAULT_FLOW_ID = 'main';

export const DEFAULT_FLOW: FunnelFlow = {
  id: DEFAULT_FLOW_ID,
  name: 'الفلو الرئيسي — CVeeez',
  // Ships OFF. The owner turns it on from the settings page after test-sending
  // it to their own number; nothing reaches a real client by merely deploying.
  enabled: false,
  entryStepId: 'welcome',
  version: 1,
  note: 'الفلو الافتراضي — عدّله من صفحة الإعدادات',
  steps: [
    // ── Entry ──────────────────────────────────────────────────────────
    {
      id: 'welcome',
      type: 'list',
      header: 'أهلاً بيك في CVeeez 👋',
      prompt: 'عشان أساعدك صح، اختار اللي محتاجه:',
      footer: 'اختار من القايمة',
      listButtonText: 'الخدمات',
      options: [
        { id: 'svc_cv', title: '📄 سيرة ذاتية (CV)', description: 'ATS تعدّي فلاتر الشركات', next: 'ask_field', set: { serviceCategory: 'cv' } },
        { id: 'svc_linkedin', title: '💼 تطوير LinkedIn', description: 'بروفايل يلفت نظر الـ HR', next: 'handoff_specialist', set: { serviceCategory: 'linkedin' } },
        { id: 'svc_portfolio', title: '🌐 Portfolio', description: 'PDF أو صفحة ويب برابط شخصي', next: 'handoff_specialist', set: { serviceCategory: 'portfolio' } },
        { id: 'svc_package', title: '🎯 باقات التوظيف', description: 'باقة متكاملة CV + LinkedIn + متابعة', next: 'handoff_specialist', set: { serviceCategory: 'package' } },
        { id: 'svc_other', title: '❓ حاجة تانية', description: 'اسأل وهرد عليك', next: 'handoff_specialist', set: { serviceCategory: 'other' } },
      ],
    },

    // ── CV branch ──────────────────────────────────────────────────────
    // ── Discovery before anything else ─────────────────────────────────
    // The single strongest pattern in the conversations that actually closed:
    // the winning moderators open with a QUESTION about the client's field, not
    // with a catalogue. ("أنا وفاء عشان أرشحلك الأنسب — إيه مجال شغلك ويتقدم
    // جوه مصر ولا بره؟"). It qualifies the lead, and the answer materially
    // improves the CV, so it is not small talk.
    {
      id: 'ask_field',
      type: 'free_text',
      prompt: 'تمام 👍 قوللي الأول — بتشتغل/بتقدّم في أي مجال؟\n(مثال: محاسبة، هندسة مدنية، موارد بشرية، تسويق)',
      saveAs: 'clientIndustry',
      skipIfSet: 'clientIndustry',
      next: 'cv_type',
    },

    {
      id: 'cv_type',
      type: 'list',
      header: 'نوع السيرة',
      prompt: 'أي نوع مناسب لحضرتك؟',
      footer: 'مش متأكد؟ اختار ATS — الأكثر طلباً',
      listButtonText: 'الأنواع',
      // ── The comparison sheet, sent BEFORE the question ────────────────
      //
      // Three of the most common things buyers ask are answered by this one
      // image, and the team already sends it by hand:
      //   • "إيه الفرق بين ATS و Standard" — 43% of buyers, 64% of them right
      //     here at this step. Our own tester asked it in her second message:
      //     "طيب انا مش فاهمه الفرق".
      //   • "ممكن اشوف نماذج" — 59% of buyers, spread evenly through the thread.
      //   • "ينفع أحط صورتي؟" — point 1 on the sheet explains why ATS has none.
      //
      // From the media library rather than a new asset: it is designed, it is
      // proven, and it is what the humans who closed these sales actually send.
      imageUrl: 'https://pub-15d88dee45b64824bb0d2fc95e5e60cb.r2.dev/media-library/1785703212666-l7yxxx.jpg',
      imageCaption: 'دي الفروق بين النوعين 👆 ولو مش متأكد، ATS هو الأكثر طلباً.',
      // ⚠️ NO PRICES HERE, deliberately.
      //
      // The first version listed the human-service prices (250/450/500) and
      // then the generated teaser quoted 150. The client saw two different
      // numbers for the same thing and had no way to know which was real.
      // This flow sells ONE product — the auto-generated CV — and its price
      // appears exactly once, on the teaser, after they have seen the work.
      // That order is also what the objection playbook is built on: value
      // first, price second.
      options: [
        { id: 'ats_ar', title: 'ATS — عربي', description: 'تعدّي فلاتر الشركات الآلية', next: 'promise', set: { cvTemplate: 'ats', cvLanguage: 'ar' } },
        { id: 'ats_en', title: 'ATS — إنجليزي', description: 'تعدّي فلاتر الشركات الآلية', next: 'promise', set: { cvTemplate: 'ats', cvLanguage: 'en' } },
        { id: 'ats_both', title: 'ATS — عربي + إنجليزي', description: 'النسختين مع بعض', next: 'promise', set: { cvTemplate: 'ats', cvLanguage: 'both' } },
        { id: 'standard', title: 'Standard بألوان وصورة', description: 'تصميم شكله أحلى للمجالات الإبداعية', next: 'promise', set: { cvTemplate: 'standard', cvLanguage: 'ar' } },
        // ⚠️ Gulf (500) and Europass (500) route to a HUMAN, not to the 150
        // auto-flow. Quoting 150 for a product the price list sells at 500 is
        // a bait-and-switch the moment a moderator corrects it — the client has
        // our number in writing and a screenshot. The automated offer covers
        // the ATS/Standard tier, where 150 is a genuine intro discount.
        // Re-point these to `promise` from the settings page if that changes.
        { id: 'gulf', title: 'Gulf CV — للخليج', description: 'عربي + إنجليزي في نفس الصفحة', next: 'handoff_specialist', set: { cvTemplate: 'gulf', cvLanguage: 'both' } },
        { id: 'europass', title: 'Europass — أوروبا', description: 'التنسيق الأوروبي المعتمد', next: 'handoff_specialist', set: { cvTemplate: 'europass', cvLanguage: 'en' } },
        { id: 'cv_edit', title: 'تعديل سيرة موجودة', description: 'نحسّن السيرة اللي عندك', next: 'promise', set: { cvTemplate: 'ats', cvLanguage: 'ar', isEdit: 'true' } },
      ],
    },

    // ── The promise that buys the data ─────────────────────────────────
    // "Why should I give a stranger my whole CV?" is the real friction before
    // any question gets answered. Saying up front that they see the work before
    // paying anything removes it — and it is simply true: the teaser is free.
    // A MESSAGE, not a branch: offering "free preview OR pay first" as a choice
    // would just be asking people to volunteer to pay more.
    {
      id: 'promise',
      type: 'message',
      // WhatsApp bold is *single* asterisks. `**text**` renders LITERALLY, so
      // the client would have read "**من غير ما تدفع حاجة**" with the stars.
      prompt:
        'تمام ✅ هجهزلك السيرة وتشوفها بعينك الأول — *من غير ما تدفع حاجة*.\n'
        + 'محتاج منك شوية بيانات سريعة وهبدأ على طول.',
      next: 'has_old_cv',
    },

    // ── Data collection: shortcut first ────────────────────────────────
    {
      id: 'has_old_cv',
      type: 'buttons',
      prompt: 'عندك سيرة ذاتية قديمة (حتى لو بسيطة)؟\nلو ابعتهالي هوفّر عليك أسئلة كتير ⚡',
      options: [
        { id: 'yes_cv', title: 'أيوه، هبعتها', next: 'upload_cv' },
        { id: 'no_cv', title: 'لأ، مفيش', next: 'ask_name' },
      ],
    },
    {
      id: 'upload_cv',
      type: 'file_upload',
      prompt: 'تمام 👍 ابعت الملف دلوقتي (PDF أو Word أو حتى صورة واضحة).',
      saveAs: 'oldCvFile',
      // Routes to ask_name, NOT ask_job_title. Every question from here on
      // carries `skipIfSet`, so once the file has been read the flow walks past
      // whatever it answered. Jumping straight to the job title would skip the
      // name question outright — and if the file had no name on it, nothing
      // would ever ask for one.
      next: 'ask_name',
    },

    // ── Data collection: the blocking fields only ──────────────────────
    // Each of these maps to a BLOCKING check in completeness.ts. Nothing here
    // is optional — optional fields are asked once, later, in one message.
    {
      id: 'ask_name',
      type: 'free_text',
      prompt: 'تمام. اسم حضرتك الكامل زي ما تحب يظهر في السيرة؟',
      saveAs: 'clientName',
      skipIfSet: 'clientName',
      next: 'ask_job_title',
    },
    {
      id: 'ask_job_title',
      type: 'free_text',
      prompt: 'الوظيفة اللي بتقدّم عليها إيه؟ (مثال: محاسب، مهندس مدني، HR Specialist)',
      saveAs: 'clientJobTitle',
      skipIfSet: 'clientJobTitle',
      next: 'ask_experience',
    },
    {
      id: 'ask_experience',
      type: 'free_text',
      prompt:
        'احكيلي عن خبراتك — لكل شغلانة: اسم الشركة، وظيفتك، ومن سنة لسنة.\nلو لسه متخرج ومفيش خبرة، اكتب "مفيش" وقوللي مؤهلك.',
      saveAs: 'clientExperience',
      skipIfSet: 'clientExperience',
      next: 'ask_education',
    },
    {
      id: 'ask_education',
      type: 'free_text',
      prompt: 'مؤهلك الدراسي؟ (الجامعة/المعهد + التخصص + سنة التخرج)',
      saveAs: 'clientEducation',
      skipIfSet: 'clientEducation',
      next: 'ask_email',
    },
    {
      id: 'ask_email',
      type: 'free_text',
      prompt: 'إيميلك اللي هيتحط في السيرة؟',
      saveAs: 'clientEmail',
      validate: 'email',
      skipIfSet: 'clientEmail',
      next: 'ask_extras',
    },

    // ── One combined optional ask ──────────────────────────────────────
    // Deliberately ONE message covering every soft field. Chasing these one at
    // a time is exactly what turned a real thread into 107 messages.
    {
      id: 'ask_extras',
      type: 'free_text',
      prompt:
        'آخر حاجة (اختيارية) — لو عندك أي من دول ابعتهم في رسالة واحدة، ولو مفيش اكتب "خلاص":\n• أهم المهارات والبرامج\n• مستوى الإنجليزي\n• لينك LinkedIn\n• أي إنجاز بأرقام',
      saveAs: 'extras',
      next: 'check_data',
    },

    // ── Gate + generate ────────────────────────────────────────────────
    {
      id: 'check_data',
      type: 'action',
      action: 'mark_completeness_check',
      prompt: 'ثانية واحدة بمراجع البيانات ✍️',
      next: 'generate',
    },
    {
      id: 'generate',
      type: 'action',
      action: 'request_cv_generate',
      // Wording matches what actually happens TODAY: the complete brief goes to
      // the team. Phase 3 swaps in auto-generation on cveeez.net and this text
      // becomes "دقيقة وهبعتهالك". Promising a file the funnel cannot yet
      // produce would be the fastest way to lose the trust the flow just built.
      prompt: 'تمام يا فندم 🤍 وصلتني كل البيانات وهي كاملة.',
      next: 'done',
    },
    {
      id: 'done',
      type: 'message',
      prompt:
        'فريقنا بدأ يشتغل على سيرتك دلوقتي، وهنبعتهالك خلال 24 ساعة.\n'
        + 'لو عايز تضيف أو تعدّل أي حاجة، اكتبلي هنا في أي وقت 👌',
      isFinal: true,
    },

    // ── Handoff ────────────────────────────────────────────────────────
    {
      id: 'handoff_specialist',
      type: 'handoff',
      handoffReason: 'خدمة محتاجة مختص بشري (LinkedIn / Portfolio / باقة / استفسار)',
      prompt: 'تمام يا فندم 🤍 هوصّلك بزميل مختص حالاً يرد على حضرتك.',
    },
  ],
};
