import { describe, expect, it } from 'vitest';
import { autoBranches, branchCols, doubled, guessBranch, locationCodes, unassigned, type BranchSetup } from '../../../utils/core/branches';
import { mapColumns, setColumnField, toFieldIndex } from '../../../utils/core/mapping';
import { buildOutputs, fieldColumn } from '../../../utils/core/output';
import { classifyProducts } from '../../../utils/core/classify';

// Synthetic data only.
const codes = ['MAIN', 'OLAYA', 'JEDDAH'];
const names = ['الفرع الرئيسي', 'العليا', 'جدة'];
const same: BranchSetup = { codes, samePrices: true };
const own: BranchSetup = { codes, samePrices: false };

describe('locationCodes', () => {
  it('active locations by code, else name, no repeats', () => {
    expect(locationCodes([
      { code: 'DEF', name: 'الرئيسي' }, { code: '', name: 'فرع 2' }, { code: 'X', isActive: false }, { code: 'def' },
    ])).toEqual(['DEF', 'فرع 2']);
  });
});

describe('guessBranch', () => {
  it('a column named after one branch (code or name)', () => {
    expect(guessBranch('كمية العليا', codes, names)).toBe(1);
    expect(guessBranch('JEDDAH Quantity', codes, names)).toBe(2);
    expect(guessBranch('سعر فرع جدة', codes, names)).toBe(2);
  });
  it('no branch, or two → none', () => {
    expect(guessBranch('الكمية', codes, names)).toBeUndefined();
    expect(guessBranch('كمية العليا - جدة', codes, names)).toBeUndefined();
  });
});

describe('autoBranches and the checks', () => {
  const headers = ['الاسم', 'SKU', 'السعر', 'الكمية', 'كمية العليا', 'سعر جدة'];
  const rows = [['شاي', 'T-1', 5, 10, 4, 6], ['قهوة', 'C-1', 9, 3, 2, 11]];

  it('one quantity column and three branches: the user must pick its branch', () => {
    const m = mapColumns(headers.slice(0, 4), rows.map((r) => r.slice(0, 4)));
    const { mapping, colBranch } = autoBranches(m, same, names);
    const f = toFieldIndex(mapping);
    expect(f.qty).toEqual([3]);
    expect(unassigned(f, colBranch, same)).toEqual([3]);
    expect(unassigned(f, { 3: 1 }, same)).toEqual([]);
  });

  it('columns named after a branch get their field and branch', () => {
    const { mapping, colBranch } = autoBranches(mapColumns(headers, rows), own, names);
    const f = toFieldIndex(mapping);
    expect(f.qty).toContain(4);
    expect(colBranch[4]).toBe(1);
    expect(f.retail_price).toContain(5);
    expect(colBranch[5]).toBe(2);
  });

  it('prices back to "same": the second price column is let go', () => {
    const off = autoBranches(mapColumns(headers, rows), own, names).mapping;
    expect(toFieldIndex(off).retail_price).toEqual([2, 5]);
    expect(toFieldIndex(autoBranches(off, same, names).mapping).retail_price).toEqual([2]);
  });

  it('same prices: a price column is not per branch', () => {
    const { mapping } = autoBranches(mapColumns(headers, rows), same, names);
    expect(toFieldIndex(mapping).retail_price).toEqual([2]);
  });

  it('one branch: nothing to assign', () => {
    const one = { codes: ['MAIN'], samePrices: true };
    expect(unassigned({ qty: [3] }, {}, one)).toEqual([]);
    expect(branchCols({ qty: [3] }, {}, one)).toBeUndefined();
  });

  it('two columns on the same branch are flagged', () => {
    expect(doubled({ qty: [3, 4] }, { 3: 1, 4: 1 }, same)).toEqual([4]);
  });

  it('several quantity columns can be mapped (multi)', () => {
    const m = mapColumns(headers.slice(0, 5), rows.map((r) => r.slice(0, 5)));
    const next = setColumnField(m, 4, 'qty', new Set(['qty']));
    expect(toFieldIndex(next).qty).toEqual([3, 4]);
    // Without multi the field moves (one column per field).
    expect(toFieldIndex(setColumnField(m, 4, 'qty')).qty).toEqual([4]);
  });
});

