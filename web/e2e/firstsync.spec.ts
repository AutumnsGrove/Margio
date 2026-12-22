import { expect, test } from '@playwright/test';

import { deleteNotes, goToSettings, openApp } from './helpers';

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
    request,
  }) => {
    test.skip((page.viewportSize()?.width ?? 1280) <= 760, 'the phone cold-starts to capture');
    // Hold the first answers inside the page's own fetch so the fresh-device screen can be seen
    // before the sync lands (WebKit's page.route does not reach requests once a worker controls the page).
    // An `_ink/` note (the daily settings) is counted by /api/status but hidden from the note list, so
    // the fresh device must still settle on the shell once the sync pass has completed.
    await page.goto('/healthz');
    const origin = new URL(page.url()).origin;
    const res = await page.request.post(`${origin}/api/sync/push`, {
      headers: { Origin: origin },
      data: {
        device: { id: 'e2e-firstsync', name: 'e2e firstsync' },
        ops: [
          {
            mutation_id: 1,
            kind: 'note.create',
            path: '_ink/settings.md',
            content: '---\ntimezone: America/New_York\nday_start: 0\n---\n',
          },
        ],
      },
    });
    expect(res.ok()).toBe(true);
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
    try {
      await page.goto('/');
      await expect(page.getByRole('heading', { name: 'Bringing your notes here' })).toBeVisible();
      await expect(page.getByRole('progressbar', { name: 'Notes arriving' })).toBeVisible();
      // Once the first sync completes the screen steps aside for the shell on its own.
      await expect(page.getByRole('heading', { name: 'No note open' })).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByRole('heading', { name: 'Bringing your notes here' })).toBeHidden();
      // The settings link agrees afterwards: the list is done and the wanted bodies are in.
      await goToSettings(page);
      await page
        .locator('main')
        .getByRole('button', { name: /^Your data/ })
        .click();
      await page.getByRole('button', { name: 'First sync' }).click();
      await expect(page.getByText(/List of notes/)).toBeVisible();
      await expect(page.getByRole('progressbar', { name: 'Notes arriving' })).toHaveAttribute(
        'aria-valuenow',
        '100',
      );
    } finally {
      await deleteNotes(page, request, ['_ink/settings.md']);
    }
  });
});
