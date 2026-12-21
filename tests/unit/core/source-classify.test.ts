import { describe, it, expect } from 'vitest';
import { detectSource } from '../../../utils/core/source';
import { classifyProducts, splitSizeWord } from '../../../utils/core/classify';
import { QUICK_SIMPLE_AR_HEADERS } from '../../../utils/core/templates';
import { mapColumns, toFieldIndex } from '../../../utils/core/mapping';

describe('detectSource', () => {
  it('a Rewaa template, via the registry', () => {
    const s = detectSource('AR - Product Upload', [['مطلوب *'], [...QUICK_SIMPLE_AR_HEADERS]]);
    expect(s).toMatchObject({ source: 'rewaa-template', template: 'quick-simple-ar', headerRow: 1 });
  });

  it('the client intake templates', () => {
    expect(detectSource('المنتجات البسيطة', [['اسم المنتج *', 'الباركود SKU *', 'سعر البيع *', 'هل المنتج ضريبي (yes/no) *']]).source).toBe('client-simple');
    expect(detectSource('حزم ', [['اسم المنتج', 'الباركود', 'اسم الحزمة 1', 'حجم الحزمة 1']]).source).toBe('client-packs');
    expect(detectSource('المواد الخام', [['اسم المادة الخام + اسم الوحدة المستخدمة', 'الرقم التعريفي للمنتج (SKU)']]).source).toBe('client-composite-raw');
    expect(detectSource('المنتج النهائي', [['اسم المنتج المجمع', 'رمز المنتج المجمع', 'مقدار الاستخدام من المادة 1']]).source).toBe('client-composite-final');
  });

  it('Salla: a type column with منتج and خيار', () => {
    const s = detectSource('Sheet1', [['النوع', 'أسم المنتج', 'سعر المنتج'], ['منتج', 'تيشيرت', 50], ['خيار', '', 50]]);
    expect(s.source).toBe('salla');
  });

  it('Zid: bilingual snake_case', () => {
    expect(detectSource('products', [['name_ar', 'name_en', 'sku', 'price', 'has_variants']]).source).toBe('zid');
  });

  it('OCR output and menu modifiers', () => {
    expect(detectSource('x', [['Product Name', 'Rewaa Data Identical']]).source).toBe('ocr-output');
    expect(detectSource('Sheet', [['Group AR', 'Group EN', 'Option AR', 'Price Delta']]).source).toBe('menu-modifiers');
  });

  it('a generic product sheet, with the header row found under a title', () => {
    const s = detectSource('Sheet1', [['قائمة الأسعار'], [], ['اسم الصنف', 'السعر'], ['شاي', 5]]);
    expect(s).toMatchObject({ source: 'generic', headerRow: 2 });
    expect(s.confidence).toBe(0.7);
  });

  it('notes and empty sheets are not products', () => {
    expect(detectSource('ملاحظات', [['ملاحظة', 'التاريخ'], ['اتصل بالعميل', '2026-12-01']]).source).toBe('not-products');
    expect(detectSource('Sheet2', []).source).toBe('not-products');
  });
});

describe('splitSizeWord', () => {
  it.each([
    ['برجر لحم - كبير', 'برجر لحم', 'كبير', 'الحجم'],
    ['برجر لحم صغير', 'برجر لحم', 'صغير', 'الحجم'],
    ['Latte (Large)', 'Latte', 'Large', 'الحجم'],
    ['لاتيه حار', 'لاتيه', 'حار', 'النوع'],
    ['Juice | Medium', 'Juice', 'Medium', 'الحجم'],
  ])('%s', (name, base, word, option) => {
    expect(splitSizeWord(name)).toEqual({ base, word, option });
  });
  it('no size word, or nothing before it → null', () => {
    expect(splitSizeWord('شاي كرك')).toBeNull();
    expect(splitSizeWord('كبير')).toBeNull();
  });
});

