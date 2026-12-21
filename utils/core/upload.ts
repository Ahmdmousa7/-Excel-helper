/**
 * Phase 5 — the upload plan, the result and the Zoho note.
 *
 * Pure: no network, no DOM. The extension's platform / Zoho clients feed it
 * what they read (the account's products, the import results) and run what
 * it plans.
 *
 *   - `matchExisting`   — products in our files whose SKU is already in the account;
 *   - `existingReport`  — those products as a sheet to send to the client;
 *   - `planUpload`      — what is uploaded, in which order, and what is still
 *                         undecided (existing products, delete-all: no defaults,
 *                         the user is asked every time);
 *   - `withoutRows`     — a file minus the rows that must not be created;
 *   - `suggestFix`      — a plain-language fix for a platform rejection;
 *   - `zohoNote`        — the task note, in the Account Setup userscript's format;
 *   - `shouldFlag`      — whether the task gets a FLAG.
 */
import { identifierKey } from '../identifiers';
import { fieldColumn, type Cell, type FileKind, type OutputFile } from './output';
import { arPlural, arProducts, arRows, arExisting } from './plural';

// --- Existing products -------------------------------------------------------------

/** A product (or variant) already in the merchant's account. */
export interface AccountProduct {
  id?: string | number;
  sku: string;
  name: string;
  barcode?: string;
  price?: number | null;
  /** The product's tax code in the account (S / VATEX-SA-OOS). */
  taxType?: string;
  /** Other names that count as the same (a variant: its product name, its own name). */
  altNames?: string[];
}

export type ExistingDiff = 'name' | 'price' | 'barcode';

export interface ExistingMatch {
  sku: string;
  kind: FileKind;
  /** The row in the built file. */
  fileRow: number;
  fileName: string;
  accountName: string;
  filePrice: number | null;
  accountPrice: number | null;
  fileBarcode: string;
  accountBarcode: string;
  /** The tax code in our file (S / VATEX-SA-OOS), if any. */
  fileTax: string;
  /** The tax code in the account. */
  accountTax: string;
  accountId?: string | number;
  diffs: ExistingDiff[];
}

const text = (v: unknown): string => (v === null || v === undefined ? '' : String(v).trim());
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
};
/** SKUs are matched case-insensitively: a case-only difference is still reported, not uploaded twice. */
const skuKey = (v: unknown) => identifierKey(v).toLowerCase();
const sameName = (a: string, b: string) => a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase();

/** Products in our files whose SKU is already in the account. */
/**
 * Generated SKUs (`Rewaa-1`, `X-1`) only avoid the codes in the file. One that
 * a product in the account already uses would be taken for that product and
 * overwrite it, so it gets the next code free in both, in every file and
 * every cell that carries it (variants, packs, ingredient references).
 */
