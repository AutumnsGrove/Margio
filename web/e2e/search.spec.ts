import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import {
  deleteNotes,
  dismissCapture,
  goTo,
  openApp,
  openCapture,
  syntheticTitle,
  waitInReplica,
} from './helpers';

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

const switcher = (page: Page) => page.getByRole('dialog', { name: 'Quick switcher' });
const palette = (page: Page) => page.getByRole('dialog', { name: 'Command palette' });
/** The one box both overlays share: the switcher is the palette with notes in it (D27). */
const box = (page: Page) => page.getByRole('combobox');
/** Types a query into the palette: the leading > is what keeps the box in command mode. */
const fillPalette = (page: Page, query: string) => box(page).fill(`>${query}`);

test.describe('search (S6b)', () => {
  test('finds a note by its body with a marked snippet, online and offline, and filters by chips', async ({
    page,
    context,
  }) => {
    await openApp(page);
    await goTo(page, 'Search');
    await expect(page.getByRole('heading', { level: 1, name: 'Search' })).toBeVisible();
    await expect(page.getByText('Type to search every note on this device.')).toBeVisible();

    const input = page.getByRole('textbox', { name: 'Search notes' });
    await input.fill('Euler');
    const result = page.getByRole('button', { name: /Slow software/ });
    await expect(result).toBeVisible();
    // The snippet sits around the hit and the hit itself is marked.
    await expect(result.locator('.srow-snippet mark').first()).toHaveText('Euler');
    await expect(page.locator('.result-count')).toContainText('result');

    // The Folder and Tag chips narrow the same results.
    await page.getByRole('button', { name: 'Projects', exact: true }).click();
    await expect(page.getByRole('button', { name: /Slow software/ })).toHaveCount(0);
    await expect(page.getByText(/Nothing matches/)).toBeVisible();
    await page.getByRole('button', { name: 'Projects', exact: true }).click();
    await expect(page.getByRole('button', { name: /Slow software/ })).toBeVisible();
    await page.getByRole('button', { name: '#writing', exact: true }).click();
    await expect(page.getByRole('button', { name: /Slow software/ })).toBeVisible();
    await page.getByRole('button', { name: '#writing', exact: true }).click();

    // The tag: operator and the path: operator do the same as the chips, from the box.
    await input.fill('Euler tag:writing');
    await expect(page.getByRole('button', { name: /Slow software/ })).toBeVisible();
    await input.fill('Euler tag:person');
    await expect(page.getByText(/Nothing matches/)).toBeVisible();
    await page.getByRole('button', { name: 'Clear search' }).click();
    await expect(page.getByText('Type to search every note on this device.')).toBeVisible();
    await input.fill('Saturday path:projects');
    await expect(page.getByRole('button', { name: /Weekend workshop/ })).toBeVisible();

    // Offline on this device: the same box still answers from the replica.
    await context.setOffline(true);
    await input.fill('Euler');
    await expect(page.getByRole('button', { name: /Slow software/ })).toBeVisible();
    await context.setOffline(false);

    // A result opens its note.
    await page.getByRole('button', { name: /Slow software/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Slow software' })).toBeVisible();
  });

  test('an offline-created note is findable before it syncs', async ({
    page,
    context,
    request,
  }) => {
    const title = syntheticTitle('Synthetic ember');
    const word = `zebracorn${Math.random().toString(36).slice(2, 8)}`;
    await openApp(page);
    await context.setOffline(true);
    const sheet = await openCapture(page);
    await sheet.getByRole('button', { name: 'New note', exact: true }).click();
    await sheet.getByRole('textbox', { name: 'Title' }).fill(title);
    await sheet
      .getByRole('textbox', { name: 'What do you want to capture?' })
      .fill(`a ${word} line`);
    await sheet.getByRole('button', { name: 'Save' }).click();
    await expect(sheet).toBeHidden();
    await waitInReplica(page, `Inbox/${title}.md`, word);

    await goTo(page, 'Search');
    await page.getByRole('textbox', { name: 'Search notes' }).fill(word);
    await expect(page.getByRole('button', { name: new RegExp(title) })).toBeVisible();

    const pushed = page.waitForResponse(
      (r) =>
        r.url().includes('/api/sync/push') && r.request().method() === 'POST' && r.status() === 200,
    );
    await context.setOffline(false);
    await pushed;
    await deleteNotes(page, request, [`Inbox/${title}.md`]);
  });
});

test.describe('quick switcher and command palette (S6b)', () => {
  test('Cmd/Ctrl+K jumps to a note by fuzzy title, and > turns the same box into the palette', async ({
    page,
  }) => {
    await openApp(page);
    await page.keyboard.press('Control+k');
    await expect(switcher(page)).toBeVisible();

    await box(page).fill('qqqq');
    await expect(switcher(page).getByRole('option', { name: /Slow software/ })).toHaveCount(0);
    await expect(switcher(page).getByText(/No note or command matches/)).toBeVisible();
    await box(page).fill('slo');
    await expect(
      switcher(page)
        .getByRole('option', { name: /Slow software/ })
        .first(),
    ).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(switcher(page)).toBeHidden();
    await expect(page.getByRole('heading', { level: 1, name: 'Slow software' })).toBeVisible();

    // The same box with a > in front is the command palette.
    await page.keyboard.press('Control+k');
    await box(page).fill('>graph');
    await expect(palette(page)).toBeVisible();
    await expect(palette(page).getByRole('option', { name: /Graph/ }).first()).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await page.keyboard.press('Enter');
    await expect(palette(page)).toBeHidden();
    await expect(page.getByRole('heading', { level: 1, name: 'Graph' })).toBeVisible();

    // Escape closes without running anything.
    await page.keyboard.press('Control+Shift+p');
    await expect(palette(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(palette(page)).toBeHidden();
    await expect(page.getByRole('heading', { level: 1, name: 'Graph' })).toBeVisible();
  });

  test('the palette reaches every screen from the keyboard, pins and recents stick per device', async ({
    page,
  }) => {
    await openApp(page);
    const openPalette = async (): Promise<void> => {
      await page.keyboard.press('Control+Shift+p');
      await expect(palette(page)).toBeVisible();
    };

    for (const [text, heading] of [
      ['search', 'Search'],
      ['go to today', null],
      ['process the slip box', 'Slip box'],
      ['literature', 'Literature'],
      ['graph', 'Graph'],
      ['trash', 'Trash'],
      ['open settings', 'Settings'],
    ] as const) {
      await openPalette();
      await fillPalette(page, text);
      await page.keyboard.press('Enter');
      await expect(palette(page)).toBeHidden();
      if (heading === null) await expect(page.locator('section.daily h1')).toBeVisible();
      else await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    }

    // The last command run sits under Recent.
    await openPalette();
    await expect(
      palette(page)
        .getByRole('group', { name: 'Recent' })
        .getByRole('option', { name: /Open settings/ }),
    ).toBeVisible();

    // Pin Search from the footer button and find it under Pinned; it survives a reload.
    await fillPalette(page, 'search');
    await palette(page).getByRole('button', { name: 'Pin Search to the top' }).click();
    await box(page).fill('>');
    await expect(
      palette(page)
        .getByRole('group', { name: 'Pinned' })
        .getByRole('option', { name: /Search/ }),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await page.reload();
    await dismissCapture(page);
    await expect(page.locator('.app[data-ready="true"]')).toBeAttached();
    await openPalette();
    await expect(
      palette(page)
        .getByRole('group', { name: 'Pinned' })
        .getByRole('option', { name: /Search/ }),
    ).toBeVisible();
    // Unpin it again so the device is left as it was found.
    await fillPalette(page, 'search');
    await palette(page).getByRole('button', { name: 'Unpin Search' }).click();
  });

  test('a slash in an empty capture sheet opens the command list', async ({ page }) => {
    await openApp(page);
    const sheet = await openCapture(page);
    const input = sheet.locator('textarea');
    await input.fill('/');
    await expect(sheet.getByRole('listbox', { name: 'Commands' })).toBeVisible();
    await input.fill('/zzzz');
    await expect(sheet.getByText(/No command matches/)).toBeVisible();
    await input.fill('/graph');
    await page.keyboard.press('Enter');
    await expect(sheet).toBeHidden();
    await expect(page.getByRole('heading', { level: 1, name: 'Graph' })).toBeVisible();
    // The slash text was a query, not a draft: opening capture again is empty.
    const again = await openCapture(page);
    await expect(again.getByRole('textbox', { name: 'What do you want to capture?' })).toHaveValue(
      '',
    );
  });

  test('the settings Shortcuts page lists the real keys', async ({ page }) => {
    await openApp(page);
    await goTo(page, 'Settings');
    await page
      .locator('main')
      .getByRole('button', { name: /Shortcuts/ })
      .click();
    await expect(page.getByRole('heading', { level: 1, name: 'Shortcuts' })).toBeVisible();
    await expect(
      page.getByText('Quick switcher: notes by name, and the short command list'),
    ).toBeVisible();
    await expect(
      page.getByText('Command palette (also the switcher with a > in front)'),
    ).toBeVisible();
  });

  test('axe: search, the switcher, the palette and the capture command list are clean', async ({
    page,
  }) => {
    await openApp(page);
    await goTo(page, 'Search');
    await page.getByRole('textbox', { name: 'Search notes' }).fill('Euler');
    await expect(page.getByRole('button', { name: /Slow software/ })).toBeVisible();
    await axe(page);

    await page.keyboard.press('Control+k');
    await expect(switcher(page)).toBeVisible();
    await axe(page);
    await box(page).fill('>');
    await expect(palette(page)).toBeVisible();
    await axe(page);
    await page.keyboard.press('Escape');

    const sheet = await openCapture(page);
    await sheet.getByRole('textbox', { name: 'What do you want to capture?' }).fill('/');
    await expect(sheet.getByRole('listbox', { name: 'Commands' })).toBeVisible();
    await axe(page);
  });

  test('the switcher stays shut while the capture sheet is open, and its words are kept', async ({
    page,
  }) => {
    await openApp(page);
    await page.keyboard.press('n');
    const sheet = page.getByRole('dialog', { name: 'Quick capture' });
    await expect(sheet).toBeVisible();
    await page.keyboard.press('Control+k');
    await expect(switcher(page)).toHaveCount(0);
    const input = sheet.getByRole('textbox', { name: 'What do you want to capture?' });
    await input.fill('kept words');
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await page.keyboard.press('n');
    await expect(sheet).toBeVisible();
    await expect(input).toHaveValue('kept words');
    await input.fill('');
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
  });
});

test.describe('the phone ways into the palette', () => {
  test('the handle above the title and a held + open the palette; a tap on + still captures', async ({
    page,
  }) => {
    test.skip(!test.info().project.name.startsWith('phone'), 'phone-only test');
    await openApp(page);

    await page.getByRole('button', { name: 'Open the command palette' }).click();
    await expect(palette(page)).toBeVisible();
    await fillPalette(page, 'search');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Search' })).toBeVisible();

    // Tap the +: the capture sheet, as always.
    const plus = page.locator('nav.tabbar button[aria-label="Capture"]');
    await plus.click();
    await expect(page.getByRole('dialog', { name: 'Quick capture' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Quick capture' })).toBeHidden();

    // Hold the +: the palette.
    await plus.dispatchEvent('pointerdown');
    await expect(palette(page)).toBeVisible({ timeout: 2000 });
    await plus.dispatchEvent('pointerup');
    await expect(page.getByRole('dialog', { name: 'Quick capture' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(palette(page)).toBeHidden();

    // More carries the palette row too.
    await page.locator('nav.tabbar').getByRole('button', { name: 'More' }).click();
    await page.getByRole('button', { name: 'Command palette', exact: true }).click();
    await expect(palette(page)).toBeVisible();
  });
});
