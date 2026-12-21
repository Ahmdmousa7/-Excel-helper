/**
 * The "before / after" summary image attached to the Zoho note — the same
 * design the Account Setup userscript draws (design C), drawn straight on a
 * canvas from the upload result: no page capture, no extra library, and the
 * numbers come only from the result (never from the AI).
 *
 * `aiLine` is an optional one-sentence summary written by the AI; it is shown
 * as text under the numbers and never changes them.
 */
import { arStamp, shouldFlag, type UploadResult } from '../utils/core/upload';
import { arProducts } from '../utils/core/plural';

export interface SummaryImageInput {
  result: UploadResult;
  accountName?: string;
  taskNo?: string;
  aiLine?: string;
  /** The nameless-products list is attached to the note. */
  namelessListed?: boolean;
}

const W = 960;
const FONT = "'IBM Plex Sans Arabic','Segoe UI',Tahoma,Arial,sans-serif";
const C = { bg: '#F7F8F8', ink: '#212529', muted: '#5B6565', line: '#DFE2E2', brand: '#00807D', brand2: '#00A5A3', dark: '#072525', warn: '#B45309', warnBg: '#FFF7ED', okBg: '#EEF8F8', bad: '#B91C1C' };
const n = (x: number | null | undefined) => (x === null || x === undefined ? '—' : Number(x).toLocaleString('en-US'));

function box(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, fill: string, stroke?: string, lw = 1) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) { ctx.lineWidth = lw; ctx.strokeStyle = stroke; ctx.stroke(); }
}

function write(ctx: CanvasRenderingContext2D, s: string, x: number, y: number, size: number, color: string, weight = 400) {
  ctx.font = `${weight} ${size}px ${FONT}`;
  ctx.fillStyle = color;
  ctx.fillText(s, x, y);
}

/** Word-wrap for the RTL text (right-aligned at x). Returns the next y. */
function wrap(ctx: CanvasRenderingContext2D, s: string, x: number, y: number, max: number, size: number, color: string): number {
  ctx.font = `400 ${size}px ${FONT}`;
  ctx.fillStyle = color;
  let line = '';
  for (const word of s.split(/\s+/)) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > max && line) {
      ctx.fillText(line, x, y);
      y += size * 1.5;
      line = word;
    } else line = test;
  }
  if (line) { ctx.fillText(line, x, y); y += size * 1.5; }
  return y;
}

