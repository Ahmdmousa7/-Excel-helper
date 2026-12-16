import { describe, expect, it } from 'vitest';
import {
  applyFixes, checkRecipes, detectRecipes, generatedSkus, manufacturedBody, matchCategory, planRecipes, rawBody, sameRecipe,
  NO_FIXES, type RecipeFile, type SheetRows,
} from '../../../utils/core/recipes';

// Synthetic menu in the clients' wide layout (headers as the real files spell them).
const WIDE_HEAD = ['اسم المنتج المجمع', 'رمز المنتج المجمع', 'فئة المنتج', 'سعر البيع',
  'الرمز التعريفي للمادة الخام رقم 1 مطابق', 'مقدار الاستخدام من المادة 1',
  'الرمز التعريفي للمادة الخام رقم 2 مطابق', 'مقدار الاستخدام من المادة 2',
  'الرمز التعريفي للمادة الخام رقم3مطابق', 'مقدار الاستخدام من المادة3'];
const RAW_HEAD = ['اسم المادة الخام + اسم الوحدة المستخدمة', 'الرقم التعريفي للمنتج (SKU)', 'سعر التكلفة غير شامل الضريبة للوحدة', 'الكمية حسب الوحدة المستخدمة', 'الفئة', 'الضريبة'];

const wide = (rows: unknown[][], raws: unknown[][] = []): SheetRows[] => [
  { name: 'المواد الخام', rows: [RAW_HEAD, ...raws] },
  { name: 'المنتج النهائي', rows: [WIDE_HEAD, ...rows] },
];

const MENU = wide(
  [
    ['لاتيه حار', 'MNU-001', 'مشروبات ساخنة', 16, 'RM-001', 2, 'RM-004', 220, null, null],
    ['كيكة جزر', 'MNU-002', 'حلا', '14', 'RM-010', 20, 'RM-010', 10, 'RM-011', 1],
    ['موكا', 'MNU-003', 'مشروبات باردة', 19, 'RM-001', null, null, null, null, null],
    [null, null, null, null, null, null, null, null, null, null],
  ],
  [
    ['إسبريسو (شوت)', 'RM-001', 1.5, 1, 'خام', 'S'],
    ['حليب (مل)', 'RM-004', '0.01', 1, 'خام', 'S'],
    ['جزر (جم)', 'RM-010', 0.02, 1, 'خام', 'S'],
    ['علبة', 'RM-011', null, 1, 'خام', 'S'],
  ],
);

describe('detectRecipes', () => {
  it('reads the wide layout with its raw-material sheet', () => {
    const f = detectRecipes(MENU)!;
    expect(f.format).toBe('wide');
    expect(f.productSheet).toBe('المنتج النهائي');
    expect(f.rawSheet).toBe('المواد الخام');
    expect(f.products.map((p) => p.sku)).toEqual(['MNU-001', 'MNU-002', 'MNU-003']);
    expect(f.products[0]).toMatchObject({ row: 2, name: 'لاتيه حار', category: 'مشروبات ساخنة', price: 16, ing: [{ sku: 'RM-001', qty: 2 }, { sku: 'RM-004', qty: 220 }] });
    expect(f.products[1].price).toBe(14);
    expect(f.products[2].ing).toEqual([{ sku: 'RM-001', qty: null }]);
    expect(f.raws.map((r) => [r.sku, r.cost])).toEqual([['RM-001', 1.5], ['RM-004', 0.01], ['RM-010', 0.02], ['RM-011', null]]);
  });

  it('keeps a product without a SKU (flagged later)', () => {
    const f = detectRecipes(wide([['شاي', null, 'ساخن', 5, 'RM-001', 1, null, null, null, null]]))!;
    expect(f.products).toHaveLength(1);
    expect(f.products[0].sku).toBe('');
  });

  it('reads the BOM layout and takes prices from another sheet', () => {
    const f = detectRecipes([
      { name: 'Profit Analysis', rows: [['Product Name', 'SKU', 'Retail Price', 'Cost'], ['Latte', 'P1', 16, 4], ['Tea', 'P2', 5, 1]] },
      { name: 'Detailed BOM', rows: [['Product Name', 'Product SKU', 'Ingredient SKU', 'Ingredient Name', 'Quantity', 'Unit Cost', 'Line Cost'],
        ['Latte', 'P1', 'R1', 'Espresso', 2, 1.5, 3], ['Latte', 'P1', 'R2', 'Milk', 200, 0.01, 2], ['Tea', 'P2', 'R3', 'Tea bag', 1, 0.5, 0.5]] },
    ])!;
    expect(f.format).toBe('bom');
    expect(f.products.map((p) => [p.sku, p.name, p.price, p.ing.length])).toEqual([['P1', 'Latte', 16, 2], ['P2', 'Tea', 5, 1]]);
    expect(f.raws.map((r) => [r.sku, r.name, r.cost])).toEqual([['R1', 'Espresso', 1.5], ['R2', 'Milk', 0.01], ['R3', 'Tea bag', 0.5]]);
  });

  it('ignores ordinary product files and the Rewaa composite template', () => {
    expect(detectRecipes([{ name: 'Sheet1', rows: [['Name', 'SKU', 'Price'], ['A', '1', 2]] }])).toBeNull();
    expect(detectRecipes([{ name: 'Composite', rows: [['Product Name', 'Product SKU', 'Product 1 SKU', 'Product 1 Rate', 'Product 2 SKU', 'Product 2 Rate'], ['Box', 'B1', 'A', 1, 'B', 2]] }])).toBeNull();
  });
});

