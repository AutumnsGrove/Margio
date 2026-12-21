import { expect, test, type Page } from '@playwright/test';

import { openApp, openNote } from './helpers';

/**
 * D31: every screen has a visible way in without the command palette. This walks the visible controls from
 * the editor and fails if a control leads nowhere. Screens that exist in S4 (editor, Reading mode, note
 * list, links, settings, updates, and on the phone More) are all reached by clicking only.
 */
async function hasHeading(page: Page): Promise<boolean> {
  return (await page.getByRole('heading', { level: 1 }).count()) > 0;
}

test('desktop walker: every visible control from the editor leads to a screen', async ({
  page,
}) => {
  test.skip(test.info().project.name.startsWith('phone'), 'the phone walker runs in its own test');
  await openApp(page);
  await openNote(page, 'Slow software');

  // Every main-nav control that is visible opens a screen with a heading.
  const nav = page.locator('nav[aria-label="Main"] button:visible');
  const count = await nav.count();
  expect(count).toBeGreaterThanOrEqual(8);
  for (let i = 0; i < count; i++) {
    const button = nav.nth(i);
    const label = (await button.getAttribute('aria-label')) ?? 'New note';
    await button.click();
    if (label === 'Notes') {
      await expect(page.getByRole('complementary', { name: 'Note list' })).toBeVisible();
      await page.getByRole('button', { name: 'Close' }).click();
    } else if (label === 'Inky Letters, back to the note') {
      await expect(page.getByRole('heading', { level: 1, name: 'Slow software' })).toBeVisible();
    } else if (label === 'Settings') {
      await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
      // From Settings, Updates is one visible click away, and back again.
      await page.getByRole('button', { name: /Updates/ }).click();
      await expect(page.getByRole('heading', { name: 'Updates' })).toBeVisible();
      await page.locator('main').getByRole('button', { name: 'Settings' }).click();
      await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
    } else if (label === 'New note') {
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    } else {
      expect(await hasHeading(page)).toBe(true);
    }
    // Back to the note before the next control.
    await page
      .locator('nav[aria-label="Main"] button[aria-label="Inky Letters, back to the note"]')
      .click();
    await openNote(page, 'Slow software');
  }

  // The reading toggle, the link drawer and the note list are reachable from the note screen itself.
  await page.getByRole('button', { name: 'Reading' }).click();
  await expect(page.getByRole('article', { name: 'Reading mode' })).toBeVisible();
  await page.getByRole('button', { name: 'Live preview' }).click();
  await page
    .getByRole('button', { name: /backlinks?$/ })
    .first()
    .click();
  await expect(page.getByRole('complementary', { name: 'Links' })).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
});

test('phone walker: the tab bar and More reach every screen', async ({ page }) => {
  test.skip(!test.info().project.name.startsWith('phone'), 'desktop-only test');
  await openApp(page);
  await openNote(page, 'Slow software');

  // The rail is hidden; the tab bar carries Notes, New note, Today and More.
  await expect(page.locator('.rail')).toBeHidden();
  const tabs = page.locator('nav.tabbar button:visible');
  // Notes, Search, the plus button, Today and More (D31).
  expect(await tabs.count()).toBe(5);
  for (const label of ['Notes', 'Search', 'Today', 'More', 'New note']) {
    await expect(page.locator(`nav.tabbar button[aria-label="${label}"]`)).toBeVisible();
  }

  await page.locator('nav.tabbar button[aria-label="Notes"]').click();
  await expect(page.getByRole('complementary', { name: 'Note list' })).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();

  await page.locator('nav.tabbar').getByRole('button', { name: 'Today' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Today' })).toBeVisible();

  await page.locator('nav.tabbar').getByRole('button', { name: 'More' }).click();
  await expect(page.getByRole('heading', { name: 'More' })).toBeVisible();
  await expect(page.getByText(/^Build \S+/)).toBeVisible();

  for (const [row, heading] of [
    ['Slip box', 'Slip box'],
    ['Literature', 'Literature'],
    ['Graph', 'Graph'],
  ] as const) {
    await page.locator('nav.tabbar').getByRole('button', { name: 'More' }).click();
    await page.getByRole('button', { name: row }).click();
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
  }

  await page.locator('nav.tabbar').getByRole('button', { name: 'More' }).click();
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  await page.locator('nav.tabbar').getByRole('button', { name: 'More' }).click();
  await page.getByRole('button', { name: 'Updates' }).click();
  await expect(page.getByRole('heading', { name: 'Updates' })).toBeVisible();
});
