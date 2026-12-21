/**
 * Phase 6 — manufactured products (a menu with recipes).
 *
 * Reads the client's recipe file, checks it, and plans the upload against the
 * account. Pure: no I/O. The platform calls live in services/rewaa/runRecipes.
 *
 * Two layouts are read:
 *   - wide: sheet "المنتج النهائي" — name | SKU | category | price | then pairs
 *     (raw material SKU, quantity); optional sheet "المواد الخام" — name |
 *     SKU | unit cost (ex. VAT) | … | category.
 *   - BOM:  one row per ingredient — Product SKU | Ingredient SKU | Quantity
 *     (+ product name, category, price, ingredient name, unit cost).
 *
 * User rules (2026-12-16):
 *   - a manufactured SKU already in the account: same ingredients with the same
 *     quantities → update its price and tax; any difference → leave it and
 *     list it in the report.
 *   - a raw material already in the account with another cost → leave it and
 *     list it in the report.
 */
import { identifierText, parseLocaleNumber } from './numbers';
import { arPlural, arExisting, arMade } from './plural';

const rawCount = (k: number) => arPlural(k, { zero: 'ولا مادة خام', one: 'مادة خام واحدة', two: 'مادتين خام', few: '{n} مواد خام', many: '{n} مادة خام' });

export type RecipeFormat = 'wide' | 'bom';

export interface Ingredient { sku: string; qty: number | null }
export interface RecipeProduct {
  /** Row in the sheet (1-based, as Excel shows it). */
  row: number;
  name: string;
  sku: string;
  category: string;
  price: number | null;
  ing: Ingredient[];
}
export interface RawMaterial { row: number; name: string; sku: string; cost: number | null; category: string }
export interface RecipeFile {
  format: RecipeFormat;
  productSheet: string;
  rawSheet: string | null;
  products: RecipeProduct[];
  raws: RawMaterial[];
}

export interface SheetRows { name: string; rows: readonly (readonly unknown[])[] }

// --- Reading ---------------------------------------------------------------------