describe('checkRecipes', () => {
  const f = detectRecipes(MENU)!;
  it('flags missing quantities, repeated ingredients and raws without cost', () => {
    const c = checkRecipes(f);
    const codes = c.issues.map((i) => `${i.code}:${i.sku}${i.ing ? ':' + i.ing : ''}`);
    expect(codes).toContain('no-qty:MNU-003:RM-001');
    expect(codes).toContain('dup-ing:MNU-002:RM-010');
    expect(codes).toContain('raw-no-cost:RM-011');
    expect(c.blocked).toBe(true);
    expect(c.products[0].cost).toBeCloseTo(1.5 * 2 + 0.01 * 220);
    expect(c.products[0].margin).toBeCloseTo((16 - 5.2) / 16);
    expect(c.counts).toMatchObject({ products: 3, raws: 4, lines: 6, categories: 3 });
  });

  it('flags a negative margin and a SKU that is also a raw material', () => {
    const g: RecipeFile = { ...f, products: [{ row: 2, name: 'x', sku: 'RM-001', category: 'c', price: 1, ing: [{ sku: 'RM-004', qty: 500 }] }] };
    const codes = checkRecipes(g).issues.map((i) => i.code);
    expect(codes).toEqual(expect.arrayContaining(['sku-is-raw', 'negative-margin']));
  });

  it('marks an ingredient missing from the account only once connected', () => {
    const g: RecipeFile = { ...f, raws: [], products: [{ row: 2, name: 'x', sku: 'P', category: 'c', price: 9, ing: [{ sku: 'R9', qty: 1 }] }] };
    expect(checkRecipes(g).issues.map((i) => i.code)).toEqual([]);
    expect(checkRecipes(g, new Map([['OTHER', 1]])).issues.map((i) => i.code)).toEqual(['raw-missing']);
    const ok = checkRecipes(g, new Map([['r9', 2]]));
    expect(ok.issues).toEqual([]);
    expect(ok.products[0].cost).toBe(2);
  });
});

describe('applyFixes', () => {
  const f = detectRecipes(MENU)!;
  it('writes quantities and merges repeated ingredients', () => {
    const g = applyFixes(f, { qty: { 'MNU-003#0': 3 }, merge: ['MNU-002'] });
    expect(g.products[2].ing).toEqual([{ sku: 'RM-001', qty: 3 }]);
    expect(g.products[1].ing).toEqual([{ sku: 'RM-010', qty: 30 }, { sku: 'RM-011', qty: 1 }]);
    expect(checkRecipes(g).blocked).toBe(false);
    expect(applyFixes(f, NO_FIXES)).toBe(f);
  });
  it('generates unique SKUs for rows without one', () => {
    const g: RecipeFile = { ...f, products: [...f.products, { row: 9, name: 'y', sku: '', category: 'c', price: 1, ing: [] }, { row: 10, name: 'z', sku: '', category: 'c', price: 1, ing: [] }] };
    expect([...generatedSkus(g).values()]).toEqual(['MFG-0001', 'MFG-0002']);
    expect(applyFixes(g, { ...NO_FIXES, genSku: true }).products.slice(-2).map((p) => p.sku)).toEqual(['MFG-0001', 'MFG-0002']);
  });
});

