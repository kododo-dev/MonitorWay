import { describe, expect, it } from 'vitest';
import { valueLinePath } from './valueLine';

describe('valueLinePath', () => {
  it('scales from the minimum to the maximum, negatives included', () => {
    expect(valueLinePath([-1, 1], 10, 10, 0)).toBe('M0.0 10.0 L10.0 0.0');
  });

  it('breaks the line where a value is missing, and draws a lone value as a dot', () => {
    expect(valueLinePath([0.2, 0.4, null, 0.3], 30, 10, 0)).toBe('M0.0 10.0 L10.0 0.0 M30.0 5.0 l0 0');
  });

  it('draws a steady value in the middle, and nothing without values', () => {
    expect(valueLinePath([0.5, 0.5], 10, 10)).toBe('M0.0 5.0 L10.0 5.0');
    expect(valueLinePath([null, null], 10, 10)).toBe('');
  });
});
