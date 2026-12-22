import { expect, test } from '@playwright/test';

import {
  afterPush,
  captureNote,
  deleteNotes,
  dismissCapture,
  goTo,
  noteContent,
  openApp,
  openNote,
  syntheticTitle,
} from './helpers';

test.describe('the slip box', () => {
  test('the empty slip box shows one quiet line', async ({ page }) => {
    await openApp(page);
    await goTo(page, 'Slip box');
    await expect(page.getByRole('heading', { level: 1, name: 'Slip box' })).toBeVisible();
    await expect(page.getByText('Nothing waiting here.', { exact: true })).toBeVisible();
    await expect(page.locator('article.icard')).toHaveCount(0);
  });

  test('a plain Inbox note is not in the slip box', async ({ page, request }) => {
    const title = syntheticTitle('Plain inbox synthetic');
    await openApp(page);
    await captureNote(page, { title, text: 'A plain new note in Inbox.' });
    expect(await noteContent(request, `Inbox/${title}.md`)).not.toContain('fleeting');
    await goTo(page, 'Slip box');
    await expect(page.getByRole('article', { name: title })).toHaveCount(0);
    await deleteNotes(page, request, [`Inbox/${title}.md`]);
  });

  test('a fleeting note files into a folder, comes back, and lets go to Archive', async ({
    page,
    request,
  }) => {
    const title = syntheticTitle('Synthetic slip');
    await openApp(page);
    await captureNote(page, { dest: 'Fleeting', text: title });
    await goTo(page, 'Slip box');
    const card = page.getByRole('article', { name: title });
    await expect(card).toBeVisible();
    await expect(card).toContainText(title);

    // File it into Notes: the tag is stripped and the note moves, still one copy.
    await card.getByRole('button', { name: `Move ${title} to a folder` }).click();
    await afterPush(page, () => card.getByRole('menuitem', { name: 'Notes', exact: true }).click());
    await expect(page.getByRole('article', { name: title })).toHaveCount(0);
    await expect(page.getByText(`Moved "${title}" to Notes`)).toBeVisible();
    expect(await noteContent(request, `Inbox/${title}.md`)).toBeNull();
    const filed = await noteContent(request, `Notes/${title}.md`);
    expect(filed).toContain(title);
    expect(filed).not.toContain('fleeting');

    // Send to slip box from the note's menu: back in Inbox with the fleeting tag.
    await openNote(page, title);
    await page.getByRole('button', { name: 'Note actions' }).click();
    await afterPush(page, () => page.getByRole('menuitem', { name: 'Send to slip box' }).click());
    await expect(page.getByText('Sent to the slip box')).toBeVisible();
    await expect.poll(async () => noteContent(request, `Inbox/${title}.md`)).toContain('fleeting');
    expect(await noteContent(request, `Notes/${title}.md`)).toBeNull();
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();

    // It waits in the slip box again, then lets go to Archive without the tag.
    await goTo(page, 'Slip box');
    const back = page.getByRole('article', { name: title });
    await expect(back).toBeVisible();
    await afterPush(page, () => back.getByRole('button', { name: `Let ${title} go` }).click());
    await expect(page.getByRole('article', { name: title })).toHaveCount(0);
    await expect(page.getByText(`Moved "${title}" to Archive`)).toBeVisible();
    const archived = await noteContent(request, `Archive/${title}.md`);
    expect(archived).toContain(title);
    expect(archived).not.toContain('fleeting');
    expect(await noteContent(request, `Inbox/${title}.md`)).toBeNull();

    await deleteNotes(page, request, [`Archive/${title}.md`]);
  });

  test('filing refuses a folder that already holds that title', async ({ page, request }) => {
    const title = syntheticTitle('Taken slip');
    await openApp(page);
    await captureNote(page, { title, text: 'The blocking note in Notes.', folder: 'Notes' });
    await captureNote(page, { dest: 'Fleeting', text: title });
    await goTo(page, 'Slip box');
    const card = page.getByRole('article', { name: title });
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: `Move ${title} to a folder` }).click();
    await card.getByRole('menuitem', { name: 'Notes', exact: true }).click();
    await expect(page.getByText(`A note called ${title} already exists in Notes.`)).toBeVisible();
    await expect(page.getByRole('article', { name: title })).toBeVisible();
    expect(await noteContent(request, `Inbox/${title}.md`)).toContain('fleeting');
    await deleteNotes(page, request, [`Notes/${title}.md`, `Inbox/${title}.md`]);
  });

  test('a note tagged with an inline #fleeting leaves the slip box when filed', async ({
    page,
    request,
  }) => {
    const title = syntheticTitle('Inline tagged synthetic');
    await openApp(page);
    await captureNote(page, { title, text: 'A thought about #fleeting things.' });
    // The server indexes inline tags too, so it is in the slip box at first.
    await goTo(page, 'Slip box');
    const card = page.getByRole('article', { name: title });
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: `Move ${title} to a folder` }).click();
    await afterPush(page, () => card.getByRole('menuitem', { name: 'Notes', exact: true }).click());
    await expect(page.getByRole('article', { name: title })).toHaveCount(0);
    const filed = await noteContent(request, `Notes/${title}.md`);
    expect(filed).toContain('A thought about  things.');
    expect(filed).not.toContain('#fleeting');
    // A refresh from the server must not bring it back.
    await page.reload();
    await expect(page.getByRole('heading', { name: 'No note open' })).toBeVisible();
    await dismissCapture(page);
    await goTo(page, 'Slip box');
    await expect(page.getByRole('article', { name: title })).toHaveCount(0);
    await deleteNotes(page, request, [`Notes/${title}.md`]);
  });
});
