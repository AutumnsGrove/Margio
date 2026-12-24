import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { goTo, goToSettings, goToUpdates, openApp, openCapture, openNote } from './helpers';

async function axe(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(
    results.violations.map(
      (v) =>
        `${v.id}: ${v.nodes.map((n) => `${n.target.join(' ')} (${n.any.map((a) => a.message).join('; ')})`).join(', ')}`,
    ),
  ).toEqual([]);
}

test('axe: the editor, reading mode, the note list, settings and updates are clean', async ({
  page,
}) => {
  await openApp(page);
  await openNote(page, 'Slow software');
  await axe(page);

  await page.getByRole('button', { name: 'Reading' }).click();
  await expect(page.getByRole('article', { name: 'Reading mode' })).toBeVisible();
  await axe(page);
  await page.getByRole('button', { name: 'Live preview' }).click();

  await page.locator('button[aria-label="Notes"]:visible').first().click();
  await expect(page.getByRole('complementary', { name: 'Note list' })).toBeVisible();
  await axe(page);
  await page.getByRole('button', { name: 'Close' }).click();

  // The note menu, the rename field and the delete confirmation dialog are all axe-clean.
  await page.getByRole('button', { name: 'Note actions' }).click();
  await expect(page.getByRole('menu', { name: 'Note actions' })).toBeVisible();
  await axe(page);
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await expect(page.getByRole('textbox', { name: 'Note title' })).toBeVisible();
  await axe(page);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Note actions' }).click();
  await page.getByRole('menuitem', { name: 'Delete note' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await axe(page);
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

  if (await page.locator('nav.rail').isVisible()) {
    await page.locator('nav.rail button[aria-label="Settings"]').click();
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
    await axe(page);
  }
  await goToUpdates(page);
  await expect(page.getByRole('heading', { name: 'Updates' })).toBeVisible();
  await axe(page);
});

test('axe: an expanded folder in the Folders tab is clean', async ({ page }) => {
  await openApp(page);
  await page.locator('button[aria-label="Notes"]:visible').first().click();
  const panel = page.getByRole('complementary', { name: 'Note list' });
  await panel.getByRole('tab', { name: 'Folders' }).click();
  await panel.getByRole('button', { name: 'Notes, 3 notes' }).click();
  await expect(panel.getByRole('group', { name: 'Notes in Notes' })).toBeVisible();
  await axe(page);
});

test('axe: the opening screen with no note open is clean', async ({ page }) => {
  await openApp(page);
  await axe(page);
});

test('axe: capture, Today, the slip box and the daily settings are clean', async ({ page }) => {
  await openApp(page);
  const sheet = await openCapture(page);
  await axe(page);
  await sheet.getByRole('button', { name: 'Folder: Inbox' }).click();
  await axe(page);
  await sheet.getByRole('button', { name: /^Folder:/ }).click();
  await sheet.getByRole('button', { name: 'Fleeting', exact: true }).click();
  await axe(page);
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();

  await goTo(page, 'Today');
  await expect(page.locator('section.daily h1')).toBeVisible();
  await axe(page);

  await goTo(page, 'Slip box');
  await expect(page.getByRole('heading', { level: 1, name: 'Slip box' })).toBeVisible();
  await axe(page);

  await goTo(page, 'Settings');
  await page.getByRole('button', { name: /Daily notes/ }).click();
  await expect(page.getByRole('heading', { name: 'Daily notes' })).toBeVisible();
  await axe(page);
});

test('axe: history, trash, device storage and first sync are clean', async ({ page }) => {
  await openApp(page);
  await openNote(page, 'Slow software');

  // The note drawer's History tab.
  await page.getByRole('button', { name: /backlinks?$/ }).click();
  const panel = page.getByRole('complementary', { name: 'Links' });
  await panel.getByRole('tab', { name: 'History' }).click();
  await expect(panel.getByText(/Versions \(/)).toBeVisible();
  await axe(page);
  await panel.getByRole('button', { name: 'Close' }).click();

  // History as its own screen from the note menu.
  await page.getByRole('button', { name: 'Note actions' }).click();
  await page.getByRole('menuitem', { name: 'History' }).click();
  await expect(page.getByRole('heading', { name: /^History: / })).toBeVisible();
  await axe(page);
  await page.getByRole('button', { name: 'Back to note' }).click();

  // Settings > This device (storage sizing and persist).
  await goToSettings(page);
  await page
    .locator('main')
    .getByRole('button', { name: /^This device/ })
    .click();
  await expect(page.getByRole('heading', { name: 'This device', exact: true })).toBeVisible();
  await axe(page);
  await page.locator('main').getByRole('button', { name: 'Settings' }).click();

  // Settings > Your data > First sync, then Trash.
  await page
    .locator('main')
    .getByRole('button', { name: /^Your data/ })
    .click();
  await page.getByRole('button', { name: 'First sync' }).click();
  await expect(page.getByRole('heading', { name: 'Bringing your notes here' })).toBeVisible();
  await axe(page);
  await page.getByRole('button', { name: 'Close' }).click();

  await goToSettings(page);
  await page
    .locator('main')
    .getByRole('button', { name: /^Your data/ })
    .click();
  await page
    .locator('main')
    .getByRole('button', { name: /^Trash \(/ })
    .click();
  await expect(page.getByRole('heading', { name: 'Trash', exact: true })).toBeVisible();
  await axe(page);
});
