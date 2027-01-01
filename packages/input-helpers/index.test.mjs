import { expect, it } from 'vitest';
import * as api from '@barkbyborders/input-helpers';

it('handles blanks and fallbacks', () => {
  expect(api.parseBoolean(' YES ')).toBe(true);
  expect(api.parseBoolean('?')).toBeUndefined();
  expect(api.parsePositiveInteger('-1', 3)).toBe(3);
  expect(api.sanitizeString(' ')).toBeNull();
  expect(api.toOptionalString(null)).toBeUndefined();
});

it('normalizes flags without treating unknown values as false', () => {
  for (const value of [true, 1, 'true', 'True', '1', ' yes ']) expect(api.parseBoolean(value)).toBe(true);
  for (const value of [false, 0, 'false', '0', ' NO ']) expect(api.parseBoolean(value)).toBe(false);
  for (const value of [undefined, null, '', 'maybe', '2']) expect(api.parseBoolean(value)).toBeUndefined();
});

it('uses a positive decimal prefix and otherwise returns the supplied fallback', () => {
  for (const [text, result] of [['5', 5], ['100', 100], ['10px', 10], [' 09.7', 9]]) {
    expect(api.parsePositiveInteger(text, 7)).toBe(result);
  }
  for (const value of ['0', '-3', 'abc', '', undefined, '9'.repeat(400)]) {
    expect(api.parsePositiveInteger(value, 7)).toBe(7);
  }
});

it('trims nullable strings but preserves form whitespace and ignores file entries', () => {
  expect(api.sanitizeString('  sample  ')).toBe('sample');
  for (const value of ['', ' \t', null, undefined]) expect(api.sanitizeString(value)).toBeNull();
  for (const text of ['', '  sample  ']) expect(api.toOptionalString(text)).toBe(text);
  const form = new FormData();
  form.set('upload', new File([], 'empty.txt'));
  expect(api.toOptionalString(form.get('upload'))).toBeUndefined();
  expect(api.toOptionalString(form.get('absent'))).toBeUndefined();
});
