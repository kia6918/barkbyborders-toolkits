import { expect, it } from 'vitest';
import * as api from '@barkbyborders/input-helpers';

it('handles blanks and fallbacks', () => {
  expect(api.parseBoolean(' YES ')).toBe(true);
  expect(api.parseBoolean('?')).toBeUndefined();
  expect(api.parsePositiveInteger('-1', 3)).toBe(3);
  expect(api.sanitizeString(' ')).toBeNull();
  expect(api.toOptionalString(null)).toBeUndefined();
});
