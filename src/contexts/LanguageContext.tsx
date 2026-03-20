'use client';

import React, { createContext, useContext, useState, useEffect } from 'react';

type Language = 'ar' | 'en';

interface LanguageContextType {
  language: Language;
  setLanguage: (lang: Language) => void;
  t: (key: string) => string;
  dir: 'rtl' | 'ltr';
}

const LanguageContext = createContext<LanguageContextType | undefined>(undefined);

export function useLanguage() {
  const context = useContext(LanguageContext);
  if (!context) {
    throw new Error('useLanguage must be used within LanguageProvider');
  }
  return context;
}

// ملفات الترجمة
const translations: Record<Language, Record<string, string>> = {
  ar: {
    // Navigation
    'nav.dashboard': 'لوحة التحكم',
    'nav.create_task': 'إنشاء مهمة',
    'nav.tasks': 'المهام',
    'nav.my_tasks': 'مهامي',
    'nav.users': 'المستخدمين',
    'nav.reports': 'التقارير',
    'nav.profile': 'الملف الشخصي',
    'nav.settings': 'الإعدادات',
    'nav.logout': 'تسجيل الخروج',

    // Common
    'common.save': 'حفظ',
    'common.cancel': 'إلغاء',
    'common.delete': 'حذف',
    'common.edit': 'تعديل',
    'common.add': 'إضافة',
    'common.search': 'بحث',
    'common.filter': 'تصفية',
    'common.export': 'تصدير',
    'common.loading': 'جاري التحميل...',
    'common.error': 'خطأ',
    'common.success': 'نجح',
    'common.confirm': 'تأكيد',
    'common.view': 'عرض',
    'common.download': 'تحميل',
    'common.upload': 'رفع',
    'common.total': 'الإجمالي',
    'common.status': 'الحالة',
    'common.date': 'التاريخ',
    'common.name': 'الاسم',
    'common.email': 'البريد الإلكتروني',
    'common.phone': 'رقم الهاتف',
    'common.role': 'الدور',
    'common.actions': 'الإجراءات',
    'common.welcome': 'مرحباً',
    'common.back': 'رجوع',

    // Dashboard
    'dashboard.admin': 'لوحة تحكم المدير',
    'dashboard.moderator': 'لوحة تحكم المشرف',
    'dashboard.designer': 'لوحة تحكم المصمم',
    'dashboard.client': 'لوحة تحكم العميل',
    'dashboard.team_leader': 'لوحة تحكم قائد الفريق',
    'dashboard.designer_manager': 'لوحة تحكم مدير المصممين',
    'dashboard.moderator_manager': 'لوحة تحكم مدير المودريتور',
    'dashboard.welcome_back': 'مرحباً بعودتك',
    'dashboard.performance_overview': 'نظرة عامة على الأداء',
    'dashboard.completed_current_month': 'مكتمل (الشهر الحالي)',
    'dashboard.total_value_previous': 'القيمة الإجمالية (الشهر السابق)',
    'dashboard.total_value_current': 'القيمة الإجمالية (الشهر الحالي)',
    'dashboard.done_last_7': 'تم إنجازه خلال 7 أيام',
    'dashboard.todays_deliveries': 'تسليمات اليوم',
    'dashboard.overdue': 'متأخر',
    'dashboard.in_progress': 'قيد التنفيذ',
    'dashboard.monthly_target': 'الهدف الشهري',
    'dashboard.open_for_review': 'مفتوح للمراجعة',

    // Tasks
    'tasks.title': 'المهام',
    'tasks.my_tasks': 'مهامي',
    'tasks.create': 'إنشاء مهمة',
    'tasks.all': 'جميع المهام',
    'tasks.new': 'جديد',
    'tasks.in_progress': 'قيد التنفيذ',
    'tasks.submitted': 'تم التسليم',
    'tasks.to_review': 'قيد المراجعة',
    'tasks.done': 'مكتمل',
    'tasks.cancelled': 'ملغي',
    'tasks.overdue': 'متأخر',
    'tasks.completed': 'مكتمل',
    'tasks.pending': 'معلق',

    // Users
    'users.title': 'إدارة المستخدمين',
    'users.add': 'إضافة مستخدم',
    'users.edit': 'تعديل المستخدم',
    'users.total': 'إجمالي المستخدمين',
    'users.active': 'نشط',
    'users.inactive': 'معطل',

    // Reports
    'reports.title': 'التقارير والإحصائيات',
    'reports.overview': 'نظرة عامة',
    'reports.designers': 'أداء المصممين',
    'reports.moderators': 'أداء المشرفين',
    'reports.this_month': 'هذا الشهر',
    'reports.last_month': 'الشهر الماضي',
    'reports.this_year': 'هذا العام',
    'reports.all_time': 'كل الأوقات',

    // Notifications
    'notifications.title': 'الإشعارات',
    'notifications.mark_read': 'تعليم كمقروء',
    'notifications.mark_all_read': 'تعليم الكل كمقروء',
    'notifications.no_notifications': 'لا توجد إشعارات',

    // Theme
    'theme.light': 'فاتح',
    'theme.dark': 'داكن',
    'theme.system': 'النظام',

    // Language
    'language.ar': 'العربية',
    'language.en': 'English',

    // Auth Pages
    'auth.login': 'تسجيل الدخول',
    'auth.register': 'إنشاء حساب',
    'auth.forgot_password': 'نسيت كلمة السر؟',
    'auth.reset_password': 'إعادة تعيين كلمة السر',
    'auth.email': 'البريد الإلكتروني',
    'auth.password': 'كلمة السر',
    'auth.confirm_password': 'تأكيد كلمة السر',
    'auth.full_name': 'الاسم الكامل',
    'auth.phone_number': 'رقم الهاتف',
    'auth.select_role': 'اختر الدور',
    'auth.sign_in': 'تسجيل الدخول',
    'auth.sign_up': 'إنشاء الحساب',
    'auth.signing_in': 'جارٍ تسجيل الدخول...',
    'auth.signing_up': 'جارٍ التسجيل...',
    'auth.have_account': 'لديك حساب بالفعل؟',
    'auth.no_account': 'ليس لديك حساب؟',
    'auth.welcome_back': 'مرحباً بعودتك',
    'auth.create_account': 'إنشاء حساب جديد',
    'auth.send_reset_link': 'إرسال رابط إعادة التعيين',
    'auth.back_to_login': 'العودة لتسجيل الدخول',

    // Profile
    'profile.title': 'الملف الشخصي',
    'profile.personal_info': 'المعلومات الشخصية',
    'profile.update_info': 'تحديث البيانات الأساسية لملفك الشخصي',
    'profile.change_password': 'تغيير كلمة السر',
    'profile.update_password': 'تحديث كلمة السر الخاصة بحسابك',
    'profile.current_password': 'كلمة السر الحالية',
    'profile.new_password': 'كلمة السر الجديدة',
    'profile.confirm_new_password': 'تأكيد كلمة السر الجديدة',
    'profile.photo_url': 'رابط الصورة الشخصية',
    'profile.danger_zone': 'منطقة الخطر',
    'profile.irreversible_actions': 'إجراءات لا يمكن التراجع عنها',
    'profile.save_changes': 'حفظ التغييرات',
    'profile.saving': 'جارٍ الحفظ...',
    'profile.updating': 'جارٍ التحديث...',

    // Create Task Form
    'create_task.title': 'إنشاء مهمة جديدة',
    'create_task.client_info': 'بيانات العميل',
    'create_task.services': 'الخدمات',
    'create_task.assignment': 'التعيين',
    'create_task.financial': 'الجزء المالي',
    'create_task.attachments': 'مرفقات العميل',
    'create_task.notes': 'ملاحظات عامة',

    // Validation Messages
    'validation.required': 'هذا الحقل مطلوب',
    'validation.email_invalid': 'البريد الإلكتروني غير صحيح',
    'validation.password_min': 'كلمة السر يجب أن تكون 6 أحرف على الأقل',
    'validation.password_mismatch': 'كلمة السر غير متطابقة',
    'validation.phone_invalid': 'رقم الهاتف غير صحيح',

    // Success Messages
    'success.task_created': 'تم إنشاء المهمة بنجاح!',
    'success.profile_updated': 'تم تحديث الملف الشخصي بنجاح!',
    'success.password_changed': 'تم تغيير كلمة السر بنجاح!',

    // Error Messages
    'error.generic': 'حدث خطأ. يرجى المحاولة مرة أخرى',
    'error.network': 'فشل الاتصال بالإنترنت',
    'error.file_too_large': 'حجم الملف كبير جداً',

    // Roles
    'role.admin': 'مدير',
    'role.moderator': 'مشرف',
    'role.designer': 'مصمم',
    'role.client': 'عميل',
    'role.team_leader': 'قائد فريق',
    'role.designer_manager': 'مدير المصممين',
    'role.moderator_manager': 'مدير المودريتور',

    // CV AI Builder
    'cv_ai.title': 'بناء السيرة الذاتية بالذكاء الاصطناعي',
    'cv_ai.nav': 'CV AI',
    'cv_ai.subtitle': 'أنشئ سيرتك الذاتية الاحترافية باستخدام الذكاء الاصطناعي',
    'cv_ai.enter_details': 'أدخل تفاصيلك المهنية',
    'cv_ai.placeholder': 'أدخل معلوماتك المهنية هنا...\n\nمثال:\nالاسم: أحمد محمد\nالمسمى الوظيفي: مهندس برمجيات\nالبريد: ahmed@example.com\nالهاتف: +20 123 456 7890\n\nالخبرات:\n- مهندس برمجيات في شركة XYZ (2020-الآن)\n- مطور ويب في شركة ABC (2018-2020)\n\nالتعليم:\n- بكالوريوس علوم الحاسب - جامعة القاهرة (2018)\n\nالمهارات:\nJavaScript, React, Node.js, Python',
    'cv_ai.upload_photo': 'رفع صورة شخصية (اختياري)',
    'cv_ai.select_language': 'اختر لغة السيرة الذاتية',
    'cv_ai.language_arabic': 'العربية',
    'cv_ai.language_english': 'الإنجليزية',
    'cv_ai.generate_button': 'إنشاء السيرة الذاتية',
    'cv_ai.generating': 'جارٍ الإنشاء...',
    'cv_ai.edit_mode': 'وضع التعديل',
    'cv_ai.view_mode': 'وضع العرض',
    'cv_ai.download_pdf': 'تحميل PDF',
    'cv_ai.downloading': 'جارٍ التحميل...',
    'cv_ai.select_template': 'اختر القالب',
    'cv_ai.success': 'تم إنشاء السيرة الذاتية بنجاح!',
    'cv_ai.success_desc': 'يمكنك الآن تحميل أو تعديل سيرتك الذاتية',
    'cv_ai.error': 'خطأ في إنشاء السيرة الذاتية',
    'cv_ai.error_desc': 'فشل في إنشاء السيرة الذاتية. يرجى المحاولة مرة أخرى.',
    'cv_ai.pdf_success': 'تم تحميل السيرة الذاتية بنجاح',
    'cv_ai.pdf_error': 'فشل في تحميل السيرة الذاتية',
    'cv_ai.please_enter_details': 'الرجاء إدخال تفاصيلك المهنية',
    'cv_ai.pdf_margins': 'هوامش PDF',
    'cv_ai.pdf_margins_desc': 'تحكم في الهوامش عند التصدير إلى PDF',
    'cv_ai.margin_top': 'هامش علوي',
    'cv_ai.margin_bottom': 'هامش سفلي',
    'cv_ai.margin_left': 'هامش أيسر',
    'cv_ai.margin_right': 'هامش أيمن',
    'cv_ai.upload_old_cv': 'رفع سيرة ذاتية قديمة',
    'cv_ai.extracting': 'جاري الاستخراج...',
    'cv_ai.text_extracted': 'تم استخراج النص بنجاح',
    'cv_ai.text_extracted_desc': 'يمكنك الآن مراجعة وتعديل النص قبل إضافته',
    'cv_ai.extracted_text_preview': 'معاينة النص المستخرج',
    'cv_ai.extracted_text_desc': 'راجع النص المستخرج وعدّله إذا لزم الأمر، ثم اضغط إضافة',
    'cv_ai.no_text_extracted': 'لم يتم استخراج أي نص',
    'cv_ai.add_to_prompt': 'إضافة إلى التفاصيل',
    'cv_ai.text_added': 'تم إضافة النص',
    'cv_ai.text_added_desc': 'تم إضافة النص المستخرج إلى حقل التفاصيل المهنية',

    // ATS Score
    'cv_ai.ats_score': 'تقييم ATS',
    'cv_ai.ats_score_desc': 'تحليل توافق السيرة الذاتية مع أنظمة التتبع',
    'cv_ai.analyze_ats': 'تحليل توافق ATS',
    'cv_ai.analyzing': 'جارٍ التحليل...',
    'cv_ai.overall_score': 'التقييم الإجمالي',
    'cv_ai.formatting_score': 'التنسيق',
    'cv_ai.keywords_score': 'الكلمات المفتاحية',
    'cv_ai.structure_score': 'البنية',
    'cv_ai.completeness_score': 'الاكتمال',
    'cv_ai.strengths': 'نقاط القوة',
    'cv_ai.weaknesses': 'نقاط الضعف',
    'cv_ai.recommendations': 'التوصيات',
    'cv_ai.missing_fields': 'حقول مفقودة',
    'cv_ai.keyword_density': 'كثافة الكلمات المفتاحية',
    'cv_ai.suggested_keywords': 'كلمات مفتاحية مقترحة',
    'cv_ai.priority_high': 'عالي',
    'cv_ai.priority_medium': 'متوسط',
    'cv_ai.priority_low': 'منخفض',
    'cv_ai.ats_analysis_success': 'تم التحليل بنجاح',
    'cv_ai.ats_analysis_error': 'فشل في تحليل السيرة الذاتية',

    // Grammar Check
    'cv_ai.check_grammar': 'فحص القواعد',
    'cv_ai.checking_grammar': 'جارٍ فحص القواعد...',
    'cv_ai.grammar_checked': 'تم فحص القواعد',
    'cv_ai.grammar_issues_found': 'تم العثور على مشاكل في القواعد',
    'cv_ai.no_grammar_issues': 'لا توجد مشاكل في القواعد',

    // Auto Save
    'cv_ai.auto_saved': 'تم الحفظ التلقائي',
    'cv_ai.draft_loaded': 'تم تحميل المسودة',

    // Rich Text Editor
    'cv_ai.editor_placeholder': 'ابدأ الكتابة هنا...',
    'cv_ai.enter_url': 'أدخل الرابط',
    'cv_ai.generate_with_ai': 'إنشاء بالذكاء الاصطناعي',

    // Export Options
    'cv_ai.export_word': 'تصدير Word',
    'cv_ai.export_html': 'تصدير HTML',
    'cv_ai.export_text': 'تصدير نص',
    'cv_ai.exporting': 'جارٍ التصدير...',

    // CV Templates
    'cv_template.standard': 'قالب قياسي',
    'cv_template.standard_desc': 'تصميم نظيف ومهني مع شريط جانبي',
    'cv_template.modern': 'قالب حديث',
    'cv_template.modern_desc': 'تصميم ملون بتدرجات للمحترفين المبدعين',
    'cv_template.executive': 'قالب تنفيذي',
    'cv_template.executive_desc': 'تصميم رسمي وأنيق للمناصب العليا',
    'cv_template.tech': 'قالب تقني',
    'cv_template.tech_desc': 'تصميم على طراز الترمينال للمطورين والتقنيين',
    'cv_template.ats': 'قالب محسّن لـ ATS',
    'cv_template.ats_desc': 'تنسيق بسيط محسّن لأنظمة تتبع المتقدمين',
    'cv_template.sidebar': 'قالب احترافي بشريط جانبي',
    'cv_template.sidebar_desc': 'تصميم نظيف مع لوحة جانبية ملونة',
    'cv_template.bilingual': 'قالب ثنائي اللغة',
    'cv_template.bilingual_desc': 'يدعم اللغات من اليمين إلى اليسار واليسار إلى اليمين',
    'cv_template.canadian': 'التنسيق الكندي',
    'cv_template.canadian_desc': 'يتبع معايير السيرة الذاتية الكندية',
    'cv_template.europass': 'تنسيق Europass',
    'cv_template.europass_desc': 'تنسيق السيرة الذاتية القياسي للاتحاد الأوروبي',
    'cv_template.classic': 'القالب الكلاسيكي',
    'cv_template.classic_desc': 'أسلوب أكاديمي تقليدي',
    'cv_template.compact': 'القالب المضغوط',
    'cv_template.compact_desc': 'تصميم موفر للمساحة للسير الذاتية الطويلة',
    'cv_template.timeline': 'قالب الجدول الزمني',
    'cv_template.timeline_desc': 'جدول زمني مرئي مع مهارات مصنفة',

    // CV Sections
    'cv_section.personal_info': 'المعلومات الشخصية',
    'cv_section.full_name': 'الاسم الكامل',
    'cv_section.job_title': 'المسمى الوظيفي',
    'cv_section.contact_info': 'معلومات الاتصال',
    'cv_section.email': 'البريد الإلكتروني',
    'cv_section.phone': 'الهاتف',
    'cv_section.linkedin': 'LinkedIn',
    'cv_section.location': 'الموقع',
    'cv_section.summary': 'الملخص المهني',
    'cv_section.experience': 'الخبرة العملية',
    'cv_section.education': 'التعليم',
    'cv_section.skills': 'المهارات',
    'cv_section.technical_skills': 'المهارات التقنية',
    'cv_section.soft_skills': 'المهارات الشخصية',
    'cv_section.company': 'الشركة',
    'cv_section.position': 'المنصب',
    'cv_section.duration': 'المدة',
    'cv_section.start_date': 'تاريخ البدء',
    'cv_section.end_date': 'تاريخ الانتهاء',
    'cv_section.present': 'حتى الآن',
    'cv_section.responsibilities': 'المسؤوليات والإنجازات',
    'cv_section.institution': 'المؤسسة التعليمية',
    'cv_section.degree': 'الدرجة العلمية',
    'cv_section.field_of_study': 'التخصص',
    'cv_section.graduation_year': 'سنة التخرج',
    'cv_section.core_competencies': 'الكفاءات الأساسية',
    'cv_section.projects': 'المشاريع',

    // Template Management
    'template_mgmt.title': 'إدارة القوالب',
    'template_mgmt.add_template': 'إضافة قالب مخصص',
    'template_mgmt.enabled': 'مفعّل',
    'template_mgmt.disabled': 'معطّل',
    'template_mgmt.custom': 'مخصص',
    'template_mgmt.delete_confirm': 'هل أنت متأكد من حذف هذا القالب؟',
    'template_mgmt.cannot_delete': 'لا يمكن حذف القوالب الأساسية',

    // CV AI in Tasks
    'task.generate_cv': 'إنشاء السيرة الذاتية',
    'task.cv_generated': 'تم إنشاء السيرة',
    'task.save_cv': 'حفظ السيرة مع المهمة',
    'task.saving_cv': 'جارٍ الحفظ...',
    'task.cv_saved': 'تم حفظ السيرة بنجاح',
    'task.cv_saved_desc': 'تم حفظ السيرة الذاتية مع المهمة وإرسال إشعار للمشرف',
    'task.view_saved_cv': 'عرض السيرة المحفوظة',
    'task.cv_tab': 'السيرة الذاتية',
    'task.no_cv_yet': 'لم يتم إنشاء سيرة ذاتية لهذه المهمة بعد',
    'task.cv_files': 'ملفات السيرة الذاتية',

    // WhatsApp
    'whatsapp.title': 'واتساب',
    'whatsapp.inbox': 'صندوق الوارد',
    'whatsapp.conversations': 'المحادثات',
    'whatsapp.messages': 'الرسائل',
    'whatsapp.send': 'إرسال',
    'whatsapp.type_message': 'اكتب رسالة...',
    'whatsapp.no_conversations': 'لا توجد محادثات',
    'whatsapp.no_messages': 'لا توجد رسائل',
    'whatsapp.select_conversation': 'اختر محادثة للبدء',
    'whatsapp.search': 'بحث بالاسم أو الرقم...',
    'whatsapp.service_window': 'نافذة مفتوحة',
    'whatsapp.today': 'اليوم',
    'whatsapp.yesterday': 'أمس',
  },
  en: {
    // Navigation
    'nav.dashboard': 'Dashboard',
    'nav.create_task': 'Create Task',
    'nav.tasks': 'Tasks',
    'nav.my_tasks': 'My Tasks',
    'nav.users': 'Users',
    'nav.reports': 'Reports',
    'nav.profile': 'Profile',
    'nav.settings': 'Settings',
    'nav.logout': 'Logout',

    // Common
    'common.save': 'Save',
    'common.cancel': 'Cancel',
    'common.delete': 'Delete',
    'common.edit': 'Edit',
    'common.add': 'Add',
    'common.search': 'Search',
    'common.filter': 'Filter',
    'common.export': 'Export',
    'common.loading': 'Loading...',
    'common.error': 'Error',
    'common.success': 'Success',
    'common.confirm': 'Confirm',
    'common.view': 'View',
    'common.download': 'Download',
    'common.upload': 'Upload',
    'common.total': 'Total',
    'common.status': 'Status',
    'common.date': 'Date',
    'common.name': 'Name',
    'common.email': 'Email',
    'common.phone': 'Phone',
    'common.role': 'Role',
    'common.actions': 'Actions',
    'common.welcome': 'Welcome',
    'common.back': 'Back',

    // Dashboard
    'dashboard.admin': 'Admin Dashboard',
    'dashboard.moderator': 'Moderator Dashboard',
    'dashboard.designer': 'Designer Dashboard',
    'dashboard.client': 'Client Dashboard',
    'dashboard.team_leader': 'Team Leader Dashboard',
    'dashboard.designer_manager': 'Designer Manager Dashboard',
    'dashboard.moderator_manager': 'Moderator Manager Dashboard',
    'dashboard.welcome_back': 'Welcome back',
    'dashboard.performance_overview': 'Performance Overview',
    'dashboard.completed_current_month': 'Completed (Current Month)',
    'dashboard.total_value_previous': 'Total Value (Previous Month)',
    'dashboard.total_value_current': 'Total Value (Current Month)',
    'dashboard.done_last_7': 'Done Last 7 Days',
    'dashboard.todays_deliveries': "Today's Deliveries",
    'dashboard.overdue': 'Overdue',
    'dashboard.in_progress': 'In Progress',
    'dashboard.monthly_target': 'Monthly Target',
    'dashboard.open_for_review': 'Open for Review',

    // Tasks
    'tasks.title': 'Tasks',
    'tasks.my_tasks': 'My Tasks',
    'tasks.create': 'Create Task',
    'tasks.all': 'All Tasks',
    'tasks.new': 'New',
    'tasks.in_progress': 'In Progress',
    'tasks.submitted': 'Submitted',
    'tasks.to_review': 'To Review',
    'tasks.done': 'Done',
    'tasks.cancelled': 'Cancelled',
    'tasks.overdue': 'Overdue',
    'tasks.completed': 'Completed',
    'tasks.pending': 'Pending',

    // Users
    'users.title': 'User Management',
    'users.add': 'Add User',
    'users.edit': 'Edit User',
    'users.total': 'Total Users',
    'users.active': 'Active',
    'users.inactive': 'Inactive',

    // Reports
    'reports.title': 'Reports & Analytics',
    'reports.overview': 'Overview',
    'reports.designers': 'Designer Performance',
    'reports.moderators': 'Moderator Performance',
    'reports.this_month': 'This Month',
    'reports.last_month': 'Last Month',
    'reports.this_year': 'This Year',
    'reports.all_time': 'All Time',

    // Notifications
    'notifications.title': 'Notifications',
    'notifications.mark_read': 'Mark as Read',
    'notifications.mark_all_read': 'Mark All as Read',
    'notifications.no_notifications': 'No Notifications',

    // Theme
    'theme.light': 'Light',
    'theme.dark': 'Dark',
    'theme.system': 'System',

    // Language
    'language.ar': 'العربية',
    'language.en': 'English',

    // Auth Pages
    'auth.login': 'Login',
    'auth.register': 'Register',
    'auth.forgot_password': 'Forgot Password?',
    'auth.reset_password': 'Reset Password',
    'auth.email': 'Email',
    'auth.password': 'Password',
    'auth.confirm_password': 'Confirm Password',
    'auth.full_name': 'Full Name',
    'auth.phone_number': 'Phone Number',
    'auth.select_role': 'Select Role',
    'auth.sign_in': 'Sign In',
    'auth.sign_up': 'Sign Up',
    'auth.signing_in': 'Signing in...',
    'auth.signing_up': 'Signing up...',
    'auth.have_account': 'Already have an account?',
    'auth.no_account': "Don't have an account?",
    'auth.welcome_back': 'Welcome Back',
    'auth.create_account': 'Create New Account',
    'auth.send_reset_link': 'Send Reset Link',
    'auth.back_to_login': 'Back to Login',

    // Profile
    'profile.title': 'Profile',
    'profile.personal_info': 'Personal Information',
    'profile.update_info': 'Update your basic profile information',
    'profile.change_password': 'Change Password',
    'profile.update_password': 'Update your account password',
    'profile.current_password': 'Current Password',
    'profile.new_password': 'New Password',
    'profile.confirm_new_password': 'Confirm New Password',
    'profile.photo_url': 'Profile Photo URL',
    'profile.danger_zone': 'Danger Zone',
    'profile.irreversible_actions': 'Irreversible Actions',
    'profile.save_changes': 'Save Changes',
    'profile.saving': 'Saving...',
    'profile.updating': 'Updating...',

    // Create Task Form
    'create_task.title': 'Create New Task',
    'create_task.client_info': 'Client Information',
    'create_task.services': 'Services',
    'create_task.assignment': 'Assignment',
    'create_task.financial': 'Financial Details',
    'create_task.attachments': 'Client Attachments',
    'create_task.notes': 'General Notes',

    // Validation Messages
    'validation.required': 'This field is required',
    'validation.email_invalid': 'Invalid email address',
    'validation.password_min': 'Password must be at least 6 characters',
    'validation.password_mismatch': 'Passwords do not match',
    'validation.phone_invalid': 'Invalid phone number',

    // Success Messages
    'success.task_created': 'Task created successfully!',
    'success.profile_updated': 'Profile updated successfully!',
    'success.password_changed': 'Password changed successfully!',

    // Error Messages
    'error.generic': 'An error occurred. Please try again',
    'error.network': 'Network connection failed',
    'error.file_too_large': 'File size is too large',

    // Roles
    'role.admin': 'Admin',
    'role.moderator': 'Moderator',
    'role.designer': 'Designer',
    'role.client': 'Client',
    'role.team_leader': 'Team Leader',
    'role.designer_manager': 'Designer Manager',
    'role.moderator_manager': 'Moderator Manager',

    // CV AI Builder
    'cv_ai.title': 'AI CV Builder',
    'cv_ai.nav': 'CV AI',
    'cv_ai.subtitle': 'Create your professional CV using Artificial Intelligence',
    'cv_ai.enter_details': 'Enter Your Professional Details',
    'cv_ai.placeholder': 'Enter your professional information here...\n\nExample:\nName: Ahmed Mohamed\nJob Title: Software Engineer\nEmail: ahmed@example.com\nPhone: +20 123 456 7890\n\nExperience:\n- Software Engineer at XYZ Company (2020-Present)\n- Web Developer at ABC Company (2018-2020)\n\nEducation:\n- Bachelor of Computer Science - Cairo University (2018)\n\nSkills:\nJavaScript, React, Node.js, Python',
    'cv_ai.upload_photo': 'Upload Profile Photo (Optional)',
    'cv_ai.select_language': 'Select CV Language',
    'cv_ai.language_arabic': 'Arabic',
    'cv_ai.language_english': 'English',
    'cv_ai.generate_button': 'Generate CV',
    'cv_ai.generating': 'Generating...',
    'cv_ai.edit_mode': 'Edit Mode',
    'cv_ai.view_mode': 'View Mode',
    'cv_ai.download_pdf': 'Download PDF',
    'cv_ai.downloading': 'Downloading...',
    'cv_ai.select_template': 'Select Template',
    'cv_ai.success': 'CV Generated Successfully!',
    'cv_ai.success_desc': 'You can now download or edit your CV',
    'cv_ai.error': 'CV Generation Error',
    'cv_ai.error_desc': 'Failed to generate CV. Please try again.',
    'cv_ai.pdf_margins': 'PDF Margins',
    'cv_ai.pdf_margins_desc': 'Control margins when exporting to PDF',
    'cv_ai.margin_top': 'Top Margin',
    'cv_ai.margin_bottom': 'Bottom Margin',
    'cv_ai.margin_left': 'Left Margin',
    'cv_ai.margin_right': 'Right Margin',
    'cv_ai.upload_old_cv': 'Upload Old CV',
    'cv_ai.extracting': 'Extracting...',
    'cv_ai.text_extracted': 'Text Extracted Successfully',
    'cv_ai.text_extracted_desc': 'You can now review and edit the text before adding it',
    'cv_ai.extracted_text_preview': 'Extracted Text Preview',
    'cv_ai.extracted_text_desc': 'Review and edit the extracted text if needed, then click Add',
    'cv_ai.no_text_extracted': 'No text extracted',
    'cv_ai.add_to_prompt': 'Add to Details',
    'cv_ai.text_added': 'Text Added',
    'cv_ai.text_added_desc': 'Extracted text has been added to professional details',
    'cv_ai.pdf_success': 'CV downloaded successfully',
    'cv_ai.pdf_error': 'Failed to download CV',
    'cv_ai.please_enter_details': 'Please enter your professional details',

    // ATS Score
    'cv_ai.ats_score': 'ATS Score',
    'cv_ai.ats_score_desc': 'Analyze CV compatibility with Applicant Tracking Systems',
    'cv_ai.analyze_ats': 'Analyze ATS Compatibility',
    'cv_ai.analyzing': 'Analyzing...',
    'cv_ai.overall_score': 'Overall Score',
    'cv_ai.formatting_score': 'Formatting',
    'cv_ai.keywords_score': 'Keywords',
    'cv_ai.structure_score': 'Structure',
    'cv_ai.completeness_score': 'Completeness',
    'cv_ai.strengths': 'Strengths',
    'cv_ai.weaknesses': 'Weaknesses',
    'cv_ai.recommendations': 'Recommendations',
    'cv_ai.missing_fields': 'Missing Fields',
    'cv_ai.keyword_density': 'Keyword Density',
    'cv_ai.suggested_keywords': 'Suggested Keywords',
    'cv_ai.priority_high': 'High',
    'cv_ai.priority_medium': 'Medium',
    'cv_ai.priority_low': 'Low',
    'cv_ai.ats_analysis_success': 'Analysis completed successfully',
    'cv_ai.ats_analysis_error': 'Failed to analyze CV',

    // Grammar Check
    'cv_ai.check_grammar': 'Check Grammar',
    'cv_ai.checking_grammar': 'Checking grammar...',
    'cv_ai.grammar_checked': 'Grammar checked',
    'cv_ai.grammar_issues_found': 'Grammar issues found',
    'cv_ai.no_grammar_issues': 'No grammar issues found',

    // Auto Save
    'cv_ai.auto_saved': 'Auto-saved',
    'cv_ai.draft_loaded': 'Draft loaded',

    // Rich Text Editor
    'cv_ai.editor_placeholder': 'Start typing here...',
    'cv_ai.enter_url': 'Enter URL',
    'cv_ai.generate_with_ai': 'Generate with AI',

    // Export Options
    'cv_ai.export_word': 'Export Word',
    'cv_ai.export_html': 'Export HTML',
    'cv_ai.export_text': 'Export Text',
    'cv_ai.exporting': 'Exporting...',

    // CV Templates
    'cv_template.standard': 'Standard Template',
    'cv_template.standard_desc': 'Clean and professional layout with sidebar',
    'cv_template.modern': 'Modern Creative',
    'cv_template.modern_desc': 'Colorful gradient design for creative professionals',
    'cv_template.executive': 'Executive',
    'cv_template.executive_desc': 'Formal and elegant design for senior positions',
    'cv_template.tech': 'Tech-Focused',
    'cv_template.tech_desc': 'Terminal-style design for developers and tech professionals',
    'cv_template.ats': 'ATS-Optimized Template',
    'cv_template.ats_desc': 'Simple format optimized for applicant tracking systems',
    'cv_template.sidebar': 'Sidebar Professional',
    'cv_template.sidebar_desc': 'Clean sidebar design with colored accent panel',
    'cv_template.bilingual': 'Bilingual Template',
    'cv_template.bilingual_desc': 'Supports RTL and LTR languages seamlessly',
    'cv_template.canadian': 'Canadian Format',
    'cv_template.canadian_desc': 'Follows Canadian CV standards',
    'cv_template.europass': 'Europass Format',
    'cv_template.europass_desc': 'EU standard CV format',
    'cv_template.classic': 'Professional Classic',
    'cv_template.classic_desc': 'Traditional academic style',
    'cv_template.compact': 'Compact Template',
    'cv_template.compact_desc': 'Space-efficient design for longer CVs',
    'cv_template.timeline': 'Timeline Template',
    'cv_template.timeline_desc': 'Visual timeline with categorized skills',

    // CV Sections
    'cv_section.personal_info': 'Personal Information',
    'cv_section.full_name': 'Full Name',
    'cv_section.job_title': 'Job Title',
    'cv_section.contact_info': 'Contact Information',
    'cv_section.email': 'Email',
    'cv_section.phone': 'Phone',
    'cv_section.linkedin': 'LinkedIn',
    'cv_section.location': 'Location',
    'cv_section.summary': 'Professional Summary',
    'cv_section.experience': 'Work Experience',
    'cv_section.education': 'Education',
    'cv_section.skills': 'Skills',
    'cv_section.technical_skills': 'Technical Skills',
    'cv_section.soft_skills': 'Soft Skills',
    'cv_section.company': 'Company',
    'cv_section.position': 'Position',
    'cv_section.duration': 'Duration',
    'cv_section.start_date': 'Start Date',
    'cv_section.end_date': 'End Date',
    'cv_section.present': 'Present',
    'cv_section.responsibilities': 'Responsibilities & Achievements',
    'cv_section.institution': 'Institution',
    'cv_section.degree': 'Degree',
    'cv_section.field_of_study': 'Field of Study',
    'cv_section.graduation_year': 'Graduation Year',
    'cv_section.core_competencies': 'Core Competencies',
    'cv_section.projects': 'Projects',

    // Template Management
    'template_mgmt.title': 'Template Management',
    'template_mgmt.add_template': 'Add Custom Template',
    'template_mgmt.enabled': 'Enabled',
    'template_mgmt.disabled': 'Disabled',
    'template_mgmt.custom': 'Custom',
    'template_mgmt.delete_confirm': 'Are you sure you want to delete this template?',
    'template_mgmt.cannot_delete': 'Cannot delete core templates',

    // CV AI in Tasks
    'task.generate_cv': 'Generate CV',
    'task.cv_generated': 'CV Generated',
    'task.save_cv': 'Save CV with Task',
    'task.saving_cv': 'Saving...',
    'task.cv_saved': 'CV Saved Successfully',
    'task.cv_saved_desc': 'CV has been saved with the task and moderator has been notified',
    'task.view_saved_cv': 'View Saved CV',
    'task.cv_tab': 'CV',
    'task.no_cv_yet': 'No CV generated for this task yet',
    'task.cv_files': 'CV Files',

    // WhatsApp
    'whatsapp.title': 'WhatsApp',
    'whatsapp.inbox': 'Inbox',
    'whatsapp.conversations': 'Conversations',
    'whatsapp.messages': 'Messages',
    'whatsapp.send': 'Send',
    'whatsapp.type_message': 'Type a message...',
    'whatsapp.no_conversations': 'No conversations',
    'whatsapp.no_messages': 'No messages',
    'whatsapp.select_conversation': 'Select a conversation to start',
    'whatsapp.search': 'Search by name or number...',
    'whatsapp.service_window': 'Window open',
    'whatsapp.today': 'Today',
    'whatsapp.yesterday': 'Yesterday',
  },
};

