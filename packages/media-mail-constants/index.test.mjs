import { expect, it } from 'vitest';
import * as api from '@barkbyborders/media-mail-constants';

it('distinguishes formats and provider subsets', () => {
  expect(api.ALL_ALLOWED_MIME_TYPES).toContain('application/pdf');
  expect(api.SMTP_API_PROVIDER_OPTIONS).not.toContain(api.SMTP_PROVIDER_VALUES.CUSTOM);
});

it('preserves the complete ordered upload lists including alternate spellings', () => {
  const images = ['jpeg', 'png', 'webp', 'gif', 'heic', 'heif', 'svg+xml', 'svg'].map(x => 'image/' + x);
  const videos = ['mp4', 'webm', 'quicktime', 'x-matroska', 'mkv', 'mpeg'].map(x => 'video/' + x);
  expect(api.PHOTO_MIMES).toEqual(images);
  expect(api.VIDEO_MIMES).toEqual(videos);
  expect(api.PDF_MIMES).toEqual(['application/pdf']);
  expect(api.ALL_ALLOWED_MIME_TYPES).toEqual([...images, ...videos, 'application/pdf']);
});

it('keeps the provider keys, option order and narrower API list stable', () => {
  const options = ['brevo', 'custom', 'mailgun', 'mailerlite', 'resend', 'sender', 'sendgrid', 'sendpulse'];
  expect(api.SMTP_PROVIDER_VALUES).toEqual(Object.fromEntries(options.map(x => [x.toUpperCase(), x])));
  expect(api.SMTP_PROVIDER_OPTIONS).toEqual(options);
  expect(api.SMTP_API_PROVIDER_OPTIONS).toEqual(['brevo', 'sender', 'mailerlite', 'sendpulse', 'resend', 'sendgrid']);
});
