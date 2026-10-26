import { describe, expect, it } from 'vitest';
import { accents } from './accents';
import { contrast, textOn } from './contrast';

describe('contrast', () => {
  it('is 21:1 for black on white and 1:1 for a colour on itself', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrast('#3584e4', '#3584e4')).toBeCloseTo(1, 5);
  });

  it('does not depend on the order of the two colours', () => {
    expect(contrast('#1e1e1e', '#f5f5f5')).toBeCloseTo(contrast('#f5f5f5', '#1e1e1e'), 10);
  });
});

describe('textOn', () => {
  it('picks white on a dark colour and black on a light one', () => {
    expect(textOn('#1e1e1e')).toBe('#ffffff');
    expect(textOn('#fafafb')).toBe('#000000');
  });

  it.each(accents.map((a) => [a.name, a.hex]))('reads on the %s accent at 4.5:1 or better', (_name, hex) => {
    expect(contrast(textOn(hex), hex)).toBeGreaterThanOrEqual(4.5);
  });
});
