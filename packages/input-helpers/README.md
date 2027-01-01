# @barkbyborders/input-helpers

Parse string inputs. parsePositiveInteger accepts a decimal prefix and returns your fallback for nonpositive values. sanitizeString trims whitespace and returns null for blanks. It does not escape HTML. toOptionalString accepts form entries and preserves untrimmed strings.

ES modules only. Run npm run build before packing. Run npm test for contract checks.

The form helper accepts a string, null or a file-shaped object with name, size, type and lastModified. It returns undefined for non-strings and needs no DOM declarations.
