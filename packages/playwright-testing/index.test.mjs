import { expect, it } from 'vitest';
import * as api from '@barkbyborders/playwright-testing';

import { byTestId } from '@barkbyborders/playwright-testing/browser';
it('isolates local runs', async () => {
  expect(api.createIdentity('test', 'seed').worker(0)).toMatch(/-w0$/);
  expect(() => api.localEndpoint('https://example.invalid')).toThrow();
  expect(() => byTestId({}, 'bad id')).toThrow();
  const order = [];
  await api.withResources('test', async (r) => {
    for (const i of [1, 2])
      r.register('item', () => {
        order.push(i);
      });
  });
  expect(order).toEqual([2, 1]);
});
