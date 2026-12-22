/**
 * Files Validation's rules, moved out of the component so they can be tested
 * and reused by the one-file pipeline.
 *
 * Behaviour is the component's, message for message (the `Err_`/`Fix_` sheets
 * group on the message text — see `issueSheets.ts`), except for these
 * deliberate changes:
 *
 *   - Numbers: `1,234` is one thousand two hundred and thirty-four, not 1.234,
 *     and Arabic-Indic digits are numbers (`parseLocaleNumber`).
 *   - Identifiers: never written in Arabic-Indic digits; Arabic-Indic digits
 *     typed into a SKU or barcode become ASCII. A TEXT cell already in
 *     scientific notation is reported, not "expanded" — its digits are gone and
 *     expanding them invented zeros.
 *   - Missing SKUs are no longer random. They are generated AFTER the whole
 *     file is read, so they can never take a code that appears later in the
 *     file, and never one used as a pack SKU or a barcode: `Rewaa-1`,
 *     `Rewaa-2`… Missing pack SKUs derive from the product: `<SKU>-P1`.
 *   - Names: line breaks are removed (Rewaa rejects them everywhere); for a
 *     variable-product file, hyphens are replaced too (rejected there only).
 */
import { identifierKey, nextFreeSuffix, resolveBarcodes } from '../identifiers';
import { identifierText, isLostScientificText, parseLocaleNumber } from './numbers';
import { hasHyphen, hasLineBreak, removeLineBreaks, variableSafeName } from './text';

// --- Fields ------------------------------------------------------------------

export type FieldKey =
  | 'name' | 'sku' | 'barcode' | 'qty' | 'retail_price' | 'cost' | 'buy_price' | 'supplier'
  | 'sellable' | 'purchasable' | 'stock_mgmt' | 'weighted' | 'batch' | 'serial'
  | 'pack_1_label' | 'pack_1_size' | 'pack_1_sku' | 'pack_1_barcode'
  | 'pack_2_label' | 'pack_2_size' | 'pack_2_sku' | 'pack_2_barcode'
  | 'pack_3_label' | 'pack_3_size' | 'pack_3_sku' | 'pack_3_barcode'
  | 'tax' | 'category' | 'subcategory' | 'sub_subcategory';

export interface FieldDef {
  key: FieldKey;
  label: string;
  type: 'text' | 'number' | 'boolean' | 'id';
  description: string;
}

export const FIELDS: readonly FieldDef[] = [
  { key: 'name', label: 'Product Name', type: 'text', description: 'Empty, line breaks; hyphens in variable files' },
  { key: 'sku', label: 'SKU', type: 'id', description: 'Unique, Arabic/English OK, No Sci-Notation' },
  { key: 'barcode', label: 'Barcode', type: 'id', description: 'Unique, Arabic/English OK, No Sci-Notation' },
  { key: 'qty', label: 'Quantity', type: 'number', description: 'No negatives, 1,234 / ١٢٣ / 12,5 understood' },
  { key: 'retail_price', label: 'Retail Price', type: 'number', description: 'No negatives, 1,234 / ١٢٣ / 12,5 understood' },
  { key: 'cost', label: 'Cost', type: 'number', description: 'No negatives, number check' },
  { key: 'buy_price', label: 'Buy Price', type: 'number', description: 'No negatives, number check' },
  { key: 'supplier', label: 'Supplier', type: 'text', description: 'Clones to Code, creates Suppliers sheet' },
  { key: 'tax', label: 'Tax', type: 'text', description: "Empty, 'S', or 'VATEX-SA-OOS' only" },
  { key: 'category', label: 'Category', type: 'text', description: 'Main category' },
  { key: 'subcategory', label: 'Sub Category', type: 'text', description: 'Must have unique parent category' },
  { key: 'sub_subcategory', label: 'Sub-Sub Category', type: 'text', description: 'Must have unique parent subcategory' },
  { key: 'sellable', label: 'Sellable', type: 'boolean', description: 'yes/no/Empty only' },
  { key: 'purchasable', label: 'Purchasable', type: 'boolean', description: 'yes/no/Empty only' },
  { key: 'stock_mgmt', label: 'Enable Stock Management', type: 'boolean', description: 'yes/no/Empty only' },
  { key: 'weighted', label: 'Weighted', type: 'boolean', description: 'yes/no/Empty only' },
  { key: 'batch', label: 'Tracked by Batch', type: 'boolean', description: 'yes/no/Empty only' },
  { key: 'serial', label: 'Tracked by Serial', type: 'boolean', description: 'yes/no/Empty only' },
  ...([1, 2, 3] as const).flatMap((n): FieldDef[] => [
    { key: `pack_${n}_label`, label: `Pack ${n} Label`, type: 'text', description: 'Must have size if present' },
    { key: `pack_${n}_size`, label: `Pack ${n} Size`, type: 'number', description: 'Must have label if present' },
    { key: `pack_${n}_sku`, label: `Pack ${n} SKU`, type: 'id', description: 'Generated from the product SKU if Label exists' },
    { key: `pack_${n}_barcode`, label: `Pack ${n} Barcode`, type: 'id', description: 'Optional' },
  ]),
];

// --- Rule catalogue ----------------------------------------------------------

/**
 * How a finding is handled:
 *   - `auto`: fixed without asking — the fix cannot change what the value means;
 *   - `confirm`: fixed with a default the user should review;
 *   - `block`: cannot be fixed safely; the user has to.
 */
export type Severity = 'auto' | 'confirm' | 'block';

