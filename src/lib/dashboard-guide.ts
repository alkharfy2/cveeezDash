export const guideSections = [["أدائي","راجع مؤشراتك ومصادر الأرقام من صفحة أدائي.","kpi.viewOwn"],["تسجيل بيع","سجل الطلب والدفعة؛ المبلغ يدخل المؤشرات بعد اعتماد التحصيل.","orders.create"],["العلاقات العامة","سجل الجهة وتاريخ التواصل ثم أرسل الاتفاقية للاعتماد.","pr.log"],["الحضور والإجازة","سجل الحضور واطلب الإجازة؛ الإجازة تحتاج موافقة المالك.","kpi.viewOwn"],["تبديل الشيفت","افتح طلبات التبديل، اختر زميلة واليوم خلال 14 يومًا. قبول الزميلة يطبق التبديل مباشرة.","kpi.viewOwn"],["الكورسات","افتح الأكاديمية ← الكورسات لمشاهدة موعد الامتحان والنتيجة.","kpi.viewOwn"],["نظرة الفريق","راجع مؤشرات الفريق ومصادر القياس.","kpi.viewTeam"],["الكشف والاعتماد","راجع كشف الموظفة قبل اعتماد النسخة.","kpi.statement.approve"],["الكتالوج والمخزون","أدخل الأصناف والأسعار وراجع المخزون.","catalog.manage"],["البراندات","راجع إعدادات البراند وقنواته.","settings.users"],["الصلاحيات","حدد المنح والسحب لكل حساب من إعدادات المستخدمين.","settings.users"],["الدفتر","راجع القيود والتحصيل والمراجع المالية.","ledger.view"],["الإعدادات","اختر خط إشعارات الموظفين واضبط الإعدادات.","settings.whatsapp"]] as const;

/** Only known, authorized headings reach the help UI; bodies remain plain text. */
export function visibleGuideSections(markdown: string, allowed: (capability: string) => boolean) {
  return markdown.split(/^### /m).slice(1).flatMap(part => {
    const [heading, ...lines] = part.split('\n');
    const title = heading.trim();
    const definition = guideSections.find(([name]) => name === title);
    if (!definition || !allowed(definition[2])) return [];
    return [{ title, body: lines.join('\n').split(/^## /m)[0].trim() }];
  });
}
