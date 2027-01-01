import { expect, it } from 'vitest';
import * as api from '@barkbyborders/media-mail-constants';

it('distinguishes formats and provider subsets', () => {
  expect(api.ALL_ALLOWED_MIME_TYPES).toContain('application/pdf');
  expect(api.SMTP_API_PROVIDER_OPTIONS).not.toContain(api.SMTP_PROVIDER_VALUES.CUSTOM);
});
