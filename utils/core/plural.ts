/**
 * Counted nouns in the UI and the Zoho note, so "3 صف" reads "3 صفوف".
 *
 * Arabic (the user's rule): 0 → "ولا صف", 1 → "صف واحد", 2 → "صفّين",
 * 3–10 → "5 صفوف", 11 and up → "120 صف". English: "1 row", "5 rows".
 */

const fmt = (n: number) => n.toLocaleString('en');

export interface ArForms {
  zero: string;
  one: string;
  two: string;
  /** 3–10; `{n}` is the number. */
  few: string;
  /** 11 and up; `{n}` is the number. */
  many: string;
}

export function arPlural(n: number, f: ArForms): string {
  const form = n === 0 ? f.zero : n === 1 ? f.one : n === 2 ? f.two : n >= 3 && n <= 10 ? f.few : f.many;
  return form.replace('{n}', fmt(n));
}

export const arRows = (n: number): string =>
  arPlural(n, { zero: 'ولا صف', one: 'صف واحد', two: 'صفّين', few: '{n} صفوف', many: '{n} صف' });

export const arProducts = (n: number): string =>
  arPlural(n, { zero: 'ولا منتج', one: 'منتج واحد', two: 'منتجين', few: '{n} منتجات', many: '{n} منتج' });

/** "1 row", "5 rows" (`many` defaults to `one` + "s"). */
export const enCount = (n: number, one: string, many = `${one}s`): string => `${fmt(n)} ${n === 1 ? one : many}`;

/** "منتج واحد موجود", "منتجين موجودين", "5 منتجات موجودة", "40 منتج موجود". */
export const arExisting = (n: number): string =>
  arPlural(n, { zero: 'ولا منتج موجود', one: 'منتج واحد موجود', two: 'منتجين موجودين', few: '{n} منتجات موجودة', many: '{n} منتج موجود' });

/** Composite (made) products: "منتج مصنّع واحد", "منتجين مصنّعين", "5 منتجات مصنّعة", "40 منتج مصنّع". */
export const arMade = (n: number): string =>
  arPlural(n, { zero: 'ولا منتج مصنّع', one: 'منتج مصنّع واحد', two: 'منتجين مصنّعين', few: '{n} منتجات مصنّعة', many: '{n} منتج مصنّع' });
