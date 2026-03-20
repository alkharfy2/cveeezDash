import {
  collection,
  addDoc,
  updateDoc,
  deleteDoc,
  doc,
  query,
  where,
  getDocs,
  getDoc,
  serverTimestamp,
  Firestore,
  Timestamp,
  orderBy,
  limit,
} from 'firebase/firestore';
import type { Invoice, InvoiceItem, InvoiceStatus, Task } from './types';

/**
 * إنشاء رقم فاتورة جديد تلقائياً
 */
export async function generateInvoiceNumber(
  firestore: Firestore,
  year?: number
): Promise<string> {
  try {
    const currentYear = year || new Date().getFullYear();
    const prefix = `INV-${currentYear}-`;

    // البحث عن آخر فاتورة في العام الحالي
    const invoicesRef = collection(firestore, 'invoices');
    const q = query(
      invoicesRef,
      where('invoiceNumber', '>=', prefix),
      where('invoiceNumber', '<', `INV-${currentYear + 1}-`),
      orderBy('invoiceNumber', 'desc'),
      limit(1)
    );

    const snapshot = await getDocs(q);

    if (snapshot.empty) {
      // أول فاتورة في هذا العام
      return `${prefix}001`;
    }

    // استخراج الرقم من آخر فاتورة وزيادته
    const lastInvoice = snapshot.docs[0].data() as Invoice;
    const lastNumber = parseInt(lastInvoice.invoiceNumber.split('-').pop() || '0');
    const nextNumber = (lastNumber + 1).toString().padStart(3, '0');

    return `${prefix}${nextNumber}`;
  } catch (error) {
    console.error('Error generating invoice number:', error);
    // في حالة حدوث خطأ، نستخدم timestamp
    return `INV-${new Date().getFullYear()}-${Date.now()}`;
  }
}

/**
 * حساب إجمالي الفاتورة
 */
export function calculateInvoiceTotal(
  items: InvoiceItem[],
  taxRate: number = 0,
  discount: number = 0
): {
  subtotal: number;
  taxAmount: number;
  total: number;
} {
  const subtotal = items.reduce((sum, item) => sum + item.total, 0);
  const taxAmount = (subtotal * taxRate) / 100;
  const total = subtotal + taxAmount - discount;

  return {
    subtotal,
    taxAmount,
    total,
  };
}

/**
 * إنشاء فاتورة جديدة
 */
export async function createInvoice(
  firestore: Firestore,
  invoiceData: Omit<Invoice, 'id' | 'invoiceNumber' | 'createdAt' | 'updatedAt'>
): Promise<string> {
  try {
    const invoicesRef = collection(firestore, 'invoices');

    // إنشاء رقم فاتورة تلقائي
    const invoiceNumber = await generateInvoiceNumber(firestore);

    // حساب الإجماليات
    const calculations = calculateInvoiceTotal(
      invoiceData.items,
      invoiceData.taxRate,
      invoiceData.discount
    );

    // تنظيف البيانات من القيم undefined
    const cleanedData: any = {
      invoiceNumber,
      // بيانات العميل
      clientName: invoiceData.clientName,
      clientPhone: invoiceData.clientPhone,
      // بيانات الشركة
      companyName: invoiceData.companyName,
      companyAddress: invoiceData.companyAddress,
      companyPhone: invoiceData.companyPhone,
      companyEmail: invoiceData.companyEmail,
      // تفاصيل الفاتورة
      items: invoiceData.items,
      subtotal: calculations.subtotal,
      taxRate: invoiceData.taxRate,
      taxAmount: calculations.taxAmount,
      discount: invoiceData.discount,
      total: calculations.total,
      // تتبع الدفع
      paidAmount: invoiceData.paidAmount,
      remainingAmount: calculations.total - invoiceData.paidAmount,
      // التواريخ
      issueDate: invoiceData.issueDate,
      dueDate: invoiceData.dueDate,
      // الحالة
      status: invoiceData.status,
      // بيانات إدارية
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      createdBy: invoiceData.createdBy,
      // إضافي
      currency: invoiceData.currency,
      languageCode: invoiceData.languageCode,
    };

    // إضافة الحقول الاختيارية فقط إذا كانت موجودة
    if (invoiceData.clientId) cleanedData.clientId = invoiceData.clientId;
    if (invoiceData.clientEmail) cleanedData.clientEmail = invoiceData.clientEmail;
    if (invoiceData.clientAddress) cleanedData.clientAddress = invoiceData.clientAddress;
    if (invoiceData.companyTaxId) cleanedData.companyTaxId = invoiceData.companyTaxId;
    if (invoiceData.companyLogo) cleanedData.companyLogo = invoiceData.companyLogo;
    if (invoiceData.paymentMethod) cleanedData.paymentMethod = invoiceData.paymentMethod;
    if (invoiceData.paidDate) cleanedData.paidDate = invoiceData.paidDate;
    if (invoiceData.taskId) cleanedData.taskId = invoiceData.taskId;
    if (invoiceData.taskRef) cleanedData.taskRef = invoiceData.taskRef;
    if (invoiceData.notes) cleanedData.notes = invoiceData.notes;
    if (invoiceData.terms) cleanedData.terms = invoiceData.terms;

    const docRef = await addDoc(invoicesRef, cleanedData);

    console.log('[InvoiceService] Created invoice:', docRef.id, invoiceNumber);
    return docRef.id;
  } catch (error) {
    console.error('Error creating invoice:', error);
    throw error;
  }
}

