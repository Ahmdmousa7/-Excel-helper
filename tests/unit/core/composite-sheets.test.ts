import { describe, expect, it } from 'vitest';
import { mapColumns, toFieldIndex } from '../../../utils/core/mapping';
import { buildOutputs } from '../../../utils/core/output';
import { finalRows, groupFindings, readiness, runChecks, NEEDS_DECISION } from '../../../utils/core/review';
import { classifyProducts } from '../../../utils/core/classify';

// Synthetic data only: the shape of Rewaa's client composite template (raw-materials sheet + composite sheet).

describe('raw-materials sheet mapping', () => {
  const headers = ['اسم المادة الخام + اسم الوحدة المستخدمة', 'الرقم التعريفي للمنتج (SKU)', 'إجمالي الشراء بدون الضريبة', 'الكمية حسب الوحدة المستخدمة', 'الفئة', 'إجمالي الشراء شامل الضريبة'];
  const rows: unknown[][] = [
    ['طحين - جرام', 'RM-1', 0.0042, 5000, 'مواد', 0.00483],
    ['سكر - جرام', 'RM-2', 0.0031, 2000, 'مواد', 0.00357],
    ['حليب - مل', 'RM-3', 0.006, 1000, 'مواد', 0.0069],
  ];
  it('the purchase amount excluding VAT is the cost, not a tax column', () => {
    const f = toFieldIndex(mapColumns(headers, rows));
    expect(f.cost).toEqual([2]);
    expect(f.tax).toBeUndefined();
    expect(f.qty).toEqual([3]);
  });
  it('a real tax column with that header ending still maps to tax', () => {
    const f = toFieldIndex(mapColumns(['الاسم', 'الضريبة'], [['أ', '15%'], ['ب', '0%'], ['ج', 'نعم']]));
    expect(f.tax).toEqual([1]);
  });
  it('a tax column with words the tool does not know is still offered as tax', () => {
    const f = toFieldIndex(mapColumns(['الاسم', 'الضريبة'], [['أ', 'Taxable'], ['ب', 'Non-taxable'], ['ج', 'Taxable']]));
    expect(f.tax).toEqual([1]);
  });
});

describe('composite ingredients across sheets', () => {
  const h = ['الاسم', 'SKU', 'السعر', 'Product1 SKU', 'Product1 Rate', 'Product2 SKU', 'Product2 Rate'];
  const f = { name: [0], sku: [1], retail_price: [2], ingredient1_sku: [3], ingredient1_rate: [4], ingredient2_sku: [5], ingredient2_rate: [6] };
  const raw = [{ sku: 'RM-1', name: 'طحين - جرام' }, { sku: 'RM-12', name: 'سكر - جرام' }];
  const rows: unknown[][] = [
    ['كيك', 'CK-1', 15, 'RM-1', 200, 'RM-.12', 50],
    ['خبز', 'BR-1', 3, 'RM-1', 100, 'RM-99', 5],
  ];

  it('an ingredient code with an extra symbol is matched to the raw material, as a decision', async () => {
    expect(NEEDS_DECISION.has('ingredient-near-match')).toBe(true);
    const run = await runChecks({ rows, headers: h, fields: f, knownSkus: raw.map((x) => x.sku) });
    const g = groupFindings(run).find((x) => x.rule === 'ingredient-near-match')!;
    expect(g.severity).toBe('confirm');
    expect(g.rows).toEqual([0]);
    expect(run.result.rows[0][5]).toBe('RM-12');
    // Rejected → the code as written.
    expect(finalRows(run, h.length, { rules: { 'ingredient-near-match': 'reject' }, rows: {} }).rows[0][5]).toBe('RM-.12');
    // Rejecting it does not block the upload: the material may be in the account already.
    expect(readiness(groupFindings(run), rows.length, undefined, { rules: { 'ingredient-near-match': 'reject' }, rows: {} }).block).toBe(0);
    // An unknown code with no near match is left alone.
    expect(run.result.rows[1][5]).toBe('RM-99');
  });

  it('no knownSkus and no near match: nothing changes', async () => {
    const run = await runChecks({ rows, headers: h, fields: f });
    expect(groupFindings(run).some((x) => x.rule === 'ingredient-near-match')).toBe(false);
  });

  it('phase 4 counts only codes missing from every sheet of the file', () => {
    const groups = classifyProducts(rows, f, h).groups;
    const alone = buildOutputs({ headers: h, fields: f, rows, groups }).files.find((x) => x.kind === 'composite')!;
    expect(alone.missingIngredients.sort()).toEqual(['RM-.12', 'RM-1', 'RM-99']);
    const withRaw = buildOutputs({ headers: h, fields: f, rows, groups, siblings: raw }).files.find((x) => x.kind === 'composite')!;
    expect(withRaw.missingIngredients.sort()).toEqual(['RM-.12', 'RM-99']);
  });
});
