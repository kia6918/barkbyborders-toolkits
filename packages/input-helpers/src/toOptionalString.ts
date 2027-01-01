type FormDataEntryValue =
  | string
  | { readonly name: string; readonly size: number; readonly type: string; readonly lastModified: number };

const toOptionalString = (value: FormDataEntryValue | null): string | undefined => {
  if (typeof value === 'string') {
    return value;
  }
  return undefined;
};

export { toOptionalString };
