import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

import { deleteNotes, noteContent, openApp, openNote, syntheticTitle } from './helpers';

async function createNote(
  request: APIRequestContext,
  page: Page,
  path: string,
  content: string,
): Promise<void> {
  const origin = new URL(page.url()).origin;
  const res = await request.post('/api/sync/push', {
    headers: { Origin: origin },
    data: {
      device: {
        id: `e2e-create-${Date.now()}-${Math.random().toString(16).slice(2)}`,
        name: 'e2e create',
      },
      ops: [{ mutation_id: 1, kind: 'note.create', path, content }],
    },
  });
  if (!res.ok()) throw new Error(`create push failed: ${res.status()} ${await res.text()}`);
}

/** All URLs in the origin's Cache Storage, by pathname, with the cache names they live in. */
async function cacheContents(page: Page): Promise<{ names: string[]; paths: string[] }> {
  return page.evaluate(async () => {
    const names = await caches.keys();
    const paths: string[] = [];
    for (const name of names) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) paths.push(new URL(request.url).pathname);
    }
    return { names, paths };
  });
}

test.describe('the offline shell (S8a)', () => {
  test('the service worker precaches the shell only and never the API', async ({ page }) => {
    await openApp(page);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    await openNote(page, 'Slow software');

    const { names, paths } = await cacheContents(page);
    expect(names.some((name) => name.startsWith('ink-shell-'))).toBe(true);
    expect(paths).toContain('/');
    expect(paths.some((p) => p.startsWith('/_app/immutable/'))).toBe(true);
    expect(paths).toContain('/manifest.webmanifest');
    for (const path of paths) {
      expect(path.startsWith('/api'), path).toBe(false);
      expect(path, path).not.toBe('/healthz');
    }
    // Opening a note pulled its body through the API; no note content may have been cached.
    expect(paths.some((p) => p.includes('Slow') || p.includes('slow'))).toBe(false);
  });

  test('a note written offline survives a reload and syncs on reconnect', async ({
    page,
    request,
  }) => {
    const title = syntheticTitle('Synthetic offline');
    const path = `Notes/${title}.md`;
    await openApp(page);
    await createNote(request, page, path, `# ${title}\n\nWritten before going offline.\n`);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    await page.reload();
    await openApp(page);
    await openNote(page, title);
    await expect(page.locator('.cm-content')).toContainText('Written before going offline.');

    try {
      // No network at all: the shell comes from the worker cache, the note from the replica.
      await page.context().setOffline(true);
      await page.reload();
      await expect(page.getByRole('heading', { name: 'No note open' })).toBeVisible();
      await openNote(page, title);
      await page.locator('.cm-content').click();
      await page.keyboard.press('ControlOrMeta+A');
      await page.keyboard.insertText(`# ${title}\n\nWritten with no connection.\n`);
      // Saved means the edit is in the replica and the outbox; Offline means the push has failed since.
      await expect(page.getByText('Saved', { exact: true })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText('Offline', { exact: true })).toBeVisible({ timeout: 15_000 });

      // A second offline reload still has the words: they live in the replica and the outbox.
      await page.reload();
      await expect(page.getByRole('heading', { name: 'No note open' })).toBeVisible();
      await openNote(page, title);
      await expect(page.locator('.cm-content')).toContainText('Written with no connection.');

      const pushed = page.waitForResponse(
        (r) =>
          r.url().includes('/api/sync/push') &&
          r.request().method() === 'POST' &&
          r.status() === 200,
      );
      await page.context().setOffline(false);
      await pushed;
      expect(await noteContent(request, path)).toContain('Written with no connection.');
    } finally {
      await page.context().setOffline(false);
      await deleteNotes(page, request, [path]);
    }
  });
});
