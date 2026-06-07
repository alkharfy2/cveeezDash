'use client';
// Builds a clean, WhatsApp-style PDF transcript of a full conversation and
// triggers a download. Rendered with html2canvas (so Arabic shaping + RTL come
// from the browser's text engine) and paginated into A4 with jsPDF.
//
// Heavy deps (jspdf/html2canvas) live here so the chat panel can lazy-import this
// module on first click instead of bundling them up front.
import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';
import { apiFetch } from '@/lib/api-client';

// Minimal structural shapes — kept independent of the chat-panel types so this
// module stays a leaf (components pass compatible objects via structural typing).
export interface ChatPdfMessage {
  id: string;
  direction: 'inbound' | 'outbound' | string;
  type: string;
  content: {
    text?: string;
    caption?: string;
    fileName?: string;
    templateName?: string;
    mediaUrl?: string;
    mimeType?: string;
    locationName?: string;
    address?: string;
    latitude?: number;
    longitude?: number;
    transcription?: string;
    reactionEmoji?: string;
    buttonReplyTitle?: string;
    buttonReplyDescription?: string;
    buttons?: string[];
    sections?: Array<{ title?: string; rows?: Array<{ id: string; title: string; description?: string }> }>;
  };
  sentByName?: string;
  status?: string;
  timestamp?: { seconds: number } | null;
}

export interface ChatPdfConversation {
  clientName?: string;
  clientPhone?: string;
}

export interface DownloadConversationPdfOptions {
  conversation: ChatPdfConversation;
  messages: ChatPdfMessage[];
  channelLabel: string;
  brandColor?: string;
}

// ---- text helpers ----------------------------------------------------------

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Escape + keep author line breaks. */
function escML(s: string): string {
  return esc(s).replace(/\r?\n/g, '<br>');
}

function dayKey(ts?: { seconds: number } | null): string {
  return ts?.seconds ? new Date(ts.seconds * 1000).toDateString() : '';
}

