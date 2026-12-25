import { expect, test } from '@playwright/test';

import {
  afterPush,
  captureNote,
  deleteNotes,
  dismissCapture,
  goTo,
  goToUpdates,
  noteContent,
  openApp,
  openNote,
  syntheticTitle,
} from './helpers';

test.describe('the shell', () => {
  test('names its build in the logo tooltip and settings footer', async ({ page, request }) => {
    const health = (await (await request.get('/healthz')).json()) as { version: string };
    await openApp(page);
    const logo = page.locator(
      'nav[aria-label="Main"] button[aria-label="Inky Letters, back to the note"]',
    );
    if (await logo.isVisible()) {
      await expect(logo).toHaveAttribute('title', `Inky Letters ${health.version}`);
    }
    await goTo(page, 'Settings');
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
    await expect(page.getByText(`Build ${health.version}`)).toBeVisible();
  });

  test('opens a note and renders the live preview extras', async ({ page }) => {
    await openApp(page);
    await openNote(page, 'Slow software');

    // Properties come from the frontmatter: title, tags, aliases, mood.
    const props = page.getByRole('definition');
    await expect(page.locator('.prop[data-prop-key="title"] dd:not(.prop-actions)')).toHaveText(
      'Slow software',
    );
    await expect(page.locator('.prop[data-prop-key="aliases"] dd:not(.prop-actions)')).toHaveText(
      'calm tools',
    );
    await expect(props.first()).toBeVisible();

    const editor = page.locator('.cm-editor');
    await expect(editor).toBeVisible();
    await expect(editor.locator('.cm-wikilink', { hasText: 'the garden' })).toBeVisible();
    await expect(editor.locator('.cm-h1')).toHaveText('Slow software');
    await expect(editor.locator('table.cm-table')).toBeVisible();
    await expect(editor.locator('.cm-callout-title')).toHaveText('A gentle tip');
    await expect(editor.locator('.katex').first()).toBeVisible();
    await expect(editor.locator('input.cm-task-box')).toHaveCount(2);
    await expect(editor.locator('.rimg-load')).toHaveText('Load image from tracker.example');
    // Mermaid draws lazily into an svg.
    await expect(editor.locator('.cm-mermaid svg')).toBeVisible({ timeout: 15_000 });
  });

  test('keeps a remote image unloaded until tapped, one tap each', async ({ page }) => {
    await openApp(page);
    await openNote(page, 'Slow software');
    const wrap = page.locator('.cm-editor .rimg');
    await expect(wrap.locator('img')).toHaveCount(0);
    await wrap.locator('.rimg-load').click();
    await expect(wrap.locator('img')).toHaveAttribute('src', 'https://tracker.example/pixel.png');
    await expect(wrap.locator('img')).toHaveAttribute('referrerpolicy', 'no-referrer');
  });

  test('turns a task checkbox and saves it through the sync client', async ({ page }) => {
    await openApp(page);
    await openNote(page, 'Slow software');
    const first = page.locator('.cm-editor input.cm-task-box').first();
    const before = await first.isChecked();
    await afterPush(page, () => first.click());
    await page.reload();
    await dismissCapture(page);
    await openNote(page, 'Slow software');
    await expect(page.locator('.cm-editor input.cm-task-box').first()).toBeChecked({
      checked: !before,
    });
  });

  test('Reading mode toggles, renders sanitised HTML and keeps tasks tickable', async ({
    page,
  }) => {
    await openApp(page);
    await openNote(page, 'Slow software');
    await page.getByRole('button', { name: 'Reading' }).click();
    const reading = page.getByRole('article', { name: 'Reading mode' });
    await expect(reading).toBeVisible();
    await expect(reading.locator('h1')).toHaveText('Slow software');
    await expect(reading.locator('mark')).toHaveText('a highlight');
    await expect(reading.locator('table')).toBeVisible();
    await expect(reading.locator('.callout-title')).toHaveText('A gentle tip');
    await expect(reading.locator('.katex').first()).toBeVisible();
    await expect(reading.locator('a.wikilink', { hasText: 'the garden' })).toBeVisible();
    // Remote image waits behind its own button in Reading mode too.
    await expect(reading.locator('.rimg img')).toHaveCount(0);
    await reading.locator('.rimg-load').click();
    await expect(reading.locator('.rimg img')).toHaveCount(1);
    // Tasks stay tickable in Reading mode (D65): flip one and it saves.
    const box = reading.locator('input.task-box').first();
    const before = await box.isChecked();
    await afterPush(page, () => box.setChecked(!before));
    await page.reload();
    await dismissCapture(page);
    await openNote(page, 'Slow software');
    await page.getByRole('button', { name: 'Reading' }).click();
    await expect(page.locator('.reading input.task-box').first()).toBeChecked({ checked: !before });
    await page.getByRole('button', { name: 'Live preview' }).click();
    await expect(page.locator('.cm-editor')).toBeVisible();
  });

  test('removing a margin note renumbers the rest and Undo brings it back (D65)', async ({
    page,
  }) => {
    await openApp(page);
    await openNote(page, 'Slow software');
    await page.getByRole('button', { name: 'Reading' }).click();
    const reading = page.getByRole('article', { name: 'Reading mode' });
    await expect(reading.locator('.footnotes')).toContainText('A quiet footnote.');
    await expect(reading.locator('.footnotes')).toContainText('Another quiet footnote.');
    await afterPush(page, () =>
      reading.getByRole('button', { name: 'Remove margin note 1' }).click(),
    );
    await expect(reading.locator('.footnotes')).not.toContainText('A quiet footnote.');
    // The second note stays and is renumbered to 1.
    await expect(reading.locator('.footnotes')).toContainText('Another quiet footnote.');
    await expect(reading.locator('.footnotes .footnote-item')).toHaveAttribute('id', 'fn1');
    await expect(reading.locator('.fn-remove')).toHaveText('Remove margin note 1');
    await afterPush(page, () => page.getByRole('button', { name: 'Undo' }).click());
    await expect(reading.locator('.footnotes')).toContainText('A quiet footnote.');
    await expect(reading.locator('.footnotes')).toContainText('Another quiet footnote.');
  });

  test('a wikilink in live preview opens the linked note', async ({ page }) => {
    await openApp(page);
    await openNote(page, 'Slow software');
    await page.locator('.cm-editor .cm-wikilink').first().click();
    await expect(page.locator('.top .title')).toHaveText('Garden of small tools');
    await expect(page.locator('.cm-editor')).toBeVisible();
  });

  test('a wikilink in Reading mode opens the linked note', async ({ page }) => {
    await openApp(page);
    await openNote(page, 'Slow software');
    await page.getByRole('button', { name: 'Reading' }).click();
    await page
      .getByRole('article', { name: 'Reading mode' })
      .getByRole('link', { name: 'the garden' })
      .click();
    await expect(page.locator('.top .title')).toHaveText('Garden of small tools');
  });

  test('the note list slide-over has bookmarks, three tabs and opens a note', async ({ page }) => {
    await openApp(page);
    await openNote(page, 'Slow software');
    await page.locator('button[aria-label="Notes"]:visible').first().click();
    const panel = page.getByRole('complementary', { name: 'Note list' });
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('region', { name: 'Bookmarks' })).toBeVisible();
    await expect(panel.getByRole('tab')).toHaveText(['Notes', 'Folders', 'Tags']);
    await panel.getByRole('tab', { name: 'Folders' }).click();
    await expect(panel.getByRole('tabpanel')).toContainText('Notes');
    await panel.getByRole('tab', { name: 'Tags' }).click();
    await expect(panel.getByRole('tabpanel')).toContainText('#writing');
    await panel.getByRole('tab', { name: 'Notes' }).click();
    await panel.getByRole('button', { name: /Weekend workshop/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Weekend workshop' })).toBeVisible();
  });

  test('the Folders tab expands a folder to its notes and opens one', async ({ page }) => {
    await openApp(page);
    await openNote(page, 'Slow software');
    await page.locator('button[aria-label="Notes"]:visible').first().click();
    const panel = page.getByRole('complementary', { name: 'Note list' });
    await panel.getByRole('tab', { name: 'Folders' }).click();

    const notesRow = panel.getByRole('button', { name: 'Notes, 3 notes' });
    await expect(notesRow).toHaveAttribute('aria-expanded', 'false');
    await expect(panel.getByRole('button', { name: 'Slow software', exact: true })).toHaveCount(0);

    await notesRow.click();
    await expect(notesRow).toHaveAttribute('aria-expanded', 'true');
    const group = panel.getByRole('group', { name: 'Notes in Notes' });
    await expect(group.getByRole('button')).toHaveText([
      'Garden of small tools',
      'Link playground',
      'Slow software',
    ]);
    // Only the expanded folder's notes show.
    await expect(panel.getByRole('button', { name: 'Weekend workshop' })).toHaveCount(0);

    await notesRow.click();
    await expect(notesRow).toHaveAttribute('aria-expanded', 'false');
    await expect(group.getByRole('button', { name: 'Slow software' })).toBeHidden();

    await notesRow.click();
    await group.getByRole('button', { name: 'Garden of small tools' }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Garden of small tools' }),
    ).toBeVisible();
    await expect(panel).toBeHidden();
  });

  test('nested folders stay behind their parents until opened', async ({ page }) => {
    await openApp(page);
    await page.locator('button[aria-label="Notes"]:visible').first().click();
    const panel = page.getByRole('complementary', { name: 'Note list' });
    await panel.getByRole('tab', { name: 'Folders' }).click();

    // The top view shows the top-level folder only.
    const archive = panel.getByRole('button', { name: 'Archive, 3 notes' });
    await expect(archive).toBeVisible();
    await expect(archive).toHaveAttribute('aria-expanded', 'false');
    await expect(panel.getByRole('button', { name: 'Archive/2024, 2 notes' })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Field log', exact: true })).toHaveCount(0);

    // Opening Archive shows its own note and the next folder down, not the deep notes yet.
    await archive.click();
    await expect(archive).toHaveAttribute('aria-expanded', 'true');
    await expect(panel.getByRole('button', { name: 'Loose note', exact: true })).toBeVisible();
    const year2024 = panel.getByRole('button', { name: 'Archive/2024, 2 notes' });
    await expect(year2024).toBeVisible();
    await expect(year2024).toHaveAttribute('aria-expanded', 'false');
    await expect(panel.getByRole('button', { name: 'Year note', exact: true })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Archive/2024/Deep, 1 note' })).toHaveCount(0);

    await year2024.click();
    await expect(panel.getByRole('button', { name: 'Year note', exact: true })).toBeVisible();
    const deep = panel.getByRole('button', { name: 'Archive/2024/Deep, 1 note' });
    await expect(deep).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Field log', exact: true })).toHaveCount(0);

    await deep.click();
    await expect(panel.getByRole('button', { name: 'Field log', exact: true })).toBeVisible();

    // Closing a parent puts the whole branch away again.
    await archive.click();
    await expect(panel.getByRole('button', { name: 'Archive/2024, 2 notes' })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Loose note', exact: true })).toHaveCount(0);
  });

  test('a folder toggles with the keyboard and its plus starts a note there', async ({ page }) => {
    await openApp(page);
    await page.locator('button[aria-label="Notes"]:visible').first().click();
    const panel = page.getByRole('complementary', { name: 'Note list' });
    await panel.getByRole('tab', { name: 'Folders' }).click();

    const projectsRow = panel.getByRole('button', { name: 'Projects, 1 note' });
    await projectsRow.focus();
    await page.keyboard.press('Enter');
    await expect(projectsRow).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Space');
    await expect(projectsRow).toHaveAttribute('aria-expanded', 'false');

    await panel.getByRole('button', { name: 'New note in Projects' }).click();
    const sheet = page.getByRole('dialog', { name: 'Quick capture' });
    await expect(sheet).toBeVisible();
    const folderPick = sheet.getByRole('button', { name: 'Folder: Projects' });
    await expect(folderPick).toBeVisible();
    // The vault root is pickable and named, not a blank chip (D96).
    await folderPick.click();
    await sheet.getByRole('option', { name: '(top level)' }).click();
    await expect(sheet.getByRole('button', { name: 'Folder: (top level)' })).toBeVisible();
  });

  test('the backlinks footer strip lists what links here and the drawer shows both directions', async ({
    page,
  }) => {
    await openApp(page);
    await openNote(page, 'Slow software');
    const strip = page.getByLabel('Links', { exact: true }).first();
    await expect(strip.getByRole('button', { name: 'Garden of small tools' })).toBeVisible();
    await page
      .getByRole('button', { name: /backlinks?$/ })
      .first()
      .click();
    const panel = page.getByRole('complementary', { name: 'Links' });
    await expect(panel.getByRole('region', { name: 'Backlinks' })).toContainText(
      'Garden of small tools',
    );
    await expect(panel.getByRole('region', { name: 'Links out' })).toContainText(
      'Garden of small tools',
    );
    await stripeClick(page, 'Garden of small tools');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Garden of small tools' }),
    ).toBeVisible();
  });

  test('suggestion chips appear while paused and open the note', async ({ page }) => {
    await openApp(page);
    await openNote(page, 'Garden of small tools');
    const editor = page.locator('.cm-editor');
    await editor.click();
    await page.keyboard.type(' and more');
    // Chips show after the pause, not on every keystroke.
    await expect(page.getByRole('button', { name: /Link Maya Chen/ })).toBeVisible({
      timeout: 5000,
    });
    await page.getByRole('button', { name: /Link Maya Chen/ }).click();
    await expect(page.locator('.top .title')).toHaveText('Maya Chen');
  });

  test('a property edits in place on one line and removing one offers Undo', async ({ page }) => {
    await openApp(page);
    await openNote(page, 'Slow software');
    await page.getByRole('button', { name: 'Edit mood' }).click();
    const input = page.getByRole('textbox', { name: 'Value for mood' });
    await input.fill('tender');
    await afterPush(page, () => input.press('Enter'));
    await expect(page.locator('.prop[data-prop-key="mood"] dd:not(.prop-actions)')).toHaveText(
      'tender',
    );

    await afterPush(page, () => page.getByRole('button', { name: 'Remove mood' }).click());
    await expect(page.locator('.prop[data-prop-key="mood"]')).toHaveCount(0);
    await afterPush(page, () => page.getByRole('button', { name: 'Undo' }).click());
    await expect(page.locator('.prop[data-prop-key="mood"] dd:not(.prop-actions)')).toHaveText(
      'tender',
    );
  });

  test('the settings shell opens Updates, shows the watcher state and requests an update', async ({
    page,
  }) => {
    await openApp(page);
    await goToUpdates(page);
    await expect(page.getByRole('heading', { name: 'Updates' })).toBeVisible();
    await expect(
      page
        .getByText('dev')
        .or(page.getByText(/^r\d+\./))
        .first(),
    ).toBeVisible();
    await expect(page.getByText('Installed', { exact: true })).toBeVisible();
    await expect(page.getByText('2026-12-21T20:34:19Z')).toBeVisible();
    await expect(page.getByText('update_available').or(page.getByText('Yes'))).toBeVisible();
    await expect(page.getByText('updated to synthetic')).toBeVisible();
    await page.getByRole('button', { name: 'Check for an update' }).click();
    await expect(page.getByRole('status')).toContainText('Check requested');
    // One tap asks for the update: the button is disabled while the request is pending.
    await expect(page.getByRole('button', { name: 'Update now' })).toBeDisabled();
  });

  test('the placeholder screens are reachable and say what is coming', async ({ page }) => {
    await openApp(page);
    await openNote(page, 'Slow software');
    // Search is a real screen since S6b (e2e/search.spec.ts); Literature and Graph still say what is coming.
    for (const [label, heading] of [
      ['Literature', 'Literature'],
      ['Graph', 'Graph'],
    ] as const) {
      await goTo(page, label);
      await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
      await page.getByRole('button', { name: 'Back to the note', exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Slow software' })).toBeVisible();
    }
  });

  test('the plus button captures a new note through the sync client', async ({ page, request }) => {
    const title = syntheticTitle('Synthetic plus note');
    await openApp(page);
    await captureNote(page, { title, text: 'A brand new synthetic note.' });
    await page.reload();
    await dismissCapture(page);
    await expect
      .poll(async () => noteContent(request, `Inbox/${title}.md`))
      .toContain('A brand new synthetic note.');
    await page.locator('button[aria-label="Notes"]:visible').first().click();
    await expect(page.getByRole('tabpanel').getByRole('button', { name: title })).toBeVisible();
    await deleteNotes(page, request, [`Inbox/${title}.md`]);
  });
});

async function stripeClick(page: import('@playwright/test').Page, name: string): Promise<void> {
  const panel = page.getByRole('complementary', { name: 'Links' });
  await panel.getByRole('region', { name: 'Backlinks' }).getByRole('button', { name }).click();
}
