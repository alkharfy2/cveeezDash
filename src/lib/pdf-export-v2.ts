import jsPDF from 'jspdf';
import 'jspdf-autotable';
import html2canvas from 'html2canvas';
import type { Task } from './types';

// Helper to create PDF from HTML element
export const createPDFFromElement = async (
  element: HTMLElement,
  filename: string,
  options: { orientation?: 'portrait' | 'landscape' } = {}
) => {
  const canvas = await html2canvas(element, {
    scale: 2,
    useCORS: true,
    logging: false,
    backgroundColor: '#ffffff',
  });

  const imgData = canvas.toDataURL('image/png');
  const pdf = new jsPDF({
    orientation: options.orientation || 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const imgWidth = pageWidth;
  const imgHeight = (canvas.height * imgWidth) / canvas.width;

  let heightLeft = imgHeight;
  let position = 0;

  pdf.addImage(imgData, 'PNG', 0, position, imgWidth, imgHeight);
  heightLeft -= pageHeight;

  while (heightLeft >= 0) {
    position = heightLeft - imgHeight;
    pdf.addPage();
    pdf.addImage(imgData, 'PNG', 0, position, imgWidth, imgHeight);
    heightLeft -= pageHeight;
  }

  pdf.save(`${filename}.pdf`);
};

// Format currency
const formatCurrency = (amount: number, currency: string = 'EGP'): string => {
  return `${amount.toLocaleString('ar-EG-u-nu-latn')} ${currency === 'EGP' ? 'ج.م' : currency}`;
};

// Status translations
const getStatusText = (status: string): string => {
  const texts: Record<string, string> = {
    new: 'جديد',
    in_progress: 'قيد التنفيذ',
    submitted: 'تم التسليم',
    to_review: 'قيد المراجعة',
    done: 'مكتمل',
    cancelled: 'ملغي',
  };
  return texts[status] || status;
};

// Generate HTML for Tasks Report
export const generateTasksReportHTML = (
  tasks: Task[],
  options: {
    title?: string;
    dateRange?: { from: string; to: string };
  } = {}
): string => {
  const { title = 'تقرير المهام', dateRange } = options;
  const today = new Date().toLocaleDateString('ar-EG-u-nu-latn');

  const stats = {
    total: tasks.length,
    done: tasks.filter(t => t.status === 'done').length,
    inProgress: tasks.filter(t => t.status === 'in_progress').length,
    totalRevenue: tasks.reduce((sum, t) => sum + (t.financialPaid || 0), 0),
  };

  return `
    <div dir="rtl" style="font-family: 'Segoe UI', Tahoma, Arial, sans-serif; padding: 20px; background: white; max-width: 1000px; margin: 0 auto;">
      <!-- Header -->
      <div style="text-align: center; margin-bottom: 30px; border-bottom: 3px solid #10b981; padding-bottom: 20px;">
        <h1 style="color: #10b981; font-size: 32px; margin: 0;">Cveezy</h1>
        <h2 style="color: #333; font-size: 24px; margin: 10px 0;">${title}</h2>
        <p style="color: #666; margin: 5px 0;">تاريخ التقرير: ${today}</p>
        ${dateRange ? `<p style="color: #666; margin: 5px 0;">الفترة: ${dateRange.from} - ${dateRange.to}</p>` : ''}
      </div>

      <!-- Statistics -->
      <div style="display: flex; gap: 15px; margin-bottom: 30px; flex-wrap: wrap;">
        <div style="flex: 1; min-width: 150px; background: #f0fdf4; padding: 15px; border-radius: 10px; text-align: center;">
          <div style="font-size: 28px; font-weight: bold; color: #166534;">${stats.total}</div>
          <div style="color: #15803d; font-size: 14px;">إجمالي المهام</div>
        </div>
        <div style="flex: 1; min-width: 150px; background: #ecfdf5; padding: 15px; border-radius: 10px; text-align: center;">
          <div style="font-size: 28px; font-weight: bold; color: #059669;">${stats.done}</div>
          <div style="color: #047857; font-size: 14px;">مكتملة</div>
        </div>
        <div style="flex: 1; min-width: 150px; background: #fef3c7; padding: 15px; border-radius: 10px; text-align: center;">
          <div style="font-size: 28px; font-weight: bold; color: #d97706;">${stats.inProgress}</div>
          <div style="color: #b45309; font-size: 14px;">قيد التنفيذ</div>
        </div>
        <div style="flex: 1; min-width: 150px; background: #dbeafe; padding: 15px; border-radius: 10px; text-align: center;">
          <div style="font-size: 28px; font-weight: bold; color: #1d4ed8;">${formatCurrency(stats.totalRevenue)}</div>
          <div style="color: #1e40af; font-size: 14px;">الإيرادات</div>
        </div>
      </div>

      <!-- Table -->
      <table style="width: 100%; border-collapse: collapse; font-size: 12px;">
        <thead>
          <tr style="background: #10b981; color: white;">
            <th style="padding: 12px 8px; text-align: center; border: 1px solid #059669;">#</th>
            <th style="padding: 12px 8px; text-align: right; border: 1px solid #059669;">العميل</th>
            <th style="padding: 12px 8px; text-align: center; border: 1px solid #059669;">الهاتف</th>
            <th style="padding: 12px 8px; text-align: center; border: 1px solid #059669;">الخدمات</th>
            <th style="padding: 12px 8px; text-align: center; border: 1px solid #059669;">الحالة</th>
            <th style="padding: 12px 8px; text-align: center; border: 1px solid #059669;">الإجمالي</th>
            <th style="padding: 12px 8px; text-align: center; border: 1px solid #059669;">المدفوع</th>
            <th style="padding: 12px 8px; text-align: center; border: 1px solid #059669;">المتبقي</th>
          </tr>
        </thead>
        <tbody>
          ${tasks.map((task, i) => `
            <tr style="background: ${i % 2 === 0 ? '#f9fafb' : '#ffffff'};">
              <td style="padding: 10px 8px; text-align: center; border: 1px solid #e5e7eb;">${i + 1}</td>
              <td style="padding: 10px 8px; text-align: right; border: 1px solid #e5e7eb;">${task.clientName || '-'}</td>
              <td style="padding: 10px 8px; text-align: center; border: 1px solid #e5e7eb; direction: ltr;">${task.clientPhone || '-'}</td>
              <td style="padding: 10px 8px; text-align: center; border: 1px solid #e5e7eb;">${(task.services || []).map(s => s.type).join(', ') || '-'}</td>
              <td style="padding: 10px 8px; text-align: center; border: 1px solid #e5e7eb;">
                <span style="background: ${task.status === 'done' ? '#dcfce7' : task.status === 'cancelled' ? '#fee2e2' : '#fef3c7'}; 
                       color: ${task.status === 'done' ? '#166534' : task.status === 'cancelled' ? '#991b1b' : '#92400e'}; 
                       padding: 3px 8px; border-radius: 12px; font-size: 11px;">
                  ${getStatusText(task.status)}
                </span>
              </td>
              <td style="padding: 10px 8px; text-align: center; border: 1px solid #e5e7eb;">${(task.financialTotal || 0).toLocaleString('ar-EG-u-nu-latn')}</td>
              <td style="padding: 10px 8px; text-align: center; border: 1px solid #e5e7eb; color: #059669;">${(task.financialPaid || 0).toLocaleString('ar-EG-u-nu-latn')}</td>
              <td style="padding: 10px 8px; text-align: center; border: 1px solid #e5e7eb; color: #dc2626;">${(task.financialRemaining || 0).toLocaleString('ar-EG-u-nu-latn')}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>

      <!-- Footer -->
      <div style="margin-top: 30px; text-align: center; color: #9ca3af; font-size: 12px; border-top: 1px solid #e5e7eb; padding-top: 15px;">
        <p>Cveezy - نظام إدارة السير الذاتية</p>
      </div>
    </div>
  `;
};

// Generate HTML for Financial Report
export const generateFinancialReportHTML = (
  data: {
    totalRevenue: number;
    totalPaid: number;
    totalRemaining: number;
    adminShare?: number;
    moderatorShare?: number;
    designerShare?: number;
    tasksByStatus: Record<string, number>;
  },
  options: { title?: string; period?: string } = {}
): string => {
  // توزيع الأرباح يظهر فقط لو اتبعتت الحصص (مش محسوبة بمعادلة تقديرية مضللة)
  const hasProfitSplit = data.adminShare != null && data.moderatorShare != null && data.designerShare != null;
  const { title = 'التقرير المالي', period } = options;
  const today = new Date().toLocaleDateString('ar-EG-u-nu-latn');

  return `
    <div dir="rtl" style="font-family: 'Segoe UI', Tahoma, Arial, sans-serif; padding: 30px; background: white; max-width: 800px; margin: 0 auto;">
      <!-- Header -->
      <div style="text-align: center; margin-bottom: 40px;">
        <h1 style="color: #10b981; font-size: 36px; margin: 0;">Cveezy</h1>
        <h2 style="color: #333; font-size: 28px; margin: 15px 0;">${title}</h2>
        ${period ? `<p style="color: #666; font-size: 16px;">${period}</p>` : ''}
        <p style="color: #999; font-size: 14px;">تاريخ التقرير: ${today}</p>
      </div>

      <!-- Revenue Summary -->
      <div style="background: linear-gradient(135deg, #ecfdf5 0%, #d1fae5 100%); padding: 25px; border-radius: 15px; margin-bottom: 25px;">
        <h3 style="color: #059669; margin: 0 0 20px 0; font-size: 20px;">💰 ملخص الإيرادات</h3>
        <div style="display: flex; justify-content: space-between; flex-wrap: wrap; gap: 15px;">
          <div style="text-align: center;">
            <div style="font-size: 24px; font-weight: bold; color: #166534;">${formatCurrency(data.totalRevenue)}</div>
            <div style="color: #15803d; font-size: 14px;">إجمالي الإيرادات</div>
          </div>
          <div style="text-align: center;">
            <div style="font-size: 24px; font-weight: bold; color: #059669;">${formatCurrency(data.totalPaid)}</div>
            <div style="color: #047857; font-size: 14px;">المدفوع</div>
          </div>
          <div style="text-align: center;">
            <div style="font-size: 24px; font-weight: bold; color: #dc2626;">${formatCurrency(data.totalRemaining)}</div>
            <div style="color: #b91c1c; font-size: 14px;">المتبقي</div>
          </div>
        </div>
      </div>

      ${hasProfitSplit ? `
      <!-- Profit Distribution -->
      <div style="background: linear-gradient(135deg, #fef3c7 0%, #fde68a 100%); padding: 25px; border-radius: 15px; margin-bottom: 25px;">
        <h3 style="color: #b45309; margin: 0 0 20px 0; font-size: 20px;">📊 توزيع الأرباح</h3>
        <div style="display: flex; justify-content: space-between; flex-wrap: wrap; gap: 15px;">
          <div style="text-align: center; flex: 1;">
            <div style="font-size: 22px; font-weight: bold; color: #92400e;">${formatCurrency(data.adminShare as number)}</div>
            <div style="color: #a16207; font-size: 14px;">حصة الإدارة (50%)</div>
          </div>
          <div style="text-align: center; flex: 1;">
            <div style="font-size: 22px; font-weight: bold; color: #0891b2;">${formatCurrency(data.moderatorShare as number)}</div>
            <div style="color: #0e7490; font-size: 14px;">حصة المشرف (20%)</div>
          </div>
          <div style="text-align: center; flex: 1;">
            <div style="font-size: 22px; font-weight: bold; color: #7c3aed;">${formatCurrency(data.designerShare as number)}</div>
            <div style="color: #6d28d9; font-size: 14px;">حصة المصمم (30%)</div>
          </div>
        </div>
      </div>
      ` : ''}

      <!-- Tasks by Status -->
      <div style="background: #f8fafc; padding: 25px; border-radius: 15px;">
        <h3 style="color: #334155; margin: 0 0 20px 0; font-size: 20px;">📋 المهام حسب الحالة</h3>
        <div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px;">
          ${Object.entries(data.tasksByStatus).map(([status, count]) => `
            <div style="background: white; padding: 12px; border-radius: 8px; text-align: center; border: 1px solid #e2e8f0;">
              <div style="font-size: 20px; font-weight: bold; color: #334155;">${count}</div>
              <div style="color: #64748b; font-size: 13px;">${getStatusText(status)}</div>
            </div>
          `).join('')}
        </div>
      </div>

      <!-- Footer -->
      <div style="margin-top: 40px; text-align: center; color: #9ca3af; font-size: 12px;">
        <p>Cveezy - نظام إدارة السير الذاتية</p>
      </div>
    </div>
  `;
};

// Generate HTML for an employee's monthly Salary Statement (per-task breakdown)
export const generateSalaryStatementHTML = (
  payout: {
    userName: string;
    roleLabel: string; // 'مصمم' | 'مودريتور'
    percentage: number;
    totalRevenue: number;
    advertisingCost: number; // نصيبه من الإعلان شامل الضريبة
    netProfit: number;
    salary: number; // الراتب النهائي (بعد المكافأة + التعديل + السلف/الجزاءات)
    servicesCount: number;
    isFixedSalary?: boolean;
    ratingBonus?: number;     // مدمجة في salary
    adjustmentAmount?: number; // مدمجة في salary
    entriesNet?: number;       // صافي السلف/الجزاءات، مدمج في salary
  },
  tasks: Task[],
  options: { monthLabel: string; year: number; frozenNotice?: boolean }
): string => {
  const { monthLabel, year, frozenNotice } = options;
  const today = new Date().toLocaleDateString('ar-EG-u-nu-latn');
  const tasksCount = tasks.length;
  const ratingBonus = payout.ratingBonus || 0;
  const adjustmentAmount = payout.adjustmentAmount || 0;
  const entriesNet = payout.entriesNet || 0;
  // راتب النسبة/الثابت الصافي = النهائي ناقص كل الإضافات المدمجة فيه (يضمن تطابق البنود مع الإجمالي)
  const baseOnly = payout.salary - ratingBonus - adjustmentAmount - entriesNet;
  const fmtSigned = (v: number) => `${v >= 0 ? '+' : '-'} ${Math.round(Math.abs(v)).toLocaleString('ar-EG-u-nu-latn')}`;

  return `
    <div dir="rtl" style="font-family: 'Segoe UI', Tahoma, Arial, sans-serif; padding: 24px; background: white; color: #1f2937; max-width: 900px; margin: 0 auto;">
      <!-- Header -->
      <div style="background: linear-gradient(135deg, #10b981 0%, #059669 100%); color: white; padding: 22px; border-radius: 15px;">
        <div style="display: flex; justify-content: space-between; align-items: center;">
          <div>
            <h1 style="margin: 0; font-size: 26px;">Cveezy</h1>
            <p style="margin: 6px 0 0 0; opacity: 0.9; font-size: 14px;">كشف راتب — ${monthLabel} ${year}</p>
          </div>
          <div style="text-align: left;">
            <p style="margin: 0; font-size: 18px; font-weight: bold;">${payout.userName}</p>
            <p style="margin: 5px 0 0 0; font-size: 13px; opacity: 0.9;">${payout.roleLabel} · النسبة ${payout.percentage}%</p>
          </div>
        </div>
      </div>

      <!-- Salary Summary -->
      <div style="display: flex; gap: 12px; margin: 22px 0; flex-wrap: wrap;">
        <div style="flex: 1; min-width: 140px; background: #f0fdf4; padding: 16px; border-radius: 10px; text-align: center;">
          <div style="font-size: 22px; font-weight: bold; color: #166534;">${payout.totalRevenue.toLocaleString('ar-EG-u-nu-latn')}</div>
          <div style="color: #15803d; font-size: 13px;">إجمالي المهام (مدفوع)</div>
        </div>
        <div style="flex: 1; min-width: 140px; background: #fef2f2; padding: 16px; border-radius: 10px; text-align: center;">
          <div style="font-size: 22px; font-weight: bold; color: #dc2626;">- ${Math.round(payout.advertisingCost).toLocaleString('ar-EG-u-nu-latn')}</div>
          <div style="color: #b91c1c; font-size: 13px;">نصيبه من الإعلان (شامل 18% ضريبة)</div>
        </div>
        <div style="flex: 1; min-width: 140px; background: #faf5ff; padding: 16px; border-radius: 10px; text-align: center;">
          <div style="font-size: 22px; font-weight: bold; color: #7c3aed;">${Math.round(payout.netProfit).toLocaleString('ar-EG-u-nu-latn')}</div>
          <div style="color: #6d28d9; font-size: 13px;">صافي الربح</div>
        </div>
        <div style="flex: 1; min-width: 140px; background: linear-gradient(135deg, #ecfdf5 0%, #d1fae5 100%); padding: 16px; border-radius: 10px; text-align: center;">
          <div style="font-size: 24px; font-weight: bold; color: #059669;">${Math.round(payout.salary).toLocaleString('ar-EG-u-nu-latn')} ج.م</div>
          <div style="color: #047857; font-size: 13px;">صافي الراتب${payout.isFixedSalary ? ' (ثابت)' : ` (${payout.percentage}%)`}</div>
        </div>
      </div>

      <!-- Breakdown (يجمع للصافي النهائي بالظبط) -->
      <div style="background: #f8fafc; padding: 14px 18px; border-radius: 10px; margin-bottom: 22px; border-right: 4px solid #10b981; color: #334155; font-size: 14px;">
        <div style="display:flex; justify-content:space-between; padding:3px 0;">
          <span>${payout.isFixedSalary ? 'المرتب الثابت' : `راتب النسبة (${payout.percentage}%)`}</span>
          <strong>${Math.round(baseOnly).toLocaleString('ar-EG-u-nu-latn')} ج</strong>
        </div>
        ${ratingBonus ? `<div style="display:flex; justify-content:space-between; padding:3px 0; color:${ratingBonus >= 0 ? '#059669' : '#dc2626'};"><span>مكافأة التقييمات</span><strong>${fmtSigned(ratingBonus)} ج</strong></div>` : ''}
        ${adjustmentAmount ? `<div style="display:flex; justify-content:space-between; padding:3px 0; color:${adjustmentAmount >= 0 ? '#059669' : '#dc2626'};"><span>تعديل يدوي</span><strong>${fmtSigned(adjustmentAmount)} ج</strong></div>` : ''}
        ${entriesNet ? `<div style="display:flex; justify-content:space-between; padding:3px 0; color:${entriesNet >= 0 ? '#059669' : '#dc2626'};"><span>السلف / الجزاءات / المكافآت</span><strong>${fmtSigned(entriesNet)} ج</strong></div>` : ''}
        <div style="display:flex; justify-content:space-between; padding:7px 0 0 0; margin-top:5px; border-top:1px dashed #cbd5e1; font-size:15px;">
          <span style="font-weight:bold;">صافي الراتب</span>
          <strong style="color:#059669;">${Math.round(payout.salary).toLocaleString('ar-EG-u-nu-latn')} ج.م</strong>
        </div>
        <div style="margin-top:8px; font-size:12px; color:#64748b;">
          ${payout.isFixedSalary ? 'مرتب ثابت شهري' : `الأساس = (إجمالي المهام ${payout.totalRevenue.toLocaleString('ar-EG-u-nu-latn')} − الإعلان شامل الضريبة ${Math.round(payout.advertisingCost).toLocaleString('ar-EG-u-nu-latn')}) × ${payout.percentage}%`} &nbsp;·&nbsp; عدد المهام: ${tasksCount} &nbsp;·&nbsp; عدد الخدمات: ${payout.servicesCount}
        </div>
      </div>

      <!-- Tasks Table -->
      <h3 style="color: #334155; font-size: 17px; margin: 0 0 12px 0;">📋 تفاصيل المهام</h3>
      <table style="width: 100%; border-collapse: collapse; font-size: 12px;">
        <thead>
          <tr style="background: #10b981; color: white;">
            <th style="padding: 10px 8px; text-align: center; border: 1px solid #059669;">#</th>
            <th style="padding: 10px 8px; text-align: center; border: 1px solid #059669;">رقم المهمة</th>
            <th style="padding: 10px 8px; text-align: right; border: 1px solid #059669;">العميل</th>
            <th style="padding: 10px 8px; text-align: right; border: 1px solid #059669;">الخدمات</th>
            <th style="padding: 10px 8px; text-align: center; border: 1px solid #059669;">إجمالي المهمة</th>
          </tr>
        </thead>
        <tbody>
          ${tasks.map((task, i) => `
            <tr style="background: ${i % 2 === 0 ? '#f9fafb' : '#ffffff'};">
              <td style="padding: 9px 8px; text-align: center; border: 1px solid #e5e7eb; color: #374151;">${i + 1}</td>
              <td style="padding: 9px 8px; text-align: center; border: 1px solid #e5e7eb; color: #374151;">${task.taskId || task.id}</td>
              <td style="padding: 9px 8px; text-align: right; border: 1px solid #e5e7eb; color: #1f2937;">${task.clientName || '-'}</td>
              <td style="padding: 9px 8px; text-align: right; border: 1px solid #e5e7eb; color: #374151;">${(task.services || []).map(s => s.type).join('، ') || '-'}</td>
              <td style="padding: 9px 8px; text-align: center; border: 1px solid #e5e7eb; color: #059669; font-weight: bold;">${(task.financialPaid || 0).toLocaleString('ar-EG-u-nu-latn')}</td>
            </tr>
          `).join('')}
          <tr style="background: #ecfdf5; font-weight: bold;">
            <td colspan="4" style="padding: 11px 8px; text-align: left; border: 1px solid #d1fae5; color: #166534;">الإجمالي</td>
            <td style="padding: 11px 8px; text-align: center; border: 1px solid #d1fae5; color: #166534;">${payout.totalRevenue.toLocaleString('ar-EG-u-nu-latn')}</td>
          </tr>
        </tbody>
      </table>

      ${frozenNotice ? `
      <!-- الأرقام أعلاه من لقطة الاعتماد، بينما جدول المهام بيتقرا من الحالة الحالية.
           لو اتعدّلت مهمة بعد اعتماد الشهر، الجدول ممكن ميجمعش على الإجمالي — فبنقول ده
           صراحةً بدل ما الموظف يحسب الفرق ويفتكره غلط. -->
      <div style="margin-top: 18px; padding: 12px 14px; background: #fffbeb; border: 1px solid #fcd34d; border-radius: 10px; font-size: 12px; color: #92400e;">
        <strong>ملاحظة:</strong> الراتب والإجماليات في الكشف ده محسوبة على حالة الشهر وقت اعتماده،
        أما جدول المهام فبيعرض الحالة الحالية. لو اتعدّلت مهمة بعد الاعتماد ممكن تلاقي فرق بين
        مجموع الجدول والإجمالي — الرقم المعتمد هو الأساس.
      </div>` : ''}

      <!-- Footer -->
      <div style="margin-top: 26px; text-align: center; color: #9ca3af; font-size: 12px; border-top: 1px solid #e5e7eb; padding-top: 15px;">
        <p style="margin: 4px 0;">تاريخ الإصدار: ${today}</p>
        <p style="margin: 4px 0;">Cveezy - نظام إدارة السير الذاتية</p>
      </div>
    </div>
  `;
};

// Generate HTML for an employee's full monthly Earnings Statement ("نسبتك الان").
// Richer than generateSalaryStatementHTML: ad share, rating bonus, manual adjustment,
// سلف/جزاءات line items, today's income, month-over-month, and a per-task table.
export interface EarningsStatementData {
  userName: string;
  roleLabel: string; // 'مصمم' | 'مودريتور'
  monthLabel: string;
  isFixedSalary: boolean;
  isOfficial: boolean; // اعتمدها المدير أم تقديرية
  current: {
    totalRevenue: number;
    advertisingCost: number;
    netProfit: number;
    percentage: number;
    baseSalary: number;
    ratingBonus: number;
    adjustmentAmount: number;
    entriesNet: number;
    finalSalary: number;
    servicesCount: number;
    tasksCount: number;
  };
  today: { revenue: number; estimatedShare: number | null };
  previous: { monthLabel: string; salary: number } | null;
  momDeltaPct: number | null;
  entries: Array<{ type: 'advance' | 'penalty' | 'bonus'; amount: number; reason: string }>;
  perTask: Array<{ taskId: string; clientName: string; services: string[]; paid: number }>;
}

// Download PDF from HTML
export const downloadPDFFromHTML = async (
  html: string,
  filename: string,
  options: { orientation?: 'portrait' | 'landscape' } = {}
) => {
  // Create temporary container
  const container = document.createElement('div');
  container.innerHTML = html;
  container.style.position = 'absolute';
  container.style.left = '-9999px';
  container.style.top = '0';
  document.body.appendChild(container);

  try {
    const element = container.firstElementChild as HTMLElement;
    
    const canvas = await html2canvas(element, {
      scale: 2,
      useCORS: true,
      logging: false,
      backgroundColor: '#ffffff',
      width: element.scrollWidth,
      height: element.scrollHeight,
    });

    const imgData = canvas.toDataURL('image/png');
    const pdf = new jsPDF({
      orientation: options.orientation || 'portrait',
      unit: 'mm',
      format: 'a4',
    });

    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const imgWidth = pageWidth - 20; // margins
    const imgHeight = (canvas.height * imgWidth) / canvas.width;

    let heightLeft = imgHeight;
    let position = 10; // top margin

    pdf.addImage(imgData, 'PNG', 10, position, imgWidth, imgHeight);
    heightLeft -= (pageHeight - 20);

    while (heightLeft > 0) {
      position = heightLeft - imgHeight + 10;
      pdf.addPage();
      pdf.addImage(imgData, 'PNG', 10, position, imgWidth, imgHeight);
      heightLeft -= (pageHeight - 20);
    }

    pdf.save(`${filename}.pdf`);
  } finally {
    document.body.removeChild(container);
  }
};
