/**
 * Smart column mapping: which Rewaa field each column of a client sheet holds.
 *
 * Three kinds of evidence, combined per column:
 *   1. the HEADER — matched against Arabic and English synonyms after
 *      normalizing spelling (أ/إ/آ → ا, ة → ه, ى → ي, diacritics, "*", and the
 *      "(…)" hints Rewaa's templates add);
 *   2. the CONTENT — what the values look like (13-digit barcodes, URLs, tax
 *      codes, yes/no, prices, Arabic vs English names, 1..n row numbers);
 *   3. a SAVED profile — the mapping the user confirmed for the same headers.
 *
 * Numbered groups (`Pack2 SKU`, `حجم الحزمة 2`, `Option 3 Value`, `Product7
 * Rate`, `مقدار الاستخدام من المادة 4`) are recognised by pattern first, so a
 * `Pack1 SKU` column can no longer be taken for the product SKU — the bug in
 * the old Files Validation matcher, which compared by substring.
 *
 * The synonym list was built from the headers of ~1,600 real task files
 * (headers only, counted locally; no client data is in this file).
 */
import { parseLocaleNumber } from './numbers';
import { readTaxMark } from './tax';

// --- Fields ------------------------------------------------------------------

export type BaseField =
  | 'name' | 'name_en' | 'sku' | 'barcode'
  | 'category' | 'subcategory' | 'sub_subcategory'
  | 'retail_price' | 'wholesale_price' | 'online_price' | 'cost' | 'buy_price'
  | 'qty' | 'reorder_point' | 'tax' | 'taxable' | 'supplier' | 'brand' | 'description' | 'image_urls'
  | 'sellable' | 'purchasable' | 'stock_mgmt' | 'weighted' | 'batch' | 'serial'
  | 'variant_name' | 'parent_name' | 'row_type' | 'unit';

/** `pack1_label`, `option2_value`, `ingredient7_sku`, … */
export type NumberedField =
  | `pack${number}_${'label' | 'size' | 'sku' | 'barcode' | 'price' | 'buy_price' | 'sellable' | 'purchasable'}`
  | `option${number}_${'name' | 'value'}`
  | `ingredient${number}_${'sku' | 'rate' | 'name'}`;

export type TargetField = BaseField | NumberedField;

export const FIELD_LABELS: Record<BaseField, { ar: string; en: string }> = {
  name: { ar: 'اسم المنتج', en: 'Product name' },
  name_en: { ar: 'الاسم البديل (EN)', en: 'Alternate name (EN)' },
  sku: { ar: 'رمز المنتج SKU', en: 'SKU' },
  barcode: { ar: 'الباركود', en: 'Barcode' },
  category: { ar: 'التصنيف', en: 'Category' },
  subcategory: { ar: 'التصنيف الفرعي', en: 'Subcategory' },
  sub_subcategory: { ar: 'التصنيف الفرعي الثاني', en: 'Sub-subcategory' },
  retail_price: { ar: 'سعر البيع', en: 'Retail price' },
  wholesale_price: { ar: 'سعر الجملة', en: 'Wholesale price' },
  online_price: { ar: 'السعر الإلكتروني', en: 'Online price' },
  cost: { ar: 'التكلفة', en: 'Cost' },
  buy_price: { ar: 'سعر الشراء', en: 'Buy price' },
  qty: { ar: 'الكمية الافتتاحية', en: 'Opening quantity' },
  reorder_point: { ar: 'نقطة إعادة الطلب', en: 'Re-order point' },
  tax: { ar: 'نوع الضريبة', en: 'Tax code' },
  taxable: { ar: 'خاضع للضريبة؟', en: 'Taxable (yes/no)' },
  supplier: { ar: 'المورد', en: 'Supplier' },
  brand: { ar: 'العلامة التجارية', en: 'Brand' },
  description: { ar: 'الوصف', en: 'Description' },
  image_urls: { ar: 'روابط الصور', en: 'Image URLs' },
  sellable: { ar: 'قابل للبيع', en: 'Sellable' },
  purchasable: { ar: 'قابل للشراء', en: 'Purchasable' },
  stock_mgmt: { ar: 'متابعة المخزون', en: 'Stock tracking' },
  weighted: { ar: 'منتج موزون', en: 'Weighted' },
  batch: { ar: 'تتبع بالدفعة', en: 'Tracked by batch' },
  serial: { ar: 'تتبع بالرقم التسلسلي', en: 'Tracked by serial' },
  variant_name: { ar: 'اسم المتغير', en: 'Variant name' },
  parent_name: { ar: 'اسم المنتج الأب', en: 'Parent product name' },
  row_type: { ar: 'نوع الصف (منتج/خيار)', en: 'Row type (product/option)' },
  unit: { ar: 'الوحدة', en: 'Unit' },
};