export function renumberGenerated(files: readonly OutputFile[], account: readonly AccountProduct[]): { files: OutputFile[]; renamed: number } {
  const inAccount = new Set(account.map((a) => skuKey(a.sku)).filter(Boolean));
  if (!inAccount.size) return { files: [...files], renamed: 0 };
  const bySku = new Map<string, AccountProduct>();
  for (const a of account) { const k = skuKey(a.sku); if (k && !bySku.has(k)) bySku.set(k, a); }
  // The same code under the same name is the same product (the file uploaded
  // before): it stays, and the existing-product decision handles it.
  const sameProduct = (sku: string, name: string) => {
    const hit = bySku.get(skuKey(sku));
    return !!hit && !!name && [hit.name, ...(hit.altNames ?? [])].some((x) => sameName(name, x));
  };
  // A product's own SKU columns (product, variant, packs) — not composite ingredient
  // references (`Product1 SKU`): those point at other products and follow them.
  const skuCols = (f: OutputFile) => {
    const cols = new Set(f.headers.map((h, i) => (/sku/i.test(h) && !/^product\s*\d+\s*sku$/i.test(h.trim()) ? i : -1)).filter((i) => i >= 0));
    const c = fieldColumn(f, 'sku');
    if (c !== undefined) cols.add(c);
    return cols;
  };
  // A new code must not be any code already used — SKU or barcode, in the account
  // or the file (the platform rejects a SKU that is another product's barcode).
  const barcodeCols = (f: OutputFile) => {
    const cols = new Set(f.headers.map((h, i) => (/barcode/i.test(h) ? i : -1)).filter((i) => i >= 0));
    const c = fieldColumn(f, 'barcode');
    if (c !== undefined) cols.add(c);
    return cols;
  };
  const taken = new Set(inAccount);
  for (const a of account) { const k = skuKey(a.barcode); if (k) taken.add(k); }
  for (const f of files) for (const c of [...skuCols(f), ...barcodeCols(f)]) for (const row of f.rows) { const k = skuKey(row[c]); if (k) taken.add(k); }
  const next = new Map<string, number>();
  const renamed = new Map<string, string>();
  const fresh = (old: string): string => {
    const base = old.replace(/-\d+$/, '') || 'Rewaa';
    for (let n = next.get(base) ?? 1; ; n++) {
      const candidate = `${base}-${n}`;
      if (!taken.has(skuKey(candidate))) { taken.add(skuKey(candidate)); next.set(base, n + 1); return candidate; }
    }
  };
  // Generated pack SKUs are the product's SKU + `-P<n>` (`Rewaa-1-P1`): they
  // follow their product, so they are set aside here and moved with it below.
  const packs = new Map<string, string>();
  for (const f of files) {
    const cName = fieldColumn(f, 'name');
    const cols = skuCols(f);
    f.rows.forEach((row, r) => {
      const gens = [...cols].filter((c) => f.marks[r]?.[c] === 'gen').map((c) => text(row[c])).filter(Boolean);
      for (const c of cols) {
        const v = text(row[c]);
        if (f.marks[r]?.[c] !== 'gen' || !v || renamed.has(v) || packs.has(v)) continue;
        const owner = /^(.+)-P\d+$/.exec(v)?.[1];
        if (owner && gens.includes(owner)) { packs.set(v, owner); continue; }
        if (!inAccount.has(skuKey(v))) continue;
        if (cName !== undefined && sameProduct(v, text(row[cName]))) continue;
        renamed.set(v, fresh(v));
      }
    });
  }
  const claim = (want: string): string => {
    for (let n = 0; ; n++) {
      const candidate = n ? `${want}-${n}` : want;
      if (!taken.has(skuKey(candidate))) { taken.add(skuKey(candidate)); return candidate; }
    }
  };
  for (const [v, owner] of packs) {
    if (renamed.has(owner)) renamed.set(v, claim(renamed.get(owner)! + v.slice(owner.length)));
    // The product kept its code (or is the same product uploaded again): its pack
    // stays with it — unless only the pack's code belongs to another product.
    else if (inAccount.has(skuKey(v)) && !inAccount.has(skuKey(owner))) renamed.set(v, fresh(v));
  }
  if (!renamed.size) return { files: [...files], renamed: 0 };
  const out = files.map((f) => ({
    ...f,
    rows: f.rows.map((row, r) => row.map((cell, c) => {
      if (f.marks[r]?.[c] !== 'gen') return cell;
      return renamed.get(text(cell)) ?? cell;
    })),
  }));
  return { files: out, renamed: renamed.size };
}

export function matchExisting(files: readonly OutputFile[], account: readonly AccountProduct[]): ExistingMatch[] {
  const bySku = new Map<string, AccountProduct>();
  for (const p of account) {
    const k = skuKey(p.sku);
    if (k && !bySku.has(k)) bySku.set(k, p);
  }
  const out: ExistingMatch[] = [];
  if (!bySku.size) return out;
  for (const f of files) {
    const cSku = fieldColumn(f, 'sku');
    if (cSku === undefined) continue;
    const cName = fieldColumn(f, 'name');
    const cPrice = fieldColumn(f, 'retail_price');
    const cBar = fieldColumn(f, 'barcode');
    const cTax = fieldColumn(f, 'tax');
    f.rows.forEach((row, r) => {
      const sku = text(row[cSku]);
      const hit = sku ? bySku.get(skuKey(sku)) : undefined;
      if (!hit) return;
      const fileName = cName === undefined ? '' : text(row[cName]);
      const filePrice = cPrice === undefined ? null : num(row[cPrice]);
      const fileBarcode = cBar === undefined ? '' : text(row[cBar]);
      const accountPrice = hit.price ?? null;
      const accountBarcode = text(hit.barcode);
      const diffs: ExistingDiff[] = [];
      if (fileName && ![hit.name, ...(hit.altNames ?? [])].some((x) => sameName(fileName, x))) diffs.push('name');
      // Half a halala: the platform keeps prices like 25.00000001, which are not a change.
      if (filePrice !== null && accountPrice !== null && Math.abs(filePrice - accountPrice) >= 0.005 - 1e-9) diffs.push('price'); // half a halala or more (float-safe)
      if (fileBarcode && accountBarcode && identifierKey(fileBarcode) !== identifierKey(accountBarcode)) diffs.push('barcode');
      out.push({
        sku, kind: f.kind, fileRow: r, fileName, accountName: hit.name, filePrice, accountPrice,
        fileBarcode, accountBarcode, fileTax: cTax === undefined ? '' : text(row[cTax]), accountTax: text(hit.taxType), accountId: hit.id, diffs,
      });
    });
  }
  return out;
}

