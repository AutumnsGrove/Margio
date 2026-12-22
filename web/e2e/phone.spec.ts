import { expect, test, type Page } from '@playwright/test';

import {
  deleteNotes,
  noteContent,
  openApp,
  replicaContent,
  syntheticTitle,
  waitInReplica,
} from './helpers';

const isPhone = (page: Page): boolean => (page.viewportSize()?.width ?? 1280) <= 760;

test.describe('the phone (S8b)', () => {
  test('cold start goes straight to the capture sheet with no network and loses nothing', async ({
    page,
    request,
  }) => {
    test.skip(!isPhone(page), 'phone layout only');
    const title = syntheticTitle('Phone offline');
    const path = `Inbox/${title}.md`;
    try {
      // First visit online: install the worker and cache the shell.
      await page.goto('/');
      await page.evaluate(() => navigator.serviceWorker.ready);
      await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);

      // No network at all: the shell comes from the worker, the sheet opens first, and the capture
      // queues in the replica's outbox.
      await page.context().setOffline(true);
      await page.reload();
      const sheet = page.getByRole('dialog', { name: 'Quick capture' });
      await expect(sheet).toBeVisible();
      await sheet.getByLabel('Title').fill(title);
      await sheet
        .getByRole('textbox', { name: 'What do you want to capture?' })
        .fill('captured with no signal');
      await sheet.getByRole('button', { name: 'Save' }).click();
      await expect(sheet).toBeHidden();
      await expect(page.getByText('Saved on this device, will send when online')).toBeVisible();
      await waitInReplica(page, path, 'captured with no signal');

      // A second offline cold start still shows the sheet first, and the words are in the replica.
      await page.reload();
      await expect(page.getByRole('dialog', { name: 'Quick capture' })).toBeVisible();
      await page.keyboard.press('Escape');
      expect(await replicaContent(page, path)).toContain('captured with no signal');
      await page.locator('nav[aria-label="Main"] button[aria-label="Notes"]:visible').click();
      await page
        .getByRole('tabpanel')
        .getByRole('button', { name: new RegExp(title) })
        .first()
        .click();
      await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
      await expect(page.locator('.cm-content')).toContainText('captured with no signal');

      // Back online it syncs and lands on the server.
      const pushed = page.waitForResponse(
        (r) =>
          r.url().includes('/api/sync/push') &&
          r.request().method() === 'POST' &&
          r.status() === 200,
      );
      await page.context().setOffline(false);
      await pushed;
      await expect.poll(() => noteContent(request, path)).toContain('captured with no signal');
    } finally {
      await page.context().setOffline(false);
      await deleteNotes(page, request, [path]);
    }
  });

  test('Settings > This device defaults to medium on the phone and shows storage state', async ({
    page,
  }) => {
    test.skip(!isPhone(page), 'phone layout only');
    await openApp(page);
    await page.locator('nav.tabbar button[aria-label="More"]:visible').click();
    await page.locator('main').getByRole('button', { name: 'Settings', exact: true }).click();
    await page
      .locator('main')
      .getByRole('button', { name: /^This device/ })
      .click();
    await expect(page.getByRole('heading', { name: 'This device', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Medium' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByText(/with text here/)).toBeVisible();
    await expect(page.getByText(/Persistent|Not kept|browser cannot say/)).toBeVisible();
  });

  test('an outbox entry older than two days shows the slow-software warning with Export note', async ({
    page,
  }) => {
    await openApp(page);
    // Seed a failed outbox entry three days old straight into the replica.
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('ink');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('outbox', 'readwrite');
        tx.objectStore('outbox').put({
          seq: 9001,
          op: {
            mutation_id: 9001,
            kind: 'note.update',
            path: 'Notes/Stuck.md',
            base_hash: 'abc',
            content: 'waiting words',
          },
          status: 'failed',
          conflict: { base_hash: 'abc', head_hash: '', head_deleted: false, reason: 'too_large' },
          createdAt: Date.now() - 3 * 24 * 3600 * 1000,
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    });
    await page.reload();
    await expect(page.locator('.app[data-ready="true"]')).toBeAttached();
    // The phone's cold start opens the capture sheet first; close it to reach the rail.
    const sheet = page.getByRole('dialog', { name: 'Quick capture' });
    if (await sheet.isVisible()) {
      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
    }
    const rail = page.locator('nav.rail button[aria-label="Settings"]:visible');
    if ((await rail.count()) > 0) await rail.first().click();
    else {
      await page.locator('nav.tabbar button[aria-label="More"]:visible').click();
      await page.locator('main').getByRole('button', { name: 'Settings', exact: true }).click();
    }
    await page.locator('main').getByRole('button', { name: /^Sync/ }).click();
    await expect(page.getByText(/A change has waited over 2 days/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Export note' })).toBeVisible();
  });
});
