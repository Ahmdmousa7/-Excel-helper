import { describe, it, expect } from 'vitest';
import { hasLineBreak, removeLineBreaks, hasHyphen, variableSafeName } from '../../../utils/core/text';

describe('line breaks (rejected in every name)', () => {
  it('detects \\n, \\r\\n and the Unicode separators', () => {
    expect(hasLineBreak('a\nb')).toBe(true);
    expect(hasLineBreak('a\r\nb')).toBe(true);
    expect(hasLineBreak(`a${String.fromCharCode(0x2028)}b`)).toBe(true);
    expect(hasLineBreak('a b')).toBe(false);
  });
  it('replaces each break and its surrounding spaces with one space', () => {
    expect(removeLineBreaks('شاي كرك\n كوب')).toBe('شاي كرك كوب');
    expect(removeLineBreaks('Latte\r\n\r\nHot ')).toBe('Latte Hot');
  });
});

describe('hyphens (rejected in variable product names only)', () => {
  it('detects ASCII and look-alike dashes', () => {
    expect(hasHyphen('a-b')).toBe(true);
    expect(hasHyphen('a – b')).toBe(true);
    expect(hasHyphen('a | b')).toBe(false);
  });
  it('a separating hyphen becomes " | "', () => {
    expect(variableSafeName('برجر لحم - كبير')).toBe('برجر لحم | كبير');
    expect(variableSafeName('Rice – Large')).toBe('Rice | Large');
  });
  it('a joining hyphen becomes a space', () => {
    expect(variableSafeName('Coca-Cola')).toBe('Coca Cola');
  });
  it('never leaves a leading or trailing separator, and removes line breaks', () => {
    expect(variableSafeName('- Tea -')).toBe('Tea');
    expect(variableSafeName('Tea\n- Small')).toBe('Tea | Small');
  });
  it('leaves a clean name unchanged', () => {
    expect(variableSafeName('لاتيه | حار')).toBe('لاتيه | حار');
  });
});