const REPORT = {
  ar: {
    head: ['SKU', 'النوع', 'الاسم في ملف العميل', 'الاسم في الحساب', 'سعر البيع في الملف', 'سعر البيع في الحساب', 'الباركود في الملف', 'الباركود في الحساب', 'الفرق', 'وش صار'],
    kind: { simple: 'بسيط', variable: 'متعدد', composite: 'مركب' },
    diff: { name: 'الاسم', price: 'السعر', barcode: 'الباركود' },
    same: 'مطابق',
    action: { update: 'تم تحديثه', skip: 'ما تغيّر (موجود من قبل)', pending: 'بانتظار القرار' },
  },
  en: {
    head: ['SKU', 'Type', 'Name in client file', 'Name in account', 'Retail price in file', 'Retail price in account', 'Barcode in file', 'Barcode in account', 'Difference', 'What happened'],
    kind: { simple: 'Simple', variable: 'Variable', composite: 'Composite' },
    diff: { name: 'Name', price: 'Price', barcode: 'Barcode' },
    same: 'Same',
    action: { update: 'Updated', skip: 'Not changed (already there)', pending: 'Waiting for a decision' },
  },
} as const;

/** The existing products as rows for a sheet the client can read (header first). */
export function existingReport(matches: readonly ExistingMatch[], action: ExistingChoice | null, lang: 'ar' | 'en' = 'ar'): Cell[][] {
  const t = REPORT[lang];
  const what = t.action[action ?? 'pending'];
  return [
    [...t.head],
    ...matches.map((m) => [
      m.sku, t.kind[m.kind], m.fileName, m.accountName, m.filePrice, m.accountPrice, m.fileBarcode, m.accountBarcode,
      m.diffs.length ? m.diffs.map((d) => t.diff[d]).join('، ') : t.same, what,
    ]),
  ];
}

// --- The plan ------------------------------------------------------------------

export type ExistingChoice = 'update' | 'skip';

export interface UploadChoices {
  /** What to do with products whose SKU is already in the account. No default. */
  existing: ExistingChoice | null;
  /** Delete every product in the account before uploading. No default. */
  deleteAll: boolean | null;
}

export const NO_CHOICES: UploadChoices = { existing: null, deleteAll: null };

export type StepKind = 'tax' | 'delete' | FileKind | 'update';

export interface UploadStep {
  kind: StepKind;
  /** The file to import (simple / variable / composite). */
  file?: OutputFile;
  /** Rows to create (or products to update / delete). */
  count: number;
  /** Rows left out because they are already in the account. */
  leftOut: number;
}

export interface UploadPlan {
  steps: UploadStep[];
  /** Choices the user still has to make. */
  missing: ('existing' | 'deleteAll')[];
  /** Why the upload cannot start yet. */
  blockers: ('choices' | 'tax' | 'checks' | 'no-files')[];
  canStart: boolean;
  /** Products in the account that will be deleted. */
  deletes: number;
  /** Existing products that will be updated. */
  updates: ExistingMatch[];
}

export interface PlanInput {
  files: readonly OutputFile[];
  matches: readonly ExistingMatch[];
  /** How many products the account has now. */
  accountProducts: number;
  choices: UploadChoices;
  /** Tax settings to change on the platform (false: already right). */
  taxChange: boolean;
  /** Phase 3/4 decision: tax decided (not "ask the customer"). */
  taxReady: boolean;
  /** Phase 4's pre-upload check found a blocking problem. */
  checksBlocked: boolean;
}

