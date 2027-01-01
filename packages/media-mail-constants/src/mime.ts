/**
 * Shared MIME type constants for file uploads across the ecosystem.
 */

export const PHOTO_MIMES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
  'image/svg+xml',
  'image/svg',
] as const;

export const VIDEO_MIMES = [
  'video/mp4',
  'video/webm',
  'video/quicktime', // .mov
  'video/x-matroska',
  'video/mkv',
  'video/mpeg',
] as const;

export const PDF_MIMES = ['application/pdf'] as const;

export const ALL_ALLOWED_MIME_TYPES = [...PHOTO_MIMES, ...VIDEO_MIMES, ...PDF_MIMES] as const;

export type AllowedMimeType = (typeof ALL_ALLOWED_MIME_TYPES)[number];
