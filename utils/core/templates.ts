/**
 * Every Rewaa product file format, in one registry.
 *
 * Before this, the formats lived in three places with two different Simple
 * templates (45 columns in `rewaaUploadTemplates.ts`, 43 in `ocrRewaaExport.ts`)
 * and the Quick Import, Modifiers and Bulk Update formats nowhere. The header
 * lists below REUSE those modules where they exist, so nothing is copied twice;
 * the new ones were taken from the blank templates the product owner supplied
 * (2026-12-15). Header text is the importer's contract: never rename or reorder.
 *
 * `detectTemplate` answers "which of these is this file?" from its first rows.
 */
import { SIMPLE_UPLOAD_HEADERS, COMPOSITE_UPLOAD_HEADERS } from '../rewaaUploadTemplates';
import { REWAA_SIMPLE_HEADERS, REWAA_VARIABLE_HEADERS } from '../ocrRewaaExport';

export type TemplateId =
  | 'quick-simple-ar'
  | 'quick-simple-en'
  | 'full-simple'
  | 'full-simple-43'
  | 'full-variable'
  | 'composite'
  | 'modifiers'
  | 'bulk-update'
  | 'platform-export-simple';

export type ProductKind = 'simple' | 'variable' | 'composite' | 'modifiers' | 'update';

export interface TemplateDef {
  id: TemplateId;
  title: string;
  kind: ProductKind;
  /** Something we write and upload (`true`), or only read (`false`). */
  output: boolean;
  /** 0-based row holding the headers. Quick Import has a legend row above it. */
  headerRow: number;
  /** The legend row above the headers, where the template has one. */
  legendRow?: readonly string[];
  /** Fixed headers, in order. Templates with per-branch columns list the fixed part. */
  headers: readonly string[];
  /** Headers whose presence identifies the template (compared normalized). */
  signature: readonly string[];
  /** Columns repeated per branch, e.g. `DEF Retail Price`, `<branch> Quantity`. */
  perBranch?: boolean;
  /** Columns that repeat as a group, e.g. `Options N` + `price`. */
  repeating?: boolean;
}

/**
 * Quick Import: 15 columns, a "required / optional" legend in row 1, headers in
 * row 2. Rewaa offers it for SIMPLE products only — there is no Quick Import
 * for variable products (product owner, 2026-12-15).
 */
const QUICK_LEGEND_AR = ['مطلوب *', '', 'إختياري', '', '', '', '', '', '', '', '', '', '', '', ''] as const;
const QUICK_LEGEND_EN = ['Required *', '', 'Optional', '', '', '', '', '', '', '', '', '', '', '', ''] as const;

export const QUICK_SIMPLE_AR_HEADERS = [
  'اسم المنتج *',
  'الرمز التعريفي (SKU) *\n(مميز دون تكرار)',
  'رقم الباركود',
  'فئة المنتج',
  'الفئة الفرعية',
  'الفئة الفرعية الثانية',
  'نوع الضريبة',
  'سعر البيع بالتجزئة\n(شامل الضريبة)',
  'متابعة المخزون',
  'كمية المخزون\n(الرصيد الافتتاحي)',
  'تكلفة المنتج للحبة\n(غير شامل الضريبة)',
  'سعر الشراء للحبة\n(غير شامل الضريبة)',
  'الحد الإدنى للكمية',
  'المورد',
  'روابط الصور\n(مفصولة بفاصلة)',
] as const;

export const QUICK_SIMPLE_EN_HEADERS = [
  'Product Name *',
  'Product SKU*\n(Unique, no duplicates)',
  'Barcode Number',
  'Category lvl 1',
  'Category lvl 2',
  'Category lvl 3',
  'Tax type',
  'Retail Price \n(Tax Inclusive)',
  'Stock Tracking',
  'Quantity On hand\n(Opening Balance)',
  'Unit Cost \n(Tax Exclusive)',
  'Purchase Price\n(Tax Exclusive)',
  'Re-order point',
  'Supplier',
  'Image URLs\n(Comma separated)',
] as const;

/** Modifiers ("Menu Options"): `Options N` + `price` pairs repeat. */
export const MODIFIERS_HEADERS = [
  'Menu Option Name', 'Options 1', 'price', 'Options 2', 'price', 'Options 3', 'price', 'Applied on products',
] as const;

/** Bulk Update: changes products that already exist (the import rejects their SKUs). */
export const BULK_UPDATE_HEADERS = [
  'رمز المنتج', 'سعر البيع', 'سعر الجملة', 'رمز الضريبة', 'سعر الشراء', 'رمز المورد', 'نقطة إعادة الطلب', 'رابط الصورة',
] as const;

/** The platform's own simple-products export: per-branch `DEF …` / `<n> …` columns. Read-only. */
export const PLATFORM_EXPORT_SIMPLE_HEADERS = [
  'Product Name', 'Product SKU', 'BarCode', 'Category', 'Supplier', 'Brand', 'Description',
  'Sellable', 'type', 'Enable stock management', 'Weighted', 'Tracked by batch', 'Tracked by serial',
  'Purchasable', 'Cost',
] as const;

