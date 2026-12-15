/**
 * Where a sheet came from, so the pipeline knows how to read it.
 *
 * The signals were collected from the tools that already handle each source
 * (Salla: a Type column of منتج/خيار; Zid: snake_case `_ar`/`_en` columns;
 * OCR → Rewaa: its audit columns) and from the formats seen in real task files.
 */
import { detectTemplate, type TemplateId } from './templates';
import { normalizeArabicHeader } from './mapping';
import { findHeaderRow } from './reader';

export type SourceId =
  | 'rewaa-template'
  | 'client-simple'
  | 'client-packs'
  | 'client-composite-raw'
  | 'client-composite-final'
  | 'salla'
  | 'zid'
  | 'ocr-output'
  | 'menu-modifiers'
  | 'generic'
  | 'not-products';

export interface SourceMatch {
  source: SourceId;
  /** Set when `source` is `rewaa-template`. */
  template?: TemplateId;
  headerRow: number;
  /** 0–1. */
  confidence: number;
  /** Short human reason, for the UI. */
  why: string;
}

const has = (set: Set<string>, ...names: string[]) => names.every((n) => set.has(normalizeArabicHeader(n)));
const any = (set: Set<string>, ...names: string[]) => names.some((n) => set.has(normalizeArabicHeader(n)));
const someStarts = (set: Set<string>, prefix: string) => [...set].some((h) => h.startsWith(normalizeArabicHeader(prefix)));

const NAME_HINTS = ['product name', 'name', 'item', 'اسم المنتج', 'اسم الصنف', 'الصنف', 'الاسم', 'المنتج', 'اسم'];
const PRICE_HINTS = ['price', 'retail price', 'السعر', 'سعر', 'سعر البيع', 'cost', 'التكلفه'];

/**
 * Identify a sheet from its name and first rows. `rows` is the raw sheet
 * (array of arrays), header row included.
 */
export function detectSource(sheetName: string, rows: readonly (readonly unknown[])[]): SourceMatch {
  const tmpl = detectTemplate(rows);
  if (tmpl) {
    return {
      source: 'rewaa-template', template: tmpl.template.id, headerRow: tmpl.headerRow,
      confidence: Math.max(0.9, tmpl.coverage), why: tmpl.template.title,
    };
  }

  const headerRow = findHeaderRow(rows);
  const headers = new Set((rows[headerRow] ?? []).map(normalizeArabicHeader).filter(Boolean));
  const sheet = normalizeArabicHeader(sheetName);
  const body = rows.slice(headerRow + 1, headerRow + 200);
  const match = (source: SourceId, confidence: number, why: string): SourceMatch => ({ source, headerRow, confidence, why });

  // OCR → Rewaa output: its audit columns.
  if (any(headers, 'rewaa data identical', 'target rewaa file', 'same in rewaa simple')) {
    return match('ocr-output', 0.95, 'ناتج OCR → رواء');
  }

  // Menu modifiers (menu-upload format).
  if (has(headers, 'group ar', 'option ar') && any(headers, 'price delta', 'linked products')) {
    return match('menu-modifiers', 0.95, 'إضافات المنيو (Group / Option)');
  }

  // Zid: snake_case bilingual export.
  if (any(headers, 'name ar', 'name_ar') && (any(headers, 'has variants', 'has_variants') || someStarts(headers, 'dropdown') || any(headers, 'sku'))) {
    if ([...headers].filter((h) => /\b(ar|en)$/.test(h)).length >= 2) return match('zid', 0.9, 'تصدير زد');
  }

  // Salla: a type column whose values are منتج / خيار.
  const typeIdx = (rows[headerRow] ?? []).findIndex((h) => ['النوع', 'type', 'نوع المنتج'].includes(normalizeArabicHeader(h)));
  if (typeIdx >= 0) {
    const types = body.map((r) => String(r[typeIdx] ?? '').trim());
    if (types.some((t) => t === 'منتج') && types.some((t) => t === 'خيار')) return match('salla', 0.95, 'تصدير سلة (منتج / خيار)');
  }
  if (any(headers, 'اقصي كميه لكل عميل', 'هل يتطلب شحن', 'السعرات الحراريه')) return match('salla', 0.8, 'تصدير سلة');

  // The client intake templates.
  if (someStarts(headers, 'اسم الماده الخام') || (sheet.includes('خام') && any(headers, 'الرقم التعريفي للمنتج'))) {
    return match('client-composite-raw', 0.9, 'قالب العميل للمركّب — المواد الخام');
  }
  if (any(headers, 'اسم المنتج المجمع') || someStarts(headers, 'مقدار الاستخدام من الماده')) {
    return match('client-composite-final', 0.9, 'قالب العميل للمركّب — المنتج النهائي');
  }
  if (someStarts(headers, 'اسم الحزمه') || (sheet.includes('حزم') && any(headers, 'اسم المنتج'))) {
    return match('client-packs', 0.9, 'قالب العميل المعتمد — حزم');
  }
  if (any(headers, 'الباركود sku', 'هل المنتج ضريبي', 'الكميه للفرع 1') || sheet.includes('المنتجات البسيطه')) {
    return match('client-simple', 0.9, 'قالب العميل المعتمد — بسيط');
  }

  // Anything with a name-like and a price-like column is a product sheet.
  const nameLike = [...headers].some((h) => NAME_HINTS.some((n) => h === normalizeArabicHeader(n) || h.startsWith(normalizeArabicHeader(n) + ' ')));
  const priceLike = [...headers].some((h) => PRICE_HINTS.some((n) => h.includes(normalizeArabicHeader(n))));
  if (nameLike && body.length > 0) return match('generic', priceLike ? 0.7 : 0.5, priceLike ? 'ملف عام — ربط ذكي' : 'ملف عام — بدون عمود سعر');

  return match('not-products', 0.8, headers.size === 0 ? 'شيت فاضي' : 'ما فيه عمود اسم منتج');
}
