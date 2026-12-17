import { describe, expect, it } from 'vitest';
import { runRecipes, type RecipeEvent } from '../../../services/rewaa/runRecipes';
import { Platform, type ProductDetail } from '../../../services/rewaa/platform';
import { planRecipes, recipeNote, recipeReport, resultCounts, type RecipeFile } from '../../../utils/core/recipes';

// A fake platform holding products in memory — synthetic data only.
function fakeApi(opts: { failSku?: string; failRaw?: string } = {}) {
  let nextId = 100;
  const products = new Map<number | string, ProductDetail>();
  const bodies: Record<string, unknown>[] = [];
  const updates: unknown[] = [];
  const cats: string[] = [];
  const skuOf = new Map<number | string, string>();
  const catName = new Map<number | string, string>([[1, 'ساخن | Hot']]);
  const api = {
    createCategory: async (name: string) => { cats.push(name); const id = ++nextId; catName.set(id, name); return { id, name }; },
    createProduct: async (body: Record<string, unknown>) => {
      bodies.push(body);
      const v = (body.variants as Record<string, unknown>[])[0];
      if (v.sku === opts.failSku || v.sku === opts.failRaw) throw new Error('Something went wrong');
      const productId = ++nextId; const variantId = ++nextId;
      skuOf.set(variantId, String(v.sku));
      const ing = (v.ingredients as { ingredientVariantId: number; quantity: number }[] | undefined) ?? [];
      products.set(productId, {
        id: productId, name: String(body.name), category: body.categoryId ? { id: body.categoryId as number, name: catName.get(body.categoryId as number) ?? '?' } : null,
        variants: [{ id: variantId, sku: String(v.sku), sourcing: String(v.sourcing),
          ingredients: ing.map((x) => ({ productSku: skuOf.get(x.ingredientVariantId) ?? '?', quantity: x.quantity, unit: 'piece' })),
          locations: [{ locationId: 1, retailPrice: String((v.locations as { retailPrice: number }[])[0].retailPrice), tax: { code: 'S' } }] }],
      });
      return { productId, variantId };
    },
    product: async (id: number | string) => { const p = products.get(id); if (!p) throw new Error('not found'); return p; },
    bulkUpdate: async (rows: readonly Record<string, unknown>[]) => {
      updates.push(...rows);
      for (const r of rows) for (const p of products.values()) for (const v of p.variants ?? []) if (v.id === r.productVariantId) v.locations![0].retailPrice = String(r.retailPrice);
      return { ok: rows.length, errors: [] };
    },
  };
  return { api, products, bodies, updates, cats, skuOf };
}

const FILE: RecipeFile = {
  format: 'wide', productSheet: 'المنتج النهائي', rawSheet: 'المواد الخام',
  products: [
    { row: 2, name: 'لاتيه', sku: 'M1', category: 'ساخن', price: 16, ing: [{ sku: 'R1', qty: 2 }, { sku: 'R2', qty: 200 }] },
    { row: 3, name: 'شاي', sku: 'M2', category: 'ساخن', price: 5, ing: [{ sku: 'R3', qty: 1 }] },
    { row: 4, name: 'موكا', sku: 'M3', category: 'بارد', price: 19, ing: [{ sku: 'R1', qty: 1 }] },
    { row: 5, name: 'كابتشينو', sku: 'M4', category: 'ساخن', price: 15, ing: [{ sku: 'R1', qty: 2 }] },
  ],
  raws: [
    { row: 2, name: 'إسبريسو', sku: 'R1', cost: 1.5, category: '' },
    { row: 3, name: 'حليب', sku: 'R2', cost: 0.01, category: '' },
    { row: 4, name: 'شاي كيس', sku: 'R3', cost: 0.3, category: '' },
  ],
};

async function setup(opts: Parameters<typeof fakeApi>[0] = {}) {
  const f = fakeApi(opts);
  // The account already holds R1 (other cost), M4 (same recipe) and M3 (other recipe).
  const r1 = await f.api.createProduct({ name: 'R1', variants: [{ sku: 'R1', sourcing: 'purchased', locations: [{ retailPrice: 0 }] }] });
  const m4 = await f.api.createProduct({ name: 'كابتشينو', variants: [{ sku: 'M4', sourcing: 'produced', ingredients: [{ ingredientVariantId: r1.variantId, quantity: 2 }], locations: [{ retailPrice: 12 }] }] });
  const m3 = await f.api.createProduct({ name: 'موكا', variants: [{ sku: 'M3', sourcing: 'produced', ingredients: [{ ingredientVariantId: r1.variantId, quantity: 3 }], locations: [{ retailPrice: 19 }] }] });
  f.bodies.length = 0;
  const account = [
    { id: r1.variantId, productId: r1.productId, sku: 'R1', name: 'R1', cost: 1.2, sourcing: 'purchased' },
    { id: m4.variantId, productId: m4.productId, sku: 'M4', name: 'كابتشينو', cost: 3, sourcing: 'produced' },
    { id: m3.variantId, productId: m3.productId, sku: 'M3', name: 'موكا', cost: 3, sourcing: 'produced' },
  ];
  const plan = planRecipes(FILE, account, [{ id: 1, name: 'ساخن | Hot' }]);
  const variantIds = new Map(account.map((a) => [a.sku.toLowerCase(), a.id]));
  return { f, plan, variantIds };
}

