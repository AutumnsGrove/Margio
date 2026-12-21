import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { goToUpdates, openApp, openNote } from './helpers';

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

  if (await page.locator('nav.rail').isVisible()) {
    await page.locator('nav.rail button[aria-label="Settings"]').click();
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
    await axe(page);
  }
  await goToUpdates(page);
  await expect(page.getByRole('heading', { name: 'Updates' })).toBeVisible();
  await axe(page);
});

test('axe: the opening screen with no note open is clean', async ({ page }) => {
  await openApp(page);
  await axe(page);
});