export const RULES = {
  'name-empty': { severity: 'block', en: 'Empty product name', ar: 'اسم المنتج فاضي' },
  'name-placeholder': { severity: 'confirm', en: 'Empty name — written "منتج بدون اسم" + the SKU (the row has a SKU and a retail price above 0)', ar: 'اسم المنتج فاضي — كتبنا "منتج بدون اسم" + الـSKU (الصف فيه SKU وسعر بيع أكبر من 0)' },
  'name-line-break': { severity: 'auto', en: 'Line break in name', ar: 'سطر جديد داخل الاسم' },
  'name-hyphen-variable': { severity: 'auto', en: 'Hyphen in a variable product name', ar: 'شرطة في اسم منتج متعدد' },
  'id-normalized': { severity: 'auto', en: 'SKU/barcode written in plain ASCII digits', ar: 'رمز/باركود حُوّل لأرقام إنجليزية' },
  'id-lost-scientific': { severity: 'block', en: 'SKU/barcode stored as scientific notation — digits lost', ar: 'رمز/باركود بصيغة علمية وضاعت أرقامه' },
  'id-invalid-chars': { severity: 'block', en: 'Invalid characters in SKU/barcode', ar: 'رموز غير مسموحة في الرمز/الباركود' },
  'id-repaired': { severity: 'confirm', en: 'SKU/barcode recovered with confidence (only brackets, quotes, scanner prefix or keyboard layout)', ar: 'رمز/باركود انصلح بثقة (بس انشالت أقواس أو علامة أو بادئة الماسح أو لغة الكيبورد)' },
  'sku-variable-chars': { severity: 'confirm', en: 'Dot or slash in a variable product SKU — replaced with "-" (variable products do not accept them)', ar: 'نقطة أو شرطة مائلة في SKU منتج متعدد — صارت "-" (المنتجات المتعددة ما تقبلها)' },
  'id-repaired-trimmed': { severity: 'confirm', en: 'SKU/barcode recovered, but part of it was removed — check', ar: 'رمز/باركود انصلح بس انحذف جزء منه — تأكد' },
  'barcode-text': { severity: 'block', en: 'Words in the barcode column — the column is probably mapped wrong', ar: 'كلام في عمود الباركود مو أكواد — يبدو إن العمود مربوط غلط' },
  'barcode-cleared': { severity: 'confirm', en: 'Unreadable barcode removed (barcode is optional)', ar: 'باركود غير مقروء انمسح (الباركود اختياري)' },
  'sku-missing': { severity: 'auto', en: 'Missing SKU — the tool generated it', ar: 'SKU ناقص — الأداة ولّدته' },
  'pack-sku-missing': { severity: 'confirm', en: 'Missing pack SKU — generated', ar: 'SKU الحزمة ناقص — تم توليده' },
  'sku-duplicate': { severity: 'confirm', en: 'Duplicate SKU — suffixed', ar: 'SKU مكرر — أضيفت لاحقة' },
  'barcode-duplicate': { severity: 'confirm', en: 'Duplicate barcode — suffixed', ar: 'باركود مكرر — أضيفت لاحقة' },
  'barcode-equals-sku': { severity: 'confirm', en: 'Barcode equals a SKU — suffixed', ar: 'باركود يساوي SKU — أضيفت لاحقة' },
  'number-format': { severity: 'auto', en: 'Number format fixed', ar: 'تنسيق رقم أُصلح' },
  'number-invalid': { severity: 'block', en: 'Not a number', ar: 'ليس رقماً' },
  'price-range': { severity: 'block', en: 'A price range ("10-20") — this is a variable product: enter each option with its own price', ar: 'مدى سعر (مثل "10-20") — هذا منتج متعدد: أدخل كل خيار بسعره' },
  'ingredient-near-match': { severity: 'confirm', en: 'Ingredient code not in the file — it is a product code with an extra symbol; the product code is used', ar: 'رمز المكوّن مو موجود في الملف — هو رمز منتج موجود بس فيه رمز زايد؛ استخدمنا رمز المنتج' },
  'price-from': { severity: 'confirm', en: 'A starting price ("from 10") — the number is taken as the price', ar: 'سعر "يبدأ من" (مثل "من 10") — أخذنا الرقم كسعر' },
  'number-with-unit': { severity: 'block', en: 'A number with a unit ("5 pcs") — the cell must hold the number only', ar: 'رقم معه وحدة (مثل "5 حبة") — لازم الخلية فيها الرقم بس' },
  'number-negative': { severity: 'auto', en: 'Negative value set to 0', ar: 'قيمة سالبة صارت 0' },
  'boolean-normalized': { severity: 'auto', en: 'Yes/no value normalized', ar: 'قيمة نعم/لا وُحّدت' },
  'boolean-invalid': { severity: 'block', en: 'Invalid yes/no value', ar: 'قيمة نعم/لا غير صحيحة' },
  'boolean-x': { severity: 'confirm', en: '"x" in a yes/no column — pick what it means', ar: '"x" في عمود نعم/لا — اختر وش تعني' },
  'tax-normalized': { severity: 'auto', en: 'Tax code capitalized', ar: 'رمز الضريبة صُحّح' },
  'tax-invalid': { severity: 'block', en: "Tax must be empty, 'S' or 'VATEX-SA-OOS'", ar: 'رمز الضريبة غير صحيح' },
  'category-same-name': { severity: 'block', en: 'Category levels share a name', ar: 'مستويات التصنيف بنفس الاسم' },
  'category-promoted': { severity: 'confirm', en: 'Subcategory without a main category — moved up a level (it becomes the main category)', ar: 'تصنيف فرعي بدون رئيسي — انرفع مستوى (صار هو الرئيسي)' },
  'category-missing-parent': { severity: 'block', en: 'Subcategory without a parent', ar: 'تصنيف فرعي بدون أب' },
  'category-parent-conflict': { severity: 'block', en: 'Subcategory under two parents', ar: 'تصنيف فرعي تحت أبوين' },
  'pack-mismatch': { severity: 'block', en: 'Pack label and size must come together', ar: 'اسم الحزمة وحجمها لازم يكونوا مع بعض' },
  'loss-alert': { severity: 'confirm', en: 'Cost higher than retail price', ar: 'التكلفة أعلى من سعر البيع' },
} as const satisfies Record<string, { severity: Severity; en: string; ar: string }>;