describe('buildOutputs — branches', () => {
  const h = ['الاسم', 'SKU', 'السعر', 'التكلفة', 'كمية الرئيسي', 'كمية العليا', 'سعر العليا'];
  const f = { name: [0], sku: [1], retail_price: [2, 6], cost: [3], qty: [4, 5] };
  const rows: unknown[][] = [['شاي', 'T-1', 5, 2, 10, 4, 6]];
  const groups = classifyProducts(rows, f, h).groups;
  const at = (file: { headers: string[]; rows: unknown[][] }, header: string) => file.rows[0][file.headers.indexOf(header)];

  it('same prices: one price column, a quantity per branch, one cost', () => {
    const bc = branchCols(f, { 4: 0, 5: 1 }, same)!;
    const file = buildOutputs({ headers: h, fields: f, rows, groups, simpleTemplate: 'full', branches: codes, branchCols: bc }).files[0];
    expect(file.headers.filter((x) => /Retail Price$/.test(x) && !/^Pack/.test(x))).toEqual(['Retail Price']);
    expect(file.headers.filter((x) => x === 'Cost')).toHaveLength(1);
    expect(at(file, 'Retail Price')).toBe(5);
    expect(at(file, 'MAIN Quantity')).toBe(10);
    expect(at(file, 'OLAYA Quantity')).toBe(4);
    expect(at(file, 'JEDDAH Quantity')).toBeNull();
  });

  it('a single quantity column picked for a branch other than the main one', () => {
    const f1 = { ...f, qty: [5] };
    const bc = branchCols(f1, { 5: 1 }, same)!;
    const file = buildOutputs({ headers: h, fields: f1, rows, groups, simpleTemplate: 'full', branches: codes, branchCols: bc }).files[0];
    expect(at(file, 'MAIN Quantity')).toBeNull();
    expect(at(file, 'OLAYA Quantity')).toBe(4);
  });

  it('prices per branch: <branch> Retail Price, Wholesale, Buy Price, Tax Code; a branch with no column takes the main price', () => {
    const bc = branchCols(f, { 2: 0, 6: 1, 4: 0, 5: 1 }, own)!;
    const file = buildOutputs({ headers: h, fields: f, rows, groups, simpleTemplate: 'full', branches: codes, samePrices: false, branchCols: bc }).files[0];
    for (const c of codes) for (const p of ['Retail Price', 'Wholesale Price', 'Buy Price', 'Tax Code']) expect(file.headers).toContain(`${c} ${p}`);
    expect(file.headers).not.toContain('Retail Price');
    expect(file.headers).toContain('Cost');
    expect(at(file, 'MAIN Retail Price')).toBe(5);
    expect(at(file, 'OLAYA Retail Price')).toBe(6);
    expect(at(file, 'JEDDAH Retail Price')).toBe(5);
    expect(file.below[0].length).toBe(file.headers.length);
    // Phase 7 finds the main branch's price and quantity columns.
    expect(file.headers[fieldColumn(file, 'retail_price')!]).toBe('MAIN Retail Price');
    expect(file.headers[fieldColumn(file, 'qty')!]).toBe('MAIN Quantity');
  });

  it('prices per branch with no main-branch price column: branches without one copy the first branch price, marked generated', () => {
    const f2 = { ...f, retail_price: [6] };
    const bc = branchCols(f2, { 6: 1, 4: 0, 5: 1 }, own)!;
    const out = buildOutputs({ headers: h, fields: f2, rows, groups, simpleTemplate: 'full', branches: codes, samePrices: false, branchCols: bc });
    const file = out.files[0];
    expect(at(file, 'OLAYA Retail Price')).toBe(6);
    expect(at(file, 'MAIN Retail Price')).toBe(6);
    expect(at(file, 'JEDDAH Retail Price')).toBe(6);
    const ci = file.headers.indexOf('MAIN Retail Price');
    expect(file.marks?.[0]?.[ci]).toBe('gen');
  });

  it('Quick and one-column files take the main branch quantity, not the leftmost column', () => {
    const h2 = ['الاسم', 'SKU', 'السعر', 'التكلفة', 'كمية العليا', 'كمية الرئيسي'];
    const f2 = { name: [0], sku: [1], retail_price: [2], cost: [3], qty: [4, 5] };
    const r2: unknown[][] = [['شاي', 'T-1', 5, 2, 4, 10]];
    const g2 = classifyProducts(r2, f2, h2).groups;
    const bc = branchCols(f2, { 4: 1, 5: 0 }, same)!;
    const file = buildOutputs({ headers: h2, fields: f2, rows: r2, groups: g2, simpleTemplate: 'quick', branches: codes, branchCols: bc }).files[0];
    expect(file.rows[0]).toContain(10);
    expect(file.rows[0]).not.toContain(4);
  });

  it('one branch: the file is as before', () => {
    const file = buildOutputs({ headers: h, fields: { ...f, qty: [4], retail_price: [2] }, rows, groups, simpleTemplate: 'full', branches: ['MAIN'] }).files[0];
    expect(file.headers).toContain('Retail Price');
    expect(at(file, 'MAIN Quantity')).toBe(10);
  });
});
