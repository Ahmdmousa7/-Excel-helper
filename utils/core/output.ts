/**
 * Phase 4 — the Rewaa files.
 *
 * From the checked rows (phase 3), the product groups (phase 2) and the tax
 * codes, build one file per product kind, in Rewaa's own templates:
 *
 *   - simple products → Quick Import (15 columns, AR by default) unless the
 *     products need a column Quick does not have (packs, wholesale/online
 *     price, sellable/purchasable, brand, description, weighed/batch/serial)
 *     — then Full Import (45 columns);
 *   - variable products → Full Import, variable (there is no Quick for them);
 *   - composite products → the composite template (30 ingredient pairs).
 *
 * Nothing is invented: a blank stays blank (the importer applies its own
 * defaults). What the tool did write is marked per cell — `fix` (a phase 3
 * fix or the user's edit), `gen` (generated, or from a decision: SKU, tax,
 * variant name, option name, an ingredient SKU found by name).
 *
 * Pure: no workbook library here; `toSheetRows` gives the rows to write.
 */
import { identifierKey } from '../identifiers';
import { COMPOSITE_UPLOAD_HEADERS, COMPOSITE_UPLOAD_SPEC_ROW, SIMPLE_UPLOAD_HEADERS, SIMPLE_UPLOAD_SPEC_ROW, UPLOAD_SHEET_NAME } from '../rewaaUploadTemplates';
import { REWAA_VARIABLE_HEADERS } from '../ocrRewaaExport';
import type { ProductGroup } from './classify';
import { PER_BRANCH_PRICES, type BranchCols } from './branches';
import { QUICK_SIMPLE_AR_HEADERS, QUICK_SIMPLE_EN_HEADERS, type TemplateId } from './templates';
import { hasHyphen, hasLineBreak, variableSafeName } from './text';
import { isNamelessName } from './validate';

type FieldIndex = Readonly<Record<string, readonly number[] | undefined>>;
export type CellMark = 'fix' | 'gen';
export type Cell = string | number | null;

const QUICK_LEGEND = {
  ar: ['مطلوب *', '', 'إختياري', '', '', '', '', '', '', '', '', '', '', '', ''],
  en: ['Required *', '', 'Optional', '', '', '', '', '', '', '', '', '', '', '', ''],
};
export const QUICK_SHEET = { ar: 'AR - Product Upload', en: 'EN - Product Upload' };

/** The fields of the 15 Quick columns, in order. */
const QUICK_FIELDS = [
  'name', 'sku', 'barcode', 'category', 'subcategory', 'sub_subcategory', 'tax', 'retail_price',
  'stock_mgmt', 'qty', 'cost', 'buy_price', 'reorder_point', 'supplier', 'image_urls',
] as const;

/** Full simple / variable / composite header → field. */
const FULL_FIELDS: Readonly<Record<string, string>> = {
  'Product Name': 'name', 'Product SKU': 'sku', 'Barcode': 'barcode', 'Category': 'category', 'Supplier': 'supplier',
  'Brand': 'brand', 'Description': 'description', 'Image URLs': 'image_urls', 'Sellable': 'sellable', 'Purchasable': 'purchasable',
  'Enable stock management': 'stock_mgmt', 'Weighted': 'weighted', 'Tracked by batch': 'batch', 'Tracked by serial': 'serial',
  'Retail Price': 'retail_price', 'Wholesale Price': 'wholesale_price', 'Online Price': 'online_price', 'Cost': 'cost',
  'Buy Price': 'buy_price', 'Tax Code': 'tax', 'DEF Quantity': 'qty',
  // Per branch when the prices differ (see utils/core/branches.ts).
  'DEF Retail Price': 'retail_price', 'DEF Wholesale Price': 'wholesale_price', 'DEF Buy Price': 'buy_price', 'DEF Tax Code': 'tax',
  'Variant SKU': 'sku', 'Variant BARCODE': 'barcode', 'Variant DESCRIPTION': 'description',
  ...Object.fromEntries([1, 2, 3].flatMap((n) => [
    [`Pack${n} Label`, `pack${n}_label`], [`Pack${n} Size`, `pack${n}_size`], [`Pack${n} SKU`, `pack${n}_sku`],
    [`Pack${n} Barcode`, `pack${n}_barcode`], [`Pack${n} DEF Retail Price`, `pack${n}_price`], [`Pack${n} DEF Buy Price`, `pack${n}_buy_price`],
    [`Pack${n} Sellable`, `pack${n}_sellable`], [`Pack${n} Purchasable`, `pack${n}_purchasable`],
  ])),
  ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => i + 1).flatMap((n) => [
    [`Product${n} SKU`, `ingredient${n}_sku`], [`Product${n} Rate`, `ingredient${n}_rate`],
  ])),
};

