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

it('bounds identity components and hashes arbitrary seed material', () => {
  for (const label of ['', '../dir', 'a/b', 'a'.repeat(65)]) expect(() => api.createIdentity(label)).toThrow(/resource key/);
  for (const seed of ['', 'x'.repeat(257)]) expect(() => api.createIdentity('job', seed)).toThrow(/seed/);
  const id = api.createIdentity('job', '../opaque input');
  expect(id.runId).toMatch(/^job-[a-f0-9]{16}$/);
  for (const n of [-1, 0.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => id.worker(n)).toThrow(/index/);
    expect(() => id.test(0, 'case', n)).toThrow(/index/);
    expect(() => id.test(0, 'case', 0, n)).toThrow(/index/);
  }
});

it('refuses missing or unsafe process identities before probing', async () => {
  expect(api.TEST_RUN_HEADER).toBe('x-fixture-test-run');
  for (const expectedIdentity of [undefined, '', '../job', 'a\nb', 'a'.repeat(129)]) {
    await expect(api.waitForHttp('http://127.0.0.1:5001/', {
      timeoutMs: 100, processStopped: new AbortController().signal, expectedIdentity,
    })).rejects.toThrow(/opaque synthetic run identity/);
  }
});

it('rejects unstable selectors and external targets before browser interaction', async () => {
  for (const id of ['', 'two words', '#selector', 'a'.repeat(129)]) {
    expect(() => byTestId({}, id)).toThrow(/stable test ID/);
  }
  const { expectVisibleAt } = await import('@barkbyborders/playwright-testing/browser');
  await expect(expectVisibleAt({}, 'https://example.invalid/', {})).rejects.toThrow(/disposable/);
});
