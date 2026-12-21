/**
 * Product-name rules Rewaa's importer enforces.
 *
 *   - A line break is rejected in every name (simple and variable).
 *   - A hyphen is rejected in the names of VARIABLE products only (product
 *     owner, 2026-12-15: "ترفضها في المتعدد"). Simple products keep theirs.
 */

const LINE_BREAK = /[\r\n\u2028\u2029\u0085]/;
const LINE_BREAKS_WITH_SPACE = /[ \t]*[\r\n\u2028\u2029\u0085]+[ \t]*/g;

/** `-` plus the dash look-alikes people paste from Word and the web. */
const HYPHENS = '\\-\\u2010\\u2011\\u2012\\u2013\\u2014\\u2015\\u2212';
const HYPHEN = new RegExp(`[${HYPHENS}]`);
const SPACED_HYPHEN = new RegExp(`\\s+[${HYPHENS}]+\\s+`, 'g');
const ANY_HYPHEN = new RegExp(`[${HYPHENS}]+`, 'g');

export function hasLineBreak(s: string): boolean {
  return LINE_BREAK.test(s);
}

/** Each line break, with the spaces around it, becomes one space. */
export function removeLineBreaks(s: string): string {
  return s.replace(LINE_BREAKS_WITH_SPACE, ' ').replace(/ {2,}/g, ' ').trim();
}

export function hasHyphen(s: string): boolean {
  return HYPHEN.test(s);
}

/**
 * A name a variable product can carry.
 *
 *   - a separating hyphen (`برجر - كبير`) becomes ` | ` — the separator OCR → Rewaa
 *     already uses for variant names, which Rewaa accepts;
 *   - a joining hyphen (`Coca-Cola`) becomes a space.
 *
 * Line breaks are removed too, since they are rejected everywhere.
 */
export function variableSafeName(s: string): string {
  return removeLineBreaks(s)
    .replace(SPACED_HYPHEN, ' | ')
    .replace(ANY_HYPHEN, ' ')
    .replace(/ {2,}/g, ' ')
    .replace(/^[\s|]+|[\s|]+$/g, '');
}