/**
 * تحديث فاتورة
 */
export async function updateInvoice(
  firestore: Firestore,
  invoiceId: string,
  updates: Partial<Invoice>
): Promise<void> {
  try {
    const invoiceRef = doc(firestore, 'invoices', invoiceId);

    // إذا تم تحديث العناصر أو الضريبة أو الخصم، نعيد الحساب
    if (updates.items || updates.taxRate !== undefined || updates.discount !== undefined) {
      const currentInvoice = await getInvoiceById(firestore, invoiceId);
      if (!currentInvoice) {
        throw new Error('Invoice not found');
      }

      const items = updates.items || currentInvoice.items;
      const taxRate = updates.taxRate !== undefined ? updates.taxRate : currentInvoice.taxRate;
      const discount = updates.discount !== undefined ? updates.discount : currentInvoice.discount;

      const calculations = calculateInvoiceTotal(items, taxRate, discount);

      updates.subtotal = calculations.subtotal;
      updates.taxAmount = calculations.taxAmount;
      updates.total = calculations.total;
      updates.remainingAmount = calculations.total - (updates.paidAmount !== undefined ? updates.paidAmount : currentInvoice.paidAmount);
    }

    // إذا تم تحديث المبلغ المدفوع
    if (updates.paidAmount !== undefined && updates.total !== undefined) {
      updates.remainingAmount = updates.total - updates.paidAmount;

      // تحديث الحالة تلقائياً
      if (updates.paidAmount >= updates.total) {
        updates.status = 'paid';
        if (!updates.paidDate) {
          updates.paidDate = serverTimestamp() as Timestamp;
        }
      } else if (updates.paidAmount > 0) {
        // جزئياً (لا يوجد حالة partial لكن يمكن إضافتها)
        if (updates.status === 'paid') {
          updates.status = 'sent'; // تغيير من paid إلى sent إذا تم تقليل المبلغ
        }
      }
    }

    await updateDoc(invoiceRef, {
      ...updates,
      updatedAt: serverTimestamp(),
    });

    console.log('[InvoiceService] Updated invoice:', invoiceId);
  } catch (error) {
    console.error('Error updating invoice:', error);
    throw error;
  }
}

/**
 * حذف فاتورة
 */
export async function deleteInvoice(
  firestore: Firestore,
  invoiceId: string
): Promise<void> {
  try {
    const invoiceRef = doc(firestore, 'invoices', invoiceId);
    await deleteDoc(invoiceRef);

    console.log('[InvoiceService] Deleted invoice:', invoiceId);
  } catch (error) {
    console.error('Error deleting invoice:', error);
    throw error;
  }
}

