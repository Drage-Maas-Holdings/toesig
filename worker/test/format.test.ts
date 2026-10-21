import { describe, expect, it } from 'vitest';
import { formatDuration, sastDateTime, sastTime } from '../src/format';

const utc = (y: number, mo: number, d: number, h: number, mi: number) => Date.UTC(y, mo - 1, d, h, mi) / 1000;

describe('sastTime', () => {
  it('adds 2 hours to UTC', () => {
    expect(sastTime(utc(2026, 10, 20, 12, 5))).toBe('14:05');
  });

  it('pads the hour and minute to two digits on a 24-hour clock', () => {
    expect(sastTime(utc(2026, 10, 20, 7, 3))).toBe('09:03');
    expect(sastTime(utc(2026, 10, 20, 21, 59))).toBe('23:59');
  });

  it('has no daylight saving', () => {
    expect(sastTime(utc(2026, 1, 15, 12, 0))).toBe('14:00');
    expect(sastTime(utc(2026, 7, 15, 12, 0))).toBe('14:00');
  });
});

describe('sastDateTime', () => {
  it('writes the date and time as 20 October 2026 14:05', () => {
    expect(sastDateTime(utc(2026, 10, 20, 12, 5))).toBe('20 October 2026 14:05');
  });

  it('has no leading zero on the day', () => {
    expect(sastDateTime(utc(2026, 7, 8, 8, 0))).toBe('8 July 2026 10:00');
  });

  it('moves to the next day, month and year past midnight SAST', () => {
    expect(sastDateTime(utc(2026, 10, 20, 22, 30))).toBe('21 October 2026 00:30');
    expect(sastDateTime(utc(2026, 10, 31, 22, 0))).toBe('1 November 2026 00:00');
    expect(sastDateTime(utc(2026, 12, 31, 23, 59))).toBe('1 January 2027 01:59');
  });
});

describe('formatDuration', () => {
  it.each([
    [0, '<1 min'],
    [59, '<1 min'],
    [60, '1 min'],
    [119, '1 min'],
    [180, '3 min'],
    [59 * 60, '59 min'],
    [3600, '1 h'],
    [72 * 60, '1 h 12 min'],
    [2 * 3600, '2 h'],
    [23 * 3600 + 59 * 60, '23 h 59 min'],
    [86_400, '1 d'],
    [86_400 + 3 * 3600 + 20 * 60, '1 d 3 h'],
    [3 * 86_400, '3 d'],
  ])('writes %i seconds as "%s"', (seconds, text) => {
    expect(formatDuration(seconds)).toBe(text);
  });
});