/** A file without some of its rows (by row index in the file). */
export function withoutRows(f: OutputFile, drop: ReadonlySet<number>): OutputFile {
  if (!drop.size) return f;
  const keep = f.rows.map((_, i) => i).filter((i) => !drop.has(i));
  // A variable file: one product = several rows. Products are counted by their parent SKU / name.
  const products = f.kind === 'variable' ? Math.max(0, f.products - countVariableParents(f, drop)) : keep.length;
  return {
    ...f,
    rows: keep.map((i) => f.rows[i]),
    marks: keep.map((i) => f.marks[i] ?? []),
    source: keep.map((i) => f.source[i]),
    products,
  };
}

/** Variable products whose every row is dropped. */
function countVariableParents(f: OutputFile, drop: ReadonlySet<number>): number {
  const c = f.headers.indexOf('Product Name');
  if (c < 0) return 0;
  const rowsOf = new Map<string, number[]>();
  f.rows.forEach((row, i) => {
    const k = text(row[c]);
    rowsOf.set(k, [...(rowsOf.get(k) ?? []), i]);
  });
  let n = 0;
  for (const rows of rowsOf.values()) if (rows.every((i) => drop.has(i))) n++;
  return n;
}

export function planUpload(input: PlanInput): UploadPlan {
  const { files, matches, choices } = input;
  const wipe = choices.deleteAll === true;
  const missing: UploadPlan['missing'] = [];
  if (input.accountProducts > 0 && choices.deleteAll === null) missing.push('deleteAll');
  // After a delete-all nothing exists any more, so there is nothing to decide.
  if (matches.length && !wipe && choices.existing === null) missing.push('existing');

  const steps: UploadStep[] = [];
  if (input.taxChange) steps.push({ kind: 'tax', count: 0, leftOut: 0 });
  if (wipe && input.accountProducts > 0) steps.push({ kind: 'delete', count: input.accountProducts, leftOut: 0 });
  const dropOf = (f: OutputFile) => new Set(wipe ? [] : matches.filter((m) => m.kind === f.kind).map((m) => m.fileRow));
  for (const kind of ['simple', 'variable', 'composite'] as const) {
    const f = files.find((x) => x.kind === kind);
    if (!f) continue;
    const drop = dropOf(f);
    const file = withoutRows(f, drop);
    if (file.rows.length) steps.push({ kind, file, count: file.rows.length, leftOut: drop.size });
  }
  const updates = !wipe && choices.existing === 'update' ? [...matches] : [];
  if (updates.length) steps.push({ kind: 'update', count: updates.length, leftOut: 0 });

  const blockers: UploadPlan['blockers'] = [];
  if (missing.length) blockers.push('choices');
  if (!input.taxReady) blockers.push('tax');
  if (input.checksBlocked) blockers.push('checks');
  if (!steps.some((s) => s.kind !== 'tax')) blockers.push('no-files');
  return {
    steps, missing, blockers, canStart: blockers.length === 0,
    deletes: wipe ? input.accountProducts : 0, updates,
  };
}

// --- Rejections ----------------------------------------------------------------

export interface Rejection {
  kind: FileKind | 'update';
  /** The row in the uploaded file (1-based, as the platform reports it), if known. */
  row?: number;
  sku?: string;
  name?: string;
  /** The platform's message. */
  message: string;
}

/**
 * The rejections the tool knows from the start ("built-in" rules, phase 7 lists
 * them next to the learned ones). `fix` is what the re-upload pre-fills:
 * clear the field's cell, or clean the number. `existing`: the product is
 * already there — never re-uploaded.
 */
export interface BuiltinRule {
  id: string;
  re: RegExp;
  ar: string;
  en: string;
  field?: string;
  fix?: 'clear' | 'number';
  existing?: boolean;
}

