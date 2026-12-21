/**
 * Numbers and identifiers as they arrive from client files.
 *
 * One place for the conversions every tool used to do its own way, and got
 * wrong in different ways:
 *   - `"1,234"` became `1.234` — every comma was treated as a decimal point;
 *   - Arabic-Indic digits (`١٢٣`) were "not a number";
 *   - `toLocaleString('fullwide')` turned a numeric barcode into Arabic-Indic
 *     digits on a browser set to Arabic (see `plainNumberString`).
 *
 * Pure functions, no locale, no React.
 */
import { plainNumberString, isScientificNotation } from '../cellText';

const ARABIC_INDIC_ZERO = 0x0660; // ٠ … ٩
const PERSIAN_ZERO = 0x06f0; //      ۰ … ۹
const ARABIC_DECIMAL_SEPARATOR = '٫'; // ٫
const ARABIC_THOUSANDS_SEPARATOR = '٬'; // ٬
const ARABIC_COMMA = '،'; // ،

/**
 * Arabic-Indic and Persian digits to ASCII `0-9`, and the Arabic decimal and
 * thousands separators to `.` and `,`. Everything else is left as it is.
 */
export function toAsciiDigits(s: string): string {
  let out = '';
  for (const ch of s) {
    const code = ch.codePointAt(0)!;
    if (code >= ARABIC_INDIC_ZERO && code <= ARABIC_INDIC_ZERO + 9) out += String(code - ARABIC_INDIC_ZERO);
    else if (code >= PERSIAN_ZERO && code <= PERSIAN_ZERO + 9) out += String(code - PERSIAN_ZERO);
    else if (ch === ARABIC_DECIMAL_SEPARATOR) out += '.';
    else if (ch === ARABIC_THOUSANDS_SEPARATOR || ch === ARABIC_COMMA) out += ',';
    else out += ch;
  }
  return out;
}

/** Currency marks that may sit next to a price. Removed before parsing. */
const CURRENCY = /(?:ر\.?\s?س\.?|ريال|sar|sr|\$|﷼)/gi;
/** Every kind of space, including the no-break spaces Excel exports. */
const SPACES = /[\s\u00A0\u202F\u2007]+/g;

/**
 * A number from a cell, or `null` when the cell is empty or is not a number.
 *
 * Separators, decided per value:
 *   - both `,` and `.` → the LAST one is the decimal point (`1,234.5`, `1.234,5`);
 *   - only commas in groups of three → thousands (`1,234`, `12,345,678`);
 *   - a single comma otherwise → decimal (`12,5`, `1234,5`);
 *   - only dots in groups of three with two or more dots → thousands (`1.234.567`).
 *
 * The one ambiguous case, `1,250`, is read as one thousand two hundred and
 * fifty: in these files a comma between digit groups is far more often a
 * thousands separator than a decimal comma with three decimals.
 */
export function parseLocaleNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return null;

  let s = toAsciiDigits(String(value)).replace(CURRENCY, '').replace(SPACES, '');
  // `'15`: Excel's leading apostrophe that stores a number as text.
  s = s.replace(/^['’‘]+/, '');
  if (s === '') return null;

  let sign = '';
  if (/^[+-]/.test(s)) {
    sign = s[0] === '-' ? '-' : '';
    s = s.slice(1);
  }
  if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return null;

  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  let normalized: string;

  if (lastComma >= 0 && lastDot >= 0) {
    const decimal = lastComma > lastDot ? ',' : '.';
    const thousands = decimal === ',' ? '.' : ',';
    const [int, frac, ...rest] = s.split(decimal);
    if (rest.length > 0) return null; // two decimal points
    if (!new RegExp(`^\\d{1,3}(\\${thousands}\\d{3})*$`).test(int)) return null;
    normalized = `${int.split(thousands).join('')}.${frac}`;
  } else if (lastComma >= 0) {
    if (/^\d{1,3}(,\d{3})+$/.test(s)) normalized = s.replace(/,/g, '');
    else if (/^\d*,\d+$/.test(s)) normalized = s.replace(',', '.');
    else return null;
  } else if (lastDot >= 0) {
    if (/^\d{1,3}(\.\d{3}){2,}$/.test(s)) normalized = s.replace(/\./g, '');
    else if (/^\d*\.\d+$|^\d+\.$/.test(s)) normalized = s;
    else return null;
  } else {
    normalized = s;
  }

  const n = Number(sign + normalized);
  return Number.isFinite(n) ? n : null;
}

/**
 * The text of a SKU or barcode cell, ready to compare and to write back.
 *
 *   - a number is written in plain digits, never exponential and never in a
 *     locale's digits (`plainNumberString`);
 *   - text is trimmed and its Arabic-Indic digits become ASCII, because a
 *     scanner and Rewaa's importer only know ASCII digits.
 *
 * Leading zeros are kept (decision D7: `00123` ≠ `123`).
 */
export function identifierText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return plainNumberString(value);
  return toAsciiDigits(String(value)).trim();
}

/**
 * True for a TEXT cell that holds scientific notation (`6.28E+12`). Its digits
 * were lost before the file reached us, so it cannot be repaired — only flagged.
 */
export function isLostScientificText(value: unknown): boolean {
  return typeof value === 'string' && isScientificNotation(value);
}