// --- Quick or Full --------------------------------------------------------------

/** Why simple products need Full Import. */
export type FullReason = 'packs' | 'wholesale' | 'online' | 'sell-buy' | 'brand' | 'description' | 'tracking';

const FULL_ONLY: Readonly<Record<Exclude<FullReason, 'packs'>, readonly string[]>> = {
  wholesale: ['wholesale_price'],
  online: ['online_price'],
  'sell-buy': ['sellable', 'purchasable'],
  brand: ['brand'],
  description: ['description'],
  tracking: ['weighted', 'batch', 'serial'],
};

export interface SimpleAdvice {
  template: 'quick' | 'full';
  reasons: FullReason[];
}

export function adviseSimple(rows: readonly (readonly unknown[] | null)[], simpleRows: readonly number[], fields: FieldIndex, groups: readonly ProductGroup[]): SimpleAdvice {
  const reasons: FullReason[] = [];
  if (groups.some((g) => g.kind === 'packs' && g.rows.some((r) => rows[r]))) reasons.push('packs');
  for (const [reason, keys] of Object.entries(FULL_ONLY) as [FullReason, readonly string[]][]) {
    const used = keys.some((k) => fields[k]?.length && simpleRows.some((r) => !blank(rows[r]?.[fields[k]![0]])));
    if (used) reasons.push(reason);
  }
  return { template: reasons.length ? 'full' : 'quick', reasons };
}

// --- Files ------------------------------------------------------------------------

export type FileKind = 'simple' | 'variable' | 'composite';

export interface OutputFile {
  kind: FileKind;
  template: TemplateId;
  fileName: string;
  sheetName: string;
  headers: string[];
  /** Rows written above the headers (Quick's legend). */
  above: string[][];
  /** Rows written under the headers (Full's spec row). */
  below: string[][];
  rows: Cell[][];
  marks: (CellMark | undefined)[][];
  /** The sheet row each output row came from. */
  source: number[];
  /** Products: rows for simple/composite, parents for variable. */
  products: number;
  /** Ingredient SKUs found nowhere in the files (composite only). */
  missingIngredients: string[];
  /** Full simple: subcategories that its single Category column cannot carry. */
  droppedSubcategories: boolean;
}

export interface OutputInput {
  headers: readonly string[];
  fields: FieldIndex;
  /** The checked rows, by sheet row; `null` for a deleted row. */
  rows: readonly (readonly unknown[] | null)[];
  groups: readonly ProductGroup[];
  /** Tax code per sheet row, once the tax decision is made. */
  taxCodes?: readonly string[];
  /** `"row:col"` (sheet coordinates) → what the tool did to that cell. */
  marks?: ReadonlyMap<string, CellMark>;
  simpleTemplate?: 'auto' | 'quick' | 'full';
  lang?: 'ar' | 'en';
  /**
   * Branch names from the platform settings page, the main branch first.
   * Rewaa's `DEF` is a placeholder for the branch name: real import files say
   * `HQ Quantity`, `Pack1 HQ Retail Price`. Default `['DEF']`.
   */
  branches?: readonly string[];
  baseName?: string;
  /**
   * Products of the file's other sheets. A composite sheet's ingredients are
   * usually the raw-materials sheet next to it, so they are not "missing".
   */
  siblings?: readonly { sku: unknown; name: unknown }[];
  /** False: each branch has its own prices (`<branch> Retail Price` …). Default true. */
  samePrices?: boolean;
  /** A multi-branch merchant: the sheet column of each branch's quantity (and price). */
  branchCols?: BranchCols;
}

export interface Outputs {
  files: OutputFile[];
  advice: SimpleAdvice;
}

