import { describe, it, expect } from 'vitest';
import { mapColumns, setColumnField, fieldLabel, PICKABLE_FIELDS } from '../../../utils/core/mapping';
import { classifyProducts, applyDecisions } from '../../../utils/core/classify';
import { toFieldIndex } from '../../../utils/core/mapping';

describe('setColumnField', () => {
  const base = mapColumns(['الاسم', 'السعر', 'خانة'], [['شاي', 5, 'x']]);

  it('sets the field with full confidence and a manual reason', () => {
    const m = setColumnField(base, 2, 'description');
    expect(m[2]).toMatchObject({ field: 'description', confidence: 1, reasons: ['manual'] });
  });

  it('takes the field away from the column that had it', () => {
    const m = setColumnField(base, 2, 'name');
    expect(m[2].field).toBe('name');
    expect(m[0].field).toBeNull();
  });

  it('null ignores the column', () => {
    expect(setColumnField(base, 1, null)[1]).toMatchObject({ field: null, confidence: 0 });
  });

  it('does not mutate the input', () => {
    setColumnField(base, 0, 'brand');
    expect(base[0].field).toBe('name');
  });
});

describe('fieldLabel', () => {
  it('base and numbered fields, both languages', () => {
    expect(fieldLabel('retail_price', 'ar')).toBe('سعر البيع');
    expect(fieldLabel('retail_price', 'en')).toBe('Retail price');
    expect(fieldLabel('pack2_sku', 'en')).toBe('Pack 2 — SKU');
    expect(fieldLabel('option1_value', 'ar')).toBe('خيار 1 — القيمة');
    expect(fieldLabel('ingredient3_rate', 'en')).toBe('Ingredient 3 — rate');
  });

  it('every pickable field has a label', () => {
    for (const f of PICKABLE_FIELDS) expect(fieldLabel(f, 'ar')).not.toBe(f);
  });
});

describe('applyDecisions', () => {
  const headers = ['الاسم', 'السعر', 'القسم'];
  const rows = [['لاتيه حار', 16, 'ساخن'], ['لاتيه بارد', 18, 'بارد'], ['شاي', 5, 'ساخن']];
  const c = classifyProducts(rows, toFieldIndex(mapColumns(headers, rows)));
  const nameOf = (r: number) => String(rows[r][0]);

  it('splitting an uncertain variable group gives one simple product per row', () => {
    const i = c.groups.findIndex((g) => g.uncertain);
    const out = applyDecisions(c, new Map([[i, 'simple']]), nameOf);
    expect(out.counts).toMatchObject({ simple: 3, variable: 0, uncertain: 0 });
    expect(out.groups.map((g) => g.name)).toEqual(['لاتيه حار', 'لاتيه بارد', 'شاي']);
  });

  it('confirming the default clears the question', () => {
    const i = c.groups.findIndex((g) => g.uncertain);
    const out = applyDecisions(c, new Map([[i, 'variable']]), nameOf);
    expect(out.counts).toMatchObject({ variable: 1, variants: 2, uncertain: 0 });
  });

  it('no decisions: unchanged', () => {
    expect(applyDecisions(c, new Map(), nameOf).counts).toEqual(c.counts);
  });
});
