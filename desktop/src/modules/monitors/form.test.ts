import { describe, expect, it } from 'vitest';
import { changedFields, DEFAULT_INTERVAL, tagError, validateForm, type FormValues } from './form';

const valid: FormValues = { name: 'Church site', url: 'https://church.example/', interval: '60', tags: [] };

describe('validateForm', () => {
  it('starts the interval at 60 seconds', () => {
    expect(DEFAULT_INTERVAL).toBe('60');
  });

  it('accepts good values and returns the input to send', () => {
    const { errors, input } = validateForm({ ...valid, tags: [{ name: '3rd-party', colour: 'blue' }] });
    expect(errors).toEqual({});
    expect(input).toEqual({
      name: 'Church site',
      url: 'https://church.example/',
      interval_s: 60,
      tags: [{ name: '3rd-party', colour: 'blue' }],
    });
  });

  it('trims the name and the URL', () => {
    const { input } = validateForm({ ...valid, name: '  Church site ', url: ' https://church.example/ ' });
    expect(input?.name).toBe('Church site');
    expect(input?.url).toBe('https://church.example/');
  });

  it('refuses an empty name, and a name over 60 characters', () => {
    expect(validateForm({ ...valid, name: '' }).errors.name).toBe('Enter a name of 1 to 60 characters.');
    expect(validateForm({ ...valid, name: '   ' }).errors.name).toBe('Enter a name of 1 to 60 characters.');
    expect(validateForm({ ...valid, name: 'x'.repeat(61) }).errors.name).toBe('Enter a name of 1 to 60 characters.');
    expect(validateForm({ ...valid, name: 'x'.repeat(60) }).errors.name).toBeUndefined();
  });

  it('refuses a URL that is not http or https', () => {
    for (const url of ['', 'church.example', 'ftp://church.example', 'https://', 'javascript:alert(1)']) {
      expect(validateForm({ ...valid, url }).errors.url, url).toBe('Enter a URL that starts with http:// or https://.');
    }
    expect(validateForm({ ...valid, url: 'HTTP://church.example' }).errors.url).toBeUndefined();
  });

  it('refuses an interval under 60 seconds, over a day, or not a whole number', () => {
    const message = 'Enter a whole number of seconds from 60 to 86400.';
    for (const interval of ['59', '0', '-60', '', 'abc', '60.5', '86401', '1e3']) {
      expect(validateForm({ ...valid, interval }).errors.interval_s, interval).toBe(message);
    }
    for (const interval of ['60', ' 300 ', '86400']) {
      expect(validateForm({ ...valid, interval }).errors.interval_s, interval).toBeUndefined();
    }
  });

  it('reports every bad field at once, and returns no input', () => {
    const { errors, input } = validateForm({ name: '', url: 'nope', interval: '5', tags: [] });
    expect(Object.keys(errors).sort()).toEqual(['interval_s', 'name', 'url']);
    expect(input).toBeNull();
  });
});

describe('tagError', () => {
  it('accepts a name of 1 to 24 characters', () => {
    expect(tagError('a')).toBeNull();
    expect(tagError('x'.repeat(24))).toBeNull();
  });

  it('refuses an empty name and one over 24 characters', () => {
    const message = 'Give each tag a name of 1 to 24 characters and a colour from the list.';
    expect(tagError('')).toBe(message);
    expect(tagError('   ')).toBe(message);
    expect(tagError('x'.repeat(25))).toBe(message);
  });
});

describe('changedFields', () => {
  const original = { name: 'Church site', url: 'https://church.example/', interval_s: 60, tags: [{ name: 'a', colour: 'blue' as const }] };
  const same = { ...original, tags: [{ name: 'a', colour: 'blue' as const }] };

  it('is empty when nothing changed', () => {
    expect(changedFields(original, same)).toEqual({});
  });

  it('holds only what changed', () => {
    expect(changedFields(original, { ...same, name: 'Renamed' })).toEqual({ name: 'Renamed' });
    expect(changedFields(original, { ...same, interval_s: 300 })).toEqual({ interval_s: 300 });
    expect(changedFields(original, { ...same, tags: [] })).toEqual({ tags: [] });
    expect(changedFields(original, { ...same, tags: [{ name: 'a', colour: 'red' }] })).toEqual({
      tags: [{ name: 'a', colour: 'red' }],
    });
  });

  it('leaves the URL out when it is the same, so the Worker does not reset the status', () => {
    expect(changedFields(original, { ...same, name: 'Renamed' })).not.toHaveProperty('url');
    expect(changedFields(original, { ...same, url: 'https://new.example/' })).toEqual({ url: 'https://new.example/' });
  });
});
