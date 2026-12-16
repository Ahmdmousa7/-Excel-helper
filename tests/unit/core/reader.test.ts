import { describe, it, expect } from 'vitest';
import { readProductSheet, findHeaderRow, isBlankRow, productRows, isTypeHintRow, withSkuColumn } from '../../../utils/core/reader';
import { QUICK_SIMPLE_AR_HEADERS } from '../../../utils/core/templates';

describe('readProductSheet', () => {
  it('headers on row 1, blank rows dropped, source rows kept', () => {
    const s = readProductSheet([['Name', 'Price'], ['Tea', 5], ['', ''], ['Coffee', 7]]);
    expect(s.headers).toEqual(['Name', 'Price']);
    expect(s.rows).toEqual([['Tea', 5], ['Coffee', 7]]);
    expect(s.sourceRows).toEqual([1, 3]);
    expect(s.template).toBeNull();
  });

  it('a title and a blank row above the headers', () => {
    const s = readProductSheet([['قائمة منتجات المطعم'], [], ['الاسم', 'السعر', 'الكود'], ['شاي', 5, 'T1']]);
    expect(s.headerRow).toBe(2);
    expect(s.headers).toEqual(['الاسم', 'السعر', 'الكود']);
    expect(s.rows).toEqual([['شاي', 5, 'T1']]);
  });

  it('Quick Import: the legend row is skipped via the template', () => {
    const s = readProductSheet([['مطلوب *', '', 'إختياري'], [...QUICK_SIMPLE_AR_HEADERS], ['شاي', 'T-1']]);
    expect(s.template?.template.id).toBe('quick-simple-ar');
    expect(s.headerRow).toBe(1);
    expect(s.rows).toEqual([['شاي', 'T-1']]);
  });
});

describe('findHeaderRow', () => {
  it('a row of numbers is data, not headers', () => {
    expect(findHeaderRow([[1, 2, 3], ['a', 'b', 'c']])).toBe(1);
  });
  it('defaults to 0 when nothing looks like headers', () => {
    expect(findHeaderRow([[1], [2]])).toBe(0);
  });
});

describe('isBlankRow', () => {
  it('blank when every cell is empty or spaces', () => {
    expect(isBlankRow(['', ' ', null, undefined])).toBe(true);
    expect(isBlankRow(undefined)).toBe(true);
    expect(isBlankRow(['', 0])).toBe(false);
  });
});

describe('productRows', () => {
  const fields = { name: [0], sku: [1], barcode: [2], tax: [3] };
  it('skips a template\'s pre-filled rows: no name, SKU or barcode', () => {
    const rows = [['شاي', 'T1', '', 'S'], ['', '', '', 'S'], ['', 'C2', '', 'S'], ['', '', '', '']];
    expect(productRows(rows, [1, 2, 3, 4], fields)).toEqual({ rows: [rows[0], rows[2]], sourceRows: [1, 3], skipped: 2 });
  });
  it('keeps every row when nothing would stay, or no identity column is mapped', () => {
    const rows = [['', '', '', 'S'], ['', '', '', 'S']];
    expect(productRows(rows, [1, 2], fields).skipped).toBe(0);
    expect(productRows([['x', '', '', '']], [1], { tax: [3] }).skipped).toBe(0);
  });
});

describe('template type-hint row', () => {
  it('the Full template\'s "Text | required / Number / list yes no" row is not a product', () => {
    const s = readProductSheet([
      ['Product Name', 'Product SKU', 'Sellable', 'Retail Price'],
      ['Text | required', 'Text | required | unique', 'list yes no Default yes', 'Number'],
      ['شاي', 'T1', 'yes', 5],
    ]);
    expect(s.rows).toEqual([['شاي', 'T1', 'yes', 5]]);
    expect(s.sourceRows).toEqual([2]);
  });
  it('a product row is never a hint row', () => {
    expect(isTypeHintRow(['Text book', 'B-1', 'yes', 12])).toBe(false);
  });
});

describe('withSkuColumn', () => {
  it('adds an empty SKU column when none is mapped, so every SKU is generated', () => {
    const out = withSkuColumn(['الاسم', 'السعر'], [['شاي', 5], ['قهوة']], { name: [0], retail_price: [1] });
    expect(out.headers).toEqual(['الاسم', 'السعر', 'SKU']);
    expect(out.rows).toEqual([['شاي', 5, ''], ['قهوة', '', '']]);
    expect(out.fields.sku).toEqual([2]);
  });
  it('changes nothing when a SKU column is mapped', () => {
    const out = withSkuColumn(['SKU'], [['A1']], { sku: [0] });
    expect(out).toEqual({ headers: ['SKU'], rows: [['A1']], fields: { sku: [0] } });
  });
});
