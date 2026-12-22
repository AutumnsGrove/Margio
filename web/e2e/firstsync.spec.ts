import { expect, test } from '@playwright/test';

import { goToSettings, openApp } from './helpers';

test.describe('first sync (S8b)', () => {
  test('Settings > Your data opens the first-sync screen and leaves for the note', async ({
    page,
  }) => {
    await openApp(page);
    await goToSettings(page);
    await page
      .locator('main')
      .getByRole('button', { name: /^Your data/ })
      .click();
    await page.getByRole('button', { name: 'First sync' }).click();
    await expect(page.getByRole('heading', { name: 'Bringing your notes here' })).toBeVisible();
    await expect(page.getByRole('progressbar', { name: 'Notes arriving' })).toBeVisible();
    await expect(page.getByText(/List of notes/)).toBeVisible();
    await expect(page.getByText(/Note text/)).toBeVisible();
    await page.getByRole('button', { name: 'Open a note now' }).click();
    await expect(page.getByRole('heading', { name: 'No note open' })).toBeVisible();
  });

  test('a fresh desktop device watches its notes arrive, then lands on the shell', async ({
    page,
  }) => {
    test.skip((page.viewportSize()?.width ?? 1280) <= 760, 'the phone cold-starts to capture');
    // Hold the first answers inside the page's own fetch so the fresh-device screen can be seen
    // before the sync lands (WebKit's page.route does not reach requests once a worker controls the page).
    await page.addInitScript(() => {
      const orig = window.fetch.bind(window);
      window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.includes('/api/status') || url.includes('/api/sync/since')) {
          await new Promise((resolve) => setTimeout(resolve, 600));
        }
        return orig(input, init);
      };
    });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Bringing your notes here' })).toBeVisible();
    await expect(page.getByRole('progressbar', { name: 'Notes arriving' })).toBeVisible();
    // Once the first sync completes the screen steps aside for the shell on its own.
    await expect(page.getByRole('heading', { name: 'No note open' })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByRole('heading', { name: 'Bringing your notes here' })).toBeHidden();
  });
});
