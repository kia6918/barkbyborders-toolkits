type NullableString = string | null | undefined;

const sanitizeString = (value: NullableString): string | null => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
};

export { sanitizeString };
export type { NullableString };