export type RuleId = keyof typeof RULES;

/** A set of codes that ignores letter case, for picking codes no other code can be confused with. */
class CaselessSet extends Set<string> {
  constructor(values: Iterable<string> = []) { super(); for (const v of values) this.add(v); }
  override add(v: string): this { return super.add(v.toLowerCase()); }
  override has(v: string): boolean { return super.has(v.toLowerCase()); }
}

/** The name given to a product the file left unnamed (see `name-placeholder`). */
export const NAMELESS = 'منتج بدون اسم';

/** The placeholder name with the row's SKU, so unnamed products stay apart: "منتج بدون اسم – A-17". */
export const namelessName = (sku: string): string => (sku ? `${NAMELESS} – ${sku}` : NAMELESS);

/** A name the tool wrote for an unnamed product (see `namelessName`). */
export const isNamelessName = (name: unknown): boolean => typeof name === 'string' && (name === NAMELESS || name.startsWith(`${NAMELESS} – `));

// --- Single-value checks -----------------------------------------------------

export type BooleanStatus = 'yes' | 'no' | 'Empty' | 'Invalid';

export function normalizeBoolean(val: unknown): BooleanStatus {
  if (val === null || val === undefined || String(val).trim() === '') return 'Empty';
  const s = String(val).trim().toLowerCase();
  // ✅ / ❌: the Quick Import template's own drop-down values.
  if (['yes', 'y', 'true', '1', 'نعم', 'صحيح', '✅', '✔', '✓'].includes(s)) return 'yes';
  if (['no', 'n', 'false', '0', 'لا', 'خطأ', '❌', '✖', '✗'].includes(s)) return 'no';
  return 'Invalid';
}

/**
 * `x` in a yes/no column: a crossed box ("no") in some files, a tick ("yes") in
 * others — a real file marked 1,560 products so. Never guessed: the user picks
 * per column (`boolean-x`).
 */
export const isBooleanX = (val: unknown): boolean => /^[x×]$/i.test(String(val ?? '').trim());

export const TAX_CODES = ['S', 'VATEX-SA-OOS'] as const;

/** The tax code written correctly, `''` for empty, or `null` when invalid. */
export function normalizeTax(val: unknown): string | null {
  const s = String(val ?? '').trim();
  if (s === '') return '';
  const upper = s.toUpperCase();
  return (TAX_CODES as readonly string[]).includes(upper) ? upper : null;
}

/** Characters a SKU or barcode may contain (unchanged from the component). */
const ID_ALLOWED = /^[a-zA-Z0-9\-_|\u0600-\u06FF\s]*$/;

export function hasInvalidIdChars(id: string): boolean {
  return !ID_ALLOWED.test(id);
}

/**
 * A SKU or a barcode may also hold a dot or a slash (`A.123`, `12/5`) and
 * brackets, a colon or a plus (`A(2)`, `12[`, `X:5`, `A+B`): the platform
 * accepts them (the user's rules) — except a dot or slash in a variable
 * product's SKU (see `variableSafeSku`).
 */
const SKU_ALLOWED = /^[a-zA-Z0-9\-_|./()[\]{}:+\u0600-\u06FF\s]*$/;
/** Without the brackets, colon and plus: a code holding them may be a scanner slip (`[6281036002389]`). */
const SKU_PLAIN = /^[a-zA-Z0-9\-_|./\u0600-\u06FF\s]*$/;

const PRICE_FIELDS = new Set(['retail_price', 'cost', 'buy_price']);
const NUM = '[\\d٠-٩][\\d٠-٩.,٫٬]*';
const UNIT = '(?:\\s*[A-Za-z\\u0621-\\u064A.]+)?';
/** "10-20", "من 10 الى 20 ريال": a range — a variable product (the user's rule). */
const PRICE_RANGE = new RegExp(`^(?:من\\s*|from\\s+)?${NUM}${UNIT}\\s*(?:-|–|—|~|to|الى|إلى|ل)\\s*${NUM}${UNIT}$`, 'i');
/** "من 10", "يبدأ من 10 ريال", "starting from 10": the number is the price, by decision. */
const PRICE_FROM = new RegExp(`^(?:(?:ي|ت)?(?:بدأ|بدا|بتدي)\\s+(?:من\\s+)?|ابتداء[ًا]?\\s+من\\s+|من\\s+|(?:starting|starts)\\s+(?:from|at)\\s+|from\\s+)(${NUM})${UNIT}$`, 'i');

export function hasInvalidSkuChars(id: string): boolean {
  return !SKU_ALLOWED.test(id);
}

/** A variable product's SKU without the dot / slash the platform rejects there: each becomes `-`. */
export const variableSafeSku = (sku: string): string => sku.replace(/[./]/g, '-');

/** The digit row of a French (AZERTY) keyboard without Shift: a scanner set to that layout types these. */
const AZERTY: Readonly<Record<string, string>> = { '&': '1', 'é': '2', '"': '3', "'": '4', '(': '5', '-': '6', 'è': '7', '_': '8', 'ç': '9', 'à': '0' };

/**
 * A barcode scanned with the keyboard on Arabic (a QR link becomes `اففحس:ظظ…`):
 * Arabic letters next to symbols no code has. Only these are removed; a value
 * like `AB/12` or `9.5` may be the client's own code and stays for the user.
 */
export function isKeyboardGarbage(id: string): boolean {
  return /[؀-ۿ]/.test(id) && hasInvalidIdChars(id.replace(/[؀-ۿ]/g, ''));
}

