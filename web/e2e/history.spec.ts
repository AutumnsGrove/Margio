import { expect, test, type APIRequestContext } from '@playwright/test';

import {
  afterPush,
  deleteNotes,
  noteContent,
  openApp,
  openNote,
  replicaContent,
  syntheticTitle,
} from './helpers';

async function pushNote(
  request: APIRequestContext,
  origin: string,
  device: string,
  id: number,
  kind: string,
  path: string,
  content: string,
  baseHash?: string,
): Promise<void> {
  const op: Record<string, unknown> = { mutation_id: id, kind, path, content };
  if (baseHash) op.base_hash = baseHash;
  const res = await request.post('/api/sync/push', {
    headers: { Origin: origin },
    data: { device: { id: device, name: 'e2e history' }, ops: [op] },
  });
  if (!res.ok()) throw new Error(`push failed: ${res.status()} ${await res.text()}`);
}

async function headHash(request: APIRequestContext, path: string): Promise<string> {
  const res = await request.get(
    `/api/notes/${path
      .split('/')
      .map((s) => encodeURIComponent(s))
      .join('/')}`,
  );
  return ((await res.json()) as { hash: string }).hash;
}

/** The origin of this project's e2e server (same one the page uses). */
async function pageOrigin(page: import('@playwright/test').Page): Promise<string> {
  await page.goto('/healthz');
  return new URL(page.url()).origin;
}

test.describe('version history and trash (S8b, G3)', () => {
  test('history lists versions, diffs one, and restores it as a new version', async ({
    page,
    request,
  }) => {
    const title = syntheticTitle('History note');
    const path = `Notes/${title}.md`;
    const origin = await pageOrigin(page);
    const first = `# ${title}\n\nfirst words\n`;
    const second = `# ${title}\n\nsecond words\n`;
    await pushNote(request, origin, 'e2e-history', 1, 'note.create', path, first);
    try {
      const base = await headHash(request, path);
      await pushNote(request, origin, 'e2e-history', 2, 'note.update', path, second, base);
      await openApp(page);
      await openNote(page, title);

      // The note drawer's History tab shows the versions.
      await page.getByRole('button', { name: /backlinks?$/ }).click();
      const panel = page.getByRole('complementary', { name: 'Links' });
      await panel.getByRole('tab', { name: 'History' }).click();
      await expect(panel.getByText('Versions (2)')).toBeVisible();

      // Newest selected: its diff shows the edit that made it.
      await expect(panel.locator('.diff .del', { hasText: 'first words' })).toHaveCount(1);
      await expect(panel.locator('.diff .add', { hasText: 'second words' })).toHaveCount(1);
      await expect(panel.getByText('This is the current version.')).toBeVisible();

      // The first version is all additions (nothing came before it).
      await panel.getByRole('button', { name: /Created/ }).click();
      await expect(panel.getByText('First version')).toBeVisible();
      await expect(panel.locator('.diff .add', { hasText: 'first words' })).toHaveCount(1);
      await expect(panel.locator('.diff .del')).toHaveCount(0);

      // Restore it: a new version on top of today, nothing removed.
      await panel.getByRole('button', { name: 'Restore this version' }).click();
      await expect(panel.getByText(/writes a new version on top of today/)).toBeVisible();
      await panel.getByRole('button', { name: 'Restore', exact: true }).click();
      await expect(page.getByText('Restored as a new version')).toBeVisible();
      await expect.poll(() => replicaContent(page, path)).toContain('first words');
      await expect(panel.getByText('Versions (3)')).toBeVisible();
      // The new head is the restore: its diff turns second words back into first words.
      await expect(panel.locator('.diff .del', { hasText: 'second words' })).toHaveCount(1);
      await expect(panel.locator('.diff .add', { hasText: 'first words' })).toHaveCount(1);

      // And the restore reached the server as a new version.
      await expect.poll(() => noteContent(request, path)).toContain('first words');
    } finally {
      await page.keyboard.press('Escape');
      await deleteNotes(page, request, [path]);
    }
  });

  test('the note menu opens History as its own screen', async ({ page, request }) => {
    const title = syntheticTitle('Menu history');
    const path = `Notes/${title}.md`;
    const origin = await pageOrigin(page);
    await pushNote(
      request,
      origin,
      'e2e-history-screen',
      1,
      'note.create',
      path,
      `# ${title}\n\nwords\n`,
    );
    try {
      await openApp(page);
      await openNote(page, title);
      await page.getByRole('button', { name: 'Note actions' }).click();
      await page.getByRole('menuitem', { name: 'History' }).click();
      await expect(page.getByRole('heading', { name: `History: ${title}` })).toBeVisible();
      await expect(page.getByText('Versions (1)')).toBeVisible();
      await expect(page.getByText('This is the current version.')).toBeVisible();
      await page.getByRole('button', { name: 'Back to note' }).click();
      await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    } finally {
      await deleteNotes(page, request, [path]);
    }
  });

  test('trash lists a deleted note and restores it to its path with its words', async ({
    page,
    request,
  }) => {
    const title = syntheticTitle('Trashed note');
    const path = `Notes/${title}.md`;
    const words = `# ${title}\n\nkept in the log\n`;
    const origin = await pageOrigin(page);
    await pushNote(request, origin, 'e2e-trash', 1, 'note.create', path, words);
    try {
      await openApp(page);
      await openNote(page, title);
      // Delete it through the note menu; the dialog confirms once.
      await page.getByRole('button', { name: 'Note actions' }).click();
      await page.getByRole('menuitem', { name: 'Delete note' }).click();
      await afterPush(page, () =>
        page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click(),
      );
      await expect(page.getByRole('heading', { level: 1, name: 'No note open' })).toBeVisible();

      // Settings > Your data reaches the Trash with the note in it.
      const rail = page.locator('nav.rail button[aria-label="Settings"]:visible');
      if ((await rail.count()) > 0) await rail.first().click();
      else {
        await page.locator('nav.tabbar button[aria-label="More"]:visible').click();
        await page.locator('main').getByRole('button', { name: 'Settings', exact: true }).click();
      }
      await page
        .locator('main')
        .getByRole('button', { name: /^Your data/ })
        .click();
      await page
        .locator('main')
        .getByRole('button', { name: /^Trash \(/ })
        .click();
      await expect(page.getByRole('heading', { name: 'Trash', exact: true })).toBeVisible();
      const row = page.locator('.trow', { hasText: title }).first();
      await expect(row).toBeVisible();
      await expect(row.locator('.t')).toHaveText(title);
      await expect(row.locator('.m')).toContainText('deleted');
      await expect(row.locator('.m')).toContainText('on');

      // Restore brings it back at the same path, words and all.
      await row.getByRole('button', { name: 'Restore' }).click();
      await expect(page.getByText(`Restored ${title}`)).toBeVisible();
      await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
      await expect(page.locator('.cm-content')).toContainText('kept in the log');
      await expect.poll(() => noteContent(request, path)).toContain('kept in the log');
    } finally {
      await deleteNotes(page, request, [path]);
    }
  });
});