export const BUILTIN_RULES: readonly BuiltinRule[] = [
  { id: 'category-missing', re: /categor(y|ies).*(not\s*found|does\s*not\s*exist|invalid)/i, ar: 'التصنيف مو موجود في الحساب — أنشئه أو غيّره وأعد الرفع', en: 'The category is not in the account — create or change it, then upload again' },
  { id: 'barcode-exists', re: /barcode.*(already|exist|duplicate|used)/i, field: 'barcode', fix: 'clear', ar: 'الباركود موجود في الحساب لمنتج آخر — احذفه من الصف أو صحّحه', en: 'The barcode belongs to another product in the account — remove or correct it' },
  { id: 'sku-exists', re: /(sku.*(already|exist|duplicate|used|unique))|(product already exists)/i, existing: true, ar: 'الـ SKU موجود في الحساب — المنتج موجود من قبل', en: 'The SKU is already in the account — the product exists' },
  { id: 'ingredient-missing', re: /(product|ingredient|component).*not\s*found/i, ar: 'المكوّن مو في الحساب — ارفعه كمنتج بسيط أول', en: 'The ingredient is not in the account — upload it as a simple product first' },
  { id: 'tax-code', re: /tax/i, ar: 'رمز الضريبة غير صحيح — لازم S أو VATEX-SA-OOS', en: 'Invalid tax code — must be S or VATEX-SA-OOS' },
  { id: 'variable-hyphen', re: /name.*(hyphen|dash)/i, ar: 'اسم المنتج المتعدد فيه "-" — شيلها', en: 'The variable product name has a "-" — remove it' },
  { id: 'required-empty', re: /(required|missing|empty|must not be empty|is mandatory)/i, ar: 'حقل مطلوب فاضي — عبّه', en: 'A required field is empty — fill it in' },
  { id: 'price-number', re: /(retail|selling)?\s*price.*(number|numeric|decimal|invalid)/i, field: 'retail_price', fix: 'number', ar: 'سعر البيع مو رقم — الأداة تنظّفه (أرقام عربية، عملة، فواصل)', en: 'The retail price is not a number — the tool cleans it (Arabic digits, currency, separators)' },
  { id: 'bad-number', re: /(price|cost|quantity|number|numeric|decimal)/i, ar: 'قيمة رقمية غير صحيحة — صحّح الرقم', en: 'Invalid number — correct the value' },
  { id: 'template-mismatch', re: /does not match the rewaa import template/i, ar: 'الملف مو بقالب رواء اللي تقبله المنصة — بلّغ عنه (المفروض الأداة ترفع قالب Full)', en: 'The file is not in the template the platform accepts — report it (the tool should upload Full)' },
  { id: 'supplier-missing', re: /(supplier).*(not\s*found|exist)/i, field: 'supplier', fix: 'clear', ar: 'المورد مو موجود في الحساب — أنشئه أو امسحه من الصف', en: 'The supplier is not in the account — create it or clear the cell' },
];

/** The built-in rule for a message (skipping the ones turned off); undefined when none. */
export function builtinRule(message: string, off: ReadonlySet<string> = new Set()): BuiltinRule | undefined {
  // "supplier … not found" must not fall into the general "product … not found".
  const ordered = [...BUILTIN_RULES].sort((a, b) => (a.id === 'supplier-missing' ? -1 : b.id === 'supplier-missing' ? 1 : 0));
  return ordered.find((r) => !off.has(r.id) && r.re.test(message));
}

/** A plain-language fix for a platform rejection; undefined when unknown. */
export function suggestFix(message: string, lang: 'ar' | 'en' = 'ar'): string | undefined {
  return builtinRule(message)?.[lang];
}

// --- The result and the Zoho note ---------------------------------------------------

export type Outcome = 'ok' | 'flag' | 'error';

export interface UploadResult {
  outcome: Outcome;
  when: Date;
  /** Empty template rows the tool left out of the client's sheet (not products). */
  skippedRows?: number;
  /** Products uploaded as "منتج بدون اسم – SKU": the client must send their names. */
  nameless?: number;
  /** A dry run: everything read, nothing written. `dryLines` says what would have been done. */
  dry?: boolean;
  dryLines?: string[];
  /** Tax — absent when the tax step did not run. */
  tax?: {
    vat?: string;
    /** "already": settings were right; "set": changed now. */
    settings: 'set' | 'already';
    /** The VAT number was added to the platform now. */
    numberAdded?: boolean;
    /** Products set to OOS (no-tax accounts). */
    productTaxChanged?: number;
    /** Registered merchant: products the client marked "out of scope", and what they got. */
    explicitOos?: { count: number; as: 'oos' | 's' };
  };
  products?: {
    mode: 'delete' | 'keep' | 'new';
    before: number;
    /** Rows sent / products created. */
    fileRows: number;
    created: number;
    simple: number;
    variableProducts: number;
    variableRows: number;
    composite: number;
    updated: number;
    total: number | null;
    verify: boolean | null;
  };
  rejected: number;
  existing: { count: number; action: ExistingChoice | null };
  /** Problems the team must act on (each one line). */
  problems: string[];
  /** File names attached to the note. */
  attachments: string[];
  /** Phase 7: the re-upload of fixed rows and the rules learned in this upload. */
  learning?: { firstRejected: number; retried: number; retryOk: number; rules: string[] };
}

