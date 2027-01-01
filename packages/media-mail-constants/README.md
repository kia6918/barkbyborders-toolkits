# @barkbyborders/media-mail-constants

Readonly MIME lists and SMTP provider identifiers. PHOTO_MIMES includes SVG. These lists describe formats and provider choices only. Validate content and apply your own security and delivery policy.

ES modules only. Run npm run build before packing. Run npm test for contract checks.

ALL_ALLOWED_MIME_TYPES combines PHOTO_MIMES, VIDEO_MIMES and PDF_MIMES. These include compatibility aliases. Treat client MIME labels as untrusted and verify bytes, size and active content separately.

SMTP_PROVIDER_VALUES maps names to stable identifiers. SMTP_PROVIDER_OPTIONS includes custom servers. SMTP_API_PROVIDER_OPTIONS is a narrower selection that excludes custom servers and Mailgun. Membership describes this list only and makes no claim about provider capabilities or configuration.
