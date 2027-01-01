import { expect, type Locator, type Page } from '@playwright/test';

import { localEndpoint } from './isolation.js';

/** Compose concrete product objects; the harness knows neither product routes nor selectors. */
export function byTestId(context: Page | Locator, id: string): Locator {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(id)) throw new Error('Expected a stable test ID');
  return context.getByTestId(id);
}

export async function expectVisibleAt(page: Page, target: string, ready: Locator): Promise<void> {
  const expected = localEndpoint(target);
  await expect(page).toHaveURL(expected.href);
  await expect(ready).toBeVisible();
}

export async function expectNumber(
  locator: Locator,
  locale: string,
  value: number,
  options?: Intl.NumberFormatOptions,
): Promise<void> {
  await expect(locator).toHaveText(new Intl.NumberFormat(locale, options).format(value));
}
