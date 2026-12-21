import { describe, expect, it } from 'vitest';
import { arPlural, arProducts, arRows, enCount } from '../../../utils/core/plural';

describe('plural', () => {
  it('Arabic rows and products: 0, 1, 2, 3–10, 11 and up', () => {
    expect([0, 1, 2, 3, 10, 11, 120, 1500].map(arRows)).toEqual(['ولا صف', 'صف واحد', 'صفّين', '3 صفوف', '10 صفوف', '11 صف', '120 صف', '1,500 صف']);
    expect([0, 1, 2, 5, 85].map(arProducts)).toEqual(['ولا منتج', 'منتج واحد', 'منتجين', '5 منتجات', '85 منتج']);
  });
  it('custom Arabic forms keep the adjective in agreement', () => {
    const f = { zero: 'ولا صف', one: 'صف فاضي واحد', two: 'صفّين فاضيين', few: '{n} صفوف فاضية', many: '{n} صف فاضي' };
    expect([1, 2, 4, 40].map((n) => arPlural(n, f))).toEqual(['صف فاضي واحد', 'صفّين فاضيين', '4 صفوف فاضية', '40 صف فاضي']);
  });
  it('English: singular for 1 only', () => {
    expect([0, 1, 2, 1200].map((n) => enCount(n, 'row'))).toEqual(['0 rows', '1 row', '2 rows', '1,200 rows']);
    expect(enCount(1, 'edit or decision', 'edits or decisions')).toBe('1 edit or decision');
  });
});
