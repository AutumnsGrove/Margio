import { expect, test } from '@playwright/test';

import {
  captureNote,
  deleteNotes,
  goToSettings,
  openApp,
  openSyncSettings,
  syntheticTitle,
  waitInReplica,
} from './helpers';

test.describe('sync now and honest failure reasons (issue #35)', () => {
  test('Sync now forces a pass; a failed pass says why and Try again recovers', async ({
    page,
  }) => {
    // Fail the network deterministically without the browser's offline event, so Try again is the only
    // way back and the test cannot race an automatic online sync.
    await page.addInitScript(() => {
      const real = window.fetch.bind(window);
      const w = window as Window & { __failFetch?: boolean };
      w.__failFetch = false;
      window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        if (w.__failFetch) return Promise.reject(new TypeError('Failed to fetch'));
        return real(input, init);
      }) as typeof fetch;
    });
    await openApp(page);
    await openSyncSettings(page);
    const state = page.locator('section.prefs dl.kv dd').first();
    await expect(state).toHaveText('Saved');

    const pass = page.waitForResponse(
      (r) => r.url().includes('/api/sync/since') && r.status() === 200,
    );
    await page.getByRole('button', { name: 'Sync now', exact: true }).click();
    await pass;
    await expect(state).toHaveText('Saved');

    await page.evaluate(() => {
      (window as Window & { __failFetch?: boolean }).__failFetch = true;
    });
    await page.getByRole('button', { name: 'Sync now', exact: true }).click();
    await expect(page.getByText(/Could not reach the server/)).toBeVisible();
    await expect(page.getByText(/Tailscale is connected/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try again', exact: true })).toBeVisible();
    await expect(state).toHaveText('Offline');

    await page.evaluate(() => {
      (window as Window & { __failFetch?: boolean }).__failFetch = false;
    });
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await expect(page.getByText(/Could not reach the server/)).toHaveCount(0);
    await expect(state).toHaveText('Saved');
  });

  test('a settings change written offline counts in Waiting to send after a failed Sync now', async ({
    page,
  }) => {
    await openApp(page);
    await page.context().setOffline(true);
    try {
      await goToSettings(page);
      await page
        .locator('main')
        .getByRole('button', { name: /^Daily notes/ })
        .click();
      await expect(page.getByRole('heading', { name: 'Daily notes' })).toBeVisible();
      // Save settings offline: this queues an outbox op and calls syncNow without pushSoon.
      await page.getByRole('button', { name: '3 am', exact: true }).click();
      await openSyncSettings(page);
      await expect(page.getByRole('button', { name: 'Try again', exact: true })).toBeVisible();
      const waiting = page.locator('section.prefs dl.kv dd').nth(1);
      await expect(waiting).toHaveText('1');
    } finally {
      await page.context().setOffline(false);
    }
  });

  test('a note written offline waits in the outbox, then Try again pushes it', async ({
    page,
    request,
  }) => {
    const title = syntheticTitle('Sync retry');
    const path = `Inbox/${title}.md`;
    try {
      await openApp(page);
      await page.context().setOffline(true);
      await captureNote(page, {
        dest: 'New note',
        title,
        text: 'written while offline, sent on retry',
        expectPush: false,
      });
      await waitInReplica(page, path, 'written while offline, sent on retry');
      await openSyncSettings(page);
      await expect(page.getByText('Waiting to send')).toBeVisible();
      const waiting = page.locator('section.prefs dl.kv dd').nth(1);
      await expect(waiting).toHaveText('1');
      await expect(page.getByRole('button', { name: 'Try again', exact: true })).toBeVisible();

      await page.context().setOffline(false);
      // Going back online may run a pass by itself; press Try again too when it is still offered.
      const retry = page.getByRole('button', { name: 'Try again', exact: true });
      if (await retry.isVisible().catch(() => false)) {
        await retry.click({ timeout: 1000 }).catch(() => undefined);
      }
      await expect(waiting).toHaveText('0');
      await expect(page.getByText(/Could not reach the server/)).toHaveCount(0);
      const res = await request.get(
        `/api/notes/${path
          .split('/')
          .map((seg) => encodeURIComponent(seg))
          .join('/')}`,
      );
      expect(res.status()).toBe(200);
    } finally {
      await page.context().setOffline(false);
      await deleteNotes(page, request, [path]);
    }
  });
});
