import { describe, expect, it } from 'vitest';
import { adviseSimple, branchColumns, buildOutputs, checkOutputs, toSheetRows, safeFileBase, QUICK_SHEET } from '../../../utils/core/output';
import { bySheetRow, cellMarks, finalRows, runChecks, NO_DECISIONS, cellKey } from '../../../utils/core/review';
import { classifyProducts } from '../../../utils/core/classify';
import { QUICK_SIMPLE_AR_HEADERS, QUICK_SIMPLE_EN_HEADERS } from '../../../utils/core/templates';
import { SIMPLE_UPLOAD_HEADERS, COMPOSITE_UPLOAD_HEADERS } from '../../../utils/rewaaUploadTemplates';
import { REWAA_VARIABLE_HEADERS } from '../../../utils/ocrRewaaExport';

// Synthetic data only.
const headers = ['الاسم', 'SKU', 'باركود', 'السعر', 'التكلفة', 'التصنيف', 'الفرعي'];
const fields = { name: [0], sku: [1], barcode: [2], retail_price: [3], cost: [4], category: [5], subcategory: [6] };
const sheet: unknown[][] = [
  ['شاي كرك', 'T-1', '6281000000017', 5, 2, 'مشروبات', 'ساخن'],
  ['برجر لحم - صغير', 'B-1', '', 22, 10, 'وجبات', 'برجر'],
  ['برجر لحم - كبير', 'B-2', '', 29, 12, 'وجبات', 'برجر'],
  ['كيك', '', '', 18, 6, 'حلا', 'كيك'],
];

async function prepare(rows = sheet, f: Record<string, number[]> = fields, h: string[] = headers) {
  const groups = classifyProducts(rows, f).groups;
  const variableRows = new Set(groups.filter((g) => g.kind === 'variable').flatMap((g) => g.rows));
  const run = await runChecks({ rows, headers: h, fields: f, variableRows });
  const fin = finalRows(run, h.length, NO_DECISIONS);
  return { groups, run, rows: bySheetRow(fin, rows.length), marks: cellMarks(run, NO_DECISIONS) };
}

