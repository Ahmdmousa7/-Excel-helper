import { describe, it, expect } from 'vitest';
import { TEMPLATES, detectTemplate, getTemplate, normalizeHeader, QUICK_SIMPLE_AR_HEADERS, QUICK_SIMPLE_EN_HEADERS } from '../../../utils/core/templates';
import { SIMPLE_UPLOAD_HEADERS } from '../../../utils/rewaaUploadTemplates';
import { REWAA_SIMPLE_HEADERS, REWAA_VARIABLE_HEADERS } from '../../../utils/ocrRewaaExport';

describe('template registry', () => {
  it('has unique ids and every signature header belongs to its template', () => {
    const ids = TEMPLATES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const t of TEMPLATES) {
      const own = new Set(t.headers.map(normalizeHeader));
      // Per-branch templates may sign with a branch column (`DEF Retail Price`).
      for (const h of t.signature) if (!t.perBranch || !h.startsWith('DEF ')) expect(own.has(normalizeHeader(h)), `${t.id}: ${h}`).toBe(true);
    }
  });

  it('reuses the existing header lists instead of copying them', () => {
    expect(getTemplate('full-simple').headers).toBe(SIMPLE_UPLOAD_HEADERS);
    expect(getTemplate('full-simple-43').headers).toBe(REWAA_SIMPLE_HEADERS);
    expect(getTemplate('full-variable').headers).toBe(REWAA_VARIABLE_HEADERS);
  });

  it('Quick Import has 15 columns and a legend above the headers', () => {
    for (const id of ['quick-simple-ar', 'quick-simple-en'] as const) {
      const t = getTemplate(id);
      expect(t.headers).toHaveLength(15);
      expect(t.legendRow).toHaveLength(15);
      expect(t.headerRow).toBe(1);
      expect(t.kind).toBe('simple');
    }
  });

  it('has no Quick Import for variable products', () => {
    expect(TEMPLATES.filter((t) => t.kind === 'variable').map((t) => t.id)).toEqual(['full-variable']);
  });

  it('unknown id throws', () => {
    expect(() => getTemplate('nope' as never)).toThrow();
  });
});

describe('detectTemplate', () => {
  it('Quick Import AR, headers on row 2', () => {
    const m = detectTemplate([['مطلوب *', '', 'إختياري'], [...QUICK_SIMPLE_AR_HEADERS], ['شاي', 'T-1']]);
    expect(m?.template.id).toBe('quick-simple-ar');
    expect(m?.headerRow).toBe(1);
    expect(m?.coverage).toBe(1);
  });

  it('Quick Import EN, even with line breaks or spacing changed', () => {
    const headers = QUICK_SIMPLE_EN_HEADERS.map((h) => h.replace(/\n/g, ' '));
    expect(detectTemplate([['Required *'], headers])?.template.id).toBe('quick-simple-en');
  });

  it('45-column Simple beats the 43-column one when Image URLs is present', () => {
    expect(detectTemplate([[...SIMPLE_UPLOAD_HEADERS]])?.template.id).toBe('full-simple');
    expect(detectTemplate([[...REWAA_SIMPLE_HEADERS]])?.template.id).toBe('full-simple-43');
  });

  it('variable, with branch-named quantity columns', () => {
    const headers = REWAA_VARIABLE_HEADERS.map((h) => (h === 'DEF Quantity' ? 'Riyadh Quantity' : h));
    expect(detectTemplate([headers])?.template.id).toBe('full-variable');
  });

  it('modifiers, bulk update and the platform export', () => {
    expect(detectTemplate([['Menu Option Name', 'Options 1', 'price', 'Applied on products']])?.template.id).toBe('modifiers');
    expect(detectTemplate([['رمز المنتج', 'سعر البيع', 'سعر الجملة', 'رمز الضريبة']])?.template.id).toBe('bulk-update');
    expect(detectTemplate([['Product Name', 'Product SKU', 'BarCode', 'DEF Quantity', 'DEF Retail Price']])?.template.id).toBe('platform-export-simple');
  });

  it('a client sheet matches nothing', () => {
    expect(detectTemplate([['اسم الصنف', 'السعر'], ['شاي', 5]])).toBeNull();
    expect(detectTemplate([])).toBeNull();
  });
});
