import { describe, expect, it } from 'vitest';
import { errorField, errorKind, errorMessage } from './errors';

describe('errorMessage', () => {
  it('reads the message of a command error', () => {
    expect(errorMessage({ kind: 'network', message: 'The Worker could not be reached.' })).toBe(
      'The Worker could not be reached.',
    );
  });

  it('accepts a plain string and an Error', () => {
    expect(errorMessage('Plain text')).toBe('Plain text');
    expect(errorMessage(new Error('Boom'))).toBe('Boom');
  });

  it('falls back to a generic message', () => {
    expect(errorMessage(undefined)).toBe('Something went wrong.');
    expect(errorMessage({ kind: 'x' })).toBe('Something went wrong.');
  });
});

describe('errorKind', () => {
  it('returns the kind of a command error, and undefined for anything else', () => {
    expect(errorKind({ kind: 'no_key', message: 'm' })).toBe('no_key');
    expect(errorKind('text')).toBeUndefined();
    expect(errorKind(null)).toBeUndefined();
  });
});

describe('errorField', () => {
  it('returns the form field the Worker named, and undefined when there is none', () => {
    expect(errorField({ kind: 'invalid', message: 'm', field: 'interval_s' })).toBe('interval_s');
    expect(errorField({ kind: 'invalid', message: 'm' })).toBeUndefined();
    expect(errorField('text')).toBeUndefined();
  });
});