describe('classifyProducts', () => {
  const classify = (headers: string[], rows: unknown[][]) => classifyProducts(rows, toFieldIndex(mapColumns(headers, rows)));

  it('size words group into one variable product', () => {
    const c = classify(['الاسم', 'السعر', 'القسم'], [
      ['برجر لحم - صغير', 22, 'برجر'], ['برجر لحم - كبير', 29, 'برجر'], ['شاي كرك', 5, 'مشروبات'],
    ]);
    expect(c.counts).toMatchObject({ variable: 1, variants: 2, simple: 1, uncertain: 0 });
    const v = c.groups.find((g) => g.kind === 'variable')!;
    expect(v).toMatchObject({ name: 'برجر لحم', rows: [0, 1], options: ['الحجم'], values: [['صغير'], ['كبير']] });
  });

  it('hot/cold in different categories is uncertain (default: variable)', () => {
    const c = classify(['الاسم', 'السعر', 'القسم'], [['لاتيه حار', 16, 'ساخن'], ['لاتيه بارد', 18, 'بارد']]);
    expect(c.groups[0]).toMatchObject({ kind: 'variable', options: ['النوع'] });
    expect(c.groups[0].uncertain?.choices).toEqual(['variable', 'simple']);
  });

  it('a single size word stays simple, without a question', () => {
    const c = classify(['الاسم', 'السعر'], [['ماء صغير', 1], ['ماء', 1], ['كيك كبير', 9]]);
    expect(c.groups.map((g) => [g.kind, Boolean(g.uncertain)])).toEqual([['simple', false], ['simple', false], ['simple', false]]);
  });

  it('explicit option values group by name', () => {
    const c = classify(['Product Name', 'Option 1', 'Option 1 Value', 'Variant SKU'], [
      ['تيشيرت', 'اللون', 'أسود', 'T-B'], ['تيشيرت', 'اللون', 'أبيض', 'T-W'], ['كاب', '', '', 'C-1'],
    ]);
    expect(c.groups[0]).toMatchObject({ kind: 'variable', name: 'تيشيرت', rows: [0, 1], options: ['اللون'], values: [['أسود'], ['أبيض']] });
    expect(c.groups[1].kind).toBe('simple');
  });

  it('options take the name of their column when there is no option-name column', () => {
    const headers = ['الاسم', 'الحجم', 'السعر'];
    const rows = [['برجر', 'صغير', 22], ['برجر', 'كبير', 29]];
    const c = classifyProducts(rows, toFieldIndex(mapColumns(headers, rows)), headers);
    expect(c.groups[0]).toMatchObject({ kind: 'variable', name: 'برجر', options: ['الحجم'], values: [['صغير'], ['كبير']] });
  });

  it('Salla rows: خيار rows belong to the منتج above; a منتج alone is simple', () => {
    const c = classify(['النوع', 'الاسم', 'السعر'], [
      ['منتج', 'تيشيرت', 50], ['خيار', 'أسود', 50], ['خيار', 'أبيض', 50], ['منتج', 'كاب', 30],
    ]);
    expect(c.groups.map((g) => [g.kind, g.name, g.rows])).toEqual([
      ['variable', 'تيشيرت', [1, 2]],
      ['simple', 'كاب', [3]],
    ]);
  });

  it('a platform export whose type column says "simple" is never grouped by size words', () => {
    const c = classify(['Product Name', 'Product SKU', 'type', 'DEF Retail Price'], [
      ['شيبس وسط', '628100', 'simple', 2], ['شيبس صغير', '628101', 'simple', 1], ['برجر كبير', '628102', '', 9], ['برجر صغير', '628103', '', 7],
    ]);
    expect(c.groups.filter((g) => g.kind === 'variable').map((g) => g.rows)).toEqual([[2, 3]]);
    expect(c.counts.simple).toBe(2);
  });

  it('packs and composites', () => {
    const c = classify(['الاسم', 'السعر', 'اسم الحزمة 1', 'حجم الحزمة 1', 'Product1 SKU', 'Product1 Rate'], [
      ['ماء', 1, 'كرتون', 40, '', ''], ['برجر وجبة', 30, '', '', 'B-1', 1], ['شاي', 5, '', '', '', ''],
    ]);
    expect(c.groups.map((g) => g.kind)).toEqual(['packs', 'composite', 'simple']);
  });

  it('every row ends up in exactly one group', () => {
    const rows = [['أ صغير', 1], ['أ كبير', 2], ['ب', 3], ['ج صغير', 4]];
    const c = classify(['الاسم', 'السعر'], rows);
    const all = c.groups.flatMap((g) => g.rows).sort();
    expect(all).toEqual([0, 1, 2, 3]);
  });
});
