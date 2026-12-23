import { expect, test, type Page } from '@playwright/test';

import {
  afterPush,
  captureNote,
  dismissCapture,
  openApp,
  openNote,
  syntheticTitle,
} from './helpers';

/** Starts a new note through the capture sheet and opens it from the note list. */
async function newNote(page: Page): Promise<void> {
  await page.locator('nav[aria-label="Main"] button[aria-label="Capture"]:visible').click();
  const sheet = page.getByRole('dialog', { name: 'Quick capture' });
  await expect(sheet).toBeVisible();
  await sheet.getByRole('textbox', { name: 'What do you want to capture?' }).fill('Untitled');
  await afterPush(page, () => sheet.getByRole('button', { name: 'Save' }).click());
  await expect(sheet).toBeHidden();
  await page.locator('button[aria-label="Notes"]:visible').first().click();
  await page
    .getByRole('tabpanel')
    .getByRole('button', { name: /^Untitled/ })
    .first()
    .click();
  await expect(page.getByRole('heading', { level: 1, name: /^Untitled( \d+)?$/ })).toBeVisible();
}

/** Renames the open note through the header title field (Enter submits). */
async function renameOpenNote(page: Page, to: string): Promise<void> {
  await page.getByRole('heading', { level: 1 }).getByRole('button').click();
  const input = page.getByRole('textbox', { name: 'Note title' });
  await expect(input).toBeVisible();
  await input.fill(to);
  await afterPush(page, () => input.press('Enter'));
  await expect(page.getByRole('heading', { level: 1, name: to })).toBeVisible();
}

/** Opens a note from the note list by its title. */
async function openFromList(page: Page, title: string): Promise<void> {
  await page.locator('button[aria-label="Notes"]:visible').first().click();
  await page
    .getByRole('tabpanel')
    .getByRole('button', { name: new RegExp(`^${title}\\b`) })
    .first()
    .click();
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
}

/** Deletes the open note through the menu and dialog, leaving no live fixture behind for later specs. */
async function deleteOpenNote(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Note actions' }).click();
  await page.getByRole('menuitem', { name: 'Delete note' }).click();
  await afterPush(page, () =>
    page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click(),
  );
  await expect(page.getByRole('heading', { level: 1, name: 'No note open' })).toBeVisible();
}

