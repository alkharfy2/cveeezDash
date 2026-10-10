'use client';
// Builds a complete "client dossier" PDF from a task — every CV-relevant field
// (personal info, education, experience, skills, notes) plus the requested
// service and the uploaded attachment images (old CV / certificates / photos),
// rendered RTL so it can be handed to an AI to write the CV.
//
// Image attachments are embedded as base64 via the same-origin R2 proxy
// (/api/whatsapp/media-proxy) so html2canvas can rasterize them without CORS
// tainting. Non-image attachments (PDF/Word) can't be inlined, so they're listed.
//
// Heavy deps (jspdf/html2canvas) live here so the export button lazy-imports this
// module on first click instead of bundling them up front.
import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';
import { apiFetch } from '@/lib/api-client';
import type { Task } from '@/lib/types';

export interface DownloadClientDossierOptions {
  designer?: { name: string };
  moderator?: { name: string };
}

// ---- helpers ---------------------------------------------------------------

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escML(s: string): string {
  return esc(s).replace(/\r?\n/g, '<br>');
}

async function toDataUrl(url: string): Promise<string | null> {
  try {
    const res = await apiFetch(`/api/whatsapp/media-proxy?url=${encodeURIComponent(url)}`);
    if (!res.ok) return null;
    const blob = await res.blob();
    if (!blob.type.startsWith('image/')) return null; // PDFs/docs → listed, not embedded
    return await new Promise<string | null>((resolve) => {
      const fr = new FileReader();
      fr.onload = () => resolve(typeof fr.result === 'string' ? fr.result : null);
      fr.onerror = () => resolve(null);
      fr.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

interface Attachment {
  url: string;
  label: string;
}

/** Embed each attachment image once (deduped, small concurrency) → data URLs. */
async function embedAttachmentImages(attachments: Attachment[]): Promise<Map<string, string>> {
  const urls = [...new Set(attachments.map((a) => a.url))];
  const map = new Map<string, string>();
  let i = 0;
  const worker = async () => {
    while (i < urls.length) {
      const url = urls[i++];
      const data = await toDataUrl(url);
      if (data) map.set(url, data);
    }
  };
  await Promise.all(Array.from({ length: Math.min(5, urls.length) }, worker));
  return map;
}

// ---- HTML ------------------------------------------------------------------

function section(title: string, icon: string, innerHtml: string): string {
  if (!innerHtml) return '';
  return `
    <div style="margin-bottom:18px;">
      <h2 style="font-size:18px;color:#059669;border-right:4px solid #10b981;padding-right:10px;margin:0 0 10px;">${icon} ${esc(title)}</h2>
      <div style="font-size:14px;color:#1f2937;line-height:1.9;">${innerHtml}</div>
    </div>`;
}

function field(label: string, valueHtml: string): string {
  if (!valueHtml) return '';
  return `<div style="margin:3px 0;"><span style="color:#6b7280;">${esc(label)}:</span> <span style="font-weight:600;">${valueHtml}</span></div>`;
}

function buildDossierHtml(task: Task, embedded: Map<string, string>, attachments: Attachment[]): string {
  const today = new Date().toLocaleDateString('ar-EG-u-nu-latn');

  const services =
    (task.services || [])
      .map(
        (s) => `
        <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:8px 12px;margin:4px 0;">
          <strong style="color:#166534;">${esc(s.type)}</strong>
          <span style="color:#6b7280;"> — اللغة: ${esc(s.language)} — التسليم: ${esc(s.deliveryTime)}</span>
          ${s.notes ? `<div style="margin-top:3px;color:#374151;">📝 ${escML(s.notes)}</div>` : ''}
        </div>`
      )
      .join('') || '<div style="color:#9ca3af;">—</div>';

  const personal = [
    field('الاسم', esc(task.clientName || '')),
    task.clientJobTitle ? field('المسمى الوظيفي', esc(task.clientJobTitle)) : '',
    field('رقم الهاتف', `<span dir="ltr">${esc(task.clientPhone || '')}</span>`),
    task.clientWhatsapp ? field('واتساب', `<span dir="ltr">${esc(task.clientWhatsapp)}</span>`) : '',
    task.clientEmail ? field('البريد الإلكتروني', `<span dir="ltr">${esc(task.clientEmail)}</span>`) : '',
    task.clientAddress ? field('العنوان', esc(task.clientAddress)) : '',
    task.clientCountry ? field('الدولة', esc(task.clientCountry)) : '',
    task.clientBirthYear ? field('سنة الميلاد', String(task.clientBirthYear)) : '',
    task.clientLinkedIn ? field('لينكدإن', `<span dir="ltr" style="word-break:break-all;">${esc(task.clientLinkedIn)}</span>`) : '',
  ].join('');

  const education = task.clientEducation ? `<div>${escML(task.clientEducation)}</div>` : '';

  let experience = '';
  if (task.clientExperience) experience += `<div style="margin-bottom:8px;">${escML(task.clientExperience)}</div>`;
  if (task.clientExperienceList?.length) {
    experience += task.clientExperienceList
      .map((e) => {
        const start = [e.startMonth, e.startYear].filter(Boolean).join('/');
        const end = e.isCurrent ? 'حتى الآن' : [e.endMonth, e.endYear].filter(Boolean).join('/');
        const period = [start, end].filter(Boolean).join(' - ');
        return `
          <div style="background:#f8fafc;border:1px solid #e5e7eb;border-radius:8px;padding:8px 12px;margin:4px 0;">
            <strong>${esc(e.jobTitle || '')}</strong>${e.companyName ? ` — ${esc(e.companyName)}` : ''}
            ${period ? `<div style="color:#6b7280;font-size:13px;">${esc(period)}</div>` : ''}
            ${e.notes ? `<div style="margin-top:3px;">${escML(e.notes)}</div>` : ''}
          </div>`;
      })
      .join('');
  }

  let skills = '';
  if (task.clientSkills) skills += `<div style="margin-bottom:6px;">${escML(task.clientSkills)}</div>`;
  if (task.clientSkillsList?.length) {
    const items = task.clientSkillsList.map((sk) => {
      if (typeof sk === 'string') return esc(sk);
      const lvl = sk.level ? ` (${esc(sk.level)})` : '';
      const kw = sk.keywords?.length ? ` — ${esc(sk.keywords.join('، '))}` : '';
      return `${esc(sk.name)}${lvl}${kw}`;
    });
    skills += `<div style="display:flex;flex-wrap:wrap;gap:6px;">${items
      .map((t) => `<span style="background:#eef2ff;border:1px solid #c7d2fe;color:#3730a3;border-radius:14px;padding:3px 10px;font-size:13px;">${t}</span>`)
      .join('')}</div>`;
  }

  const notes = task.notes ? `<div>${escML(task.notes)}</div>` : '';

  // Attachments: embedded images first, then any non-image files listed.
  const imgBlocks: string[] = [];
  const linkBlocks: string[] = [];
  for (const a of attachments) {
    const data = embedded.get(a.url);
    const urlLine = `<div data-pdf-link="${esc(a.url)}" style="margin-top:3px;font-size:11px;color:#2563eb;text-decoration:underline;word-break:break-all;direction:ltr;text-align:right;">${esc(a.url)}</div>`;
    if (data) {
      imgBlocks.push(
        `<div style="margin:8px 0;"><div style="font-size:12px;color:#6b7280;margin-bottom:3px;">${esc(a.label)} <span style="color:#2563eb;">(اضغط للفتح)</span></div><img src="${data}" data-pdf-link="${esc(a.url)}" style="max-width:100%;max-height:520px;border:1px solid #e5e7eb;border-radius:8px;display:block;" />${urlLine}</div>`
      );
    } else {
      const name = (() => {
        try {
          return decodeURIComponent(a.url.split('/').pop() || 'ملف');
        } catch {
          return a.url.split('/').pop() || 'ملف';
        }
      })();
      linkBlocks.push(
        `<div style="margin:8px 0;color:#374151;">📎 ${esc(a.label)}: <span style="font-weight:600;">${esc(name)}</span>${urlLine}</div>`
      );
    }
  }
  const attachmentsHtml = imgBlocks.join('') + (linkBlocks.length ? `<div style="margin-top:8px;">${linkBlocks.join('')}</div>` : '');

  return `
    <div dir="rtl" style="width:800px;font-family:'Segoe UI',Tahoma,Arial,sans-serif;background:#ffffff;color:#1f2937;padding:28px;box-sizing:border-box;">
      <div style="text-align:center;border-bottom:3px solid #10b981;padding-bottom:16px;margin-bottom:18px;">
        <div style="font-size:30px;font-weight:800;color:#10b981;">Cveezy</div>
        <div style="font-size:20px;color:#111827;margin-top:4px;">ملف بيانات العميل لإنشاء السيرة الذاتية</div>
        <div style="font-size:12px;color:#6b7280;margin-top:6px;">رقم المهمة: ${esc(task.taskId || task.id)} · التاريخ: ${esc(today)}</div>
      </div>
      ${section('الخدمة المطلوبة', '🛠️', services)}
      ${section('البيانات الشخصية', '👤', personal)}
      ${section('التعليم', '🎓', education)}
      ${section('الخبرات العملية', '💼', experience)}
      ${section('المهارات', '⚡', skills)}
      ${section('ملاحظات إضافية', '📝', notes)}
      ${section('المرفقات', '📎', attachmentsHtml)}
      <div style="margin-top:24px;text-align:center;color:#9ca3af;font-size:12px;border-top:1px solid #e5e7eb;padding-top:12px;">Cveezy — هذا الملف يجمّع بيانات العميل لإرساله للذكاء الاصطناعي وإنشاء السيرة الذاتية</div>
    </div>`;
}

// ---- render + save ---------------------------------------------------------

async function renderAndSave(rootHtml: string, filename: string): Promise<void> {
  const container = document.createElement('div');
  container.innerHTML = rootHtml;
  container.style.cssText = 'position:fixed;left:-10000px;top:0;';
  document.body.appendChild(container);

  try {
    const element = container.firstElementChild as HTMLElement;

    // Wait for embedded (base64) images to decode before rasterizing.
    await Promise.all(
      Array.from(element.querySelectorAll('img')).map((img) =>
        img.complete
          ? Promise.resolve()
          : new Promise<void>((resolve) => {
              img.onload = () => resolve();
              img.onerror = () => resolve();
            })
      )
    );

    const canvas = await html2canvas(element, {
      scale: 2,
      useCORS: true,
      logging: false,
      backgroundColor: '#ffffff',
      width: element.scrollWidth,
      height: element.scrollHeight,
    });

    const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const pageW = pdf.internal.pageSize.getWidth();
    const pageH = pdf.internal.pageSize.getHeight();
    const imgW = pageW - 20; // 10mm margins
    const imgH = (canvas.height * imgW) / canvas.width;
    const data = canvas.toDataURL('image/jpeg', 0.85);

    let heightLeft = imgH;
    let position = 10;
    pdf.addImage(data, 'JPEG', 10, position, imgW, imgH);
    heightLeft -= pageH - 20;
    while (heightLeft > 0) {
      position = heightLeft - imgH + 10;
      pdf.addPage();
      pdf.addImage(data, 'JPEG', 10, position, imgW, imgH);
      heightLeft -= pageH - 20;
    }

    // Overlay real clickable link annotations over attachment filenames/images.
    // The page is a rasterized image, so an <a> wouldn't be clickable — instead
    // map each marked element's on-screen box to its page + mm coordinates and
    // drop a jsPDF link rect there (opens the original R2 file).
    const linkEls = Array.from(element.querySelectorAll<HTMLElement>('[data-pdf-link]'));
    if (linkEls.length) {
      const elRect = element.getBoundingClientRect();
      const mmPerPx = imgW / element.scrollWidth; // scale cancels (imgW is mm)
      const perPage = pageH - 20;
      const pageCount = pdf.getNumberOfPages();
      for (const el of linkEls) {
        const url = el.getAttribute('data-pdf-link');
        if (!url) continue;
        const r = el.getBoundingClientRect();
        const topMm = (r.top - elRect.top) * mmPerPx;
        const pageIndex = Math.floor(topMm / perPage);
        if (pageIndex < 0 || pageIndex >= pageCount) continue;
        const yOnPage = 10 + (topMm - pageIndex * perPage);
        const xMm = 10 + (r.left - elRect.left) * mmPerPx;
        pdf.setPage(pageIndex + 1);
        pdf.link(xMm, yOnPage, r.width * mmPerPx, r.height * mmPerPx, { url });
      }
    }

    pdf.save(`${filename}.pdf`);
  } finally {
    document.body.removeChild(container);
  }
}

// ---- main ------------------------------------------------------------------

export async function downloadClientDossierPdf(
  task: Task,
  _opts: DownloadClientDossierOptions = {}
): Promise<void> {
  const attachments: Attachment[] = [
    ...(task.oldCvUrls || []).map((url) => ({ url, label: 'سيرة ذاتية قديمة' })),
    ...(task.certificatesUrls || []).map((url) => ({ url, label: 'شهادة' })),
    ...(task.imagesUrls || []).map((url) => ({ url, label: 'صورة' })),
  ];

  const embedded = await embedAttachmentImages(attachments);
  const html = buildDossierHtml(task, embedded, attachments);

  const rawName = task.clientName || task.clientPhone || 'عميل';
  const safeName = rawName.replace(/[\\/:*?"<>|]/g, '_').slice(0, 40);
  await renderAndSave(html, `بيانات-${safeName}-${task.taskId || task.id}`);
}