describe('buildOutputs — simple', () => {
  it('Quick AR by default: legend, headers, one row per simple product', async () => {
    const p = await prepare();
    const { files, advice } = buildOutputs({ headers, fields, rows: p.rows, groups: p.groups, marks: p.marks, baseName: 'مطعم التجربة.xlsx' });
    expect(advice).toEqual({ template: 'quick', reasons: [] });
    const simple = files.find((f) => f.kind === 'simple')!;
    expect(simple.template).toBe('quick-simple-ar');
    expect(simple.sheetName).toBe(QUICK_SHEET.ar);
    expect(simple.fileName).toBe('مطعم التجربة_بسيط_Quick.xlsx');
    expect(simple.headers).toEqual([...QUICK_SIMPLE_AR_HEADERS]);
    expect(simple.rows.map((r) => r[0])).toEqual(['شاي كرك', 'كيك']);
    const sheetRows = toSheetRows(simple);
    expect(sheetRows[0][0]).toBe('مطلوب *');
    expect(sheetRows[1]).toEqual([...QUICK_SIMPLE_AR_HEADERS]);
    // A generated SKU is marked; blanks stay blank.
    expect(simple.rows[1][1]).toBe('Rewaa-1');
    expect(simple.marks[1][1]).toBe('gen');
    expect(simple.rows[1][2]).toBeNull();
    // Subcategory has its own Quick column.
    expect(simple.rows[0][4]).toBe('ساخن');
  });

  it('English Quick on request', async () => {
    const p = await prepare();
    const simple = buildOutputs({ headers, fields, rows: p.rows, groups: p.groups, lang: 'en' }).files[0];
    expect(simple.headers).toEqual([...QUICK_SIMPLE_EN_HEADERS]);
    expect(simple.sheetName).toBe('EN - Product Upload');
  });

  it('switches to Full when a Quick-less column is used, with the spec row', async () => {
    const h = [...headers, 'سعر الجملة'];
    const f = { ...fields, wholesale_price: [7] };
    const rows = sheet.map((r, i) => [...r, i === 0 ? 4 : '']);
    const p = await prepare(rows, f, h);
    const { files, advice } = buildOutputs({ headers: h, fields: f, rows: p.rows, groups: p.groups });
    expect(advice).toEqual({ template: 'full', reasons: ['wholesale'] });
    const simple = files.find((x) => x.kind === 'simple')!;
    expect(simple.template).toBe('full-simple');
    expect(simple.headers).toEqual([...SIMPLE_UPLOAD_HEADERS]);
    expect(simple.below[0][0]).toBe('Text | required');
    expect(simple.rows[0][simple.headers.indexOf('Wholesale Price')]).toBe(4);
    expect(simple.droppedSubcategories).toBe(true);
  });

  it('packs force Full', () => {
    const groups = [{ kind: 'packs' as const, name: 'x', rows: [0], why: '' }];
    expect(adviseSimple([[1]], [0], {}, groups).reasons).toEqual(['packs']);
  });

  it('the user can force Full; extra branches add quantity columns', async () => {
    const p = await prepare();
    const simple = buildOutputs({ headers, fields, rows: p.rows, groups: p.groups, simpleTemplate: 'full', branches: ['DEF', 'فرع العليا'] }).files[0];
    const at = simple.headers.indexOf('DEF Quantity');
    expect(simple.headers[at + 1]).toBe('فرع العليا Quantity');
    expect(simple.below[0].length).toBe(simple.headers.length);
    expect(simple.rows[0].length).toBe(simple.headers.length);
  });

  it('tax codes from the decision are written and marked', async () => {
    const p = await prepare();
    const taxCodes = ['S', 'S', 'S', 'VATEX-SA-OOS'];
    const simple = buildOutputs({ headers, fields, rows: p.rows, groups: p.groups, taxCodes }).files[0];
    expect(simple.rows.map((r) => r[6])).toEqual(['S', 'VATEX-SA-OOS']);
    expect(simple.marks[0][6]).toBe('gen');
  });

  it('deleted rows are left out', async () => {
    const p = await prepare();
    p.rows[0] = null;
    const simple = buildOutputs({ headers, fields, rows: p.rows, groups: p.groups }).files[0];
    expect(simple.rows.map((r) => r[0])).toEqual(['كيك']);
  });
});

describe('branches', () => {
  it('DEF is the branch name; runs repeat per branch, as real import files do', () => {
    const t = ['Tax Code', 'DEF Quantity', 'Pack1 Label', 'Pack1 DEF Retail Price', 'Pack1 DEF Buy Price', 'Pack1 Sellable'];
    expect(branchColumns(t, ['HQ']).map((c) => c.header)).toEqual(['Tax Code', 'HQ Quantity', 'Pack1 Label', 'Pack1 HQ Retail Price', 'Pack1 HQ Buy Price', 'Pack1 Sellable']);
    expect(branchColumns(t, ['1', '2']).map((c) => c.header)).toEqual([
      'Tax Code', '1 Quantity', '2 Quantity', 'Pack1 Label',
      'Pack1 1 Retail Price', 'Pack1 1 Buy Price', 'Pack1 2 Retail Price', 'Pack1 2 Buy Price', 'Pack1 Sellable',
    ]);
    expect(branchColumns(t, []).map((c) => c.header)).toEqual(t);
  });

  it('other branches: no quantity, the main branch pack prices', async () => {
    const h = ['الاسم', 'SKU', 'السعر', 'الكمية', 'Pack1 Label', 'Pack1 Size', 'Pack1 SKU', 'Pack1 Retail Price'];
    const f = { name: [0], sku: [1], retail_price: [2], qty: [3], pack1_label: [4], pack1_size: [5], pack1_sku: [6], pack1_price: [7] };
    const rows = [['ماء', 'W-1', 1, 40, 'كرتون', 12, 'W-1-P1', 10]];
    const groups = classifyProducts(rows, f, h).groups;
    const file = buildOutputs({ headers: h, fields: f, rows, groups, branches: ['HQ', 'فرع 2'] }).files[0];
    const at = (x: string) => file.rows[0][file.headers.indexOf(x)];
    expect(file.template).toBe('full-simple');
    expect([at('HQ Quantity'), at('فرع 2 Quantity')]).toEqual([40, null]);
    expect([at('Pack1 HQ Retail Price'), at('Pack1 فرع 2 Retail Price')]).toEqual([10, 10]);
    expect(file.below[0][file.headers.indexOf('فرع 2 Quantity')]).toBe('Number');
  });
});

