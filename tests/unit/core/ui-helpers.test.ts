import { describe, it, expect } from 'vitest';
import { mapColumns, setColumnField, fieldLabel, PICKABLE_FIELDS } from '../../../utils/core/mapping';
import { classifyProducts, applyDecisions } from '../../../utils/core/classify';
import { buildOutputs } from '../../../utils/core/output';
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

describe('applyDecisions — variable as simple', () => {
  const headers = ['الاسم', 'SKU', 'السعر'];
  const rows = [['برجر صغير', 'B-1', 10], ['برجر كبير', 'B-2', 14], ['عصير صغير', 'J-1', 5], ['عصير كبير', 'J-2', 8], ['شاي', 'T-1', 3]];
  const c = classifyProducts(rows, toFieldIndex(mapColumns(headers, rows)));
  const nameOf = (r: number) => String(rows[r][0]);
  const burger = c.groups.findIndex((g) => g.name === 'برجر');

  it('a variable group the tool is sure about can be made simple', () => {
    expect(c.groups[burger]).toMatchObject({ kind: 'variable' });
    expect(c.groups[burger].uncertain).toBeUndefined();
    const out = applyDecisions(c, new Map([[burger, 'simple']]), nameOf);
    expect(out.counts).toMatchObject({ simple: 3, variable: 1, variants: 2 });
    const split = out.groups.filter((g) => g.from === burger);
    expect(split.map((g) => g.name)).toEqual(['برجر صغير', 'برجر كبير']);
    expect(split.every((g) => g.kind === 'simple' && g.rename === undefined)).toBe(true);
  });

  it('allSimple: every variable group becomes simple; packs and composites stay', () => {
    const out = applyDecisions(c, new Map(), nameOf, { allSimple: true });
    expect(out.counts).toMatchObject({ simple: 5, variable: 0, variants: 0 });
    const pc = classifyProducts([['علبة', 'P-1', 5, 'كرتون', 12]], toFieldIndex(mapColumns(['الاسم', 'SKU', 'السعر', 'اسم الحزمة 1', 'حجم الحزمة 1'], [['علبة', 'P-1', 5, 'كرتون', 12]])));
    expect(applyDecisions(pc, new Map(), () => 'علبة', { allSimple: true }).counts).toEqual(pc.counts);
  });

  it('allSimple wins over a "keep variable" choice', () => {
    const out = applyDecisions(c, new Map([[burger, 'variable']]), nameOf, { allSimple: true });
    expect(out.counts.variable).toBe(0);
  });

  it('Salla option rows with no name of their own are not renamed (phase 3 names them with the SKU)', () => {
    const h = ['الاسم', 'SKU', 'النوع', 'القيمة', 'السعر'];
    const r = [['تيشيرت', 'P-1', 'منتج', '', 50], ['', 'V-1', 'خيار', 'S', 50], ['', 'V-2', 'خيار', 'M', 55]];
    const fields = toFieldIndex(mapColumns(h, r));
    const sc = classifyProducts(r, fields);
    expect(sc.counts.variable).toBe(1);
    const out = applyDecisions(sc, new Map(), (i) => String(r[i][0]), { allSimple: true });
    const split = out.groups.filter((g) => g.from !== undefined);
    expect(split.map((g) => g.rename)).toEqual([undefined, undefined]);
    expect(split.map((g) => g.name)).toEqual(['منتج بدون اسم', 'منتج بدون اسم']);
  });

  it('a blank-named row in an option-column file is not named " - <option>"', () => {
    const h = ['الاسم', 'SKU', 'اسم الخيار 1', 'قيمة الخيار 1', 'السعر'];
    const r = [['قميص', 'S-1', 'اللون', 'أحمر', 50], ['', 'S-2', 'اللون', 'أزرق', 50]];
    const oc = classifyProducts(r, toFieldIndex(mapColumns(h, r)));
    const out = applyDecisions(oc, new Map(), (i) => String(r[i][0]), { allSimple: true });
    expect(out.groups.some((g) => (g.rename ?? g.name).startsWith(' -'))).toBe(false);
    expect(out.groups.every((g) => g.rename === undefined)).toBe(true);
  });

  it('rows sharing one name (option columns) get "<product> - <option>"', () => {
    const h = ['الاسم', 'SKU', 'السعر', 'اسم الخيار 1', 'قيمة الخيار 1'];
    const r = [['قميص', 'S-1', 50, 'اللون', 'أحمر'], ['قميص', 'S-2', 50, 'اللون', 'أزرق']];
    const oc = classifyProducts(r, toFieldIndex(mapColumns(h, r)));
    expect(oc.counts.variable).toBe(1);
    const out = applyDecisions(oc, new Map(), (i) => String(r[i][0]), { allSimple: true });
    expect(out.groups.map((g) => g.name)).toEqual(['قميص - أحمر', 'قميص - أزرق']);
    expect(out.groups.map((g) => g.rename)).toEqual(['قميص - أحمر', 'قميص - أزرق']);
    const fields = toFieldIndex(mapColumns(h, r));
    const files = buildOutputs({ headers: h, fields, rows: r, groups: out.groups, simpleTemplate: 'full' }).files;
    expect(files.map((f) => f.kind)).toEqual(['simple']);
    const ni = files[0].headers.indexOf('Product Name');
    expect(files[0].rows.map((x) => x[ni])).toEqual(['قميص - أحمر', 'قميص - أزرق']);
    expect(files[0].marks.map((x) => x[ni])).toEqual(['gen', 'gen']);
    // A name the user fixed in phase 3 is kept.
    const edited = [['قميص أحمر مخصص', 'S-1', 50, 'اللون', 'أحمر'], r[1]];
    const kept = buildOutputs({ headers: h, fields, rows: edited, groups: out.groups, simpleTemplate: 'full', marks: new Map([['0:0', 'fix' as const]]) }).files[0];
    expect(kept.rows.map((x) => x[ni])).toEqual(['قميص أحمر مخصص', 'قميص - أزرق']);
  });
});