const blank = (v: unknown) => v === undefined || v === null || String(v).trim() === '';
const cellOf = (v: unknown): Cell => (blank(v) ? null : typeof v === 'number' ? v : String(v).trim());

const NAMES = {
  ar: { simple: 'بسيط', variable: 'متعدد', composite: 'مركب', option: 'الخيار' },
  en: { simple: 'simple', variable: 'variable', composite: 'composite', option: 'Option' },
};

export function safeFileBase(s: string): string {
  return s.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Rewaa';
}

export function buildOutputs(input: OutputInput): Outputs {
  const { fields, rows, groups } = input;
  const lang = input.lang ?? 'ar';
  const base = safeFileBase(input.baseName ?? 'Rewaa');
  const branches = input.branches?.filter(Boolean).length ? input.branches.filter(Boolean) : ['DEF'];
  const alive = (r: number) => rows[r] !== null && rows[r] !== undefined;
  // Rewaa's template: `Retail Price` … become `<branch> Retail Price` … when each branch has its prices.
  const perBranch = input.samePrices === false && branches.length > 1;
  const tpl = (h: readonly string[]) => (perBranch ? h.map((x) => ((PER_BRANCH_PRICES as readonly string[]).includes(x) ? `DEF ${x}` : x)) : [...h]);
  /** One sheet cell (a branch's own column). */
  const at = (r: number, c: number): [Cell, CellMark | undefined] => [cellOf(rows[r]?.[c]), input.marks?.get(`${r}:${c}`)];
  const cellFor = (c: BranchColumn) => branchCell(c, take, at, input.branchCols);

  // One-column templates (Quick, composite) and the main branch read the main branch's own
  // quantity / price column, not the leftmost one; a price falls back to the first branch's.
  const bc = input.branchCols;
  const col = (f: string): number | undefined => {
    if (bc && f === 'qty') return bc.qty[0];
    if (bc?.retail_price && f === 'retail_price') return bc.retail_price[0] ?? bc.retail_price.find((x) => x !== undefined);
    return fields[f]?.[0];
  };
  const raw = (r: number, f: string): unknown => {
    const c = col(f);
    return c === undefined ? undefined : rows[r]?.[c];
  };
  const markOf = (r: number, f: string): CellMark | undefined => {
    const c = col(f);
    return c === undefined ? undefined : input.marks?.get(`${r}:${c}`);
  };
  /** A variable product split into simple ones names a row whose own name is blank or shared. */
  const renamed = new Map(groups.filter((g) => g.kind === 'simple' && g.rename).map((g) => [g.rows[0], g.rename!]));
  /** A field's value and mark; tax comes from the decision. */
  const take = (r: number, f: string): [Cell, CellMark | undefined] => {
    if (f === 'name' && renamed.has(r)) {
      // A name the user fixed in phase 3 wins; the tool's "منتج بدون اسم – SKU" does not.
      const own = cellOf(raw(r, 'name'));
      if (markOf(r, 'name') === 'fix' && own !== null && !isNamelessName(own)) return [own, 'fix'];
      return [renamed.get(r)!, 'gen'];
    }
    if (f === 'tax') {
      const code = input.taxCodes?.[r];
      return code ? [code, 'gen'] : [cellOf(raw(r, 'tax')), markOf(r, 'tax')];
    }
    return [cellOf(raw(r, f)), markOf(r, f)];
  };

  const simpleRows = groups.filter((g) => g.kind === 'simple' || g.kind === 'packs').flatMap((g) => g.rows).filter(alive).sort((a, b) => a - b);
  const variableGroups = groups.filter((g) => g.kind === 'variable').map((g) => ({ g, rows: g.rows.filter(alive) })).filter((x) => x.rows.length);
  const compositeRows = groups.filter((g) => g.kind === 'composite').flatMap((g) => g.rows).filter(alive).sort((a, b) => a - b);

  const advice = adviseSimple(rows, simpleRows, fields, groups);
  const template = input.simpleTemplate && input.simpleTemplate !== 'auto' ? input.simpleTemplate : advice.template;
  const files: OutputFile[] = [];

  // --- Simple.
  if (simpleRows.length) {
    if (template === 'quick') {
      const out = rowsFor(simpleRows, QUICK_FIELDS.map((f) => (r: number) => {
        const [v, m] = take(r, f);
        // Quick's stock-tracking column is a ✅ / ❌ drop-down.
        return f === 'stock_mgmt' && v !== null ? [QUICK_CHECK[String(v).toLowerCase()] ?? v, m] : [v, m];
      }));
      files.push({
        kind: 'simple', template: lang === 'ar' ? 'quick-simple-ar' : 'quick-simple-en',
        fileName: `${base}_${NAMES[lang].simple}_Quick.xlsx`, sheetName: QUICK_SHEET[lang],
        headers: [...(lang === 'ar' ? QUICK_SIMPLE_AR_HEADERS : QUICK_SIMPLE_EN_HEADERS)],
        above: [QUICK_LEGEND[lang]], below: [], ...out, source: simpleRows, products: simpleRows.length,
        missingIngredients: [], droppedSubcategories: false,
      });
    } else {
      const cols = branchColumns(tpl(SIMPLE_UPLOAD_HEADERS), branches);
      const headers = cols.map((c) => c.header);
      const spec = cols.map((c) => SIMPLE_UPLOAD_SPEC_ROW[SIMPLE_UPLOAD_HEADERS.indexOf(c.source.replace(PRICE_DEF, '') as typeof SIMPLE_UPLOAD_HEADERS[number])] ?? '');
      const out = rowsFor(simpleRows, cols.map(cellFor));
      files.push({
        kind: 'simple', template: 'full-simple', fileName: `${base}_${NAMES[lang].simple}_Full.xlsx`, sheetName: UPLOAD_SHEET_NAME,
        headers, above: [], below: [spec], ...out, source: simpleRows, products: simpleRows.length, missingIngredients: [],
        droppedSubcategories: ['subcategory', 'sub_subcategory'].some((f) => simpleRows.some((r) => !blank(raw(r, f)))),
      });
    }
  }

  // --- Variable.
  if (variableGroups.length) {
    const cols = branchColumns(tpl(REWAA_VARIABLE_HEADERS), branches);
    const headers = cols.map((c) => c.header);
    const rowsOut: Cell[][] = [];
    const marks: (CellMark | undefined)[][] = [];
    const source: number[] = [];
    for (const { g, rows: live } of variableGroups) {
      const parent = variableSafeName(g.name);
      const category = live.map((r) => cellOf(raw(r, 'category'))).find((v) => v !== null) ?? null;
      for (const r of live) {
        // Index in the ORIGINAL group: the grouping's values are aligned to it.
        const { options, values } = variantOptions(g, r, g.rows.indexOf(r));
        const line: Cell[] = [];
        const mk: (CellMark | undefined)[] = [];
        for (const c of cols) {
          const h = c.source;
          let v: Cell = null;
          let m: CellMark | undefined;
          const opt = h.match(/^Option (\d)( Value)?$/);
          if (h === 'Product Name') { v = parent; m = parent !== cellOf(raw(r, 'name')) ? 'gen' : markOf(r, 'name'); }
          else if (h === 'Category') v = cellOf(raw(r, 'category')) ?? category;
          else if (opt) {
            const i = Number(opt[1]) - 1;
            if (opt[2]) v = cellOf(values[i]);
            else { v = cellOf(options[i]); m = v !== null && !optionFromColumn(i) ? 'gen' : undefined; }
          } else if (h === 'Variant Name') { v = variableSafeName([parent, ...values.filter((x) => !blank(x))].join(' | ')); m = 'gen'; }
          else [v, m] = cellFor(c)(r);
          line.push(v);
          mk.push(m);
        }
        rowsOut.push(line);
        marks.push(mk);
        source.push(r);
      }
    }
    files.push({
      kind: 'variable', template: 'full-variable', fileName: `${base}_${NAMES[lang].variable}.xlsx`, sheetName: UPLOAD_SHEET_NAME,
      headers, above: [], below: [], rows: rowsOut, marks, source, products: variableGroups.length, missingIngredients: [], droppedSubcategories: false,
    });
  }

  // --- Composite.
  if (compositeRows.length) {
    const headers = [...COMPOSITE_UPLOAD_HEADERS];
    const known = new Set<string>();
    const byName = new Map<string, string>();
    for (const f of files) {
      const skuCol = f.headers.findIndex((h) => /^(Product SKU|Variant SKU|الرمز التعريفي \(SKU\)|Product SKU\*)/.test(h));
      const packCols = f.headers.map((h, i) => (/^Pack\d SKU$/.test(h) ? i : -1)).filter((i) => i >= 0);
      const nameCol = 0;
      f.rows.forEach((line) => {
        for (const c of [skuCol, ...packCols]) if (c >= 0 && line[c] !== null) known.add(identifierKey(String(line[c])));
        if (skuCol >= 0 && line[skuCol] !== null && line[nameCol] !== null) byName.set(normName(String(line[nameCol])), String(line[skuCol]));
      });
    }
    for (const s of input.siblings ?? []) {
      const sku = cellOf(s.sku);
      if (sku === null) continue;
      known.add(identifierKey(String(sku)));
      const name = cellOf(s.name);
      if (name !== null && !byName.has(normName(String(name)))) byName.set(normName(String(name)), String(sku));
    }
    for (const r of compositeRows) {
      const sku = cellOf(raw(r, 'sku'));
      if (sku !== null) known.add(identifierKey(String(sku)));
      const name = cellOf(raw(r, 'name'));
      if (sku !== null && name !== null) byName.set(normName(String(name)), String(sku));
    }
    const missing = new Set<string>();
    const out = rowsFor(compositeRows, headers.map((h) => {
      const ing = h.match(/^Product(\d+) SKU$/);
      if (!ing) return fullCell(h, take);
      return (r: number): [Cell, CellMark | undefined] => {
        const [sku, m] = take(r, `ingredient${ing[1]}_sku`);
        if (sku !== null) {
          if (!known.has(identifierKey(String(sku)))) missing.add(String(sku));
          return [sku, m];
        }
        const name = cellOf(raw(r, `ingredient${ing[1]}_name`));
        if (name === null) return [null, undefined];
        const found = byName.get(normName(String(name)));
        if (found) return [found, 'gen'];
        missing.add(String(name));
        return [String(name), undefined];
      };
    }));
    files.push({
      kind: 'composite', template: 'composite', fileName: `${base}_${NAMES[lang].composite}.xlsx`, sheetName: UPLOAD_SHEET_NAME,
      headers, above: [], below: [[...COMPOSITE_UPLOAD_SPEC_ROW]], ...out, source: compositeRows, products: compositeRows.length,
      missingIngredients: [...missing], droppedSubcategories: false,
    });
  }

  return { files, advice };

  // --- helpers (hoisted) ---

  function optionFromColumn(i: number): boolean {
    return Boolean(col(`option${i + 1}_name`));
  }

  /** A variant's option names and values: option columns, else the grouping's, else the row name. */
  function variantOptions(g: ProductGroup, r: number, k: number): { options: unknown[]; values: unknown[] } {
    const fromCols = [1, 2, 3].map((n) => raw(r, `option${n}_value`));
    if (fromCols.some((v) => !blank(v))) {
      return { options: [1, 2, 3].map((n, i) => (blank(fromCols[i]) ? null : raw(r, `option${n}_name`) ?? g.options?.[i] ?? `${NAMES[lang].option} ${n}`)), values: fromCols };
    }
    if (g.options?.length && g.values?.[k]) return { options: g.options, values: g.values[k] };
    // A Salla option row: the row's own name is the value.
    return { options: [NAMES[lang].option], values: [raw(r, 'name')] };
  }
}