describe('Quick stock tracking', () => {
  it('is written as the template drop-down ✅ / ❌', async () => {
    const h = ['الاسم', 'SKU', 'السعر', 'متابعة المخزون'];
    const f = { name: [0], sku: [1], retail_price: [2], stock_mgmt: [3] };
    const rows = [['أ', 'A-1', 1, 'نعم'], ['ب', 'B-1', 1, 'لا'], ['ج', 'C-1', 1, '✅']];
    const run = await runChecks({ rows, headers: h, fields: f });
    const fin = bySheetRow(finalRows(run, h.length, NO_DECISIONS), rows.length);
    const file = buildOutputs({ headers: h, fields: f, rows: fin, groups: classifyProducts(rows, f, h).groups }).files[0];
    expect(file.rows.map((r) => r[8])).toEqual(['✅', '❌', '✅']);
    expect(run.result.findings.filter((x) => x.rule === 'boolean-invalid')).toEqual([]);
  });
});

describe('buildOutputs — variable', () => {
  it('one row per variant, safe names, option from the grouping', async () => {
    const p = await prepare();
    const v = buildOutputs({ headers, fields, rows: p.rows, groups: p.groups }).files.find((f) => f.kind === 'variable')!;
    expect(v.headers).toEqual([...REWAA_VARIABLE_HEADERS]);
    expect(v.products).toBe(1);
    const col = (h: string) => v.headers.indexOf(h);
    expect(v.rows.map((r) => r[col('Product Name')])).toEqual(['برجر لحم', 'برجر لحم']);
    expect(v.rows.map((r) => r[col('Option 1')])).toEqual(['الحجم', 'الحجم']);
    expect(v.rows.map((r) => r[col('Option 1 Value')])).toEqual(['صغير', 'كبير']);
    expect(v.rows.map((r) => r[col('Variant Name')])).toEqual(['برجر لحم | صغير', 'برجر لحم | كبير']);
    expect(v.rows.map((r) => r[col('Variant SKU')])).toEqual(['B-1', 'B-2']);
    expect(v.marks[0][col('Variant Name')]).toBe('gen');
  });

  it('values stay aligned when a variant row is deleted', async () => {
    const p = await prepare();
    p.rows[1] = null;
    const v = buildOutputs({ headers, fields, rows: p.rows, groups: p.groups }).files.find((f) => f.kind === 'variable')!;
    expect(v.rows[0][v.headers.indexOf('Option 1 Value')]).toBe('كبير');
  });

  it('explicit option columns win', async () => {
    const h = ['الاسم', 'SKU', 'السعر', 'اسم الخيار 1', 'قيمة الخيار 1'];
    const f = { name: [0], sku: [1], retail_price: [2], option1_name: [3], option1_value: [4] };
    const rows = [['قميص', 'S-1', 50, 'اللون', 'أحمر'], ['قميص', 'S-2', 50, 'اللون', 'أزرق']];
    const groups = classifyProducts(rows, f, h).groups;
    const v = buildOutputs({ headers: h, fields: f, rows, groups }).files[0];
    expect(v.rows.map((r) => [r[v.headers.indexOf('Option 1')], r[v.headers.indexOf('Option 1 Value')], r[v.headers.indexOf('Variant Name')]]))
      .toEqual([['اللون', 'أحمر', 'قميص | أحمر'], ['اللون', 'أزرق', 'قميص | أزرق']]);
  });
});

