import { createServer } from 'node:http';
import { expect, test, type Page } from '@playwright/test';
import {
  createIdentity, reserveLoopbackPort, TEST_RUN_HEADER, waitForHttp, withResources,
} from '@barkbyborders/playwright-testing';
import { byTestId, expectNumber, expectVisibleAt } from '@barkbyborders/playwright-testing/browser';

class Reading {
  constructor(readonly page: Page) {}

  async check(url: string, run: string) {
    await this.page.goto(url);
    const panel = byTestId(this.page, 'meter');
    await expectVisibleAt(this.page, url, panel);
    await expect(panel).toHaveAttribute('data-run', run);
    await expectNumber(byTestId(panel, 'value'), 'fr-CA', 12.5);
    await expectNumber(byTestId(panel, 'change'), 'en-US', 0.25, { style: 'percent' });
  }
}

test('a local page exposes the expected run and localized readings', async ({ page }, info) => {
  const run = createIdentity('meter').test(info.parallelIndex, info.testId, info.retry, info.repeatEachIndex);
  await withResources('test', async scope => {
    const lease = await reserveLoopbackPort(scope);
    const server = createServer((_request, response) => {
      response.setHeader(TEST_RUN_HEADER, run);
      response.setHeader('Content-Type', 'text/html;charset=utf-8');
      response.end(`<section data-testid="meter" data-run="${run}">
        <output data-testid="value">12,5</output>
        <output data-testid="change">25%</output>
      </section>`);
    });
    scope.register('server', () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    }));
    await lease.release();
    await new Promise<void>((resolve, reject) => {
      server.listen(lease.port, '127.0.0.1', resolve).once('error', reject);
    });
    const url = `http://127.0.0.1:${lease.port}/reading`;
    await waitForHttp(url, { expectedIdentity: run, timeoutMs: 2_000 });
    await new Reading(page).check(url, run);
  });
});