function rowsFor(source: readonly number[], getters: readonly ((r: number) => [Cell, CellMark | undefined])[]) {
  const rows: Cell[][] = [];
  const marks: (CellMark | undefined)[][] = [];
  for (const r of source) {
    const pairs = getters.map((g) => g(r));
    rows.push(pairs.map((p) => p[0]));
    marks.push(pairs.map((p) => p[1]));
  }
  return { rows, marks };
}

function fullCell(header: string, take: (r: number, f: string) => [Cell, CellMark | undefined]) {
  const field = FULL_FIELDS[header];
  if (field) return (r: number) => take(r, field);
  // `<branch> Quantity`: other branches start at 0 stock — left blank.
  return (): [Cell, CellMark | undefined] => [null, undefined];
}

const QUICK_CHECK: Readonly<Record<string, string>> = { yes: '✅', no: '❌' };

export interface BranchColumn {
  header: string;
  /** The template header it comes from (with `DEF`). */
  source: string;
  /** Index in the branch list; 0 is the main branch. */
  branch: number;
}

/**
 * The template's columns for these branches: every run of `DEF` columns
 * repeats once per branch, `DEF` replaced by the branch name — the order real
 * import files use (`Pack1 1 Retail Price`, `Pack1 1 Buy Price`, `Pack1 2 Retail Price`, …).
 */