/** "16/12/2026 – 2:20 م" — Riyadh time, Western digits (as the CRM shows dates). */
export function arStamp(d: Date = new Date()): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Riyadh', day: '2-digit', month: '2-digit', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true,
  }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.day}/${p.month}/${p.year} – ${p.hour}:${p.minute} ${String(p.dayPeriod || '').toLowerCase().startsWith('p') ? 'م' : 'ص'}`;
}

const n = (x: number | null | undefined) => (x === null || x === undefined ? '—' : Number(x).toLocaleString('en-US'));

/** "إعداد الحساب (الضريبة + المنتجات)" / "رفع المنتجات" / "إعداد الضريبة". */
export function noteTitle(r: Pick<UploadResult, 'products' | 'tax'> & { existing?: UploadResult['existing'] }): string {
  // An update-only run (every file product already exists) is still a products run.
  const products = !!r.products || (!!r.existing?.count && r.existing.action === 'update');
  return products ? (r.tax ? 'إعداد الحساب (الضريبة + المنتجات)' : 'رفع المنتجات') : 'إعداد الضريبة';
}

export function shouldFlag(r: Pick<UploadResult, 'outcome' | 'rejected' | 'problems'> & { nameless?: number }): boolean {
  // Products went up without a name: someone must get the names from the client.
  return r.outcome !== 'ok' || r.rejected > 0 || r.problems.length > 0 || (r.nameless ?? 0) > 0;
}

/**
 * The note posted on the Zoho task — the Account Setup userscript's format
 * (header + stamp + "👉 المطلوب" + one line per point), with the rejected rows
 * and the existing products in "المطلوب" and the attachments listed.
 */
/** The attached list of products uploaded without a name. */
export const namelessFileName = (task: string) => `nameless-products-${task}.xlsx`;

/** A product the platform created under the placeholder name. */
export interface NamelessItem { sku?: string; productName?: string; barcode?: string; retailPrice?: number | null }

/**
 * The attached list: each product uploaded as "منتج بدون اسم – SKU" with its row
 * in the client's Excel (`excelRowOf`, keyed by that name — it carries the SKU, so
 * it is unique and survives a renumbered code).
 */
export function namelessSheet(items: readonly NamelessItem[], excelRowOf: Readonly<Record<string, number>> = {}, lang: 'ar' | 'en' = 'ar'): Cell[][] {
  const head = lang === 'ar' ? ['صف Excel', 'SKU', 'الاسم الحالي', 'الباركود', 'سعر البيع', 'الاسم الصحيح (من العميل)'] : ['Excel row', 'SKU', 'Current name', 'Barcode', 'Retail price', 'Correct name (from the client)'];
  return [head, ...items.map((v) => [excelRowOf[v.productName ?? ''] ?? null, v.sku ?? '', v.productName ?? '', v.barcode ?? '', v.retailPrice ?? null, ''])];
}
const namelessLine = (k: number, listed: boolean) => `${arProducts(k)} بدون اسم – تحتاج الاسم من العميل${listed ? ' (القائمة في الملف المرفق)' : ''}`;

const skippedLine = (k: number) => `تم تجاهل ${arPlural(k, { zero: 'ولا صف', one: 'صف فاضي واحد', two: 'صفّين فاضيين', few: '{n} صفوف فاضية', many: '{n} صف فاضي' })} من القالب (ما فيه اسم ولا SKU ولا باركود ولا خيار)`;

export function zohoNote(r: UploadResult, opts: { flag?: boolean; mention?: string } = {}): string {
  const P = r.products;
  const what = noteTitle(r);
  const review = opts.flag ?? shouldFlag(r);
  if (r.dry) {
    // The userscript's dry-run note: header, stamp, then one 🧪 line per step.
    const out = [`🧪 ${what} – تجربة فقط، لم يتم أي تغيير`, arStamp(r.when), ''];
    const asks = [...r.problems];
    if (r.nameless) asks.push(namelessLine(r.nameless, false));
    if (asks.length) out.push('👉 المطلوب:', ...asks.map((x) => '• ' + x), '');
    out.push(...(r.dryLines ?? []).map((x) => '• ' + x));
    if (r.skippedRows) out.push('• ' + skippedLine(r.skippedRows));
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  const head = r.outcome === 'error' ? `❌ ${what} – لم يكتمل` : review ? `⚠️ ${what} – يحتاج مراجعة` : `✅ تم ${what}`;
  const out = [head, arStamp(r.when), ''];
  // The skipped template rows are part of what happened, with or without products.
  if (!P && r.skippedRows) out.push(skippedLine(r.skippedRows), '');
  // FLAG = "needs review" + the task owner mentioned (the userscript's way).
  if (review && opts.mention) out.push(`👉 ${opts.mention} يرجى المراجعة`, '');

  const todo = [...r.problems];
  if (r.rejected) todo.unshift(`${arRows(r.rejected)} رفضتها المنصة – مرفق ملف المرفوض مع السبب`);
  if (r.existing.count && P?.mode !== 'delete') {
    const did = r.existing.action === 'update' ? 'تم تحديثها' : r.existing.action === 'skip' ? 'ما تغيّرت' : 'بانتظار القرار';
    todo.push(`${arExisting(r.existing.count)} في الحساب من قبل – مرفق تقرير للعميل (${did})`);
  }
  if (r.nameless) todo.push(namelessLine(r.nameless, r.attachments.some((a) => a.startsWith('nameless-products-'))));
  if (todo.length) out.push('👉 المطلوب:', ...todo.map((x) => '• ' + x), '');

  if (r.tax) {
    const t = r.tax.vat ? `الضريبة: خاضع لضريبة القيمة المضافة – الرقم الضريبي ${r.tax.vat}` : 'الضريبة: غير خاضع للضريبة (ما فيه رقم ضريبي)';
    const bits: string[] = [];
    if (r.tax.numberAdded) bits.push('الرقم انضاف على المنصة');
    bits.push(r.tax.settings === 'set' ? 'تم ضبط الإعدادات' : 'الإعدادات مضبوطة من قبل');
    if (r.tax.productTaxChanged) bits.push(`تم تحويل ${arProducts(r.tax.productTaxChanged)} لغير خاضع للضريبة`);
    out.push(`${t} – ${bits.join('، ')} ✅`);
    const x = r.tax.explicitOos;
    if (x?.count) out.push(`• ${arProducts(x.count)} كتب عليها العميل "خارج النطاق" – ${x.as === 'oos' ? 'انرفعت خارج النطاق (حسب قرارك)' : 'انرفعت خاضعة S (التاجر مسجّل)'}`);
    out.push('');
  }

  if (P) {
    out.push(P.mode === 'delete' ? `تم حذف المنتجات الحالية قبل الرفع، وكان عددها ${n(P.before)}.`
      : P.mode === 'keep' ? `تمت الإضافة بدون حذف المنتجات الحالية، وكان عددها ${n(P.before)}.`
      : 'تم الرفع على حساب جديد (ما كان عليه منتجات).', '');
    out.push(`المنتجات اللي انرفعت: ${n(P.created)}${P.created !== P.fileRows ? ` من ${n(P.fileRows)}` : ''}`);
    if (P.simple) out.push(`• منتجات من نوع واحد: ${n(P.simple)}`);
    if (P.variableRows) out.push(`• منتجات متعددة (أحجام/خيارات): ${arProducts(P.variableProducts)} – ${arPlural(P.variableRows, { zero: 'ولا خيار', one: 'خيار واحد', two: 'خيارين', few: '{n} خيارات', many: '{n} خيار' })}`);
    if (P.composite) out.push(`• منتجات مركّبة: ${n(P.composite)}`);
    if (r.skippedRows) out.push(`• ${skippedLine(r.skippedRows)}`);
    if (P.updated) out.push(`• تحديث منتجات موجودة: ${n(P.updated)}`);
    if (P.total !== null) out.push('', `إجمالي المنتجات على المنصة: ${n(P.total)}`);
    if (P.verify !== null) out.push('', P.verify ? 'التحقق: العدد في المنصة مطابق للمرفوع ✅' : 'التحقق: فيه اختلافات – راجع المطلوب فوق');
  }
  const L = r.learning;
  if (L && (L.retried || L.rules.length)) {
    out.push('');
    if (L.retried) out.push(`• المرفوض أول مرة: ${n(L.firstRejected)} – انصلح وأعيد رفعه ${n(L.retried)} (نجح ${n(L.retryOk)})`);
    for (const rule of L.rules) out.push(`• قاعدة جديدة: ${rule}`);
  }
  if (r.attachments.length) out.push('', 'المرفقات:', ...r.attachments.map((a) => '• ' + a));
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