/**
 * Synonyms per field, written as they appear; compared after `normalizeArabicHeader`.
 * Longer, more specific phrases win over shorter ones (see `headerScore`).
 */
const SYNONYMS: Record<BaseField, readonly string[]> = {
  name: ['product name', 'name', 'item name', 'item', 'product', 'title', 'name ar', 'arabic name', 'اسم المنتج', 'اسم الصنف', 'الصنف', 'المنتج', 'الاسم', 'اسم', 'اسم المنتج بالعربي', 'الاسم بالعربي', 'اسم المادة الخام', 'اسم المنتج المجمع'],
  name_en: ['name en', 'name item english', 'name item englesh', 'english', 'english name', 'item name en', 'product name en', 'alternate name', 'الاسم بالانجليزي', 'اسم المنتج بالانجليزي', 'الاسم الانجليزي', 'الاسم البديل'],
  sku: ['product sku', 'sku', 'item code', 'product code', 'code', 'رمز المنتج', 'الرمز التعريفي', 'الرقم التعريفي للمنتج', 'رقم الصنف', 'كود الصنف', 'الكود', 'كود', 'الرمز', 'رمز المنتج المجمع', 'variant sku', 'رمز المتغير', 'الباركود sku'],
  barcode: ['barcode', 'barcode number', 'ean', 'upc', 'gtin', 'رقم الباركود', 'الباركود', 'باركود', 'variant barcode', 'باركود المتغير'],
  category: ['category', 'category lvl 1', 'group', 'section', 'department', 'فئة المنتج', 'الفئة', 'التصنيف', 'القسم', 'المجموعة', 'تصنيف المنتج'],
  subcategory: ['subcategory', 'sub category', 'category lvl 2', 'الفئة الفرعية', 'التصنيف الفرعي', 'القسم الفرعي'],
  sub_subcategory: ['sub subcategory', 'category lvl 3', 'الفئة الفرعية الثانية', 'التصنيف الفرعي الثاني'],
  retail_price: ['retail price', 'price', 'selling price', 'sale price', 'regular price', 'def retail price', 'سعر البيع', 'سعر البيع بالتجزئة', 'السعر', 'سعر', 'السعر ريال', 'سعر البيع شامل الضريبة'],
  wholesale_price: ['wholesale price', 'def wholesale price', 'سعر الجملة'],
  online_price: ['online price', 'def online price', 'السعر الالكتروني'],
  cost: ['cost', 'unit cost', 'cost price', 'التكلفة', 'تكلفة المنتج للحبة', 'سعر التكلفة', 'التكلفه', 'سعر التكلفة غير شامل الضريبة للوحدة الواحدة', 'تكلفة المنتج للوحدة',
    // Rewaa's client composite template, raw-materials sheet (the value is the cost of one unit).
    'إجمالي الشراء بدون الضريبة', 'إجمالي الشراء غير شامل الضريبة'],
  buy_price: ['buy price', 'purchase price', 'def buy price', 'سعر الشراء', 'سعر شراء', 'سعر الشراء للحبة', 'سعر الشراء التكلفة'],
  qty: ['quantity', 'qty', 'def quantity', 'stock', 'quantity on hand', 'opening balance', 'الكمية', 'كمية المخزون', 'الكمية المتوفرة', 'الكمية للفرع 1', 'الكمية المتوفرة بالفرع الاول', 'المخزون', 'الرصيد', 'الكمية حسب الوحدة المستخدمة', 'العدد'],
  reorder_point: ['re order point', 'reorder point', 'minimum quantity', 'min quantity', 'الحد الادني للكمية', 'الحد الادنى للكمية', 'نقطة اعادة الطلب'],
  tax: ['tax code', 'tax type', 'tax', 'def tax code', 'vat', 'نوع الضريبة', 'الضريبة', 'رمز الضريبة'],
  taxable: ['هل المنتج ضريبي', 'خاضع للضريبة', 'taxable', 'is taxable'],
  supplier: ['supplier', 'supplier name', 'vendor', 'المورد', 'اسم المورد', 'المورّد'],
  brand: ['brand', 'العلامة التجارية', 'الماركة', 'البراند'],
  description: ['description', 'desc', 'details', 'الوصف', 'وصف المنتج', 'variant description', 'وصف المتغير'],
  image_urls: ['image urls', 'image url', 'images', 'image', 'روابط الصور', 'رابط الصورة', 'الصورة', 'صورة المنتج'],
  sellable: ['sellable', 'قابل للبيع'],
  purchasable: ['purchasable', 'قابل للشراء'],
  stock_mgmt: ['enable stock management', 'is stock product', 'stock tracking', 'track stock', 'متابعة المخزون', 'تفعيل ادارة المخزون'],
  weighted: ['weighted', 'is sold by weight', 'sold by weight', 'منتج بالوزن', 'منتج موزون', 'هل المنتج موزون', 'موزون'],
  batch: ['tracked by batch', 'تتبع حسب الدفعة'],
  serial: ['tracked by serial', 'تتبع حسب الرقم التسلسلي'],
  variant_name: ['variant name', 'اسم المتغير'],
  parent_name: ['parent name', 'parent product', 'اسم المنتج الاب', 'المنتج الاب'],
  row_type: ['type', 'النوع', 'نوع المنتج', 'نوع الصف'],
  unit: ['unit', 'uom', 'الوحدة', 'وحدة القياس'],
};