export function branchColumns(template: readonly string[], branches: readonly string[]): BranchColumn[] {
  const names = branches.length ? branches : ['DEF'];
  const isDef = (h: string) => /\bDEF\b/.test(h);
  const out: BranchColumn[] = [];
  for (let i = 0; i < template.length;) {
    if (!isDef(template[i])) {
      out.push({ header: template[i], source: template[i], branch: 0 });
      i++;
      continue;
    }
    let j = i;
    while (j < template.length && isDef(template[j])) j++;
    names.forEach((b, bi) => {
      for (let k = i; k < j; k++) out.push({ header: template[k].replace(/\bDEF\b/, b), source: template[k], branch: bi });
    });
    i = j;
  }
  return out;
}

/**
 * A branch column's value: the main branch takes the client's; another branch
 * starts with no quantity and the main branch's pack prices.
 */
/** `DEF ` in front of a price column made per-branch. */
const PRICE_DEF = /^DEF (?=(?:Retail Price|Wholesale Price|Buy Price|Tax Code)$)/;

type CellPick = (r: number) => [Cell, CellMark | undefined];

function branchCell(c: BranchColumn, take: (r: number, f: string) => [Cell, CellMark | undefined], at?: (r: number, c: number) => [Cell, CellMark | undefined], bc?: BranchCols): CellPick {
  const field = FULL_FIELDS[c.source];
  // A multi-branch merchant: each branch's quantity is its own column; a branch with none starts at 0 (blank).
  if (bc && at && field === 'qty') {
    const own = bc.qty[c.branch];
    return own === undefined ? () => [null, undefined] : (r) => at(r, own);
  }
  // Prices per branch: the branch's own column, else the main branch's price — or, when the
  // main branch has no column, the first branch that has one. A copied price is marked 'gen'.
  if (bc?.retail_price && at && field === 'retail_price') {
    const own = bc.retail_price[c.branch];
    if (own !== undefined) return (r) => at(r, own);
    const from = bc.retail_price[0] ?? bc.retail_price.find((x) => x !== undefined);
    if (from !== undefined) return (r) => { const [v] = at(r, from); return [v, v === null ? undefined : 'gen']; };
  }
  if (c.branch === 0 || !field) return fullCell(c.source, take);
  if (field === 'qty') return () => [null, undefined];
  return (r: number): [Cell, CellMark | undefined] => {
    const [v] = take(r, field);
    return [v, v === null ? undefined : 'gen'];
  };
}