describe('runRecipes', () => {
  it('creates raws, categories and products; updates the same recipe; leaves a different one', async () => {
    const { f, plan, variantIds } = await setup();
    expect(plan.costDiffs.map((d) => d.sku)).toEqual(['R1']);
    const events: RecipeEvent[] = [];
    const out = await runRecipes({ platform: f.api, plan, categories: [{ id: 1, name: 'ساخن | Hot' }], variantIds, taxId: 1, taxCode: 'S', locationIds: [1], dry: false, onEvent: (e) => events.push(e) });
    const r = out.result;
    expect(r.rawsCreated).toBe(2); // R2, R3 (R1 exists)
    expect(r.categoriesCreated).toEqual([]); // "بارد" is only used by M3, which exists
    expect(r.rows.map((x) => `${x.sku}:${x.state}`)).toEqual(['M3:diff', 'M4:updated', 'M1:created', 'M2:created']);
    expect(r.rows[0].message).toContain('R1: 1 / 3');
    expect(f.updates).toEqual([{ productVariantId: variantIds.get('m4'), retailPrice: 15, taxId: 1 }]);
    const m1 = f.bodies.find((b) => (b.variants as { sku: string }[])[0].sku === 'M1')!;
    expect(m1.categoryId).toBe(1);
    expect(r.match?.products.filter((m) => !m.ok).map((m) => `${m.sku}:${m.reasons}`)).toEqual([]);
    expect(r.match).toMatchObject({ ok: 3, bad: 0, lineBad: 0 }); // M1, M2 created + M4 updated
    expect(events.some((e) => e.step === 'verify' && e.state === 'done')).toBe(true);
    expect(r.costDiffs).toHaveLength(1);
  });

  it('a dry run only reads', async () => {
    const { f, plan, variantIds } = await setup();
    const out = await runRecipes({ platform: f.api, plan, categories: [], variantIds, taxId: 1, taxCode: 'S', locationIds: [1], dry: true });
    expect(f.bodies).toEqual([]);
    expect(f.updates).toEqual([]);
    expect(f.cats).toEqual([]);
    expect(resultCounts(out.result)).toMatchObject({ dry: 2, updated: 1, diff: 1 });
    expect(recipeNote(out.result, '16/12/2026 – 1:00 م')).toContain('🧪 رفع المنتجات المصنّعة – تجربة فقط');
  });

  it('a failed raw material rejects the products that use it; a rejected product does not stop the rest', async () => {
    const { f, plan, variantIds } = await setup({ failRaw: 'R3', failSku: 'M1' });
    const out = await runRecipes({ platform: f.api, plan, categories: [], variantIds, taxId: 1, taxCode: 'S', locationIds: [1], dry: false });
    const r = out.result;
    expect(r.rawsFailed.map((x) => x.sku)).toEqual(['R3']);
    expect(r.rows.find((x) => x.sku === 'M2')).toMatchObject({ state: 'rejected' });
    expect(r.rows.find((x) => x.sku === 'M2')!.message).toContain('R3');
    expect(r.rows.find((x) => x.sku === 'M1')).toMatchObject({ state: 'rejected', message: 'Something went wrong' });
    const note = recipeNote(r, 'stamp');
    expect(note).toContain('⚠️ رفع المنتجات المصنّعة – يحتاج مراجعة');
    expect(note).toContain('مادة خام واحدة ما انضافت');
    const sheets = recipeReport(r, 'client').map((s) => s.name);
    expect(sheets).toEqual(['الملخص', 'مقارنة المنتجات', 'مقارنة المكونات', 'ما تغيّر']);
  });

  it('limit creates only the first N new products; stop ends the run', async () => {
    const { f, plan, variantIds } = await setup();
    const one = await runRecipes({ platform: f.api, plan, categories: [], variantIds, taxId: 1, taxCode: 'S', locationIds: [1], dry: false, limit: 1 });
    expect(one.result.rows.filter((x) => x.state === 'created').map((x) => x.sku)).toEqual(['M1']);
    expect(one.result.rawsCreated).toBe(1); // only R2, which M1 needs
    const g = await setup();
    let n = 0;
    const stopped = await runRecipes({ platform: g.f.api, plan: g.plan, categories: [], variantIds: g.variantIds, taxId: 1, taxCode: 'S', locationIds: [1], dry: false, shouldStop: () => ++n > 1 });
    expect(stopped.result.stopped).toBe(true);
  });
});

describe('Platform (phase 6 calls)', () => {
  it('createProduct returns the product and variant ids; product() unwraps data', async () => {
    const calls: string[] = [];
    const f = (async (u: RequestInfo | URL, init?: RequestInit) => {
      calls.push(`${init?.method} ${String(u).replace('https://platform.rewaatech.com', '')}`);
      if (init?.method === 'POST' && String(u).endsWith('/categories')) return new Response(JSON.stringify({ data: { id: 5, name: 'x' } }), { status: 201 });
      if (init?.method === 'POST') return new Response(JSON.stringify({ data: { id: 9, variants: [{ id: 10 }] } }), { status: 201 });
      if (String(u).endsWith('/categories')) return new Response(JSON.stringify({ data: [{ id: 5, name: 'x' }] }));
      return new Response(JSON.stringify({ data: { id: 9, name: 'p', variants: [] } }));
    }) as typeof fetch;
    const p = new Platform('tok', f);
    expect(await p.createProduct({})).toEqual({ productId: 9, variantId: 10 });
    expect(await p.createCategory('x')).toEqual({ id: 5, name: 'x' });
    expect((await p.product(9)).name).toBe('p');
    expect(await p.categories()).toEqual([{ id: 5, name: 'x' }]);
    expect(calls).toEqual(['POST /api/inventory-service/products', 'POST /api/inventory-service/categories', 'GET /api/inventory-service/products/9', 'GET /api/inventory-service/categories']);
  });
});