const MAX_REPAIR_LENGTH = 64;
const WRAP_OPEN = '[({"\'«“';
const WRAP_CLOSE = '])}"\'»”';

/** EAN-8 / UPC-A / EAN-13 / GTIN-14 with a correct check digit. */
export function isValidGtin(d: string): boolean {
  if (!/^\d+$/.test(d) || ![8, 12, 13, 14].includes(d.length)) return false;
  let sum = 0;
  for (let i = d.length - 2, w = 3; i >= 0; i--, w = 4 - w) sum += Number(d[i]) * w;
  return (10 - (sum % 10)) % 10 === Number(d[d.length - 1]);
}

/**
 * An identifier with invalid characters that still holds a clear value —
 * measured on real task files, where these come from barcode scanners:
 *   `]C16287019650934`  → `6287019650934`  (the scanner's symbology prefix)
 *   `'_ç(é"ç&"ç&"(`     → `4895239139135`  (digits typed on a French keyboard layout)
 *   `21\`6281011411021`  → `6281011411021`  (one valid barcode inside junk)
 * Null when the value cannot be recovered with confidence.
 */
export function repairIdentifier(id: string): string | null {
  return repairIdentifierDetail(id)?.value ?? null;
}

export interface IdRepair {
  value: string;
  /**
   * What was cut off when it held letters or digits (`/2`, `.1`, `0.0`) — it may
   * have been a pack or option number. Null when only brackets, quotes, a
   * scanner prefix or the keyboard layout changed.
   */
  trimmed: string | null;
}