function fmtDate(ts?: { seconds: number } | null): string {
  if (!ts?.seconds) return '';
  return new Date(ts.seconds * 1000).toLocaleDateString('ar-EG', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

function fmtTime(ts?: { seconds: number } | null): string {
  if (!ts?.seconds) return '';
  return new Date(ts.seconds * 1000).toLocaleTimeString('ar-EG', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

// ---- image embedding (via same-origin R2 proxy → base64) -------------------

async function toDataUrl(url: string): Promise<string | null> {
  try {
    const res = await apiFetch(`/api/whatsapp/media-proxy?url=${encodeURIComponent(url)}`);
    if (!res.ok) return null;
    const blob = await res.blob();
    if (!blob.type.startsWith('image/')) return null;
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

/** Fetch every embeddable image once (deduped, small concurrency) → data URLs. */
async function embedImages(messages: ChatPdfMessage[]): Promise<Map<string, string>> {
  const urls = new Set<string>();
  for (const m of messages) {
    if ((m.type === 'image' || m.type === 'sticker' || m.type === 'template') && m.content.mediaUrl) {
      urls.add(m.content.mediaUrl);
    }
  }
  const list = [...urls];
  const map = new Map<string, string>();
  let i = 0;
  const worker = async () => {
    while (i < list.length) {
      const url = list[i++];
      const data = await toDataUrl(url);
      if (data) map.set(url, data);
    }
  };
  const CONCURRENCY = 4;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, list.length) }, worker));
  return map;
}

// ---- message → HTML --------------------------------------------------------

function contentHtml(m: ChatPdfMessage, imgMap: Map<string, string>): string {
  const c = m.content || {};
  const cap = c.caption ? `<div style="margin-top:4px;">${escML(c.caption)}</div>` : '';

  switch (m.type) {
    case 'image':
    case 'sticker': {
      const data = c.mediaUrl ? imgMap.get(c.mediaUrl) : null;
      const img = data
        ? `<img src="${data}" style="max-width:100%;max-height:360px;border-radius:8px;display:block;" />`
        : `<div style="color:#6b7280;">🖼️ صورة</div>`;
      return img + cap;
    }
    case 'video':
      return `<div style="color:#6b7280;">🎬 فيديو</div>` + cap;
    case 'audio': {
      const t = c.transcription
        ? `<div style="margin-top:4px;color:#374151;background:#f3f4f6;border-radius:6px;padding:6px 8px;">📝 ${escML(c.transcription)}</div>`
        : '';
      return `<div style="color:#6b7280;">🎤 رسالة صوتية</div>` + t;
    }
    case 'document':
      return `<div style="color:#374151;">📄 ${esc(c.fileName || 'مستند')}</div>` + cap;
    case 'location':
      return `<div style="color:#374151;">📍 ${esc(c.locationName || c.address || 'موقع')}</div>`;
    case 'reaction':
      return `<div style="font-size:22px;line-height:1;">${esc(c.reactionEmoji || c.text || '👍')}</div>`;
    case 'contacts':
      return `<div style="color:#6b7280;">📇 جهة اتصال</div>`;
    case 'interactive':
    case 'button': {
      if (c.sections && c.sections.length) {
        const rows = c.sections
          .map((s) => {
            const title = s.title ? `<div style="font-weight:600;margin-top:4px;">${esc(s.title)}</div>` : '';
            const items = (s.rows || [])
              .map((r) => `<div style="padding:2px 0;">• ${esc(r.title)}${r.description ? ` — ${esc(r.description)}` : ''}</div>`)
              .join('');
            return title + items;
          })
          .join('');
        return `${c.text ? `<div>${escML(c.text)}</div>` : ''}<div style="margin-top:4px;border:1px dashed #10b981;border-radius:6px;padding:6px 8px;">📋 قائمة:<br>${rows}</div>`;
      }
      const label = c.buttonReplyTitle || c.text || 'رد تفاعلي';
      const desc = c.buttonReplyDescription ? ` — ${escML(c.buttonReplyDescription)}` : '';
      return `<div>🔘 ${escML(label)}${desc}</div>`;
    }
    case 'template': {
      const data = c.mediaUrl ? imgMap.get(c.mediaUrl) : null;
      const img = data
        ? `<img src="${data}" style="max-width:100%;max-height:300px;border-radius:8px;display:block;margin-bottom:4px;" />`
        : '';
      const t = c.text ? `<div>${escML(c.text)}</div>` : c.templateName ? `<div>${esc(c.templateName)}</div>` : '';
      return img + t;
    }
    default: {
      const txt = c.text || '';
      return txt ? `<div>${escML(txt)}</div>` : `<div style="color:#9ca3af;">…</div>`;
    }
  }
}

function bubbleHtml(m: ChatPdfMessage, imgMap: Map<string, string>, clientName?: string): string {
  const out = m.direction === 'outbound';
  const align = out ? 'flex-end' : 'flex-start';
  const bg = out ? '#d9fdd3' : '#ffffff';
  const border = out ? '#bdeaa6' : '#e5e7eb';
  const senderColor = out ? '#0a7d3a' : '#2563eb';
  const sender = out ? esc(m.sentByName || 'الفريق') : esc(clientName || 'العميل');
  return `
    <div style="display:flex;justify-content:${align};margin:6px 0;">
      <div style="max-width:78%;background:${bg};border:1px solid ${border};border-radius:12px;padding:8px 10px;box-shadow:0 1px 1px rgba(0,0,0,0.06);">
        <div style="font-size:11px;font-weight:700;color:${senderColor};margin-bottom:3px;">${sender}</div>
        <div style="font-size:14px;color:#111827;line-height:1.7;word-break:break-word;overflow-wrap:anywhere;">${contentHtml(m, imgMap)}</div>
        <div style="font-size:10px;color:#9ca3af;text-align:left;margin-top:4px;">${fmtTime(m.timestamp)}</div>
      </div>
    </div>`;
}

function dateSepHtml(label: string): string {
  return `<div style="display:flex;justify-content:center;margin:14px 0 8px;"><div style="background:#e7f3ff;color:#2563eb;font-size:11px;font-weight:600;padding:3px 12px;border-radius:10px;">${esc(label)}</div></div>`;
}

function headerHtml(conv: ChatPdfConversation, channelLabel: string, count: number, brand: string): string {
  const exportedAt = new Date().toLocaleString('ar-EG');
  return `
    <div style="background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;border-top:4px solid ${brand};padding:14px 16px;margin-bottom:4px;">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;">
        <div>
          <div style="font-size:22px;font-weight:800;color:${brand};">${esc(conv.clientName || 'عميل')}</div>
          <div dir="ltr" style="font-size:13px;color:#6b7280;text-align:right;">${esc(conv.clientPhone || '')}</div>
        </div>
        <div style="text-align:left;font-size:12px;color:#6b7280;line-height:1.8;">
          <div>القناة: ${esc(channelLabel)}</div>
          <div>عدد الرسائل: ${count}</div>
          <div>تاريخ التصدير: ${esc(exportedAt)}</div>
        </div>
      </div>
    </div>`;
}

// ---- main ------------------------------------------------------------------

const PAGE_BG = '#efeae2'; // WhatsApp-like wallpaper

interface Chunk {
  html: string;
}

/** Split the transcript into render chunks small enough to fit ~one A4 page. */
function buildChunks(messages: ChatPdfMessage[], imgMap: Map<string, string>, clientName?: string): Chunk[] {
  const chunks: Chunk[] = [];
  let cur: string[] = [];
  let count = 0;
  const flush = () => {
    if (cur.length) {
      chunks.push({ html: cur.join('') });
      cur = [];
      count = 0;
    }
  };

  let lastDay = '';
  for (const m of messages) {
    const dk = dayKey(m.timestamp);
    if (dk && dk !== lastDay) {
      cur.push(dateSepHtml(fmtDate(m.timestamp)));
      lastDay = dk;
    }
    const heavy =
      (m.type === 'image' || m.type === 'sticker' || m.type === 'template') &&
      !!(m.content.mediaUrl && imgMap.get(m.content.mediaUrl));
    cur.push(bubbleHtml(m, imgMap, clientName));
    count++;
    // Flush after an embedded image (tall) or every ~12 bubbles so no chunk
    // overflows a page; the placer still slices anything taller as a fallback.
    if (heavy || count >= 12) flush();
  }
  flush();
  return chunks;
}

export async function downloadConversationPdf(opts: DownloadConversationPdfOptions): Promise<void> {
  const { conversation, messages, channelLabel } = opts;
  const brand = opts.brandColor || '#10b981';

  const imgMap = await embedImages(messages);
  const chunks = buildChunks(messages, imgMap, conversation.clientName);

  // Off-screen render host.
  const WIDTH = 760;
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;left:-10000px;top:0;width:${WIDTH}px;background:${PAGE_BG};direction:rtl;font-family:'Segoe UI',Tahoma,Arial,sans-serif;`;
  document.body.appendChild(host);

  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = pdf.internal.pageSize.getWidth();
  const pageH = pdf.internal.pageSize.getHeight();
  const margin = 8;
  const contentW = pageW - margin * 2;
  const contentH = pageH - margin * 2;
  const state = { cursorY: margin };

  const placeCanvas = (canvas: HTMLCanvasElement) => {
    const imgW = contentW;
    const imgH = (canvas.height * imgW) / canvas.width;
    const imgData = canvas.toDataURL('image/jpeg', 0.82);

    if (imgH <= contentH) {
      if (state.cursorY + imgH > margin + contentH + 0.01) {
        pdf.addPage();
        state.cursorY = margin;
      }
      pdf.addImage(imgData, 'JPEG', margin, state.cursorY, imgW, imgH);
      state.cursorY += imgH + 1;
    } else {
      // Taller than a page → slice across pages (negative-offset windows).
      if (state.cursorY > margin) {
        pdf.addPage();
        state.cursorY = margin;
      }
      pdf.addImage(imgData, 'JPEG', margin, margin, imgW, imgH);
      let remaining = imgH - contentH;
      while (remaining > 0) {
        pdf.addPage();
        pdf.addImage(imgData, 'JPEG', margin, margin - (imgH - remaining), imgW, imgH);
        remaining -= contentH;
      }
      state.cursorY = margin + contentH + 1; // next chunk starts on a fresh page
    }
  };

  const renderBlock = async (innerHtml: string) => {
    const block = document.createElement('div');
    block.style.cssText = `padding:12px 14px;background:${PAGE_BG};`;
    block.innerHTML = innerHtml;
    host.appendChild(block);
    try {
      // Make sure embedded images are decoded before rasterizing, otherwise a
      // racing capture can drop them. data: URLs resolve fast but not always sync.
      await Promise.all(
        Array.from(block.querySelectorAll('img')).map((img) =>
          img.complete
            ? Promise.resolve()
            : new Promise<void>((resolve) => {
                img.onload = () => resolve();
                img.onerror = () => resolve();
              })
        )
      );
      const canvas = await html2canvas(block, {
        scale: 2,
        backgroundColor: PAGE_BG,
        useCORS: true,
        logging: false,
      });
      placeCanvas(canvas);
    } finally {
      host.removeChild(block);
    }
  };

  try {
    await renderBlock(headerHtml(conversation, channelLabel, messages.length, brand));
    for (const chunk of chunks) {
      await renderBlock(chunk.html);
    }

    // Page numbers (latin digits → default font is fine).
    const total = pdf.getNumberOfPages();
    for (let p = 1; p <= total; p++) {
      pdf.setPage(p);
      pdf.setFontSize(8);
      pdf.setTextColor(150);
      pdf.text(`${p} / ${total}`, pageW / 2, pageH - 3, { align: 'center' });
    }

    const rawName = conversation.clientName || conversation.clientPhone || 'محادثة';
    const safeName = rawName.replace(/[\\/:*?"<>|]/g, '_').slice(0, 40);
    const d = new Date();
    const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    pdf.save(`محادثة-${safeName}-${stamp}.pdf`);
  } finally {
    document.body.removeChild(host);
  }
}