/** Lower case, no tashkeel/tatweel, one alef, ة→ه, ى→ي, single spaces. */
export function normHeader(v: unknown): string {
  return String(v ?? '')
    .toLowerCase()
    .replace(/[ً-ْـ]/g, '')
    .replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .replace(/[_\-–—]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const ING_SKU = /(رمز|الرمز التعريفي|كود|sku).*(ماده|مكون|خام)|(ماده|مكون|خام).*(رمز|كود|sku)|ingredient\s*(sku|code)|raw\s*(material)?\s*(sku|code)/;
const QTY = /مقدار|كميه|الكميه|qty|quantity|amount/;
const PRODUCT_SKU = /^(product|item|menu item)\s*(sku|code)|رمز المنتج|كود المنتج|الرمز التعريفي للمنتج/;
const NAME = /اسم|name/;
const SKU = /رمز|كود|sku|code/;
const CATEGORY = /فئه|تصنيف|category/;
const PRICE = /سعر البيع|سعر|price/;
const COST = /تكلفه|cost/;

const text = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const n = parseLocaleNumber(v);
  return n === null || Number.isNaN(n) ? null : n;
};

/** Header row (within the first 5) with at least two ingredient-SKU columns. */
function wideHeader(rows: SheetRows['rows']): { at: number; pairs: [number, number][] } | null {
  for (let at = 0; at < Math.min(5, rows.length); at++) {
    const h = (rows[at] ?? []).map(normHeader);
    const pairs: [number, number][] = [];
    h.forEach((c, i) => {
      if (!ING_SKU.test(c) || QTY.test(c)) return;
      const q = h.findIndex((x, j) => j > i && QTY.test(x));
      if (q === i + 1) pairs.push([i, q]);
    });
    if (pairs.length >= 2) return { at, pairs };
  }
  return null;
}

/** First column (not in `skip`) whose header matches. */
const col = (h: string[], re: RegExp, skip: ReadonlySet<number> = new Set()) => h.findIndex((c, i) => !skip.has(i) && re.test(c));

function readWide(s: SheetRows, hdr: { at: number; pairs: [number, number][] }): RecipeProduct[] {
  const h = (s.rows[hdr.at] ?? []).map(normHeader);
  const used = new Set(hdr.pairs.flat());
  const first = Math.min(...hdr.pairs.map((p) => p[0]));
  const pairArea = new Set(h.map((_, i) => i).filter((i) => i >= first));
  const skip = new Set([...used, ...pairArea]);
  // Header first; else the old tool's positions (A name, B SKU, C category, D price).
  const pick = (re: RegExp, pos: number) => { const i = col(h, re, skip); if (i >= 0) { skip.add(i); return i; } return pos < first ? pos : -1; };
  const iSku = pick(SKU, 1);
  const iName = pick(NAME, 0);
  const iCat = pick(CATEGORY, 2);
  const iPrice = pick(PRICE, 3);
  const out: RecipeProduct[] = [];
  for (let r = hdr.at + 1; r < s.rows.length; r++) {
    const row = s.rows[r] ?? [];
    const sku = identifierText(row[iSku]);
    const name = text(row[iName]);
    if (!sku && !name) continue;
    const ing: Ingredient[] = [];
    for (const [a, b] of hdr.pairs) {
      const is = identifierText(row[a]);
      if (is) ing.push({ sku: is, qty: num(row[b]) });
    }
    out.push({ row: r + 1, name, sku, category: iCat >= 0 ? text(row[iCat]) : '', price: iPrice >= 0 ? num(row[iPrice]) : null, ing });
  }
  return out;
}

function bomHeader(rows: SheetRows['rows']): { at: number; p: number; i: number; q: number; h: string[] } | null {
  for (let at = 0; at < Math.min(5, rows.length); at++) {
    const h = (rows[at] ?? []).map(normHeader);
    const p = col(h, PRODUCT_SKU);
    const i = h.findIndex((c, k) => k !== p && ING_SKU.test(c) && !QTY.test(c));
    const q = h.findIndex((c, k) => k !== i && QTY.test(c));
    if (p >= 0 && i >= 0 && q >= 0) return { at, p, i, q, h };
  }
  return null;
}

/** SKU → price from any other sheet that has a SKU and a price column. */
function pricesElsewhere(sheets: readonly SheetRows[], skip: string): Map<string, { price: number | null; category: string; name: string }> {
  const m = new Map<string, { price: number | null; category: string; name: string }>();
  for (const s of sheets) {
    if (s.name === skip) continue;
    for (let at = 0; at < Math.min(5, s.rows.length); at++) {
      const h = (s.rows[at] ?? []).map(normHeader);
      const iSku = col(h, SKU); const iPrice = col(h, PRICE);
      if (iSku < 0 || iPrice < 0) continue;
      const iCat = col(h, CATEGORY); const iName = col(h, NAME, new Set([iSku]));
      for (const row of s.rows.slice(at + 1)) {
        const sku = identifierText(row?.[iSku]);
        if (sku && !m.has(sku)) m.set(sku, { price: num(row?.[iPrice]), category: iCat >= 0 ? text(row?.[iCat]) : '', name: iName >= 0 ? text(row?.[iName]) : '' });
      }
      break;
    }
  }
  return m;
}

function readBom(s: SheetRows, hdr: NonNullable<ReturnType<typeof bomHeader>>, sheets: readonly SheetRows[]): { products: RecipeProduct[]; raws: RawMaterial[] } {
  const { h } = hdr;
  const skip = new Set([hdr.p, hdr.i, hdr.q]);
  const iName = h.findIndex((c, k) => !skip.has(k) && /product name|اسم المنتج|^name$|^الاسم$/.test(c));
  const iIngName = h.findIndex((c, k) => !skip.has(k) && k !== iName && /(ingredient|raw|ماده|مكون).*(name|اسم)|(name|اسم).*(ingredient|raw|ماده|مكون)/.test(c));
  const iCat = col(h, CATEGORY, skip);
  const iPrice = h.findIndex((c, k) => !skip.has(k) && PRICE.test(c) && !COST.test(c));
  const iCost = h.findIndex((c, k) => !skip.has(k) && /unit cost|تكلفه الوحده|^cost$|التكلفه/.test(c) && !/line|total|اجمالي/.test(c));
  const other = iPrice < 0 ? pricesElsewhere(sheets, s.name) : new Map();
  const products = new Map<string, RecipeProduct>();
  const raws = new Map<string, RawMaterial>();
  for (let r = hdr.at + 1; r < s.rows.length; r++) {
    const row = s.rows[r] ?? [];
    const sku = identifierText(row[hdr.p]);
    const is = identifierText(row[hdr.i]);
    if (!sku || !is) continue;
    let p = products.get(sku);
    if (!p) {
      const o = other.get(sku);
      p = { row: r + 1, name: text(row[iName]) || o?.name || '', sku, category: (iCat >= 0 ? text(row[iCat]) : '') || o?.category || '', price: iPrice >= 0 ? num(row[iPrice]) : (o?.price ?? null), ing: [] };
      products.set(sku, p);
    }
    p.ing.push({ sku: is, qty: num(row[hdr.q]) });
    if (!raws.has(is) && (iIngName >= 0 || iCost >= 0)) raws.set(is, { row: r + 1, name: iIngName >= 0 ? text(row[iIngName]) : '', sku: is, cost: iCost >= 0 ? num(row[iCost]) : null, category: '' });
  }
  return { products: [...products.values()], raws: [...raws.values()] };
}

function readRawSheet(s: SheetRows): RawMaterial[] {
  for (let at = 0; at < Math.min(5, s.rows.length); at++) {
    const h = (s.rows[at] ?? []).map(normHeader);
    const iSku = col(h, SKU);
    if (iSku < 0) continue;
    const iName = col(h, NAME, new Set([iSku]));
    const iCost = col(h, COST);
    const iCat = col(h, CATEGORY);
    if (iName < 0 && iCost < 0) continue;
    const out: RawMaterial[] = [];
    for (let r = at + 1; r < s.rows.length; r++) {
      const row = s.rows[r] ?? [];
      const sku = identifierText(row[iSku]);
      if (sku) out.push({ row: r + 1, name: iName >= 0 ? text(row[iName]) : '', sku, cost: iCost >= 0 ? num(row[iCost]) : null, category: iCat >= 0 ? text(row[iCat]) : '' });
    }
    return out;
  }
  return [];
}

const isRawSheet = (s: SheetRows) => /خام|raw/.test(normHeader(s.name)) || (s.rows.slice(0, 3).some((r) => (r ?? []).some((c) => /^اسم الماده الخام|raw material name/.test(normHeader(c)))));

/** The recipe file in these sheets, or null when there is none. */
export function detectRecipes(sheets: readonly SheetRows[]): RecipeFile | null {
  for (const s of sheets) {
    const wide = wideHeader(s.rows);
    if (!wide) continue;
    const products = readWide(s, wide);
    if (!products.length) continue;
    const rawS = sheets.find((x) => x !== s && isRawSheet(x)) ?? null;
    return { format: 'wide', productSheet: s.name, rawSheet: rawS?.name ?? null, products, raws: rawS ? readRawSheet(rawS) : [] };
  }
  for (const s of sheets) {
    const bom = bomHeader(s.rows);
    if (!bom) continue;
    const { products, raws } = readBom(s, bom, sheets);
    if (!products.length) continue;
    const rawS = sheets.find((x) => x !== s && isRawSheet(x)) ?? null;
    return { format: 'bom', productSheet: s.name, rawSheet: rawS?.name ?? null, products, raws: rawS ? readRawSheet(rawS) : raws };
  }
  return null;
}

// --- Fixes -----------------------------------------------------------------------

export interface RecipeFixes {
  /** `${productSku}#${ingredientIndex}` → quantity. */
  qty: Record<string, number>;
  /** Products whose repeated ingredients are merged (quantities added). */
  merge: string[];
  /** Give every product without a SKU a new one (MFG-0001 …, unique in the file). */
  genSku?: boolean;
}
export const NO_FIXES: RecipeFixes = { qty: {}, merge: [] };

/** The SKUs `genSku` gives, by row. */
export function generatedSkus(f: RecipeFile): Map<number, string> {
  const taken = new Set([...f.products.map((p) => key(p.sku)), ...f.raws.map((r) => key(r.sku))]);
  const out = new Map<number, string>();
  let n = 0;
  for (const p of f.products) {
    if (p.sku) continue;
    let s = '';
    do { n++; s = `MFG-${String(n).padStart(4, '0')}`; } while (taken.has(key(s)));
    taken.add(key(s));
    out.set(p.row, s);
  }
  return out;
}

export function applyFixes(f: RecipeFile, fx: RecipeFixes): RecipeFile {
  if (!Object.keys(fx.qty).length && !fx.merge.length && !fx.genSku) return f;
  const merge = new Set(fx.merge);
  const gen = fx.genSku ? generatedSkus(f) : new Map<number, string>();
  const products = f.products.map((p0) => {
    const p = gen.has(p0.row) ? { ...p0, sku: gen.get(p0.row)! } : p0;
    let ing = p.ing.map((x, i) => (`${p.sku}#${i}` in fx.qty ? { ...x, qty: fx.qty[`${p.sku}#${i}`] } : x));
    if (merge.has(p.sku)) {
      const m = new Map<string, Ingredient>();
      for (const x of ing) {
        const prev = m.get(x.sku);
        m.set(x.sku, prev ? { sku: x.sku, qty: prev.qty === null || x.qty === null ? null : round6(prev.qty + x.qty) } : { ...x });
      }
      ing = [...m.values()];
    }
    return { ...p, ing };
  });
  return { ...f, products };
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

// --- Checks ----------------------------------------------------------------------

export type IssueCode =
  | 'no-sku' | 'dup-sku' | 'no-name' | 'bad-price' | 'no-ing' | 'no-qty' | 'dup-ing' | 'sku-is-raw' | 'raw-missing'
  | 'no-category' | 'negative-margin' | 'raw-not-in-sheet' | 'raw-dup' | 'raw-no-cost';
export const BLOCKING: ReadonlySet<IssueCode> = new Set(['no-sku', 'dup-sku', 'no-name', 'bad-price', 'no-ing', 'no-qty', 'sku-is-raw', 'raw-missing']);

export interface RecipeIssue { code: IssueCode; sku: string; ing?: string; index?: number; cost?: number; price?: number }

export interface CheckedProduct extends RecipeProduct { cost: number | null; margin: number | null; issues: IssueCode[] }
export interface RecipeCheck {
  products: CheckedProduct[];
  issues: RecipeIssue[];
  blocked: boolean;
  counts: { products: number; raws: number; lines: number; categories: number; bad: number; warn: number };
}

/** What the account holds, once connected (SKU → cost). */
export type AccountCosts = ReadonlyMap<string, number | null>;

const key = (s: string) => s.trim().toLowerCase();

export function checkRecipes(f: RecipeFile, account?: AccountCosts): RecipeCheck {
  const issues: RecipeIssue[] = [];
  const raw = new Map<string, RawMaterial>();
  const rawSeen = new Set<string>();
  for (const r of f.raws) {
    if (rawSeen.has(key(r.sku))) { issues.push({ code: 'raw-dup', sku: r.sku }); continue; }
    rawSeen.add(key(r.sku));
    raw.set(key(r.sku), r);
    if (r.cost === null) issues.push({ code: 'raw-no-cost', sku: r.sku });
  }
  const accountKeys = account ? new Map([...account].map(([k, v]) => [key(k), v])) : null;
  const costOf = (s: string): number | null => raw.get(key(s))?.cost ?? accountKeys?.get(key(s)) ?? null;
  const seen = new Set<string>();
  const products = f.products.map((p): CheckedProduct => {
    const mine: IssueCode[] = [];
    const add = (i: RecipeIssue) => { issues.push(i); mine.push(i.code); };
    if (!p.sku) add({ code: 'no-sku', sku: `#${p.row}` });
    else if (seen.has(key(p.sku))) add({ code: 'dup-sku', sku: p.sku });
    if (p.sku) seen.add(key(p.sku));
    if (raw.has(key(p.sku))) add({ code: 'sku-is-raw', sku: p.sku });
    if (!p.name) add({ code: 'no-name', sku: p.sku });
    if (p.price === null || !(p.price >= 0)) add({ code: 'bad-price', sku: p.sku });
    if (!p.category) add({ code: 'no-category', sku: p.sku });
    if (!p.ing.length) add({ code: 'no-ing', sku: p.sku });
    const used = new Set<string>();
    let cost: number | null = 0;
    p.ing.forEach((x, index) => {
      if (!(x.qty !== null && x.qty > 0)) add({ code: 'no-qty', sku: p.sku, ing: x.sku, index });
      if (used.has(key(x.sku)) && !mine.includes('dup-ing')) add({ code: 'dup-ing', sku: p.sku, ing: x.sku });
      used.add(key(x.sku));
      const inFile = raw.has(key(x.sku));
      const inAccount = accountKeys?.has(key(x.sku)) ?? false;
      if (!inFile && !inAccount) {
        if (accountKeys) add({ code: 'raw-missing', sku: p.sku, ing: x.sku });
        else if (f.raws.length) add({ code: 'raw-not-in-sheet', sku: p.sku, ing: x.sku });
      }
      const c = costOf(x.sku);
      cost = cost === null || c === null || x.qty === null ? null : cost + c * x.qty;
    });
    if (!p.ing.length) cost = null;
    const margin = cost !== null && p.price !== null && p.price > 0 ? (p.price - cost) / p.price : null;
    if (margin !== null && margin < 0) add({ code: 'negative-margin', sku: p.sku, cost: cost ?? undefined, price: p.price ?? undefined });
    return { ...p, cost: cost === null ? null : round6(cost), margin, issues: mine };
  });
  const bad = issues.filter((i) => BLOCKING.has(i.code)).length;
  return {
    products, issues, blocked: bad > 0,
    counts: {
      products: f.products.length,
      raws: new Set(f.products.flatMap((p) => p.ing.map((x) => key(x.sku)))).size,
      lines: f.products.reduce((a, p) => a + p.ing.length, 0),
      categories: new Set(f.products.map((p) => p.category).filter(Boolean)).size,
      bad, warn: issues.length - bad,
    },
  };
}

// --- Plan against the account -------------------------------------------------------

export interface AccountVariant {
  id: number | string;
  productId?: number | string;
  sku: string;
  name: string;
  cost: number | null;
  sourcing?: string;
}
export interface Category { id: number | string; name: string }

/** Exact name, else the part before "|" when only one category matches. */
export function matchCategory(name: string, cats: readonly Category[]): Category | undefined {
  const n = normHeader(name);
  if (!n) return undefined;
  const exact = cats.find((c) => normHeader(c.name) === n);
  if (exact) return exact;
  const part = cats.filter((c) => normHeader(String(c.name).split('|')[0]) === n || normHeader(String(c.name).split('|')[1] ?? '') === n);
  return part.length === 1 ? part[0] : undefined;
}

export interface CostDiff { sku: string; name: string; fileCost: number; accountCost: number | null }
export interface RecipePlan {
  /** Raw materials used by a recipe, in the file, not in the account → created first. */
  newRaws: RawMaterial[];
  /** In the file and in the account with another cost → left as is, reported. */
  costDiffs: CostDiff[];
  /** Used by a recipe but neither in the account nor in the raw sheet → blocks. */
  missing: { sku: string; products: string[] }[];
  newCategories: string[];
  create: RecipeProduct[];
  /** SKU already in the account → its recipe is compared during the run. */
  existing: { product: RecipeProduct; variant: AccountVariant }[];
}

export function planRecipes(f: RecipeFile, account: readonly AccountVariant[], cats: readonly Category[]): RecipePlan {
  const acc = new Map(account.map((v) => [key(v.sku), v]));
  const raws = new Map(f.raws.map((r) => [key(r.sku), r]));
  const usedRaw = new Map<string, string[]>();
  for (const p of f.products) for (const x of p.ing) usedRaw.set(key(x.sku), [...(usedRaw.get(key(x.sku)) ?? []), p.sku]);
  const newRaws: RawMaterial[] = []; const costDiffs: CostDiff[] = []; const missing: RecipePlan['missing'] = [];
  const productSkus = new Set(f.products.map((p) => key(p.sku)));
  for (const [k, users] of usedRaw) {
    if (productSkus.has(k)) continue; // a recipe may use another of the file's products
    const a = acc.get(k); const r = raws.get(k);
    if (a) {
      if (r && r.cost !== null && (a.cost === null || Math.abs(a.cost - r.cost) > 0.0001)) costDiffs.push({ sku: r.sku, name: r.name || a.name, fileCost: r.cost, accountCost: a.cost });
    } else if (r) newRaws.push(r);
    else missing.push({ sku: f.products.flatMap((p) => p.ing).find((x) => key(x.sku) === k)?.sku ?? k, products: [...new Set(users)] });
  }
  // Raw sheet rows not used by any recipe but with a different cost are reported too.
  for (const r of f.raws) {
    const a = acc.get(key(r.sku));
    if (a && !usedRaw.has(key(r.sku)) && r.cost !== null && (a.cost === null || Math.abs(a.cost - r.cost) > 0.0001)) costDiffs.push({ sku: r.sku, name: r.name || a.name, fileCost: r.cost, accountCost: a.cost });
  }
  const newCategories = [...new Set(f.products.map((p) => p.category).filter((c) => c && !matchCategory(c, cats)))];
  const create: RecipeProduct[] = []; const existing: RecipePlan['existing'] = [];
  for (const p of f.products) {
    const a = acc.get(key(p.sku));
    if (a) existing.push({ product: p, variant: a }); else create.push(p);
  }
  return { newRaws, costDiffs, missing, newCategories, create, existing };
}

/** Same ingredients with the same quantities (order does not matter). */
export function sameRecipe(file: readonly Ingredient[], account: readonly { sku: string; qty: number }[]): { same: boolean; diffs: string[] } {
  const a = new Map(account.map((x) => [key(x.sku), x.qty]));
  const f = new Map<string, number>();
  for (const x of file) f.set(key(x.sku), (f.get(key(x.sku)) ?? 0) + (x.qty ?? 0));
  const diffs: string[] = [];
  for (const [k, q] of f) {
    const sku = file.find((x) => key(x.sku) === k)?.sku ?? k;
    if (!a.has(k)) diffs.push(`${sku}: ${q} / —`);
    else if (Math.abs((a.get(k) ?? 0) - q) > 1e-6) diffs.push(`${sku}: ${q} / ${a.get(k)}`);
  }
  for (const x of account) if (!f.has(key(x.sku))) diffs.push(`${x.sku}: — / ${x.qty}`);
  return { same: diffs.length === 0, diffs };
}

// --- Platform payloads -----------------------------------------------------------------

export interface PayloadCtx { taxId: number | string; locationIds: readonly (number | string)[]; categoryId?: number | string }

/** The body the platform's "new product" form sends for a manufactured product. */
export function manufacturedBody(p: RecipeProduct, ingredientIds: ReadonlyMap<string, number | string>, c: PayloadCtx): Record<string, unknown> {
  return {
    name: p.name, description: null, productType: 'simple', isWeighted: false, isDsm: false,
    ...(c.categoryId !== undefined ? { categoryId: c.categoryId } : {}),
    variants: [{
      sku: p.sku, barcode: null, name: p.name, type: 'child', isSellable: true, isPurchasable: false, isActive: true, isTaxable: true,
      weight: null, length: null, width: null, height: null,
      locations: c.locationIds.map((locationId) => ({ locationId, taxId: c.taxId, cost: 0, quantity: 0, retailPrice: p.price ?? 0, wholesalePrice: 0, nearOutOfStockThreshold: 0 })),
      modifierGroupIds: [], sourcing: 'produced', productionMode: 'make_to_order',
      ingredients: p.ing.map((x) => ({ ingredientVariantId: ingredientIds.get(key(x.sku)), quantity: x.qty, unit: 'piece', yieldPercentage: 100 })),
    }],
  };
}

/** A raw material: purchasable, not sold. */
export function rawBody(r: RawMaterial, c: PayloadCtx): Record<string, unknown> {
  return {
    name: r.name || r.sku, description: null, productType: 'simple', isWeighted: false, isDsm: false,
    ...(c.categoryId !== undefined ? { categoryId: c.categoryId } : {}),
    variants: [{
      sku: r.sku, barcode: null, name: r.name || r.sku, type: 'child', isSellable: false, isPurchasable: true, isActive: true, isTaxable: true,
      weight: null, length: null, width: null, height: null,
      locations: c.locationIds.map((locationId) => ({ locationId, taxId: c.taxId, cost: r.cost ?? 0, quantity: 0, retailPrice: 0, wholesalePrice: 0, nearOutOfStockThreshold: 0 })),
      modifierGroupIds: [], sourcing: 'purchased',
    }],
  };
}

export const skuKey = key;

// --- Result, note, report ---------------------------------------------------------------

export type RowState = 'created' | 'updated' | 'diff' | 'rejected' | 'dry' | 'pending';
export interface RecipeRow {
  sku: string;
  name: string;
  state: RowState;
  /** Platform message (rejected) or the recipe difference (diff). */
  message?: string;
  productId?: number | string;
}
export interface MatchProduct { sku: string; name: string; ok: boolean; reasons: string[]; platformName?: string; category?: string; price?: number | null; ingredients: number; platformIngredients: number }
export interface MatchLine { productSku: string; productName: string; sku: string; fileQty: number | null; platformQty: number | null; ok: boolean }
export interface MatchReport { products: MatchProduct[]; lines: MatchLine[]; ok: number; bad: number; lineOk: number; lineBad: number }

export interface RecipeResult {
  dry: boolean;
  when: Date;
  stopped: boolean;
  rawsCreated: number;
  rawsFailed: { sku: string; message: string }[];
  categoriesCreated: string[];
  rows: RecipeRow[];
  costDiffs: CostDiff[];
  match: MatchReport | null;
  problems: string[];
}

export const resultCounts = (r: RecipeResult) => ({
  created: r.rows.filter((x) => x.state === 'created').length,
  updated: r.rows.filter((x) => x.state === 'updated').length,
  diff: r.rows.filter((x) => x.state === 'diff').length,
  rejected: r.rows.filter((x) => x.state === 'rejected').length,
  dry: r.rows.filter((x) => x.state === 'dry').length,
});

/** Lines for the Zoho note (the phase 5 format: header, stamp, "👉 المطلوب", points). */
export function recipeNoteLines(r: RecipeResult): { todo: string[]; lines: string[] } {
  const c = resultCounts(r);
  const todo: string[] = [];
  if (c.rejected) todo.push(`رفضت المنصة ${arMade(c.rejected)} – التفاصيل في التقرير`);
  if (r.rawsFailed.length) todo.push(`${rawCount(r.rawsFailed.length)} ما انضافت – منتجاتها ما انرفعت`);
  if (c.diff) todo.push(`${arExisting(c.diff)} في الحساب بوصفة مختلفة – ما تغيّر، والفرق في التقرير`);
  if (r.costDiffs.length) todo.push(`${rawCount(r.costDiffs.length)} تكلفتها في الملف تختلف عن الحساب – ما تغيّرت، وهي في التقرير`);
  if (r.match && r.match.bad) todo.push(`المطابقة: ${arPlural(r.match.bad, { zero: 'ولا منتج فيه اختلاف', one: 'منتج واحد فيه اختلاف', two: 'منتجين فيهم اختلاف', few: '{n} منتجات فيها اختلاف', many: '{n} منتج فيه اختلاف' })} – في التقرير`);
  todo.push(...r.problems);
  const lines: string[] = [];
  if (r.dry) {
    lines.push(`🧪 كان سيتم إضافة ${arMade(r.rows.filter((x) => x.state === 'dry').length)} بالوصفات`);
    if (c.updated) lines.push(`🧪 كان سيتم تحديث سعر وضريبة ${arMade(c.updated)} في الحساب (نفس الوصفة)`);
  } else {
    if (r.rawsCreated) lines.push(`مواد خام جديدة: ${r.rawsCreated}`);
    if (r.categoriesCreated.length) lines.push(`فئات جديدة: ${r.categoriesCreated.join('، ')}`);
    lines.push(`منتجات مصنّعة بالوصفات: ${c.created} من ${c.created + c.rejected}`);
    if (c.updated) lines.push(`منتجات مصنّعة موجودة: ${c.updated} تحدّث سعرها وضريبتها (نفس الوصفة)`);
    if (r.match) lines.push(`المطابقة: ${arPlural(r.match.ok, { zero: 'ولا منتج مطابق', one: 'منتج واحد مطابق', two: 'منتجين مطابقين', few: '{n} منتجات مطابقة', many: '{n} منتج مطابق' })} من ${r.match.ok + r.match.bad} – مرفق تقرير المقارنة`);
  }
  if (r.stopped) lines.push('⏸ توقف الرفع قبل ما يخلص');
  return { todo, lines };
}

export function recipeNote(r: RecipeResult, stamp: string, opts: { flag?: boolean; mention?: string } = {}): string {
  const { todo, lines } = recipeNoteLines(r);
  const title = 'رفع المنتجات المصنّعة';
  const review = opts.flag ?? (todo.length > 0 || r.stopped);
  const head = r.dry ? `🧪 ${title} – تجربة فقط، لم يتم أي تغيير` : review ? `⚠️ ${title} – يحتاج مراجعة` : `✅ تم ${title}`;
  const out = [head, stamp, ''];
  if (!r.dry && review && opts.mention) out.push(`👉 ${opts.mention} يرجى المراجعة`, '');
  if (todo.length) out.push('👉 المطلوب:', ...todo.map((x) => '• ' + x), '');
  out.push(...lines.map((x) => '• ' + x));
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

type Cell = string | number | null;
/** The report's sheets (the old tool's 3 + the existing/rejected lists): name → rows. */
export function recipeReport(r: RecipeResult, client: string): { name: string; rows: Cell[][]; status?: number }[] {
  const c = resultCounts(r);
  const OK = 'مطابق', BAD = 'غير مطابق';
  const sheets: { name: string; rows: Cell[][]; status?: number }[] = [{
    name: 'الملخص', rows: [
      ['البند', 'النتيجة'], ['العميل', client], ['التاريخ', r.when.toISOString().slice(0, 10)], ['تجربة فقط', r.dry ? 'نعم' : 'لا'],
      ['منتجات مصنّعة جديدة', c.created + c.dry], ['منتجات موجودة تحدّث سعرها وضريبتها', c.updated], ['موجودة بوصفة مختلفة (ما تغيّرت)', c.diff],
      ['مرفوضة', c.rejected], ['مواد خام جديدة', r.rawsCreated], ['مواد خام تكلفتها مختلفة (ما تغيّرت)', r.costDiffs.length],
      ...(r.match ? [['منتجات مطابقة', r.match.ok], ['منتجات غير مطابقة', r.match.bad], ['سطور مكونات مطابقة', r.match.lineOk], ['سطور مكونات غير مطابقة', r.match.lineBad]] as Cell[][] : []),
    ],
  }];
  if (r.match) {
    sheets.push({ name: 'مقارنة المنتجات', status: 6, rows: [['SKU', 'الاسم (الملف)', 'الاسم (المنصة)', 'الفئة (المنصة)', 'عدد المكونات (الملف)', 'عدد المكونات (المنصة)', 'النتيجة', 'سبب الاختلاف'],
      ...r.match.products.map((m) => [m.sku, m.name, m.platformName ?? '', m.category ?? '', m.ingredients, m.platformIngredients, m.ok ? OK : BAD, m.reasons.join('، ')])] });
    sheets.push({ name: 'مقارنة المكونات', status: 5, rows: [['SKU المنتج', 'اسم المنتج', 'SKU المادة الخام', 'الكمية (الملف)', 'الكمية (المنصة)', 'النتيجة'],
      ...r.match.lines.map((l) => [l.productSku, l.productName, l.sku, l.fileQty, l.platformQty ?? 'غير موجود', l.ok ? OK : BAD])] });
  }
  const left = r.rows.filter((x) => x.state === 'diff' || x.state === 'rejected');
  if (left.length || r.costDiffs.length || r.rawsFailed.length) {
    sheets.push({ name: 'ما تغيّر', rows: [['النوع', 'SKU', 'الاسم', 'السبب'],
      ...left.map((x) => [x.state === 'diff' ? 'منتج موجود بوصفة مختلفة' : 'مرفوض', x.sku, x.name, x.message ?? '']),
      ...r.costDiffs.map((d) => ['مادة خام تكلفتها مختلفة', d.sku, d.name, `التكلفة: ${d.fileCost} في الملف، ${d.accountCost ?? '—'} في الحساب`]),
      ...r.rawsFailed.map((x) => ['مادة خام ما انضافت', x.sku, '', x.message])] });
  }
  return sheets;
}