/** `repairIdentifier`, saying whether part of the code was cut off. */
export function repairIdentifierDetail(id: string): IdRepair | null {
  const ok = (value: string): IdRepair => ({ value, trimmed: null });
  const s = id.trim();
  // Codes are short; a long cell is a description or a mistake, and capping it
  // keeps every check below cheap.
  if (s.length > MAX_REPAIR_LENGTH) return null;
  // `[6281036002389]`, `"6281036002389"`: a whole code wrapped in brackets or quotes.
  // (`'55"` is Excel's text mark on an inch size, handled below.)
  if (WRAP_OPEN.includes(s[0]) && WRAP_CLOSE.includes(s[s.length - 1]) && s.length > 2 && !(/^['’‘]/.test(s) && /["”]$/.test(s))) {
    const inner = s.slice(1, -1).trim();
    if (inner && !/[[\](){}"'«»“”]/.test(inner) && !hasInvalidIdChars(inner)) return ok(inner);
  }
  // A stray quote or apostrophe on one side (Excel's "store as text" mark): `'6281036002389`.
  // A quote at the end of a short number is inches (`12"`, `55''`): the mark is
  // removed, but as a cut-off part (the user decides), unless what is left is a real barcode.
  const lead = s.replace(/^['’‘"“”]+/, '').trim();
  const unquoted = lead.replace(/['’‘"“”]+$/, '').trim();
  const inch = lead.match(/['’‘"“”]+$/)?.[0] ?? '';
  const inches = !!inch && /^\d+(\.\d+)?$/.test(unquoted) && !isValidGtin(unquoted);
  if (unquoted && unquoted !== s && !hasInvalidIdChars(unquoted)) return inches ? { value: unquoted, trimmed: inch } : ok(unquoted);
  const aim = s.match(/^\][A-Za-z][0-9A-Za-z](.+)$/);
  if (aim && !hasInvalidIdChars(aim[1])) return ok(aim[1]);
  // A French-layout scan types only symbols — no digit at all. The result must be
  // a real barcode, so a mixed value like `100&200` is never rewritten.
  const chars = [...s];
  if (chars.length >= 8 && chars.every((c) => c in AZERTY)) {
    const digits = chars.map((c) => AZERTY[c]).join('');
    if (isValidGtin(digits)) return ok(digits);
  }
  // One valid barcode with a few stray symbols around it — not a description
  // that happens to hold a number, and not a cell listing several codes.
  if (/[A-Za-z؀-ۿ]/.test(s)) return null;
  const found = (s.match(/\d+/g) ?? []).filter((x) => isValidGtin(x.length === 14 && x[0] === '0' ? x.slice(1) : x));
  if (found.length !== 1 || s.length - found[0].length > 4) return null;
  const value = found[0].length === 14 && found[0][0] === '0' ? found[0].slice(1) : found[0];
  const i = s.indexOf(found[0]);
  const junk = s.slice(0, i) + s.slice(i + found[0].length);
  return { value, trimmed: /[0-9A-Za-z]/.test(junk) ? junk : null };
}

/** Cost above retail, both compared VAT-inclusive. Returns the compared values, or null. */
export function lossAlert(
  cost: unknown,
  retail: unknown,
  opts: { costIncVat: boolean; retailIncVat: boolean },
): { cost: number; retail: number } | null {
  const c = parseLocaleNumber(cost);
  const r = parseLocaleNumber(retail);
  if (c === null || r === null) return null;
  const finalCost = opts.costIncVat ? c : c * 1.15;
  const finalRetail = opts.retailIncVat ? r : r * 1.15;
  return finalCost > finalRetail ? { cost: finalCost, retail: finalRetail } : null;
}

// --- Whole-file validation ---------------------------------------------------

export interface ValidationOptions {
  costIncVat: boolean;
  retailIncVat: boolean;
  /** A variable-product file: hyphens in names are replaced. Default `simple`. */
  productKind?: 'simple' | 'variable';
  /** Rows of variable products in a mixed file: hyphens are replaced in these only. */
  variableRows?: ReadonlySet<number>;
  /** Rows the user deleted: not checked, not counted, and their codes are free. */
  skipRows?: ReadonlySet<number>;
  /**
   * Apply the fixes that need the user's decision (placeholder name, repaired or
   * cleared codes) and ask about `x`. Only for a caller with a decision step
   * (Auto Import's review). Off: they stay errors, as before, with the
   * suggestion in the message.
   */
  repairs?: boolean;
  /** Called every 500 rows with the fraction done; awaited, so the UI can paint. */
  onProgress?: (fraction: number) => void | Promise<void>;
}

export interface Finding {
  rowIndex: number;
  colIndex: number;
  rule: RuleId;
}

export interface ValidationError {
  rowIndex: number;
  /** The "Error Description" column — one past the last header. */
  colIndex: number;
  msg: string;
}

export interface ValidationResult {
  rows: unknown[][];
  /** Per row: the fixes applied, as the `Fix_` sheets name them. */
  actions: string[][];
  errors: ValidationError[];
  suppliers: Set<string>;
  /** Every finding, by rule — the structured view of `actions` and `errors`. */
  findings: Finding[];
}

type Cell = { r: number; c: number };

const ARABIC_WORD = /[\u0621-\u064A]{2,}/g;
const HAS_ARABIC_WORD = /[\u0621-\u064A]{2,}/;
/** Longer than this, text in a barcode cell is a description, not a code. */
const MAX_CODE_TEXT = 256;

/**
 * Words typed into a barcode cell (`عصير (كبير)`, `كرتون 12`, `منتج/1`), not
 * an Arabic-keyboard scan (a scan has no spaces): Arabic words with a space
 * between them, an Arabic word in closed brackets, or a word the row's name also has.
 */
export function isBarcodeText(id: string, name = ''): boolean {
  if (!HAS_ARABIC_WORD.test(id)) return false;
  // Far longer than any code: a pasted description. (Also keeps the checks below
  // cheap on a 32k-character cell.)
  if (id.length > MAX_CODE_TEXT) return true;
  // A space between words (a scan has none; a line break is several codes in one cell).
  if (/[\u0621-\u064A] +\S| +[\u0621-\u064A]/.test(id.trim())) return true;
  // An Arabic word inside closed brackets: `عصير (كبير)`. Each bracket group is
  // found first and tested alone, so the match stays linear.
  for (const m of id.matchAll(/\(([^()]*)\)|\[([^[\]]*)\]/g)) if (HAS_ARABIC_WORD.test(m[1] ?? m[2] ?? '')) return true;
  const words = id.match(ARABIC_WORD) ?? [];
  return words.some((w) => w.length >= 3 && name.includes(w));
}

/**
 * Barcode columns where Arabic words are common (a third of the filled cells,
 * at least 3): the column is a name or description mapped as the barcode.
 */
function barcodeTextColumns(rows: readonly (readonly unknown[])[], mapping: Readonly<Record<string, readonly number[] | undefined>>, skip?: ReadonlySet<number>): Set<number> {
  const out = new Set<number>();
  const cols = Object.entries(mapping).filter(([k]) => k === 'barcode' || /^pack_\d+_barcode$/.test(k)).flatMap(([, v]) => v ?? []);
  for (const c of cols) {
    let filled = 0, words = 0;
    rows.forEach((row, r) => {
      if (skip?.has(r)) return;
      const v = str(row[c]);
      if (!v) return;
      filled++;
      if (HAS_ARABIC_WORD.test(v)) words++;
    });
    if (words >= 3 && words * 3 >= filled) out.add(c);
  }
  return out;
}

const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v).trim());

/**
 * Validate and fix every row. `rows` excludes the header row and is not
 * mutated. `mapping` maps each field to the columns it was matched to.
 */
export async function validateRows(
  rows: readonly (readonly unknown[])[],
  headers: readonly string[],
  mapping: Readonly<Record<string, readonly number[] | undefined>>,
  opts: ValidationOptions,
): Promise<ValidationResult> {
  const newRows = rows.map((row) => [...row]);
  const actions: string[][] = newRows.map(() => []);
  const errors: ValidationError[] = [];
  const findings: Finding[] = [];
  const errorCol = headers.length;
  const variable = opts.productKind === 'variable';

  const skuSet = new Map<string, Cell[]>();
  const barcodeSet = new Map<string, Cell[]>();
  /** Pack SKUs and pack barcodes: not duplicate-checked here, but never reused. */
  const otherIds = new Set<string>();
  const missingSkus: Cell[] = [];
  const nameless: Cell[] = [];
  const missingPackSkus: { cell: Cell; pack: number }[] = [];
  const suppliers = new Set<string>();
  const subcategoryParents = new Map<string, string>();
  const subsubcategoryParents = new Map<string, string>();
  /** The level each category name was first seen at: Rewaa keeps a name at one level. */
  const categoryLevel = new Map<string, { level: number; name: string }>();

  const act = (r: number, c: number, rule: RuleId, text: string) => {
    actions[r].push(text);
    findings.push({ rowIndex: r, colIndex: c, rule });
  };

  const textColumns = opts.repairs ? barcodeTextColumns(newRows, mapping, opts.skipRows) : new Set<number>();

  for (let r = 0; r < newRows.length; r++) {
    if (opts.skipRows?.has(r)) continue;
    const row = newRows[r];
    const rowErrors: string[] = [];
    const fail = (c: number, rule: RuleId, text: string) => {
      rowErrors.push(text);
      findings.push({ rowIndex: r, colIndex: c, rule });
    };
    const getVal = (key: FieldKey): string => {
      const idxs = mapping[key];
      return idxs && idxs.length ? str(row[idxs[0]]) : '';
    };

    const supplierVal = getVal('supplier');
    if (supplierVal) suppliers.add(supplierVal);

    for (const field of FIELDS) {
      for (const cIdx of mapping[field.key] || []) {
        const val = row[cIdx];
        const header = headers[cIdx];
        let strVal = str(val);

        if (field.key === 'name') {
          if (!strVal) {
            // The user's rule: a row with a SKU and a retail price above 0 is a
            // product — it goes up as "منتج بدون اسم – <SKU>" and is listed in the
            // report. Without them there is nothing to go on: the row blocks.
            // Named after the row's FINAL SKU (repaired, de-duplicated), so it is
            // set once the SKUs are settled, below.
            const sku = identifierText(getVal('sku'));
            if (opts.repairs && sku && mapping.sku?.length && (parseLocaleNumber(getVal('retail_price')) ?? 0) > 0) nameless.push({ r, c: cIdx });
            else fail(cIdx, 'name-empty', `[${header}]: Empty Name`);
            continue;
          }
          if (hasLineBreak(strVal)) {
            strVal = removeLineBreaks(strVal);
            row[cIdx] = strVal;
            act(r, cIdx, 'name-line-break', `Removed Line Break (${field.label})`);
          }
          if ((variable || opts.variableRows?.has(r)) && hasHyphen(strVal)) {
            strVal = variableSafeName(strVal);
            row[cIdx] = strVal;
            act(r, cIdx, 'name-hyphen-variable', `Replaced Hyphen (${field.label})`);
          }
        } else if (field.type === 'id') {
          const isPack = field.key.startsWith('pack_');
          if (isLostScientificText(val)) {
            fail(cIdx, 'id-lost-scientific', `[${header}]: Scientific notation (digits lost)`);
            continue;
          }
          const text = identifierText(val);
          if (typeof val === 'number' && String(val) !== text) {
            act(r, cIdx, 'id-normalized', `Fixed Scientific Notation/Trim Space (${field.label})`);
          } else if (typeof val === 'string' && text !== val.trim()) {
            act(r, cIdx, 'id-normalized', `Converted Arabic Digits (${field.label})`);
          }
          if (val !== text && !(val === undefined || val === null)) row[cIdx] = text;
          strVal = text;

          if (!strVal) {
            if (field.key === 'sku') {
              // The auto-mapper can map a `Pack1 SKU` column to the SKU field;
              // an empty pack column is not a product without a SKU.
              if (!(header ?? '').toLowerCase().includes('pack')) missingSkus.push({ r, c: cIdx });
            } else if (isPack && field.key.endsWith('_sku')) {
              const pack = Number(field.key.split('_')[1]);
              if (getVal(`pack_${pack}_label` as FieldKey)) missingPackSkus.push({ cell: { r, c: cIdx }, pack });
            }
            continue;
          }

          const isBarcode = field.key === 'barcode' || (isPack && field.key.endsWith('_barcode'));
          // A column of words mapped as the barcode (a name or description column):
          // every word cell blocks, even plain words with no invalid character.
          if (opts.repairs && isBarcode && textColumns.has(cIdx) && HAS_ARABIC_WORD.test(strVal) && !repairIdentifierDetail(strVal)?.value) {
            fail(cIdx, 'barcode-text', `[${header}]: Words, not a barcode — check the column mapping`);
            continue;
          }
          const isSku = field.key === 'sku' || (isPack && field.key.endsWith('_sku'));
          // A barcode with Arabic in it is still checked with the old set: `منتج/1` is
          // words in the barcode column (it blocks), not a code with a slash.
          const arabicBarcode = isBarcode && /[؀-ۿ]/.test(strVal);
          const skuLike = isSku || (isBarcode && !arabicBarcode);
          // Brackets, a colon or a plus are accepted (the user's rule) — unless the value is
          // a clear code around them (`[6281036002389]`): then it is recovered as before.
          const slip = skuLike && !hasInvalidSkuChars(strVal) && !SKU_PLAIN.test(strVal) ? repairIdentifierDetail(strVal) : null;
          if (skuLike ? hasInvalidSkuChars(strVal) || slip?.value : hasInvalidIdChars(strVal)) {
            const repair = slip ?? repairIdentifierDetail(strVal);
            const fixed = repair?.value;
            if (opts.repairs && isBarcode && !fixed && isBarcodeText(strVal, getVal('name'))) {
              fail(cIdx, 'barcode-text', `[${header}]: Words, not a barcode — check the column mapping`);
              continue;
            }
            if (fixed && !opts.repairs) {
              fail(cIdx, 'id-invalid-chars', `[${header}]: Invalid characters (suggested: ${fixed})`);
            } else if (fixed) {
              row[cIdx] = fixed;
              strVal = fixed;
              if (repair.trimmed) act(r, cIdx, 'id-repaired-trimmed', `Recovered ${field.label} (removed "${repair.trimmed}")`);
              else act(r, cIdx, 'id-repaired', `Recovered ${field.label}`);
            } else if (opts.repairs && isBarcode && isKeyboardGarbage(strVal)) {
              row[cIdx] = '';
              act(r, cIdx, 'barcode-cleared', `Removed Unreadable ${field.label}`);
              continue;
            } else fail(cIdx, 'id-invalid-chars', `[${header}]: Invalid characters`);
          }
          // A dot or slash is fine in a simple product's SKU, not in a variable product's
          // (not asked when the SKU already failed for other characters).
          if (isSku && (variable || opts.variableRows?.has(r)) && /[./]/.test(strVal) && !hasInvalidSkuChars(strVal)) {
            strVal = variableSafeSku(strVal);
            row[cIdx] = strVal;
            act(r, cIdx, 'sku-variable-chars', `Replaced Dot/Slash (${field.label})`);
          }
          // Keyed by MEANING, not spelling: invisible marks are ignored; leading
          // zeros and visible punctuation still count (D7).
          const idKey = identifierKey(strVal);
          if (!idKey) continue;
          const groups = field.key === 'sku' ? skuSet : field.key === 'barcode' ? barcodeSet : null;
          if (groups) {
            if (!groups.has(idKey)) groups.set(idKey, []);
            groups.get(idKey)!.push({ r, c: cIdx });
          } else {
            otherIds.add(idKey);
          }
        } else if (field.type === 'number') {
          if (strVal === '') continue;
          let num = parseLocaleNumber(val);
          // A dash alone is how clients write "nothing" in a number cell.
          if (num === null && /^[-_–—]$/.test(strVal.trim())) {
            row[cIdx] = '';
            act(r, cIdx, 'number-format', `Fixed Number Format (${field.label})`);
            continue;
          }
          // Scientific notation stored as text. A tiny value (`1.2E-7`, a formula's
          // leftover) is 0; a huge one (`3.1E+22`) is not a real quantity or price
          // and keeps blocking.
          const sci = num === null && /^[-+]?\d+(\.\d+)?[eE][-+]?\d+$/.test(strVal.trim()) ? Number(strVal.trim()) : null;
          if (sci !== null && Number.isFinite(sci) && Math.abs(sci) < 1e9) num = Math.abs(sci) < 0.005 ? 0 : sci;
          if (num === null && PRICE_FIELDS.has(field.key)) {
            const t = strVal.trim();
            const from = PRICE_FROM.exec(t);
            const n = from ? parseLocaleNumber(from[1]) : null;
            if (opts.repairs && n !== null && n >= 0) {
              row[cIdx] = n;
              act(r, cIdx, 'price-from', `Took Starting Price (${field.label})`);
              continue;
            }
            if (!from && PRICE_RANGE.test(t)) {
              fail(cIdx, 'price-range', `[${header}]: A price range — a variable product`);
              continue;
            }
          }
          if (num === null) {
            // "5 حبة": flagged on its own and still blocks (the user's rule) — the
            // unit may mean a pack, so the number alone is not taken.
            if (/^[\d٠-٩.,٫٬]+\s*[A-Za-z\u0621-\u064A]+\.?$/.test(strVal.trim())) fail(cIdx, 'number-with-unit', `[${header}]: Number with a unit`);
            else fail(cIdx, 'number-invalid', `[${header}]: Not a number`);
            continue;
          }
          if (num < 0) {
            row[cIdx] = 0;
            act(r, cIdx, 'number-negative', `Fixed Negative Value (${field.label})`);
          } else if (typeof val !== 'number') {
            row[cIdx] = num;
            if (String(num) !== strVal) act(r, cIdx, 'number-format', `Fixed Number Format (${field.label})`);
          }
        } else if (field.type === 'boolean') {
          const status = normalizeBoolean(val);
          if (isBooleanX(val)) {
            if (opts.repairs) act(r, cIdx, 'boolean-x', `"x" in ${field.label}`);
            else fail(cIdx, 'boolean-invalid', `[${header}]: "x" — yes or no?`);
          } else if (status === 'Invalid') {
            fail(cIdx, 'boolean-invalid', `[${header}]: Invalid Boolean`);
          } else if (status === 'Empty') {
            row[cIdx] = '';
          } else if (row[cIdx] !== status) {
            row[cIdx] = status;
            act(r, cIdx, 'boolean-normalized', `Normalized Boolean (${field.label})`);
          }
        } else if (field.key === 'tax') {
          const tax = normalizeTax(val);
          if (tax === null) {
            fail(cIdx, 'tax-invalid', `[${header}]: Invalid Tax value (must be empty, 'S', or 'VATEX-SA-OOS')`);
          } else if (tax !== strVal) {
            row[cIdx] = tax;
            act(r, cIdx, 'tax-normalized', `Capitalized Tax value`);
          }
        }
      }
    }

    // A subcategory with no main category: each level moves up one (the user
    // decides; rejecting it brings the missing parent back, which blocks).
    if (opts.repairs && !getVal('category') && getVal('subcategory') && mapping.category?.length && mapping.subcategory?.length) {
      const sub = getVal('subcategory');
      const subSub = getVal('sub_subcategory');
      const catC = mapping.category[0];
      const subC = mapping.subcategory[0];
      const subSubC = mapping.sub_subcategory?.[0];
      row[catC] = sub;
      act(r, catC, 'category-promoted', 'Moved Subcategory Up (Category)');
      row[subC] = subSub;
      act(r, subC, 'category-promoted', 'Moved Subcategory Up (Subcategory)');
      if (subSubC !== undefined && subSub) {
        row[subSubC] = '';
        act(r, subSubC, 'category-promoted', 'Moved Subcategory Up (Sub-Subcategory)');
      }
    }

    // Category hierarchy.
    const origCat = getVal('category');
    const origSubCat = getVal('subcategory');
    const origSubSubCat = getVal('sub_subcategory');
    const catLow = origCat.toLowerCase();
    const subCatLow = origSubCat.toLowerCase();
    const subSubCatLow = origSubSubCat.toLowerCase();
    const catCol = mapping.subcategory?.[0] ?? mapping.category?.[0] ?? errorCol;

    if (origCat || origSubCat || origSubSubCat) {
      if (catLow && catLow === subCatLow) fail(catCol, 'category-same-name', `Category and Subcategory cannot have the same name ('${origCat}')`);
      if (subCatLow && subCatLow === subSubCatLow) fail(catCol, 'category-same-name', `Subcategory and Sub-Subcategory cannot have the same name ('${origSubCat}')`);
      if (catLow && catLow === subSubCatLow) fail(catCol, 'category-same-name', `Category and Sub-Subcategory cannot have the same name ('${origCat}')`);
      // The same name at another level in another row (e.g. a promoted subcategory
      // that is a subcategory elsewhere in the file).
      const LEVEL = ['Category', 'Subcategory', 'Sub-Subcategory'];
      [catLow, subCatLow, subSubCatLow].forEach((low, level, lows) => {
        if (!low || lows.indexOf(low) !== level) return; // a repeat in this row: checked above
        const seen = categoryLevel.get(low);
        if (!seen) categoryLevel.set(low, { level, name: [origCat, origSubCat, origSubSubCat][level] });
        else if (seen.level !== level) fail(catCol, 'category-same-name', `'${seen.name}' is already a ${LEVEL[seen.level]} in this file; it cannot also be a ${LEVEL[level]}`);
      });

      if (origSubCat) {
        if (!origCat) {
          fail(catCol, 'category-missing-parent', `Subcategory ('${origSubCat}') requires a main Category`);
        } else if (subcategoryParents.has(subCatLow)) {
          if (subcategoryParents.get(subCatLow)?.toLowerCase() !== catLow) {
            fail(catCol, 'category-parent-conflict', `Subcategory '${origSubCat}' was previously seen under Category '${subcategoryParents.get(subCatLow)}'. It cannot belong to '${origCat}'.`);
          }
        } else {
          subcategoryParents.set(subCatLow, origCat);
        }
      }

      if (origSubSubCat) {
        if (!origSubCat) {
          fail(catCol, 'category-missing-parent', `Sub-Subcategory ('${origSubSubCat}') requires a Subcategory`);
        } else if (subsubcategoryParents.has(subSubCatLow)) {
          if (subsubcategoryParents.get(subSubCatLow)?.toLowerCase() !== subCatLow) {
            fail(catCol, 'category-parent-conflict', `Sub-Subcategory '${origSubSubCat}' was previously seen under Subcategory '${subsubcategoryParents.get(subSubCatLow)}'. It cannot belong to '${origSubCat}'.`);
          }
        } else {
          subsubcategoryParents.set(subSubCatLow, origSubCat);
        }
      }
    }

    // Pack label and size come together.
    for (let i = 1; i <= 3; i++) {
      const labelVal = getVal(`pack_${i}_label` as FieldKey);
      const sizeVal = getVal(`pack_${i}_size` as FieldKey);
      if (Boolean(labelVal) !== Boolean(sizeVal)) {
        const col = mapping[`pack_${i}_label`]?.[0] ?? mapping[`pack_${i}_size`]?.[0] ?? errorCol;
        fail(col, 'pack-mismatch', `Pack ${i} Mismatch: Label and Size must both be present or empty.`);
      }
    }

    // Loss alert.
    const costValStr = getVal('cost');
    const retailValStr = getVal('retail_price');
    if (costValStr && retailValStr) {
      const loss = lossAlert(costValStr, retailValStr, opts);
      if (loss) fail(mapping.cost?.[0] ?? errorCol, 'loss-alert', `Loss Alert: Cost (${loss.cost.toFixed(2)}) > Retail (${loss.retail.toFixed(2)}) (VAT Corrected)`);
    }

    if (rowErrors.length > 0) {
      row[errorCol] = String(row[errorCol] || '') + rowErrors.join('; ');
      for (const msg of rowErrors) errors.push({ rowIndex: r, colIndex: errorCol, msg });
    }

    if (opts.onProgress && r % 500 === 0) await opts.onProgress(r / newRows.length);
  }

  // Every identifier already in the file. Nothing generated or suffixed below
  // may equal one of these, so a fix can never CREATE a duplicate.
  // Compared without case: the platform (and our upload matching) treats `rewaa-1`
  // and `Rewaa-1` as one SKU.
  const taken = new CaselessSet([...skuSet.keys(), ...barcodeSet.keys(), ...otherIds]);

  // Missing SKUs, generated only now that every real code is known.
  for (const cell of missingSkus) {
    const sku = nextFreeSuffix('Rewaa', taken);
    newRows[cell.r][cell.c] = sku;
    skuSet.set(sku, [cell]);
    act(cell.r, cell.c, 'sku-missing', `Generated Missing SKU`);
  }

  // The first occurrence keeps the SKU; each later one is renamed in its own cell.
  skuSet.forEach((cells, sku) => {
    cells.forEach((cell, i) => {
      if (i === 0) return;
      newRows[cell.r][cell.c] = nextFreeSuffix(sku, taken);
      if (!actions[cell.r].includes(`Resolved Duplicate SKU`)) act(cell.r, cell.c, 'sku-duplicate', `Resolved Duplicate SKU`);
    });
  });

  for (const cell of nameless) {
    newRows[cell.r][cell.c] = namelessName(identifierText(newRows[cell.r][mapping.sku![0]]));
    act(cell.r, cell.c, 'name-placeholder', `Empty Name — set to ${newRows[cell.r][cell.c]}`);
  }

  // Missing pack SKUs: `<product SKU>-P<n>`, after duplicates are resolved so
  // the product SKU is final.
  for (const { cell, pack } of missingPackSkus) {
    const productSku = mapping.sku?.length ? identifierText(newRows[cell.r][mapping.sku[0]]) : '';
    const base = productSku ? `${productSku}-P${pack}` : `Pack${pack}`;
    const sku = taken.has(base) || !productSku ? nextFreeSuffix(base, taken) : (taken.add(base), base);
    newRows[cell.r][cell.c] = sku;
    act(cell.r, cell.c, 'pack-sku-missing', `Generated Missing Pack ${pack} SKU`);
  }

  // Barcodes: a duplicate keeps its first holder; a barcode equal to a SKU is
  // renamed everywhere, because the SKU claims the code.
  for (const fix of resolveBarcodes(barcodeSet, new Set(skuSet.keys()), taken)) {
    newRows[fix.at.r][fix.at.c] = fix.newValue;
    const dup = fix.reason === 'duplicate';
    const text = dup ? `Resolved Duplicate Barcode` : `Resolved Barcode = SKU`;
    if (!actions[fix.at.r].includes(text)) act(fix.at.r, fix.at.c, dup ? 'barcode-duplicate' : 'barcode-equals-sku', text);
  }

  return { rows: newRows, actions, errors, suppliers, findings };
}
