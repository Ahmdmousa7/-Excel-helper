/**
 * Phase 6 — creates the manufactured products on the platform, one request per
 * product (the same request the platform's "new product" form sends), then
 * reads each one back and compares it with the file.
 *
 * Order: new raw materials → new categories → existing SKUs (recipe compared:
 * same → price + tax updated; different → left, reported) → new products →
 * match report. A dry run only reads.
 */
import {
  manufacturedBody, matchCategory, normHeader, rawBody, sameRecipe, skuKey,
  type Category, type MatchLine, type MatchProduct, type MatchReport, type RecipePlan, type RecipeProduct, type RecipeResult, type RecipeRow,
} from '../../utils/core/recipes';
import type { Platform } from './platform';
import type { StepState } from './runUpload';

export type RecipeStep = 'raws' | 'categories' | 'existing' | 'create' | 'verify';
export interface RecipeEvent { step: RecipeStep; state: StepState; done?: number; total?: number; message?: string }

type Api = Pick<Platform, 'createProduct' | 'createCategory' | 'product' | 'bulkUpdate'>;

export interface RecipeRunInput {
  platform: Api;
  plan: RecipePlan;
  categories: readonly Category[];
  /** Account variants: SKU (lower case) → variant id — the ingredients. */
  variantIds: ReadonlyMap<string, number | string>;
  taxId: number | string;
  taxCode: string;
  locationIds: readonly (number | string)[];
  dry: boolean;
  /** Create only the first N new products (a test run). */
  limit?: number;
  onEvent?: (e: RecipeEvent) => void;
  onRow?: (r: RecipeRow) => void;
  shouldStop?: () => boolean;
}

export interface RecipeRunOutput {
  result: RecipeResult;
  /** Ids learned in the run (new raws, new categories) — a re-run uses them. */
  variantIds: Map<string, number | string>;
  categories: Category[];
}

const msg = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 300);
const round2 = (n: number) => Math.round(n * 100) / 100;

