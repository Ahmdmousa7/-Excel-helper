import { describe, it, expect } from 'vitest';
import { toAsciiDigits, parseLocaleNumber, identifierText, isLostScientificText } from '../../../utils/core/numbers';

describe('toAsciiDigits', () => {
  it('converts Arabic-Indic and Persian digits and Arabic separators', () => {
    expect(toAsciiDigits('١٢٣٤٥٦٧٨٩٠')).toBe('1234567890');
    expect(toAsciiDigits('۱۲۳')).toBe('123');
    expect(toAsciiDigits('١٬٢٥٠٫٥٠')).toBe('1,250.50');
  });
  it('leaves other text alone', () => {
    expect(toAsciiDigits('SKU-12 أ')).toBe('SKU-12 أ');
  });
});

describe('parseLocaleNumber', () => {
  it.each([
    ['1,234', 1234],
    ['12,345,678', 12345678],
    ['1,234.5', 1234.5],
    ['1.234,5', 1234.5],
    ['1.234.567', 1234567],
    ['12,5', 12.5],
    ['1234,5', 1234.5],
    ['0,75', 0.75],
    ['12.5', 12.5],
    ['.5', 0.5],
    ['١٬٢٥٠٫٥٠', 1250.5],
    ['٢٥', 25],
    ['25 ر.س', 25],
    ['SAR 19.90', 19.9],
    ['-3', -3],
    [' 7 ', 7],
    ['1\u00A0250', 1250],
  ])('%s → %s', (input, expected) => {
    expect(parseLocaleNumber(input)).toBe(expected);
  });

  it('reads the ambiguous 1,250 as one thousand two hundred and fifty', () => {
    expect(parseLocaleNumber('1,250')).toBe(1250);
  });

  it.each(['', '   ', 'abc', '12kg', '1.2.3,4,5', '1,2,3', '--5', null, undefined, true])('%s → null', (input) => {
    expect(parseLocaleNumber(input)).toBeNull();
  });

  it('passes finite numbers through and rejects non-finite ones', () => {
    expect(parseLocaleNumber(42)).toBe(42);
    expect(parseLocaleNumber(Number.NaN)).toBeNull();
    expect(parseLocaleNumber(Infinity)).toBeNull();
  });
});

describe('identifierText', () => {
  it('writes numbers in plain ASCII digits, never exponential', () => {
    expect(identifierText(6287013210006)).toBe('6287013210006');
    expect(identifierText(1e21)).toBe('1000000000000000000000');
  });
  it('keeps leading zeros of text and trims', () => {
    expect(identifierText('  00123 ')).toBe('00123');
  });
  it('turns Arabic-Indic digits into ASCII', () => {
    expect(identifierText('٦٢٨٧٠١٣')).toBe('6287013');
  });
  it('empty for null and undefined', () => {
    expect(identifierText(null)).toBe('');
    expect(identifierText(undefined)).toBe('');
  });
});

describe('isLostScientificText', () => {
  it('flags text cells in scientific notation only', () => {
    expect(isLostScientificText('6.28701E+12')).toBe(true);
    expect(isLostScientificText(6.28701e12)).toBe(false);
    expect(isLostScientificText('E12-SKU')).toBe(false);
  });
});
