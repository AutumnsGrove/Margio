import { expect, test, type Locator } from '@playwright/test';

import {
  deleteNotes,
  openApp,
  openCapture,
  openNote,
  captureNote,
  syntheticTitle,
} from './helpers';

/**
 * One finger dragged across an element. Synthetic touch events with a `touches` list, because WebKit
 * cannot construct Touch objects from script; the recogniser reads nothing else from them.
 */
async function swipe(target: Locator, dx: number, dy: number, fromX?: number): Promise<void> {
  await target.evaluate(
    (el, [dx, dy, fromX]) => {
      const box = el.getBoundingClientRect();
      const x = fromX ?? box.x + box.width / 2;
      const y = box.y + Math.min(box.height / 2, 200);
      const fire = (type: string, at: number): void => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        const touch = { clientX: x + (dx as number) * at, clientY: y + (dy as number) * at };
        Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : [touch] });
        el.dispatchEvent(event);
      };
      fire('touchstart', 0);
      fire('touchmove', 0.5);
      fire('touchmove', 1);
      fire('touchend', 1);
    },
    [dx, dy, fromX ?? null] as const,
  );
}

test.describe('swipes (D94)', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 1280) > 760, 'phone layout only');

  test('opens and closes both panels and goes back to the previous note', async ({
    page,
    request,
  }) => {
    const first = syntheticTitle('Swipe one');
    const second = syntheticTitle('Swipe two');
    await openApp(page);
    try {
      await captureNote(page, { title: first, text: 'first synthetic words' });
      await captureNote(page, { title: second, text: 'second synthetic words' });
      await openNote(page, first);
      await openNote(page, second);
      const main = page.locator('main');
      const heading = page.getByRole('heading', { level: 1 });
      const notes = page.getByRole('complementary', { name: 'Note list' });
      const links = page.getByRole('complementary', { name: 'Links' });

      await swipe(main, 160, 0);
      await expect(notes).toBeVisible();
      await swipe(notes, -160, 0);
      await expect(notes).toBeHidden();

      await swipe(main, -160, 0);
      await expect(links).toBeVisible();
      await swipe(links, 160, 0);
      await expect(links).toBeHidden();

      await expect(heading).toHaveText(second);
      await swipe(main, 160, 0, 8);
      await expect(heading).toHaveText(first);
    } finally {
      await deleteNotes(page, request, [`Inbox/${first}.md`, `Inbox/${second}.md`]);
    }
  });

  test('the first note after boot has nowhere to go back to, so the edge opens the list', async ({
    page,
    request,
  }) => {
    const title = syntheticTitle('Swipe cold');
    await openApp(page);
    try {
      await captureNote(page, { title, text: 'synthetic words' });
      await openNote(page, title);
      await swipe(page.locator('main'), 160, 0, 8);
      await expect(page.getByRole('complementary', { name: 'Note list' })).toBeVisible();
    } finally {
      await deleteNotes(page, request, [`Inbox/${title}.md`]);
    }
  });

  test('going back into History does not bounce between it and the note', async ({
    page,
    request,
  }) => {
    const first = syntheticTitle('Swipe older');
    const second = syntheticTitle('Swipe newer');
    await openApp(page);
    try {
      await captureNote(page, { title: first, text: 'first synthetic words' });
      await captureNote(page, { title: second, text: 'second synthetic words' });
      await openNote(page, first);
      await openNote(page, second);
      await page.getByRole('button', { name: 'Note actions' }).click();
      await page.getByRole('menuitem', { name: 'History' }).click();
      const history = page.getByRole('heading', { name: `History: ${second}` });
      await expect(history).toBeVisible();
      await page.locator('nav.tabbar button[aria-label="Search"]').click();
      await expect(history).toBeHidden();

      const main = page.locator('main');
      const heading = page.getByRole('heading', { level: 1 });
      await swipe(main, 160, 0);
      await expect(history).toBeVisible();
      await swipe(main, 160, 0);
      await expect(heading).toHaveText(second);
      await swipe(main, 160, 0, 8);
      await expect(heading).toHaveText(first);
    } finally {
      await deleteNotes(page, request, [`Inbox/${first}.md`, `Inbox/${second}.md`]);
    }
  });

  test('goes back from a settings page one level at a time', async ({ page }) => {
    await openApp(page);
    await page.locator('nav.tabbar button[aria-label="More"]').click();
    await page.locator('main').getByRole('button', { name: 'Settings', exact: true }).click();
    await page.locator('main').getByRole('button', { name: /^Sync/ }).click();
    const main = page.locator('main');
    await swipe(main, 160, 0);
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
    await swipe(main, 160, 0);
    await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
  });

  test('pulls the capture sheet down, but not over typed words', async ({ page }) => {
    await openApp(page);
    const sheet = await openCapture(page);
    const head = sheet.locator('.capture-head');
    const text = sheet.getByRole('textbox', { name: 'What do you want to capture?' });

    await text.fill('synthetic draft');
    await swipe(head, 0, 200);
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('alert')).toContainText('still here');
    await expect(text).toHaveValue('synthetic draft');

    await text.fill('');
    await swipe(sheet.locator('.capture-head'), 0, 200);
    await expect(sheet).toBeHidden();
  });
});