export function LanguageProvider({ children }: { children: React.ReactNode }) {
  const [language, setLanguageState] = useState<Language>('ar');
  const [mounted, setMounted] = useState(false);

  // تحميل اللغة من localStorage عند بدء التشغيل
  useEffect(() => {
    const savedLanguage = localStorage.getItem('language') as Language;
    if (savedLanguage && (savedLanguage === 'ar' || savedLanguage === 'en')) {
      setLanguageState(savedLanguage);
    }
    setMounted(true);
  }, []);

  // تحديث اللغة واتجاه النص
  const setLanguage = (lang: Language) => {
    setLanguageState(lang);
    localStorage.setItem('language', lang);

    // تحديث dir و lang في html
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.documentElement.lang = lang;
  };

  // تطبيق الاتجاه عند التحميل
  useEffect(() => {
    if (mounted) {
      document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';
      document.documentElement.lang = language;
    }
  }, [language, mounted]);

  // دالة الترجمة
  const t = (key: string): string => {
    return translations[language][key] || key;
  };

  const dir = language === 'ar' ? 'rtl' : 'ltr';

  // تجنب hydration mismatch
  if (!mounted) {
    return <>{children}</>;
  }

  return (
    <LanguageContext.Provider value={{ language, setLanguage, t, dir }}>
      {children}
    </LanguageContext.Provider>
  );
}