export async function runRecipes(i: RecipeRunInput): Promise<RecipeRunOutput> {
  const ev = (e: RecipeEvent) => i.onEvent?.(e);
  const ids = new Map(i.variantIds);
  const cats = [...i.categories];
  const rows: RecipeRow[] = [];
  const push = (r: RecipeRow) => { rows.push(r); i.onRow?.(r); };
  const result: RecipeResult = { dry: i.dry, when: new Date(), stopped: false, rawsCreated: 0, rawsFailed: [], categoriesCreated: [], rows, costDiffs: i.plan.costDiffs, match: null, problems: [] };
  const created: { p: RecipeProduct; productId: number | string }[] = [];
  const toCreate = i.limit && i.limit > 0 ? i.plan.create.slice(0, i.limit) : i.plan.create;

  // 1. Raw materials the recipes need (only those the products to create use).
  const needed = new Set(toCreate.flatMap((p) => p.ing.map((x) => skuKey(x.sku))));
  const raws = i.plan.newRaws.filter((r) => needed.has(skuKey(r.sku)));
  ev({ step: 'raws', state: raws.length ? 'run' : 'skip', done: 0, total: raws.length });
  if (!i.dry) {
    for (const [n, r] of raws.entries()) {
      try {
        const res = await i.platform.createProduct(rawBody(r, { taxId: i.taxId, locationIds: i.locationIds }));
        ids.set(skuKey(r.sku), res.variantId);
        result.rawsCreated++;
      } catch (e) { result.rawsFailed.push({ sku: r.sku, message: msg(e) }); }
      ev({ step: 'raws', state: 'run', done: n + 1, total: raws.length });
    }
  }
  if (raws.length) ev({ step: 'raws', state: result.rawsFailed.length ? 'warn' : 'done', done: raws.length, total: raws.length });

  // 2. Categories.
  const newCats = [...new Set(toCreate.map((p) => p.category).filter((c) => c && !matchCategory(c, cats)))];
  ev({ step: 'categories', state: newCats.length ? 'run' : 'skip', done: 0, total: newCats.length });
  if (!i.dry) {
    for (const name of newCats) {
      try { cats.push(await i.platform.createCategory(name)); result.categoriesCreated.push(name); }
      catch (e) { result.problems.push(`الفئة "${name}" ما انضافت: ${msg(e)}`); }
    }
  }
  if (newCats.length) ev({ step: 'categories', state: newCats.length === result.categoriesCreated.length || i.dry ? 'done' : 'warn', done: newCats.length, total: newCats.length });

  // 3. Existing SKUs: compare the recipe.
  const ex = i.plan.existing;
  ev({ step: 'existing', state: ex.length ? 'run' : 'skip', done: 0, total: ex.length });
  const updates: { row: RecipeRow; variantId: number | string; price: number }[] = [];
  for (const [n, { product: p, variant: v }] of ex.entries()) {
    if (i.shouldStop?.()) { result.stopped = true; break; }
    try {
      if (v.sourcing && v.sourcing !== 'produced') {
        push({ sku: p.sku, name: p.name, state: 'diff', message: 'موجود في الحساب كمنتج غير مصنّع', productId: v.productId });
      } else {
        const d = await i.platform.product(v.productId ?? v.id);
        const pv = (d.variants ?? []).find((x) => skuKey(String(x.sku ?? '')) === skuKey(p.sku)) ?? d.variants?.[0];
        const cmp = sameRecipe(p.ing, (pv?.ingredients ?? []).map((x) => ({ sku: String(x.productSku ?? ''), qty: Number(x.quantity) })));
        if (cmp.same) {
          const row: RecipeRow = { sku: p.sku, name: p.name, state: i.dry ? 'updated' : 'pending', productId: v.productId ?? d.id };
          updates.push({ row, variantId: v.id, price: p.price ?? 0 });
        } else push({ sku: p.sku, name: p.name, state: 'diff', message: `المكونات (الملف / الحساب): ${cmp.diffs.join('، ')}`, productId: v.productId });
      }
    } catch (e) { push({ sku: p.sku, name: p.name, state: 'rejected', message: msg(e) }); }
    ev({ step: 'existing', state: 'run', done: n + 1, total: ex.length });
  }
  if (updates.length && !i.dry) {
    try {
      const res = await i.platform.bulkUpdate(updates.map((u) => ({ productVariantId: u.variantId, retailPrice: u.price, taxId: i.taxId })));
      const bad = new Map(res.errors.map((e) => [String(e.productVariantId), e.error]));
      for (const u of updates) push({ ...u.row, state: bad.has(String(u.variantId)) ? 'rejected' : 'updated', message: bad.get(String(u.variantId)) });
    } catch (e) { for (const u of updates) push({ ...u.row, state: 'rejected', message: msg(e) }); }
  } else for (const u of updates) push(u.row);
  if (ex.length) ev({ step: 'existing', state: 'done', done: ex.length, total: ex.length });

  // 4. New manufactured products.
  ev({ step: 'create', state: toCreate.length ? 'run' : 'skip', done: 0, total: toCreate.length });
  const failedRaws = new Set(result.rawsFailed.map((x) => skuKey(x.sku)));
  for (const [n, p] of toCreate.entries()) {
    if (result.stopped || i.shouldStop?.()) { result.stopped = true; break; }
    const missing = p.ing.filter((x) => !ids.has(skuKey(x.sku)) && !(i.dry && i.plan.newRaws.some((r) => skuKey(r.sku) === skuKey(x.sku))));
    if (missing.length) {
      push({ sku: p.sku, name: p.name, state: 'rejected', message: `مادة خام غير موجودة: ${missing.map((x) => x.sku).join('، ')}${missing.some((x) => failedRaws.has(skuKey(x.sku))) ? ' (ما انضافت)' : ''}` });
    } else if (i.dry) {
      push({ sku: p.sku, name: p.name, state: 'dry' });
    } else {
      try {
        const res = await i.platform.createProduct(manufacturedBody(p, ids, { taxId: i.taxId, locationIds: i.locationIds, categoryId: matchCategory(p.category, cats)?.id }));
        created.push({ p, productId: res.productId });
        push({ sku: p.sku, name: p.name, state: 'created', productId: res.productId });
      } catch (e) {
        const m = msg(e);
        push({ sku: p.sku, name: p.name, state: 'rejected', message: /unique/i.test(m) ? `الرمز موجود في الحساب (${m})` : m });
      }
    }
    ev({ step: 'create', state: 'run', done: n + 1, total: toCreate.length });
  }
  const rejected = rows.filter((r) => r.state === 'rejected').length;
  ev({ step: 'create', state: rejected ? 'warn' : 'done', done: toCreate.length, total: toCreate.length });

  // 5. Read back and compare.
  if (!i.dry) {
    const check = [...created, ...rows.filter((r) => r.state === 'updated').map((r) => ({ p: ex.find((x) => x.product.sku === r.sku)!.product, productId: r.productId!, updated: true }))];
    ev({ step: 'verify', state: check.length ? 'run' : 'skip', done: 0, total: check.length });
    if (check.length) {
      result.match = await matchProducts(i, check, (done) => ev({ step: 'verify', state: 'run', done, total: check.length }));
      ev({ step: 'verify', state: result.match.bad ? 'warn' : 'done', done: check.length, total: check.length });
    }
  } else ev({ step: 'verify', state: 'skip' });

  return { result, variantIds: ids, categories: cats };
}