/**
 * الحصول على فاتورة بواسطة ID
 */
export async function getInvoiceById(
  firestore: Firestore,
  invoiceId: string
): Promise<Invoice | null> {
  try {
    const invoiceRef = doc(firestore, 'invoices', invoiceId);
    const invoiceSnap = await getDoc(invoiceRef);

    if (!invoiceSnap.exists()) {
      return null;
    }

    return { id: invoiceSnap.id, ...invoiceSnap.data() } as Invoice;
  } catch (error) {
    console.error('Error getting invoice by ID:', error);
    throw error;
  }
}

/**
 * الحصول على جميع الفواتير
 */
export async function getAllInvoices(
  firestore: Firestore
): Promise<Invoice[]> {
  try {
    const invoicesRef = collection(firestore, 'invoices');
    const q = query(invoicesRef, orderBy('createdAt', 'desc'));
    const snapshot = await getDocs(q);

    return snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    } as Invoice));
  } catch (error) {
    console.error('Error getting all invoices:', error);
    throw error;
  }
}

/**
 * الحصول على فواتير عميل معين
 */
export async function getClientInvoices(
  firestore: Firestore,
  clientId: string
): Promise<Invoice[]> {
  try {
    const invoicesRef = collection(firestore, 'invoices');
    const q = query(
      invoicesRef,
      where('clientId', '==', clientId),
      orderBy('createdAt', 'desc')
    );
    const snapshot = await getDocs(q);

    return snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    } as Invoice));
  } catch (error) {
    console.error('Error getting client invoices:', error);
    throw error;
  }
}

/**
 * الحصول على فواتير مهمة معينة
 */
export async function getTaskInvoices(
  firestore: Firestore,
  taskId: string
): Promise<Invoice[]> {
  try {
    const invoicesRef = collection(firestore, 'invoices');
    const q = query(
      invoicesRef,
      where('taskId', '==', taskId),
      orderBy('createdAt', 'desc')
    );
    const snapshot = await getDocs(q);

    return snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    } as Invoice));
  } catch (error) {
    console.error('Error getting task invoices:', error);
    throw error;
  }
}

/**
 * الحصول على فواتير بحالة معينة
 */
export async function getInvoicesByStatus(
  firestore: Firestore,
  status: InvoiceStatus
): Promise<Invoice[]> {
  try {
    const invoicesRef = collection(firestore, 'invoices');
    const q = query(
      invoicesRef,
      where('status', '==', status),
      orderBy('createdAt', 'desc')
    );
    const snapshot = await getDocs(q);

    return snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data()
    } as Invoice));
  } catch (error) {
    console.error('Error getting invoices by status:', error);
    throw error;
  }
}

/**
 * إنشاء فاتورة من مهمة
 */