test.describe('the note menu', () => {
  test('renames in place, moves the note and rewrites incoming links', async ({
    page,
    request,
  }) => {
    await openApp(page);
    await newNote(page);
    await renameOpenNote(page, 'Alpha note');

    // A second note that links to the first by basename.
    await newNote(page);
    await renameOpenNote(page, 'Beta note');
    await afterPush(page, async () => {
      await page.locator('.cm-editor').click();
      await page.keyboard.type('See [[Alpha note]] and [[alpha note|the alpha]].');
    });

    // Open the target note through the note list and rename it via the title.
    await page.locator('button[aria-label="Notes"]:visible').first().click();
    await page
      .getByRole('tabpanel')
      .getByRole('button', { name: /Alpha note/ })
      .click();
    await expect(page.getByRole('heading', { level: 1, name: 'Alpha note' })).toBeVisible();
    await renameOpenNote(page, 'Gamma note');
    // Backlinks reload after the move is pushed, not from a server that has not seen it yet.
    await expect(page.getByRole('button', { name: /1 backlink/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Beta note', exact: true })).toBeVisible();

    await expect
      .poll(async () => {
        const res = await request.get('/api/notes/Inbox/Beta%20note.md');
        if (res.status() !== 200) return '';
        return ((await res.json()) as { content: string }).content;
      })
      .toContain('See [[Gamma note]] and [[Gamma note|the alpha]].');

    // The old path is gone on the server and the note list follows the new title.
    await expect
      .poll(async () => (await request.get('/api/notes/Inbox/Alpha%20note.md')).status())
      .toBe(404);
    await page.locator('button[aria-label="Notes"]:visible').first().click();
    await expect(
      page.getByRole('tabpanel').getByRole('button', { name: /Gamma note/ }),
    ).toBeVisible();
    await expect(
      page.getByRole('tabpanel').getByRole('button', { name: /Alpha note/ }),
    ).toHaveCount(0);

    // Leave the vault as the shared fixtures had it for the specs that run after this one.
    await page
      .getByRole('tabpanel')
      .getByRole('button', { name: /Gamma note/ })
      .click();
    await deleteOpenNote(page);
    await openFromList(page, 'Beta note');
    await deleteOpenNote(page);
  });

  test('renaming the open note keeps an unsaved property edit', async ({ page }) => {
    await openApp(page);
    const title = syntheticTitle('Prop draft');
    await captureNote(page, {
      dest: 'New note',
      title,
      text: '---\nmood: calm\n---\n\nA note with a property.',
    });
    await openNote(page, title);
    const row = page.locator('.prop[data-prop-key="mood"]');
    await row.getByRole('button', { name: 'Edit mood' }).click();
    const input = row.getByRole('textbox', { name: 'Value for mood' });
    await input.fill('sunny draft');

    // A rename changes the path of the same open note; the property editor must not remount or lose it.
    await renameOpenNote(page, `${title} renamed`);
    await expect(
      page.locator('.prop[data-prop-key="mood"]').getByRole('textbox', { name: 'Value for mood' }),
    ).toHaveValue('sunny draft');
    await deleteOpenNote(page);
  });

  test('renames a case-only change and refuses empty or taken titles', async ({
    page,
    request,
  }) => {
    await openApp(page);
    await newNote(page);
    await renameOpenNote(page, 'Case note');

    // Case-only rename goes in place and keeps the note reachable.
    await renameOpenNote(page, 'case note');
    await expect
      .poll(async () => (await request.get('/api/notes/Inbox/case%20note.md')).status())
      .toBe(200);

    // Empty and path-like titles are refused with an inline message and the field stays open.
    await page.getByRole('heading', { level: 1 }).getByRole('button').click();
    const input = page.getByRole('textbox', { name: 'Note title' });
    await input.fill('   ');
    await input.press('Enter');
    await expect(page.getByRole('alert')).toHaveText('A note needs a title.');
    await input.fill('Inbox/Other');
    await input.press('Enter');
    await expect(page.getByRole('alert')).toHaveText('A title cannot contain / or \\.');

    // Escape cancels without changing the title.
    await input.fill('Not saved');
    await input.press('Escape');
    await expect(page.getByRole('textbox', { name: 'Note title' })).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: 'case note' })).toBeVisible();

    // A title already used in the same folder is refused.
    await newNote(page);
    await page.getByRole('heading', { level: 1 }).getByRole('button').click();
    const second = page.getByRole('textbox', { name: 'Note title' });
    await second.fill('case note');
    await second.press('Enter');
    await expect(page.getByRole('alert')).toHaveText(
      'A note called case note already exists in this folder.',
    );
    await second.fill('Other note');
    await afterPush(page, () => second.press('Enter'));
    await expect(page.getByRole('heading', { level: 1, name: 'Other note' })).toBeVisible();

    await deleteOpenNote(page);
    await openFromList(page, 'case note');
    await deleteOpenNote(page);
  });

  test('delete confirms once, tombstones the note and Undo restores it', async ({
    page,
    request,
  }) => {
    await openApp(page);
    await newNote(page);
    await renameOpenNote(page, 'Delete me note');
    await afterPush(page, async () => {
      await page.locator('.cm-editor').click();
      await page.keyboard.type('Words worth keeping.');
    });

    // Cancel in the confirmation dialog keeps the note open.
    await page.getByRole('button', { name: 'Note actions' }).click();
    await page.getByRole('menuitem', { name: 'Delete note' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Delete Delete me note?');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: 'Delete me note' })).toBeVisible();

    // Confirm deletes it: the view clears, the server tombstones it, and the toast offers Undo.
    await page.getByRole('button', { name: 'Note actions' }).click();
    await page.getByRole('menuitem', { name: 'Delete note' }).click();
    await afterPush(page, () =>
      page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click(),
    );
    await expect(page.getByRole('heading', { level: 1, name: 'No note open' })).toBeVisible();
    const toast = page.getByRole('status');
    await expect(toast).toContainText('Deleted Delete me note');
    await expect
      .poll(async () => (await request.get('/api/notes/Inbox/Delete%20me%20note.md')).status())
      .toBe(404);

    // Undo re-creates the note with its words.
    await afterPush(page, () => toast.getByRole('button', { name: 'Undo' }).click());
    await expect(page.getByRole('heading', { level: 1, name: 'Delete me note' })).toBeVisible();
    await expect
      .poll(async () => {
        const res = await request.get('/api/notes/Inbox/Delete%20me%20note.md');
        if (res.status() !== 200) return '';
        return ((await res.json()) as { content: string }).content;
      })
      .toContain('Words worth keeping.');

    // The restored note opens cleanly after a reload (it came back through a tombstone).
    await page.reload();
    await dismissCapture(page);
    await openNote(page, 'Delete me note');
    await deleteOpenNote(page);
  });

  test('the note menu opens from the keyboard and Escape returns focus', async ({ page }) => {
    test.skip(
      test.info().project.name.startsWith('phone'),
      'the phone layout has no hardware keyboard',
    );
    await openApp(page);
    await openNote(page, 'Slow software');
    const more = page.getByRole('button', { name: 'Note actions' });
    await more.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menu', { name: 'Note actions' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(more).toBeFocused();
  });
});