const normName = (s: string) => s.toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, ' ').trim();

/** Every row to write, top to bottom. */
export function toSheetRows(f: OutputFile): Cell[][] {
  return [...f.above, f.headers, ...f.below, ...f.rows];
}

/** The column of a field in a built file (Quick by position, Full / composite by header). */
export function fieldColumn(f: Pick<OutputFile, 'template' | 'headers'>, field: string): number | undefined {
  if (f.template.startsWith('quick')) {
    const i = (QUICK_FIELDS as readonly string[]).indexOf(field);
    return i < 0 ? undefined : i;
  }
  // Variable files: the variant SKU / barcode is the one that identifies a row.
  const prefer = field === 'sku' ? ['Variant SKU', 'Product SKU'] : field === 'barcode' ? ['Variant BARCODE', 'Barcode'] : [];
  for (const h of prefer) {
    const i = f.headers.indexOf(h);
    if (i >= 0) return i;
  }
  const i = f.headers.findIndex((h) => FULL_FIELDS[h] === field);
  if (i >= 0) return i;
  // Per-branch columns (`HQ Retail Price`, `HQ Quantity`): the first one is the main branch's.
  const j = f.headers.findIndex((h) => {
    const m = /^(?!Pack\d )(.+) (Retail Price|Wholesale Price|Buy Price|Tax Code|Quantity)$/.exec(h);
    return !!m && FULL_FIELDS[m[2] === 'Quantity' ? 'DEF Quantity' : m[2]] === field;
  });
  return j < 0 ? undefined : j;
}