describe('planRecipes', () => {
  const f = applyFixes(detectRecipes(MENU)!, { qty: { 'MNU-003#0': 3 }, merge: ['MNU-002'] });
  const account = [
    { id: 11, productId: 1, sku: 'rm-001', name: 'Espresso', cost: 1.5 },
    { id: 12, productId: 2, sku: 'RM-004', name: 'Milk', cost: 0.012 },
    { id: 13, productId: 3, sku: 'MNU-001', name: 'Latte', cost: 5, sourcing: 'produced' },
    { id: 14, productId: 4, sku: 'RM-777', name: 'Old', cost: 1 },
  ];
  const plan = planRecipes(f, account, [{ id: 5, name: 'حلا | Desserts' }, { id: 6, name: 'مشروبات ساخنة' }]);
  it('splits new raws, cost differences, new categories, creates and existing', () => {
    expect(plan.newRaws.map((r) => r.sku)).toEqual(['RM-010', 'RM-011']);
    expect(plan.costDiffs).toEqual([{ sku: 'RM-004', name: 'حليب (مل)', fileCost: 0.01, accountCost: 0.012 }]);
    expect(plan.missing).toEqual([]);
    expect(plan.newCategories).toEqual(['مشروبات باردة']);
    expect(plan.create.map((p) => p.sku)).toEqual(['MNU-002', 'MNU-003']);
    expect(plan.existing.map((x) => [x.product.sku, x.variant.id])).toEqual([['MNU-001', 13]]);
  });
  it('lists ingredients found nowhere', () => {
    const g: RecipeFile = { ...f, raws: [] };
    expect(planRecipes(g, account, []).missing.map((m) => [m.sku, m.products])).toEqual([['RM-010', ['MNU-002']], ['RM-011', ['MNU-002']]]);
  });
});

describe('matchCategory / sameRecipe', () => {
  it('matches a category by full name or by one side of "|"', () => {
    const cats = [{ id: 1, name: 'فطائر | Pies' }, { id: 2, name: 'Drinks' }];
    expect(matchCategory('فطائر', cats)?.id).toBe(1);
    expect(matchCategory('pies', cats)?.id).toBe(1);
    expect(matchCategory('drinks', cats)?.id).toBe(2);
    expect(matchCategory('حلا', cats)).toBeUndefined();
  });
  it('compares recipes regardless of order and case', () => {
    expect(sameRecipe([{ sku: 'A', qty: 2 }, { sku: 'b', qty: 1 }], [{ sku: 'B', qty: 1 }, { sku: 'a', qty: 2 }])).toEqual({ same: true, diffs: [] });
    expect(sameRecipe([{ sku: 'A', qty: 2 }], [{ sku: 'A', qty: 3 }, { sku: 'C', qty: 1 }]).diffs).toEqual(['A: 2 / 3', 'C: — / 1']);
  });
});

describe('payloads', () => {
  it('builds the manufactured body the platform form sends', () => {
    const b = manufacturedBody({ row: 2, name: 'لاتيه', sku: 'M1', category: 'x', price: 16, ing: [{ sku: 'RM-001', qty: 2 }] }, new Map([['rm-001', 77]]), { taxId: 2, locationIds: [1, 3], categoryId: 9 });
    expect(b).toMatchObject({ name: 'لاتيه', productType: 'simple', categoryId: 9 });
    const v = (b.variants as Record<string, unknown>[])[0];
    expect(v).toMatchObject({ sku: 'M1', sourcing: 'produced', productionMode: 'make_to_order', isSellable: true, isPurchasable: false, ingredients: [{ ingredientVariantId: 77, quantity: 2, unit: 'piece', yieldPercentage: 100 }] });
    expect((v.locations as unknown[]).length).toBe(2);
    expect((v.locations as Record<string, unknown>[])[0]).toMatchObject({ locationId: 1, taxId: 2, retailPrice: 16 });
  });
  it('builds a purchasable raw material', () => {
    const v = (rawBody({ row: 2, name: 'حليب', sku: 'R1', cost: 0.5, category: '' }, { taxId: 1, locationIds: [1] }).variants as Record<string, unknown>[])[0];
    expect(v).toMatchObject({ sku: 'R1', sourcing: 'purchased', isSellable: false, isPurchasable: true });
    expect((v.locations as Record<string, unknown>[])[0]).toMatchObject({ cost: 0.5 });
  });
});