/** Compares each product on the platform with the file. An updated (existing) product is checked only for what the run changed: price, tax, recipe. */
async function matchProducts(i: RecipeRunInput, list: { p: RecipeProduct; productId: number | string; updated?: boolean }[], onDone: (n: number) => void): Promise<MatchReport> {
  const products: MatchProduct[] = []; const lines: MatchLine[] = [];
  for (const [n, { p, productId, updated }] of list.entries()) {
    const reasons: string[] = [];
    let mp: MatchProduct = { sku: p.sku, name: p.name, ok: false, reasons, ingredients: p.ing.length, platformIngredients: 0 };
    try {
      const d = await i.platform.product(productId);
      const v = (d.variants ?? []).find((x) => skuKey(String(x.sku ?? '')) === skuKey(p.sku)) ?? d.variants?.[0];
      const loc = v?.locations?.[0];
      const got = (v?.ingredients ?? []).map((x) => ({ sku: String(x.productSku ?? ''), qty: Number(x.quantity) }));
      const cat = String(d.category?.name ?? '');
      if (!updated && normHeader(d.name) !== normHeader(p.name)) reasons.push('الاسم');
      if (!updated && p.category && !(normHeader(cat) === normHeader(p.category) || cat.split('|').some((x) => normHeader(x) === normHeader(p.category)))) reasons.push('الفئة');
      const price = loc?.retailPrice === undefined ? null : round2(Number(loc.retailPrice));
      if (price === null || Math.abs(price - (p.price ?? 0)) > 0.005) reasons.push('السعر');
      if (v?.sourcing !== 'produced') reasons.push('مصدر المنتج');
      if (i.taxCode && loc?.tax?.code && loc.tax.code !== i.taxCode) reasons.push('الضريبة');
      const byKey = new Map(got.map((x) => [skuKey(x.sku), x.qty]));
      for (const x of p.ing) {
        const q = byKey.get(skuKey(x.sku));
        const ok = q !== undefined && x.qty !== null && Math.abs(q - x.qty) < 1e-6;
        lines.push({ productSku: p.sku, productName: p.name, sku: x.sku, fileQty: x.qty, platformQty: q ?? null, ok });
      }
      for (const g of got) if (!p.ing.some((x) => skuKey(x.sku) === skuKey(g.sku))) lines.push({ productSku: p.sku, productName: p.name, sku: g.sku, fileQty: null, platformQty: g.qty, ok: false });
      if (!sameRecipe(p.ing, got).same) reasons.push('المكونات');
      mp = { ...mp, ok: reasons.length === 0, platformName: d.name, category: cat, price, platformIngredients: got.length };
    } catch (e) { reasons.push(`ما انقرأ من المنصة: ${msg(e)}`); }
    products.push(mp);
    onDone(n + 1);
  }
  const lineOk = lines.filter((l) => l.ok).length;
  return { products, lines, ok: products.filter((x) => x.ok).length, bad: products.filter((x) => !x.ok).length, lineOk, lineBad: lines.length - lineOk };
}
