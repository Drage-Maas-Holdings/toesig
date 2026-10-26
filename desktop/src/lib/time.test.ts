import { describe, expect, it } from 'vitest';
import { sastDateTime, sastTime } from './time';

const utc = (y: number, month: number, d: number, h: number, min: number) => Date.UTC(y, month - 1, d, h, min) / 1000;

describe('time', () => {
  it('shows a Unix second in SAST, 24-hour', () => {
    expect(sastTime(utc(2026, 10, 20, 12, 5))).toBe('14:05');
    expect(sastTime(utc(2026, 10, 20, 7, 0))).toBe('09:00');
  });

  it('rolls over midnight, because SAST is UTC+2', () => {
    expect(sastTime(utc(2026, 10, 20, 22, 30))).toBe('00:30');
    expect(sastDateTime(utc(2026, 10, 20, 22, 30))).toBe('21 October 2026 00:30');
  });

  it('writes the date with the month in words', () => {
    expect(sastDateTime(utc(2026, 7, 8, 8, 0))).toBe('8 July 2026 10:00');
    expect(sastDateTime(utc(2026, 10, 20, 12, 5))).toBe('20 October 2026 14:05');
  });

  it('ignores the time zone of the machine', () => {
    const before = process.env.TZ;
    process.env.TZ = 'America/Los_Angeles';
    try {
      expect(sastTime(utc(2026, 10, 20, 12, 5))).toBe('14:05');
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });
});