export async function createInvoiceFromTask(
  firestore: Firestore,
  task: Task,
  userId: string,
  companyData: {
    companyName: string;
    companyAddress: string;
    companyPhone: string;
    companyEmail: string;
    companyTaxId?: string;
    companyLogo?: string;
  },
  options?: {
    taxRate?: number;
    discount?: number;
    dueDate?: Date;
    notes?: string;
    terms?: string;
  }
): Promise<string> {
  try {
    // تحويل الخدمات إلى عناصر الفاتورة
    const items: InvoiceItem[] = task.services.map((service) => {
      // حساب السعر لكل خدمة (يمكنك تخصيص هذا حسب نظام التسعير لديك)
      const unitPrice = task.financialTotal / task.services.length;

      return {
        description: `${service.type} - ${service.language}`,
        quantity: 1,
        unitPrice,
        total: unitPrice,
        serviceType: service.type,
      };
    });

    const invoiceData: Omit<Invoice, 'id' | 'invoiceNumber' | 'createdAt' | 'updatedAt'> = {
      // بيانات العميل
      clientId: task.clientId,
      clientName: task.clientName,
      clientEmail: task.clientEmail,
      clientPhone: task.clientPhone,
      clientAddress: task.clientAddress,

      // بيانات الشركة
      ...companyData,

      // تفاصيل الفاتورة
      items,
      subtotal: 0, // سيتم حسابها تلقائياً
      taxRate: options?.taxRate || 0,
      taxAmount: 0, // سيتم حسابها تلقائياً
      discount: options?.discount || 0,
      total: 0, // سيتم حسابها تلقائياً

      // الدفع
      paidAmount: task.financialPaid,
      remainingAmount: 0, // سيتم حسابها تلقائياً
      paymentMethod: task.paymentMethod,

      // التواريخ
      issueDate: Timestamp.now(),
      dueDate: options?.dueDate ? Timestamp.fromDate(options.dueDate) : Timestamp.now(),
      paidDate: task.paymentStatus === 'paid' ? Timestamp.now() : undefined,

      // الحالة
      status: task.paymentStatus === 'paid' ? 'paid' : 'sent',

      // مرجع المهمة
      taskId: task.id,
      taskRef: task.taskId,

      // ملاحظات
      notes: options?.notes || task.notes,
      terms: options?.terms,

      // البيانات الإدارية
      createdBy: userId,

      // إضافات
      currency: 'EGP',
      languageCode: 'ar',
    };

    return await createInvoice(firestore, invoiceData);
  } catch (error) {
    console.error('Error creating invoice from task:', error);
    throw error;
  }
}

/**
 * تحديث حالة الفاتورة
 */
export async function updateInvoiceStatus(
  firestore: Firestore,
  invoiceId: string,
  status: InvoiceStatus
): Promise<void> {
  try {
    const updates: Partial<Invoice> = { status };

    if (status === 'paid') {
      updates.paidDate = serverTimestamp() as Timestamp;
    }

    await updateInvoice(firestore, invoiceId, updates);
  } catch (error) {
    console.error('Error updating invoice status:', error);
    throw error;
  }
}

/**
 * تسجيل دفعة جديدة للفاتورة
 */
export async function recordPayment(
  firestore: Firestore,
  invoiceId: string,
  amount: number,
  paymentMethod?: string
): Promise<void> {
  try {
    const invoice = await getInvoiceById(firestore, invoiceId);
    if (!invoice) {
      throw new Error('Invoice not found');
    }

    const newPaidAmount = invoice.paidAmount + amount;

    const updates: Partial<Invoice> = {
      paidAmount: newPaidAmount,
      remainingAmount: invoice.total - newPaidAmount,
    };

    if (paymentMethod) {
      updates.paymentMethod = paymentMethod;
    }

    if (newPaidAmount >= invoice.total) {
      updates.status = 'paid';
      updates.paidDate = serverTimestamp() as Timestamp;
    }

    await updateInvoice(firestore, invoiceId, updates);

    console.log('[InvoiceService] Recorded payment:', invoiceId, amount);
  } catch (error) {
    console.error('Error recording payment:', error);
    throw error;
  }
}

/**
 * حساب إحصائيات الفواتير
 */
export async function calculateInvoiceStats(
  firestore: Firestore
): Promise<{
  totalInvoices: number;
  draftInvoices: number;
  sentInvoices: number;
  paidInvoices: number;
  cancelledInvoices: number;
  totalRevenue: number;
  totalPaid: number;
  totalRemaining: number;
}> {
  try {
    const invoices = await getAllInvoices(firestore);

    const stats = {
      totalInvoices: invoices.length,
      draftInvoices: invoices.filter(i => i.status === 'draft').length,
      sentInvoices: invoices.filter(i => i.status === 'sent').length,
      paidInvoices: invoices.filter(i => i.status === 'paid').length,
      cancelledInvoices: invoices.filter(i => i.status === 'cancelled').length,
      totalRevenue: invoices.reduce((sum, i) => sum + i.total, 0),
      totalPaid: invoices.reduce((sum, i) => sum + i.paidAmount, 0),
      totalRemaining: invoices.reduce((sum, i) => sum + i.remainingAmount, 0),
    };

    return stats;
  } catch (error) {
    console.error('Error calculating invoice stats:', error);
    throw error;
  }
}
