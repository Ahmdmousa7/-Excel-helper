import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import { writeWorkbookBuffer } from '../../services/excelService';
import {
  buildRewaaExport, handoffSheets, productCount, sheetsToWorkbook, SHEETS, type Row, type SourceInfo,
} from '../../utils/ocrRewaaExport';
import { detectSource } from '../../utils/core/source';
import { readProductSheet } from '../../utils/core/reader';
import { mapColumns } from '../../utils/core/mapping';

/**
 * OCR → Auto Import: the workbook OCR hands over must read in Auto Import the
 * same way an uploaded Rewaa template does. Synthetic rows only.
 */
const SRC: SourceInfo[] = [{ name: 'menu-1.jpg', type: 'image/jpeg', size: 2048, status: 'Extracted' }];
const ROWS: Row[] = [
  { 'Product Name': 'Hummus | حمص', 'Product SKU': 'OCR-1001', 'Category': 'Appetizers | مقبلات', 'Retail Price': 9, 'Type': 'Simple', 'Source File': 'menu-1.jpg' },
  { 'Product Name': 'Chicken Shawarma | شاورما دجاج', 'Product SKU': 'OCR-1002', 'Category': 'Sandwiches | سندويشات', 'Retail Price': 14, 'Type': 'Simple', 'Source File': 'menu-1.jpg' },
  { 'Product Name': 'Orange Juice | عصير برتقال', 'Variant SKU': 'OCR-2001', 'Category': 'Juices | عصيرات', 'Retail Price': 12, 'Option 1': 'Size | الحجم', 'Option 1 Value': 'Small | صغير', 'Type': 'Variable', 'Source File': 'menu-1.jpg' },
  { 'Product Name': 'Orange Juice | عصير برتقال', 'Variant SKU': 'OCR-2002', 'Category': 'Juices | عصيرات', 'Retail Price': 18, 'Option 1': 'Size | الحجم', 'Option 1 Value': 'Large | كبير', 'Type': 'Variable', 'Source File': 'menu-1.jpg' },
];

/** What App does on "Send to Auto Import": write the handoff sheets, read the bytes back. */
function handoffWorkbook(rows: Row[]): XLSX.WorkBook {
  const wb = sheetsToWorkbook(XLSX, handoffSheets(buildRewaaExport(rows, SRC, new Date('2026-12-22T10:00:00Z'))));
  return XLSX.read(new Uint8Array(writeWorkbookBuffer(wb)), { type: 'array' });
}

const read = (wb: XLSX.WorkBook, name: string) => {
  const raw = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, defval: null, raw: true });
  const source = detectSource(name, raw);
  const sheet = readProductSheet(raw);
  const mapping = mapColumns(sheet.headers, sheet.rows, { fromTemplate: source.source === 'rewaa-template' });
  const field = (header: string) => mapping.find((m) => String(m.header).trim() === header)?.field;
  return { source, sheet, field };
};

describe('OCR → Auto Import handoff', () => {
  it('hands over only the two Rewaa template sheets — no Generic copies, no audit', () => {
    const wb = handoffWorkbook(ROWS);
    expect(wb.SheetNames).toEqual([SHEETS.rewaaSimple, SHEETS.rewaaVariable]);
  });

  it('counts products, not rows: two juice sizes are one product', () => {
    expect(productCount(ROWS)).toBe(3);
  });

  it('a run with only simple products hands over one sheet', () => {
    expect(handoffWorkbook(ROWS.slice(0, 2)).SheetNames).toEqual([SHEETS.rewaaSimple]);
  });

  it('Auto Import reads the simple sheet as the Rewaa simple template, columns mapped', () => {
    const { source, sheet, field } = read(handoffWorkbook(ROWS), SHEETS.rewaaSimple);
    expect(source.source).toBe('rewaa-template');
    expect(sheet.rows).toHaveLength(2);
    expect(field('Product Name')).toBe('name');
    expect(field('Product SKU')).toBe('sku');
    expect(field('Retail Price')).toBe('retail_price');
    expect(field('Category')).toBe('category');
  });

  it('Auto Import reads the variable sheet as the Rewaa variable template, options mapped', () => {
    const { source, sheet, field } = read(handoffWorkbook(ROWS), SHEETS.rewaaVariable);
    expect(source.source).toBe('rewaa-template');
    expect(sheet.rows).toHaveLength(2);
    expect(field('Product Name')).toBe('name');
    expect(field('Variant SKU')).toBe('sku');
    expect(field('Retail Price')).toBe('retail_price');
    expect(field('Option 1')).toBe('option1_name');
    expect(field('Option 1 Value')).toBe('option1_value');
  });
});
