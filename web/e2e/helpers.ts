import { expect, type Page } from '@playwright/test';

/** Boots the app and waits for the shell to leave its opening state. */
export async function openApp(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'No note open' })).toBeVisible();
}

/** A locator for controls actually visible in the current layout (rail on desktop, tab bar on phone). */
export function navButton(page: Page, name: string) {
  return page
    .locator(`nav[aria-label="Main"] button:visible`)
    .filter({ hasText: name })
    .or(page.locator(`nav[aria-label="Main"] button[aria-label="${name}"]:visible`));
}

/** Opens the note list slide-over and picks a note by its title. */
export async function openNote(page: Page, title: string): Promise<void> {
  await page.locator('nav[aria-label="Main"] button[aria-label="Notes"]:visible').click();
  await page
    .getByRole('tabpanel')
    .getByRole('button', { name: new RegExp(title) })
    .first()
    .click();
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
}

/** Waits for the debounced save and push to settle. */
export async function waitSaved(page: Page): Promise<void> {
  await expect(page.getByText('Saved', { exact: true })).toBeVisible({ timeout: 10_000 });
}

/** Runs an action that should save, and waits until the sync client has pushed it to the server. */
export async function afterPush(page: Page, action: () => Promise<void>): Promise<void> {
  const pushed = page.waitForResponse(
    (r) =>
      r.url().includes('/api/sync/push') && r.request().method() === 'POST' && r.status() === 200,
  );
  await action();
  await pushed;
}

/** Reaches a main-nav destination from either layout: the rail on desktop, the tab bar or More on phone. */
export async function goTo(page: Page, label: string): Promise<void> {
  // A rail button may carry a count after its name ("Slip box, 5 waiting"), so match the prefix too.
  const railBtn = page.locator(
    `nav.rail button[aria-label="${label}"]:visible, nav.rail button[aria-label^="${label},"]:visible`,
  );
  if ((await railBtn.count()) > 0) {
    await railBtn.first().click();
    return;
  }
  const tab = page.locator(
    `nav.tabbar button[aria-label="${label}"]:visible, nav.tabbar button[aria-label^="${label},"]:visible`,
  );
  if ((await tab.count()) > 0) {
    await tab.first().click();
    return;
  }
  await page.locator('nav.tabbar button[aria-label="More"]:visible').click();
  await page.locator('main').getByRole('button', { name: label, exact: true }).click();
}

/** Reaches the Updates page from either layout (Settings > App > Updates on desktop, More on the phone). */
export async function goToUpdates(page: Page): Promise<void> {
  const railBtn = page.locator('nav.rail button[aria-label="Settings"]:visible');
  if ((await railBtn.count()) > 0) {
    await railBtn.first().click();
    await page
      .locator('main')
      .getByRole('button', { name: /Updates/ })
      .click();
    return;
  }
  await page.locator('nav.tabbar button[aria-label="More"]:visible').click();
  await page.locator('main').getByRole('button', { name: 'Updates' }).click();
}