// --- Header normalization ----------------------------------------------------

const DIACRITICS = /[ً-ٰٟـ]/g; // harakat, superscript alef, tatweel

/** Lower case, unified Arabic letters, no `*`, no `(…)` hints, single spaces. */
export function normalizeArabicHeader(h: unknown): string {
  return String(h ?? '')
    .replace(/^\uFEFF/, '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(DIACRITICS, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[*:؟?#.\-_/\\|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const NORMALIZED_SYNONYMS: [BaseField, string][] = (Object.entries(SYNONYMS) as [BaseField, readonly string[]][])
  .flatMap(([field, list]) => list.map((s): [BaseField, string] => [field, normalizeArabicHeader(s)]));

// --- Numbered groups ---------------------------------------------------------

/**
 * `Pack2 SKU`, `pack 2 def retail price`, `عبوة2 رمز`, `حجم الحزمة 2`, `Option 3 Value`,
 * `خيار 1 القيمة`, `Product7 Rate`, `مقدار الاستخدام من المادة 4` → a numbered field.
 */
export function numberedField(header: unknown): NumberedField | null {
  const h = normalizeArabicHeader(header);
  let m: RegExpMatchArray | null;

  // Packs (English template, Arabic template "عبوه1 …", client sheet "… الحزمه 1").
  if ((m = h.match(/^(?:pack|عبوه)\s?(\d)\s+(.*)$/)) || (m = h.match(/^(.*?)\s*الحزمه\s?(\d)$/))) {
    const [n, rest] = /^\d$/.test(m[1]) ? [m[1], m[2]] : [m[2], m[1]];
    const r = rest.trim();
    if (/label|اسم/.test(r)) return `pack${n}_label` as NumberedField;
    if (/size|حجم/.test(r)) return `pack${n}_size` as NumberedField;
    if (/barcode|باركود/.test(r)) return `pack${n}_barcode` as NumberedField;
    if (/sku|رمز/.test(r)) return `pack${n}_sku` as NumberedField;
    if (/buy price|شراء/.test(r)) return `pack${n}_buy_price` as NumberedField;
    if (/retail price|سعر بيع|سعر البيع|price|سعر/.test(r)) return `pack${n}_price` as NumberedField;
    if (/purchasable|للشراء/.test(r)) return `pack${n}_purchasable` as NumberedField;
    if (/sellable|للبيع/.test(r)) return `pack${n}_sellable` as NumberedField;
    return null;
  }

  // Options.
  if ((m = h.match(/^(?:option|خيار)\s?(\d)\s*(.*)$/))) {
    const rest = m[2];
    if (rest === '' || /^name$/.test(rest)) return `option${m[1]}_name` as NumberedField;
    if (/value|القيمه/.test(rest)) return `option${m[1]}_value` as NumberedField;
    return null; // e.g. "خيار 1 نوع الصنف"
  }

  if ((m = h.match(/^اسم الخيار\s?(\d)$/))) return `option${m[1]}_name` as NumberedField;
  if ((m = h.match(/^(?:قيم|قيمه) الخيار\s?(\d)$/))) return `option${m[1]}_value` as NumberedField;
  if (h === 'option') return 'option1_name';

  // A single unnumbered bundle ("ربطة") is pack 1.
  if (/^(?:سعر الربطه|سعر بيع الربطه)$/.test(h)) return 'pack1_price';
  if (/^(?:حجم الربطه|عدد الربطه)$/.test(h)) return 'pack1_size';
  if (/^(?:اسم الربطه|الربطه)$/.test(h)) return 'pack1_label';

  // Composite ingredients.
  if ((m = h.match(/^الرمز التعريفي للماده الخام رقم\s?(\d{1,2})/))) return `ingredient${m[1]}_sku` as NumberedField;
  if ((m = h.match(/^product\s?(\d{1,2})\s+(sku|rate)$/))) return `ingredient${m[1]}_${m[2]}` as NumberedField;
  if ((m = h.match(/^مقدار الاستخدام من الماده\s?(\d{1,2})$/))) return `ingredient${m[1]}_rate` as NumberedField;
  if ((m = h.match(/^(?:الماده|ماده)\s?(\d{1,2})$/))) return `ingredient${m[1]}_name` as NumberedField;

  return null;
}

// --- Header score --------------------------------------------------------------

/**
 * How well a header names a field, 0–1.
 *   exact synonym → 1; the header ends or starts with a synonym → 0.6–0.85 by
 *   how much of the header it covers; otherwise 0.
 * The best-covering synonym wins, so `supplier name` is the supplier (exact),
 * not the product name (`name` covers less).
 */
export function headerScores(header: unknown): Map<BaseField, number> {
  const h = normalizeArabicHeader(header);
  const out = new Map<BaseField, number>();
  if (!h) return out;
  for (const [field, syn] of NORMALIZED_SYNONYMS) {
    let score = 0;
    if (h === syn) score = 1;
    else if (syn.length >= 3 && (h.startsWith(syn + ' ') || h.endsWith(' ' + syn) || h.includes(' ' + syn + ' '))) {
      score = 0.6 + 0.25 * (syn.length / h.length);
    }
    if (score > (out.get(field) ?? 0)) out.set(field, score);
  }
  return out;
}

// --- Content profile -----------------------------------------------------------

export interface ColumnProfile {
  filled: number;
  /** Share of non-empty values that are … (0–1). */
  numeric: number;
  barcodeLike: number;
  url: number;
  taxCode: number;
  /** Share of values a tax column could hold (`S`, `15%`, `نعم`, `معفى` …). */
  taxMark: number;
  yesNo: number;
  arabic: number;
  latin: number;
  distinct: number;
  /** Values are 1, 2, 3 … (a row number column). */
  sequential: boolean;
  samples: string[];
}

const YES_NO = new Set(['yes', 'no', 'y', 'n', 'true', 'false', 'نعم', 'لا', 'صح', 'خطا']);

export function profileColumn(values: readonly unknown[], sampleSize = 300): ColumnProfile {
  const vals = values.map((v) => (v === null || v === undefined ? '' : String(v).trim())).filter((v) => v !== '').slice(0, sampleSize);
  const n = vals.length || 1;
  const share = (pred: (v: string) => boolean) => vals.filter(pred).length / n;
  const nums = vals.map((v) => parseLocaleNumber(v));
  const sequential = vals.length >= 3 && nums.every((x, i) => x === i + 1);
  return {
    filled: vals.length,
    numeric: nums.filter((x) => x !== null).length / n,
    barcodeLike: share((v) => /^\d{8,14}$/.test(v)),
    url: share((v) => /^https?:\/\//i.test(v)),
    taxCode: share((v) => /^(s|vatex-sa-oos|z|e)$/i.test(v)),
    taxMark: share((v) => readTaxMark(v) !== 'invalid'),
    yesNo: share((v) => YES_NO.has(v.toLowerCase())),
    arabic: share((v) => /[\u0600-\u06FF]/.test(v)),
    latin: share((v) => /[a-z]{2,}/i.test(v) && !/[\u0600-\u06FF]/.test(v)),
    distinct: new Set(vals).size / n,
    sequential,
    samples: [...new Set(vals)].slice(0, 3),
  };
}

const PRICE_FIELDS: ReadonlySet<string> = new Set(['retail_price', 'wholesale_price', 'online_price', 'cost', 'buy_price', 'qty', 'reorder_point']);
const BOOL_FIELDS: ReadonlySet<string> = new Set(['sellable', 'purchasable', 'stock_mgmt', 'weighted', 'batch', 'serial', 'taxable']);

/**
 * Adjust a header-based score with what the values look like, and propose a
 * field from content alone when the header said nothing. Returns `[score, reason]`.
 */
function contentAdjust(field: TargetField, base: number, p: ColumnProfile): [number, Reason | null] {
  if (p.filled === 0) return [base, null];
  const f = field as string;
  if (PRICE_FIELDS.has(f) || /_(price|buy_price|size|rate)$/.test(f)) {
    if (p.numeric >= 0.9) return [Math.min(1, base + 0.05), 'numbers'];
    if (p.numeric < 0.5) return [base * 0.5, null];
  }
  if (f === 'barcode' || /_barcode$/.test(f)) {
    if (p.barcodeLike >= 0.7) return [Math.min(1, base + 0.08), 'barcode-digits'];
  }
  if (f === 'image_urls' && p.url >= 0.7) return [Math.min(1, base + 0.1), 'urls'];
  if (f === 'tax' && p.taxCode >= 0.7) return [Math.min(1, base + 0.1), 'tax-codes'];
  // "إجمالي الشراء بدون الضريبة" ends with "الضريبة" but holds amounts, not tax marks.
  // Only a column of numbers is demoted: unfamiliar tax words ("Taxable") stay for the user to review.
  if (f === 'tax' && p.filled >= 3 && p.numeric >= 0.9 && p.taxMark < 0.3) return [base * 0.5, null];
  if (BOOL_FIELDS.has(f) || /_(sellable|purchasable)$/.test(f)) {
    if (p.yesNo >= 0.8) return [Math.min(1, base + 0.05), 'yes-no'];
    if (p.yesNo < 0.3) return [base * 0.6, null];
  }
  if (f === 'name' && p.arabic >= 0.6) return [Math.min(1, base + 0.03), 'arabic-text'];
  if (f === 'name_en' && p.latin >= 0.6) return [Math.min(1, base + 0.05), 'english-text'];
  if ((f === 'sku' || f === 'barcode') && p.distinct >= 0.95) return [Math.min(1, base + 0.03), 'unique-values'];
  return [base, null];
}

/** A field guessed from the values alone, for a column whose header matched nothing. */
function contentOnly(p: ColumnProfile): [TargetField, number, Reason] | null {
  if (p.filled === 0 || p.sequential) return null;
  if (p.barcodeLike >= 0.8 && p.distinct >= 0.9) return ['barcode', 0.75, 'barcode-digits'];
  if (p.url >= 0.8) return ['image_urls', 0.75, 'urls'];
  if (p.taxCode >= 0.8) return ['tax', 0.7, 'tax-codes'];
  return null;
}

// --- Mapping -----------------------------------------------------------------

export type Reason =
  | 'header' | 'header-close' | 'template' | 'saved' | 'learned' | 'numbered' | 'manual'
  | 'numbers' | 'barcode-digits' | 'urls' | 'tax-codes' | 'yes-no' | 'arabic-text' | 'english-text' | 'unique-values'
  | 'empty' | 'row-number' | 'unknown';

export interface ColumnMapping {
  index: number;
  header: string;
  field: TargetField | null;
  /** 0–1. ≥ 0.85 high · 0.6–0.85 review · below that the column is left unmapped. */
  confidence: number;
  reasons: Reason[];
  profile: ColumnProfile;
}

export const HIGH_CONFIDENCE = 0.85;

/** Headers of a column that holds variant option values (`صغير`, `أحمر`). */
const OPTION_HEADERS = new Set(['الحجم', 'حجم', 'المقاس', 'مقاس', 'اللون', 'لون', 'النكهه', 'size', 'color', 'colour', 'flavor', 'flavour'].map((h) => normalizeArabicHeader(h)));
export const MIN_CONFIDENCE = 0.6;

export interface MapOptions {
  /** A confirmed mapping for these exact headers: header → field. */
  saved?: Readonly<Record<string, TargetField | null>>;
  /** The sheet is a known Rewaa template: header matches count as certain. */
  fromTemplate?: boolean;
  /** Column names the tool learned from the user's corrections (phase 7): header → field. */
  learned?: Readonly<Record<string, TargetField>>;
}

/**
 * Map every column. Each field is given to at most one column — the one with
 * the highest score — except numbered fields, which are unique by construction.
 */
export function mapColumns(headers: readonly unknown[], rows: readonly (readonly unknown[])[], opts: MapOptions = {}): ColumnMapping[] {
  const cols = headers.map((h, index) => {
    const header = String(h ?? '').trim();
    const profile = profileColumn(rows.map((r) => r[index]));
    return { index, header, profile };
  });

  // Merged header cells: the header text sits on an empty column and the data
  // is in the next column, which has no header of its own (measured on real
  // files: "اسم الصنف" over nothing, the names one column over). The header is
  // read as the full column's.
  const headerOf = cols.map((c) => c.header);
  // Counted over every row (the profile's `filled` stops at its 300-value sample).
  const filled = cols.map(({ index }) => rows.reduce((n, r) => n + (String(r[index] ?? '').trim() !== '' ? 1 : 0), 0));
  const full = (i: number) => rows.length > 0 && (filled[i] ?? 0) >= rows.length * 0.8;
  if (!opts.saved) {
    for (const { index, header } of cols) {
      // (Almost) empty: a total or a note row can leave a value or two under it.
      if (!header || filled[index] > Math.max(2, rows.length * 0.02)) continue;
      // Never onto a row-number column (an empty optional column often sits beside one).
      const next = [index - 1, index + 1].find((j) => cols[j] && !cols[j].header && headerOf[j] === '' && full(j) && !cols[j].profile.sequential);
      if (next === undefined) continue;
      headerOf[next] = header;
      headerOf[index] = '';
    }
  }

  type Candidate = { col: number; field: TargetField; score: number; reasons: Reason[] };
  const candidates: Candidate[] = [];

  for (const { index, profile, header: own } of cols) {
    const header = headerOf[index];
    // A saved profile keys a header-less column by its position (see saveProfile).
    const key = opts.saved ? [savedKey(own, index), own].find((k) => k in opts.saved!) : undefined;
    if (opts.saved && key !== undefined) {
      const saved = opts.saved[key];
      if (saved) candidates.push({ col: index, field: saved, score: 1, reasons: ['saved'] });
      continue;
    }
    const learned = opts.learned?.[header];
    if (learned && !opts.fromTemplate) {
      candidates.push({ col: index, field: learned, score: 0.97, reasons: ['learned'] });
      continue;
    }
    const numbered = numberedField(header);
    if (numbered) {
      candidates.push({ col: index, field: numbered, score: opts.fromTemplate ? 1 : 0.95, reasons: [opts.fromTemplate ? 'template' : 'numbered'] });
      continue;
    }
    for (const [field, hs] of headerScores(header)) {
      const [adjusted, why] = contentAdjust(field, opts.fromTemplate && hs === 1 ? 1 : hs, profile);
      let score = adjusted;
      const reasons: Reason[] = [opts.fromTemplate && hs === 1 ? 'template' : hs === 1 ? 'header' : 'header-close'];
      if (field === 'name' && profile.latin >= 0.6 && profile.arabic < 0.2) {
        // An English-only name column: the Arabic one should be the product
        // name, and this one the alternate name.
        score *= 0.9;
        // Below the 0.9 of `name`, so a sheet with only this column still gets a product name.
        candidates.push({ col: index, field: 'name_en', score: Math.min(1, hs) * 0.85, reasons: [reasons[0], 'english-text'] });
      }
      if (why) reasons.push(why);
      candidates.push({ col: index, field, score, reasons });
    }
    // A size / colour column holds the values of a variant option.
    if (OPTION_HEADERS.has(normalizeArabicHeader(header)) && profile.filled > 0 && profile.numeric < 0.5) {
      candidates.push({ col: index, field: 'option1_value', score: 0.8, reasons: ['header-close'] });
    }
    const guess = contentOnly(profile);
    if (guess) candidates.push({ col: index, field: guess[0], score: guess[1], reasons: [guess[2]] });
  }

  candidates.sort((a, b) => b.score - a.score || a.col - b.col);
  const byCol = new Map<number, Candidate>();
  const usedFields = new Set<string>();
  for (const c of candidates) {
    if (c.score < MIN_CONFIDENCE || byCol.has(c.col) || usedFields.has(c.field)) continue;
    byCol.set(c.col, c);
    usedFields.add(c.field);
  }

  return cols.map(({ index, header, profile }) => {
    const c = byCol.get(index);
    if (c) return { index, header, field: c.field, confidence: Math.round(c.score * 100) / 100, reasons: c.reasons, profile };
    const reasons: Reason[] = [profile.filled === 0 ? 'empty' : profile.sequential ? 'row-number' : 'unknown'];
    return { index, header, field: null, confidence: 0, reasons, profile };
  });
}

/**
 * The user picks a field for a column. Any other column holding that field
 * loses it, so a field still belongs to at most one column.
 */
export function setColumnField(mapping: readonly ColumnMapping[], index: number, field: TargetField | null, multi: ReadonlySet<TargetField> = new Set()): ColumnMapping[] {
  return mapping.map((m) => {
    if (m.index === index) return { ...m, field, confidence: field ? 1 : 0, reasons: field ? ['manual'] : ['manual'] };
    // A multi-branch merchant: several quantity (and price) columns, one per branch.
    if (field && m.field === field && !multi.has(field)) return { ...m, field: null, confidence: 0, reasons: ['manual'] };
    return m;
  });
}

/** A field's display name; numbered fields read "Pack 2 — SKU", "خيار 1 — القيمة". */
export function fieldLabel(field: TargetField, lang: 'ar' | 'en'): string {
  if (field in FIELD_LABELS) return FIELD_LABELS[field as BaseField][lang];
  const m = /^(pack|option|ingredient)(\d+)_(.+)$/.exec(field);
  if (!m) return field;
  const [, group, n, part] = m;
  const groups = { pack: { ar: 'حزمة', en: 'Pack' }, option: { ar: 'خيار', en: 'Option' }, ingredient: { ar: 'مكوّن', en: 'Ingredient' } } as const;
  const parts: Record<string, { ar: string; en: string }> = {
    label: { ar: 'الاسم', en: 'label' }, size: { ar: 'الحجم', en: 'size' }, sku: { ar: 'الرمز', en: 'SKU' },
    barcode: { ar: 'الباركود', en: 'barcode' }, price: { ar: 'سعر البيع', en: 'retail price' }, buy_price: { ar: 'سعر الشراء', en: 'buy price' },
    sellable: { ar: 'قابل للبيع', en: 'sellable' }, purchasable: { ar: 'قابل للشراء', en: 'purchasable' },
    name: { ar: 'الاسم', en: 'name' }, value: { ar: 'القيمة', en: 'value' }, rate: { ar: 'المقدار', en: 'rate' },
  };
  return `${groups[group as keyof typeof groups][lang]} ${n} — ${parts[part]?.[lang] ?? part}`;
}

/** Every field the mapping dropdown offers: base fields, then packs 1–3 and options 1–3. */
export const PICKABLE_FIELDS: readonly TargetField[] = [
  ...(Object.keys(FIELD_LABELS) as BaseField[]),
  ...[1, 2, 3].flatMap((n) => (['label', 'size', 'sku', 'barcode', 'price'] as const).map((p) => `pack${n}_${p}` as NumberedField)),
  ...[1, 2, 3].flatMap((n) => (['name', 'value'] as const).map((p) => `option${n}_${p}` as NumberedField)),
];

/** `{ field: [columnIndex] }`, the shape `validateRows` and the exporters use. */
export function toFieldIndex(mapping: readonly ColumnMapping[]): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const m of mapping) if (m.field) (out[m.field] ??= []).push(m.index);
  return out;
}

// --- Saved profiles ------------------------------------------------------------

/** The same headers in any order give the same key. */
export function profileKey(headers: readonly unknown[]): string {
  return headers.map(normalizeArabicHeader).filter(Boolean).sort().join('|');
}

export interface ProfileStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

const STORE_PREFIX = 'rewaa-helper:mapping:';

export function loadProfile(store: ProfileStore, headers: readonly unknown[]): Record<string, TargetField | null> | undefined {
  const raw = store.get(STORE_PREFIX + profileKey(headers));
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** Header-less columns would all share the key '' — they are saved by position. */
function savedKey(header: string, index: number): string {
  return header || `#${index + 1}`;
}

export function saveProfile(store: ProfileStore, mapping: readonly ColumnMapping[]): void {
  const value: Record<string, TargetField | null> = {};
  for (const m of mapping) value[savedKey(m.header, m.index)] = m.field;
  store.set(STORE_PREFIX + profileKey(mapping.map((m) => m.header)), JSON.stringify(value));
}