/** Draws the summary; returns the canvas (2× for a sharp image). */
export function drawSummary(input: SummaryImageInput, doc: Document = document): HTMLCanvasElement {
  const { result: r } = input;
  const P = r.products;
  // The same verdict as the note's header: problems to act on mean "needs review".
  const ok = !shouldFlag(r);
  // Products uploaded without a name lead the "to do" lines: the badge says "needs review", this says why.
  const listed = !!input.namelessListed;
  const problems = r.nameless
    ? [`${arProducts(r.nameless)} بدون اسم – تحتاج الاسم من العميل${listed ? ' (القائمة في الملف المرفق)' : ''}`, ...r.problems]
    : r.problems;
  const canvas = doc.createElement('canvas');
  const scale = 2;
  const H = 470 + (input.aiLine ? 70 : 0) + (problems.length ? 26 * Math.min(4, problems.length) + 30 : 0);
  canvas.width = W * scale;
  canvas.height = H * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas not available');
  ctx.scale(scale, scale);
  ctx.direction = 'rtl';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, W, H);

  const R = W - 32; // right edge
  // Header.
  box(ctx, R - 64, 26, 64, 36, 10, C.dark);
  ctx.textAlign = 'center';
  write(ctx, 'رواء', R - 32, 51, 18, '#fff', 700);
  ctx.textAlign = 'right';
  write(ctx, 'إعداد الحساب – قبل وبعد', R - 78, 46, 22, C.ink, 700);
  write(ctx, [input.taskNo ? `تاسك ${input.taskNo}` : '', input.accountName ?? ''].filter(Boolean).join(' · '), R - 78, 68, 13, C.muted);
  ctx.textAlign = 'left';
  const badge = ok ? '✓ تم بنجاح' : r.outcome === 'error' ? '✕ لم يكتمل' : '⚠ يحتاج مراجعة';
  ctx.font = `600 13px ${FONT}`;
  const bw = ctx.measureText(badge).width + 28;
  box(ctx, 32, 28, bw, 26, 13, ok ? C.okBg : C.warnBg, ok ? '#C2E6E2' : '#FED7AA');
  ctx.textAlign = 'center';
  write(ctx, badge, 32 + bw / 2, 46, 13, ok ? C.brand : C.warn, 600);
  ctx.textAlign = 'left';
  write(ctx, arStamp(r.when), 32, 74, 12, C.muted);
  ctx.textAlign = 'right';

  // Before → after.
  const top = 96; const bh = 170; const colW = (W - 64 - 56) / 2;
  const beforeX = W - 32 - colW; const afterX = 32;
  box(ctx, beforeX, top, colW, bh, 14, '#fff', C.line);
  box(ctx, afterX, top, colW, bh, 14, '#fff', C.brand2, 2);
  ctx.textAlign = 'center';
  write(ctx, '←', W / 2, top + bh / 2 + 10, 30, C.brand, 700);
  ctx.textAlign = 'right';
  const bx = beforeX + colW - 22; const ax = afterX + colW - 22;
  write(ctx, 'قبل', bx, top + 30, 13, C.muted, 700);
  write(ctx, 'بعد', ax, top + 30, 13, C.brand, 700);
  write(ctx, 'المنتجات', bx, top + 56, 12, C.muted);
  write(ctx, 'المنتجات', ax, top + 56, 12, C.muted);
  write(ctx, n(P?.before ?? null), bx, top + 100, 40, C.ink, 700);
  write(ctx, n(P?.total ?? null), ax, top + 100, 40, C.brand, 700);
  if (P) {
    ctx.font = `700 40px ${FONT}`;
    const tw = ctx.measureText(n(P.total)).width;
    write(ctx, `${n(P.created)} جديد`, ax - tw - 12, top + 100, 16, C.brand, 600);
  }
  if (r.tax) {
    write(ctx, 'الضريبة', bx, top + 128, 12, C.muted);
    write(ctx, 'الضريبة', ax, top + 128, 12, C.muted);
    const after = r.tax.vat ? 'ضريبة القيمة المضافة' : 'غير خاضع للضريبة';
    write(ctx, after, ax, top + 152, 16, C.ink);
    const x = r.tax.explicitOos;
    if (x?.count && x.as === 'oos') {
      ctx.font = `400 16px ${FONT}`;
      write(ctx, `· ${n(x.count)} خارج النطاق (حسب قرارك)`, ax - ctx.measureText(after).width - 10, top + 152, 13, C.warn, 600);
    }
    write(ctx, r.tax.settings === 'set' ? 'غير مضبوطة' : (r.tax.vat ? 'ضريبة القيمة المضافة' : 'غير خاضع للضريبة'), bx, top + 152, 16, C.ink);
  }

  // Tiles.
  const ty = top + bh + 20; const th = 78; const tiles: [string, string, string][] = [];
  if (P) {
    tiles.push(['منتجات من نوع واحد', n(P.simple), C.ink]);
    tiles.push(['منتجات متعددة', `${n(P.variableProducts)} – ${n(P.variableRows)} خيار`, C.ink]);
    if (P.composite) tiles.push(['مركّبة', n(P.composite), C.ink]);
    if (P.updated) tiles.push(['تحديث موجود', n(P.updated), C.ink]);
  }
  if (r.nameless) tiles.push(['بدون اسم', n(r.nameless), C.warn]);
  tiles.push(['مرفوض', n(r.rejected), r.rejected ? C.bad : C.brand]);
  if (P && P.verify !== null) tiles.push(['التحقق', P.verify ? 'مطابق ✓' : 'فيه اختلافات', P.verify ? C.brand : C.warn]);
  const gap = 12; const tw = (W - 64 - gap * (tiles.length - 1)) / tiles.length;
  tiles.forEach(([label, value, color], i) => {
    const x = W - 32 - (i + 1) * tw - i * gap;
    const hot = color === C.warn && label === 'بدون اسم';
    box(ctx, x, ty, tw, th, 12, hot ? C.warnBg : '#fff', hot ? '#FED7AA' : C.line);
    write(ctx, label, x + tw - 16, ty + 26, 12, C.muted);
    write(ctx, value, x + tw - 16, ty + 60, 22, color, 700);
  });

  let y = ty + th + 24;
  if (problems.length) {
    const ph = 26 * Math.min(4, problems.length) + 16;
    box(ctx, 32, y, W - 64, ph, 12, C.warnBg, '#FED7AA');
    problems.slice(0, 4).forEach((p, i) => write(ctx, `• ${p}`, R - 16, y + 28 + i * 26, 13, '#7C2D12'));
    y += ph + 14;
  }
  if (input.aiLine) {
    box(ctx, 32, y, W - 64, 56, 10, '#fff', '#c7d2fe');
    wrap(ctx, `✨ ملخص: ${input.aiLine}`, R - 16, y + 24, W - 100, 13, C.ink);
  }
  return canvas;
}

/** The image as base64 JPEG, with its file name. */
export function summaryJpeg(input: SummaryImageInput, doc: Document = document): { name: string; base64: string } {
  const canvas = drawSummary(input, doc);
  const stamp = input.result.when.toISOString().slice(0, 16).replace(/[-:T]/g, '');
  return {
    name: `account-setup-summary-${input.taskNo || 'task'}-${stamp}.jpg`,
    base64: canvas.toDataURL('image/jpeg', 0.9).split(',')[1],
  };
}
