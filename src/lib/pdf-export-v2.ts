import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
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
  return `${amount.toLocaleString('ar-EG')} ${currency === 'EGP' ? 'ج.م' : currency}`;
};

// Format date
const formatDate = (date: any): string => {
  if (!date) return '-';
  const d = date.toDate ? date.toDate() : new Date(date);
  return d.toLocaleDateString('ar-EG', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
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
  const today = new Date().toLocaleDateString('ar-EG');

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
              <td style="padding: 10px 8px; text-align: center; border: 1px solid #e5e7eb;">${(task.financialTotal || 0).toLocaleString('ar-EG')}</td>
              <td style="padding: 10px 8px; text-align: center; border: 1px solid #e5e7eb; color: #059669;">${(task.financialPaid || 0).toLocaleString('ar-EG')}</td>
              <td style="padding: 10px 8px; text-align: center; border: 1px solid #e5e7eb; color: #dc2626;">${(task.financialRemaining || 0).toLocaleString('ar-EG')}</td>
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
    adminShare: number;
    moderatorShare: number;
    designerShare: number;
    tasksByStatus: Record<string, number>;
  },
  options: { title?: string; period?: string } = {}
): string => {
  const { title = 'التقرير المالي', period } = options;
  const today = new Date().toLocaleDateString('ar-EG');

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

      <!-- Profit Distribution -->
      <div style="background: linear-gradient(135deg, #fef3c7 0%, #fde68a 100%); padding: 25px; border-radius: 15px; margin-bottom: 25px;">
        <h3 style="color: #b45309; margin: 0 0 20px 0; font-size: 20px;">📊 توزيع الأرباح</h3>
        <div style="display: flex; justify-content: space-between; flex-wrap: wrap; gap: 15px;">
          <div style="text-align: center; flex: 1;">
            <div style="font-size: 22px; font-weight: bold; color: #92400e;">${formatCurrency(data.adminShare)}</div>
            <div style="color: #a16207; font-size: 14px;">حصة الإدارة (50%)</div>
          </div>
          <div style="text-align: center; flex: 1;">
            <div style="font-size: 22px; font-weight: bold; color: #0891b2;">${formatCurrency(data.moderatorShare)}</div>
            <div style="color: #0e7490; font-size: 14px;">حصة المشرف (20%)</div>
          </div>
          <div style="text-align: center; flex: 1;">
            <div style="font-size: 22px; font-weight: bold; color: #7c3aed;">${formatCurrency(data.designerShare)}</div>
            <div style="color: #6d28d9; font-size: 14px;">حصة المصمم (30%)</div>
          </div>
        </div>
      </div>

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

// Generate HTML for Single Task Invoice
export const generateTaskInvoiceHTML = (
  task: Task,
  designer?: { name: string },
  moderator?: { name: string }
): string => {
  const today = new Date().toLocaleDateString('ar-EG');

  return `
    <div dir="rtl" style="font-family: 'Segoe UI', Tahoma, Arial, sans-serif; padding: 30px; background: white; max-width: 700px; margin: 0 auto;">
      <!-- Header -->
      <div style="background: linear-gradient(135deg, #10b981 0%, #059669 100%); color: white; padding: 25px; border-radius: 15px 15px 0 0; margin: -30px -30px 0 -30px;">
        <div style="display: flex; justify-content: space-between; align-items: center;">
          <div>
            <h1 style="margin: 0; font-size: 28px;">Cveezy</h1>
            <p style="margin: 5px 0 0 0; opacity: 0.9; font-size: 14px;">فاتورة / تفاصيل المهمة</p>
          </div>
          <div style="text-align: left;">
            <p style="margin: 0; font-size: 14px;">رقم المهمة: ${task.taskId || task.id}</p>
            <p style="margin: 5px 0 0 0; font-size: 14px;">التاريخ: ${formatDate(task.createdAt)}</p>
          </div>
        </div>
      </div>

      <!-- Client Info -->
      <div style="background: #f8fafc; padding: 20px; margin: 20px 0; border-radius: 10px; border-right: 4px solid #10b981;">
        <h3 style="margin: 0 0 15px 0; color: #334155; font-size: 18px;">👤 معلومات العميل</h3>
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px;">
          <p style="margin: 5px 0;"><strong>الاسم:</strong> ${task.clientName || '-'}</p>
          <p style="margin: 5px 0;"><strong>الهاتف:</strong> <span dir="ltr">${task.clientPhone || '-'}</span></p>
          <p style="margin: 5px 0;"><strong>المسمى الوظيفي:</strong> ${task.clientJobTitle || '-'}</p>
          <p style="margin: 5px 0;"><strong>البريد:</strong> ${task.clientEmail || '-'}</p>
        </div>
      </div>

      <!-- Services -->
      <div style="margin: 20px 0;">
        <h3 style="color: #334155; font-size: 18px; margin-bottom: 15px;">🛠️ الخدمات المطلوبة</h3>
        <table style="width: 100%; border-collapse: collapse;">
          <thead>
            <tr style="background: #10b981; color: white;">
              <th style="padding: 12px; text-align: center; border-radius: 8px 0 0 0;">#</th>
              <th style="padding: 12px; text-align: right;">الخدمة</th>
              <th style="padding: 12px; text-align: center;">اللغة</th>
              <th style="padding: 12px; text-align: center; border-radius: 0 8px 0 0;">التسليم</th>
            </tr>
          </thead>
          <tbody>
            ${(task.services || []).map((s, i) => `
              <tr style="background: ${i % 2 === 0 ? '#f9fafb' : '#ffffff'};">
                <td style="padding: 12px; text-align: center; border: 1px solid #e5e7eb;">${i + 1}</td>
                <td style="padding: 12px; text-align: right; border: 1px solid #e5e7eb;">${s.type || '-'}</td>
                <td style="padding: 12px; text-align: center; border: 1px solid #e5e7eb;">${s.language || '-'}</td>
                <td style="padding: 12px; text-align: center; border: 1px solid #e5e7eb;">${s.deliveryTime || '-'}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>

      <!-- Financial Summary -->
      <div style="background: linear-gradient(135deg, #fef3c7 0%, #fde68a 100%); padding: 20px; border-radius: 10px; margin: 20px 0;">
        <h3 style="margin: 0 0 15px 0; color: #92400e; font-size: 18px;">💳 الملخص المالي</h3>
        <div style="display: flex; justify-content: space-between; flex-wrap: wrap; gap: 15px;">
          <div style="text-align: center;">
            <div style="font-size: 22px; font-weight: bold; color: #78350f;">${formatCurrency(task.financialTotal || 0, task.financialCurrency)}</div>
            <div style="color: #92400e; font-size: 13px;">المبلغ الإجمالي</div>
          </div>
          <div style="text-align: center;">
            <div style="font-size: 22px; font-weight: bold; color: #059669;">${formatCurrency(task.financialPaid || 0, task.financialCurrency)}</div>
            <div style="color: #047857; font-size: 13px;">المدفوع</div>
          </div>
          <div style="text-align: center;">
            <div style="font-size: 22px; font-weight: bold; color: #dc2626;">${formatCurrency(task.financialRemaining || 0, task.financialCurrency)}</div>
            <div style="color: #b91c1c; font-size: 13px;">المتبقي</div>
          </div>
        </div>
      </div>

      <!-- Status & Team -->
      <div style="display: flex; gap: 20px; margin: 20px 0; flex-wrap: wrap;">
        <div style="flex: 1; min-width: 200px; background: #f0fdf4; padding: 15px; border-radius: 10px;">
          <p style="margin: 0; color: #166534;"><strong>الحالة:</strong> ${getStatusText(task.status)}</p>
        </div>
        ${moderator ? `
          <div style="flex: 1; min-width: 200px; background: #eff6ff; padding: 15px; border-radius: 10px;">
            <p style="margin: 0; color: #1e40af;"><strong>المشرف:</strong> ${moderator.name}</p>
          </div>
        ` : ''}
        ${designer ? `
          <div style="flex: 1; min-width: 200px; background: #faf5ff; padding: 15px; border-radius: 10px;">
            <p style="margin: 0; color: #7c3aed;"><strong>المصمم:</strong> ${designer.name}</p>
          </div>
        ` : ''}
      </div>

      <!-- Footer -->
      <div style="margin-top: 30px; text-align: center; color: #9ca3af; font-size: 12px; border-top: 1px solid #e5e7eb; padding-top: 20px;">
        <p style="margin: 5px 0;">شكراً لثقتكم بنا ❤️</p>
        <p style="margin: 5px 0;">Cveezy - نظام إدارة السير الذاتية</p>
      </div>
    </div>
  `;
};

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