// --- Checks across the files ------------------------------------------------------

export type CheckStatus = 'ok' | 'warn' | 'block';

export interface OutputCheck {
  id: 'required' | 'sku-unique' | 'barcode-unique' | 'variable-names' | 'ingredients' | 'existing' | 'tax' | 'phase3';
  status: CheckStatus;
  count: number;
  /** A few examples. */
  examples: string[];
}

const SKU_HEADERS = /^(Product SKU|Variant SKU|Pack\d SKU|Product SKU\*|الرمز التعريفي \(SKU\))/;
const BARCODE_HEADERS = /^(Barcode|Variant BARCODE|Pack\d Barcode|رقم الباركود|Barcode Number)$/;
const NAME_HEADERS = /^(Product Name|Variant Name|اسم المنتج)/;

export function checkOutputs(files: readonly OutputFile[], opts: { taxReady: boolean; phase3Blocking: number }): OutputCheck[] {
  const missing: string[] = [];
  const skus = new Map<string, number>();
  const barcodes = new Map<string, number>();
  const badNames: string[] = [];
  let checked = 0;
  for (const f of files) {
    const skuCols = f.headers.map((h, i) => (SKU_HEADERS.test(h) ? i : -1)).filter((i) => i >= 0);
    const mainSku = skuCols[0];
    const barcodeCols = f.headers.map((h, i) => (BARCODE_HEADERS.test(h) ? i : -1)).filter((i) => i >= 0);
    const nameCols = f.headers.map((h, i) => (NAME_HEADERS.test(h) ? i : -1)).filter((i) => i >= 0);
    f.rows.forEach((line) => {
      checked++;
      const name = line[0];
      if (name === null || line[mainSku] === null) missing.push(String(name ?? line[mainSku] ?? '?'));
      for (const c of skuCols) if (line[c] !== null) bump(skus, identifierKey(String(line[c])));
      for (const c of barcodeCols) if (line[c] !== null) bump(barcodes, identifierKey(String(line[c])));
      if (f.kind === 'variable') for (const c of nameCols) {
        const v = line[c];
        if (v !== null && (hasHyphen(String(v)) || hasLineBreak(String(v)))) badNames.push(String(v));
      }
    });
  }
  const dupSkus = [...skus].filter(([k, n]) => k && n > 1).map(([k]) => k);
  const dupBarcodes = [...barcodes].filter(([k, n]) => k && n > 1).map(([k]) => k);
  const ingredients = files.flatMap((f) => f.missingIngredients);
  const variants = files.filter((f) => f.kind === 'variable').reduce((n, f) => n + f.rows.length, 0);
  return [
    { id: 'required', status: missing.length ? 'block' : 'ok', count: missing.length ? missing.length : checked, examples: missing.slice(0, 3) },
    { id: 'sku-unique', status: dupSkus.length ? 'block' : 'ok', count: dupSkus.length, examples: dupSkus.slice(0, 3) },
    { id: 'barcode-unique', status: dupBarcodes.length ? 'block' : 'ok', count: dupBarcodes.length, examples: dupBarcodes.slice(0, 3) },
    { id: 'variable-names', status: badNames.length ? 'block' : 'ok', count: badNames.length ? badNames.length : variants, examples: badNames.slice(0, 3) },
    ...(files.some((f) => f.kind === 'composite') ? [{ id: 'ingredients' as const, status: (ingredients.length ? 'warn' : 'ok') as CheckStatus, count: ingredients.length, examples: ingredients.slice(0, 3) }] : []),
    { id: 'existing', status: 'warn', count: 0, examples: [] },
    { id: 'tax', status: opts.taxReady ? 'ok' : 'block', count: 0, examples: [] },
    ...(opts.phase3Blocking ? [{ id: 'phase3' as const, status: 'block' as CheckStatus, count: opts.phase3Blocking, examples: [] }] : []),
  ];
}

function bump(m: Map<string, number>, k: string) {
  m.set(k, (m.get(k) ?? 0) + 1);
}