export const TEMPLATES: readonly TemplateDef[] = [
  {
    id: 'quick-simple-ar', title: 'Quick Import — simple (AR)', kind: 'simple', output: true,
    headerRow: 1, legendRow: QUICK_LEGEND_AR, headers: QUICK_SIMPLE_AR_HEADERS,
    signature: ['اسم المنتج *', 'نوع الضريبة', 'متابعة المخزون'],
  },
  {
    id: 'quick-simple-en', title: 'Quick Import — simple (EN)', kind: 'simple', output: true,
    headerRow: 1, legendRow: QUICK_LEGEND_EN, headers: QUICK_SIMPLE_EN_HEADERS,
    signature: ['Product Name *', 'Category lvl 1', 'Stock Tracking'],
  },
  {
    id: 'full-simple', title: 'Full import — simple (45 columns)', kind: 'simple', output: true,
    headerRow: 0, headers: SIMPLE_UPLOAD_HEADERS, perBranch: true,
    signature: ['Product Name', 'Product SKU', 'Image URLs', 'Online Price', 'Pack1 Label'],
  },
  {
    id: 'full-simple-43', title: 'Full import — simple (43 columns, older)', kind: 'simple', output: true,
    headerRow: 0, headers: REWAA_SIMPLE_HEADERS, perBranch: true,
    signature: ['Product Name', 'Product SKU', 'Pack1 Label', 'Tax Code'],
  },
  {
    id: 'full-variable', title: 'Full import — variable', kind: 'variable', output: true,
    headerRow: 0, headers: REWAA_VARIABLE_HEADERS, perBranch: true,
    signature: ['Product Name', 'Option 1', 'Option 1 Value', 'Variant SKU'],
  },
  {
    id: 'composite', title: 'Composite products', kind: 'composite', output: true,
    headerRow: 0, headers: COMPOSITE_UPLOAD_HEADERS,
    signature: ['Product Name', 'Product SKU', 'Product1 SKU', 'Product1 Rate'],
  },
  {
    id: 'modifiers', title: 'Modifiers (menu options)', kind: 'modifiers', output: true,
    headerRow: 0, headers: MODIFIERS_HEADERS, repeating: true,
    signature: ['Menu Option Name', 'Options 1', 'Applied on products'],
  },
  {
    id: 'bulk-update', title: 'Bulk update — existing products', kind: 'update', output: true,
    headerRow: 0, headers: BULK_UPDATE_HEADERS,
    signature: ['رمز المنتج', 'سعر البيع', 'رمز الضريبة'],
  },
  {
    id: 'platform-export-simple', title: 'Rewaa platform export — simple', kind: 'simple', output: false,
    headerRow: 0, headers: PLATFORM_EXPORT_SIMPLE_HEADERS, perBranch: true,
    signature: ['Product Name', 'Product SKU', 'BarCode', 'DEF Retail Price'],
  },
];

export function getTemplate(id: TemplateId): TemplateDef {
  const t = TEMPLATES.find((x) => x.id === id);
  if (!t) throw new Error(`Unknown template: ${id}`);
  return t;
}

/**
 * Header text for comparison: lower case, line breaks and repeated spaces
 * collapsed, so `Retail Price \n(Tax Inclusive)` and `retail price (tax
 * inclusive)` compare equal.
 */
export function normalizeHeader(h: unknown): string {
  return String(h ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

export interface TemplateMatch {
  template: TemplateDef;
  /** Row the headers were found on. */
  headerRow: number;
  /** Share of the template's fixed headers present, 0–1. */
  coverage: number;
}

/**
 * Which registered template a sheet is, from its first rows, or `null`.
 *
 * A template matches when every signature header is present on one row. When
 * several match, the one covering the most of its own headers wins, then the
 * one with the longer signature — so the 45-column Simple beats the 43-column
 * one when `Image URLs` is there.
 */
export function detectTemplate(rows: readonly (readonly unknown[])[], scanRows = 5): TemplateMatch | null {
  let best: (TemplateMatch & { sig: number }) | null = null;
  for (let r = 0; r < Math.min(scanRows, rows.length); r++) {
    const present = new Set((rows[r] ?? []).map(normalizeHeader).filter(Boolean));
    if (present.size === 0) continue;
    for (const template of TEMPLATES) {
      if (!template.signature.every((h) => present.has(normalizeHeader(h)))) continue;
      const coverage = template.headers.filter((h) => present.has(normalizeHeader(h))).length / template.headers.length;
      const sig = template.signature.length;
      if (!best || coverage > best.coverage || (coverage === best.coverage && sig > best.sig)) {
        best = { template, headerRow: r, coverage, sig };
      }
    }
  }
  if (!best) return null;
  const { sig: _sig, ...match } = best;
  return match;
}