describe('buildOutputs — composite', () => {
  const h = ['الاسم', 'SKU', 'السعر', 'Product1 SKU', 'Product1 Rate', 'المادة 2', 'Product2 Rate'];
  const f = { name: [0], sku: [1], retail_price: [2], ingredient1_sku: [3], ingredient1_rate: [4], ingredient2_name: [5], ingredient2_rate: [6] };
  const rows: unknown[][] = [
    ['خبز', 'BUN-1', 1, '', '', '', ''],
    ['جبن', 'CH-1', 2, '', '', '', ''],
    ['ساندوتش', 'SW-1', 9, 'BUN-1', 1, 'جبن', 0.1],
    ['وجبة', 'MEAL-1', 20, 'RAW-X', 1, 'صوص', 0.2],
  ];
  it('ingredients by SKU or by name; missing ones reported', () => {
    const groups = classifyProducts(rows, f, h).groups;
    const { files } = buildOutputs({ headers: h, fields: f, rows, groups });
    const c = files.find((x) => x.kind === 'composite')!;
    expect(c.headers).toEqual([...COMPOSITE_UPLOAD_HEADERS]);
    const col = (x: string) => c.headers.indexOf(x);
    expect(c.rows[0][col('Product1 SKU')]).toBe('BUN-1');
    expect(c.rows[0][col('Product2 SKU')]).toBe('CH-1');
    expect(c.marks[0][col('Product2 SKU')]).toBe('gen');
    expect(c.missingIngredients.sort()).toEqual(['RAW-X', 'صوص']);
    expect(c.below[0].length).toBe(c.headers.length);
  });
});

describe('checkOutputs', () => {
  it('passes a clean set; flags duplicates across files and pending tax', async () => {
    const p = await prepare();
    const { files } = buildOutputs({ headers, fields, rows: p.rows, groups: p.groups });
    const ok = checkOutputs(files, { taxReady: true, phase3Blocking: 0 });
    expect(ok.filter((c) => c.status === 'block')).toEqual([]);
    // A variant SKU equal to a simple SKU.
    const v = files.find((f) => f.kind === 'variable')!;
    v.rows[0][v.headers.indexOf('Variant SKU')] = 'T-1';
    const bad = checkOutputs(files, { taxReady: false, phase3Blocking: 2 });
    expect(bad.find((c) => c.id === 'sku-unique')).toMatchObject({ status: 'block', count: 1 });
    expect(bad.find((c) => c.id === 'tax')!.status).toBe('block');
    expect(bad.find((c) => c.id === 'phase3')).toMatchObject({ status: 'block', count: 2 });
  });

  it('flags a hyphen left in a variable name', async () => {
    const p = await prepare();
    const { files } = buildOutputs({ headers, fields, rows: p.rows, groups: p.groups });
    const v = files.find((f) => f.kind === 'variable')!;
    v.rows[0][v.headers.indexOf('Variant Name')] = 'برجر - صغير';
    expect(checkOutputs(files, { taxReady: true, phase3Blocking: 0 }).find((c) => c.id === 'variable-names')!.status).toBe('block');
  });
});

describe('helpers', () => {
  it('safe file names', () => {
    expect(safeFileBase('a/b:c.xlsx')).toBe('a b c');
    expect(safeFileBase('')).toBe('Rewaa');
  });
  it('cellMarks: edits are fixes', async () => {
    const run = await runChecks({ rows: sheet, headers, fields }, { cells: { [cellKey(0, 3)]: '6' }, deleted: [] });
    expect(cellMarks(run, NO_DECISIONS, { cells: { [cellKey(0, 3)]: '6' }, deleted: [] }).get('0:3')).toBe('fix');
  });
});
