import AxeBuilder from '@axe-core/playwright';
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';

import {
  deleteNotes,
  dismissCapture,
  noteContent,
  openApp,
  openNote,
  openSyncSettings,
  syntheticTitle,
  waitInReplica,
} from './helpers';

/** Pushes a synthetic note.create through the sync API, the way another device would have made it. */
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

/** A second device: its own browser context, so its own IndexedDB replica and device id. */
async function secondDevice(
  browser: Browser,
  baseURL: string,
): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({
    baseURL,
    extraHTTPHeaders: { 'Tailscale-User-Login': 'e2e@example.test' },
  });
  const page = await context.newPage();
  return { page, close: () => context.close() };
}

/**
 * Types at the end of the line that holds `line`, one line per `\n`. Deterministic on every browser: it
 * never depends on select-all landing, and it leaves the rest of the note alone.
 */
async function typeAtEndOfLine(page: Page, line: string, text: string): Promise<void> {
  await page.locator('.cm-line', { hasText: line }).first().click();
  await page.keyboard.press('End');
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) await page.keyboard.press('Enter');
    if (lines[i] !== '') await page.keyboard.type(lines[i]);
  }
}

/** Waits for the debounced local save: the edit is in the replica and its outbox entry is waiting. */
async function waitOfflineSaved(page: Page, path: string, expected: string): Promise<void> {
  await waitInReplica(page, path, expected);
}

async function goOnlineAndPush(page: Page): Promise<void> {
  const pushed = page.waitForResponse(
    (r) =>
      r.url().includes('/api/sync/push') && r.request().method() === 'POST' && r.status() === 200,
  );
  await page.context().setOffline(false);
  await pushed;
}

/** Clicks Keep mine / Keep theirs, switching to the Theirs tab first on the phone layout (D77). */
async function pickSide(page: Page, label: 'Keep mine' | 'Keep theirs'): Promise<void> {
  if (label === 'Keep theirs') {
    const tab = page
      .getByRole('group', { name: 'Version' })
      .getByRole('button', { name: 'Theirs', exact: true });
    if (await tab.isVisible()) await tab.click();
  }
  await page.getByRole('button', { name: label, exact: true }).click();
}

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

const baseBody = (title: string): string =>
  [
    `# ${title}`,
    '',
    'Room: back studio',
    'Bring:',
    '- apron',
    '- notebook',
    'Ends at 4 pm',
    '',
  ].join('\n');

test.describe('conflicts (S8a, D77)', () => {
  test('two devices editing the same note get the three-way view and the merge keeps both versions', async ({
    page,
    browser,
    request,
    baseURL,
  }) => {
    const title = syntheticTitle('Synthetic conflict');
    const path = `Notes/${title}.md`;
    await openApp(page);
    await createNote(request, page, path, baseBody(title));

    const other = await secondDevice(browser, baseURL ?? '');
    try {
      await openApp(other.page);
      await page.reload();
      await openApp(page);
      await openNote(page, title);
      await openNote(other.page, title);

      await page.context().setOffline(true);
      await other.page.context().setOffline(true);
      // Both change the Room line (a real clash); A also adds a line at the end, B adds "- tape".
      await typeAtEndOfLine(page, 'Room: back studio', ' upstairs');
      await typeAtEndOfLine(page, 'Ends at 4 pm', '\nExtra: bring the key');
      await typeAtEndOfLine(other.page, 'Room: back studio', ' garden');
      await typeAtEndOfLine(other.page, '- apron', '\n- tape');
      await waitOfflineSaved(page, path, 'Room: back studio upstairs');
      await waitOfflineSaved(other.page, path, 'Room: back studio garden');

      await goOnlineAndPush(page);
      await goOnlineAndPush(other.page);
      // B's push conflicted; the banner waits in Settings > Sync and the settings dot is red.
      await openSyncSettings(other.page);
      await expect(other.page.getByText('One note needs you.')).toBeVisible();
      await expect(
        other.page
          .locator(
            'nav.rail button[aria-label="Settings"] .dot.conf:visible, nav.tabbar button[aria-label="More"] .dot.conf:visible',
          )
          .first(),
      ).toBeVisible();
      await expect(other.page.getByRole('button', { name: 'Review' })).toBeVisible();
      await expect(other.page.getByRole('button', { name: 'Merge' })).toHaveCount(0);
      await axe(other.page);

      await other.page.getByRole('button', { name: 'Review' }).click();
      await expect(other.page.getByRole('heading', { name: 'Conflict' })).toBeVisible();
      await expect(other.page.getByText(`Two devices changed ${title}`)).toBeVisible();
      await expect(other.page.locator('.cfcol[data-tab="ours"]')).toBeVisible();
      const baseTab = other.page
        .getByRole('group', { name: 'Version' })
        .getByRole('button', { name: 'Base', exact: true });
      if (await baseTab.isVisible()) {
        await baseTab.click();
        await expect(other.page.locator('.cfcol[data-tab="base"]')).toBeVisible();
        await expect(other.page.locator('.cfcol[data-tab="ours"]')).toBeHidden();
        await other.page
          .getByRole('group', { name: 'Version' })
          .getByRole('button', { name: 'Yours', exact: true })
          .click();
      }
      await axe(other.page);

      await other.page.getByRole('button', { name: 'Merge', exact: true }).click();
      await expect(other.page.getByText('Both changed this')).toBeVisible();
      await other.page.getByRole('button', { name: 'Use mine' }).click();
      // B's own words are "Room: back studio garden"; A's are "Room: back studio upstairs". Use mine
      // picks B's line and keeps the non-overlapping changes from both sides.
      const result = other.page.locator('.result pre');
      await expect(result).toContainText('Room: back studio garden');
      await expect(result).toContainText('- tape');
      await expect(result).toContainText('Extra: bring the key');
      await axe(other.page);

      await other.page.getByRole('button', { name: 'Save and sync' }).click();
      await expect(other.page.getByText('Merged and saved as a new version')).toBeVisible();
      await expect(other.page.getByRole('heading', { name: 'Sync', exact: true })).toBeVisible();
      await expect(other.page.getByText('One note needs you.')).toHaveCount(0);

      const merged = await noteContent(request, path);
      expect(merged).toContain('Room: back studio garden');
      expect(merged).toContain('- tape');
      expect(merged).toContain('Extra: bring the key');

      // Both devices' versions stay in history (the merged one is the new head).
      const versionsRes = await request.get(
        `/api/versions/${path
          .split('/')
          .map((seg) => encodeURIComponent(seg))
          .join('/')}`,
      );
      const versions = (await versionsRes.json()) as { versions: { hash: string }[] };
      expect(versions.versions.length).toBeGreaterThanOrEqual(3);

      // A pulls the merged head on its next sync and reads the same words.
      await page.reload();
      await dismissCapture(page);
      await openNote(page, title);
      await expect(page.locator('.cm-content')).toContainText('Room: back studio garden');
      await expect(page.locator('.cm-content')).toContainText('Extra: bring the key');
    } finally {
      await other.close();
      await deleteNotes(page, request, [path]);
    }
  });

  test('a clean conflict offers one-tap Merge from the banner (G7)', async ({
    page,
    browser,
    request,
    baseURL,
  }) => {
    const title = syntheticTitle('Synthetic clean');
    const path = `Notes/${title}.md`;
    await openApp(page);
    await createNote(request, page, path, baseBody(title));

    const other = await secondDevice(browser, baseURL ?? '');
    try {
      await openApp(other.page);
      await page.reload();
      await openApp(page);
      await openNote(page, title);
      await openNote(other.page, title);

      await page.context().setOffline(true);
      await other.page.context().setOffline(true);
      // Non-overlapping edits: A adds a line at the end, B adds "- tape" after the apron line.
      await typeAtEndOfLine(page, 'Ends at 4 pm', '\nExtra: bring the key');
      await typeAtEndOfLine(other.page, '- apron', '\n- tape');
      await waitOfflineSaved(page, path, 'Extra: bring the key');
      await waitOfflineSaved(other.page, path, '- tape');

      await goOnlineAndPush(page);
      await goOnlineAndPush(other.page);

      await openSyncSettings(other.page);
      await expect(other.page.getByText('One note needs you.')).toBeVisible();
      await other.page.getByRole('button', { name: 'Merge', exact: true }).click();
      await expect(other.page.getByText('Merged and saved as a new version')).toBeVisible();
      await expect(other.page.getByText('One note needs you.')).toHaveCount(0);

      const merged = await noteContent(request, path);
      expect(merged).toContain('- tape');
      expect(merged).toContain('Extra: bring the key');
    } finally {
      await other.close();
      await deleteNotes(page, request, [path]);
    }
  });

  test('a note deleted on another device offers keep as a new note or discard', async ({
    page,
    browser,
    request,
    baseURL,
  }) => {
    const title = syntheticTitle('Synthetic deleted');
    const path = `Notes/${title}.md`;
    await openApp(page);
    await createNote(request, page, path, baseBody(title));

    const other = await secondDevice(browser, baseURL ?? '');
    try {
      await openApp(other.page);
      await page.reload();
      await openApp(page);
      await openNote(page, title);
      await openNote(other.page, title);

      // B edits offline while A deletes the note.
      await other.page.context().setOffline(true);
      await typeAtEndOfLine(other.page, 'Ends at 4 pm', '\nAnother line.');
      await waitOfflineSaved(other.page, path, 'Another line.');

      await page.getByRole('button', { name: 'Note actions' }).click();
      await page.getByRole('menuitem', { name: 'Delete note' }).click();
      const dialog = page.getByRole('dialog');
      const pushed = page.waitForResponse(
        (r) => r.url().includes('/api/sync/push') && r.request().method() === 'POST',
      );
      await dialog.getByRole('button', { name: /Delete/ }).click();
      await pushed;
      expect(await noteContent(request, path)).toBeNull();

      await goOnlineAndPush(other.page);
      await openSyncSettings(other.page);
      await expect(other.page.getByText('One note needs you.')).toBeVisible();
      await other.page.getByRole('button', { name: 'Review' }).click();
      await expect(other.page.getByText(`${title} was deleted on another device`)).toBeVisible();
      await other.page.getByRole('button', { name: 'Keep as a new note' }).click();
      await expect(other.page.getByRole('heading', { name: 'Sync', exact: true })).toBeVisible();
      const restored = await noteContent(request, path);
      expect(restored).toContain('Another line.');
    } finally {
      await other.close();
      await deleteNotes(page, request, [path]);
    }
  });

  test('keeping mine on a conflict pushes onto the new head and keeps theirs in history', async ({
    page,
    browser,
    request,
    baseURL,
  }) => {
    const title = syntheticTitle('Synthetic mine');
    const path = `Notes/${title}.md`;
    await openApp(page);
    await createNote(request, page, path, baseBody(title));

    const other = await secondDevice(browser, baseURL ?? '');
    try {
      await openApp(other.page);
      await page.reload();
      await openApp(page);
      await openNote(page, title);
      await openNote(other.page, title);

      await page.context().setOffline(true);
      await other.page.context().setOffline(true);
      await typeAtEndOfLine(page, 'Room: back studio', ' upstairs');
      await typeAtEndOfLine(other.page, 'Room: back studio', ' garden');
      await waitOfflineSaved(page, path, 'Room: back studio upstairs');
      await waitOfflineSaved(other.page, path, 'Room: back studio garden');

      await goOnlineAndPush(page);
      await goOnlineAndPush(other.page);

      await openSyncSettings(other.page);
      await other.page.getByRole('button', { name: 'Review' }).click();
      await pickSide(other.page, 'Keep mine');
      await expect(
        other.page.getByText('Their version stays in history and can be restored.'),
      ).toBeVisible();
      await other.page.getByRole('button', { name: 'Save and sync' }).click();
      await expect(other.page.getByRole('heading', { name: 'Sync', exact: true })).toBeVisible();

      expect(await noteContent(request, path)).toContain('Room: back studio garden');
      // The other version is still on the server as history.
      const versionsRes = await request.get(
        `/api/versions/${path
          .split('/')
          .map((seg) => encodeURIComponent(seg))
          .join('/')}`,
      );
      const versions = (await versionsRes.json()) as { versions: { hash: string }[] };
      expect(versions.versions.length).toBeGreaterThanOrEqual(3);
    } finally {
      await other.close();
      await deleteNotes(page, request, [path]);
    }
  });

  test('a cold open updates a cached older shell on its own (G10)', async ({ page }) => {
    await openApp(page);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    const shellBuild = await page.locator('meta[name="ink-shell-build"]').getAttribute('content');
    expect(shellBuild).toBeTruthy();

    // Cache an old shell, as if the Home Screen app had not reloaded across a deploy.
    await cacheOlderShell(page);
    await page.reload();
    // The stale shell sees the newer server build and reloads itself once, no tap needed.
    await expect(page.locator('meta[name="ink-shell-build"]')).toHaveAttribute(
      'content',
      shellBuild!,
      { timeout: 15_000 },
    );
    await expect(page.getByRole('heading', { name: 'No note open' })).toBeVisible();
    await dismissCapture(page);
    await openSyncSettings(page);
    await expect(page.locator('section.prefs').getByText('A new version is ready')).toHaveCount(0);
  });

  test('a stale shell shows the update bar everywhere and Update reloads (G10)', async ({
    page,
  }) => {
    await openApp(page);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    const shellBuild = await page.locator('meta[name="ink-shell-build"]').getAttribute('content');
    expect(shellBuild).toBeTruthy();

    await cacheOlderShell(page);
    // Stop the cold-open automatic reload once, so the mid-session bar can be checked.
    await page.evaluate((b) => sessionStorage.setItem('ink-auto-update-for', b), shellBuild!);
    await page.reload();
    await expect(page.locator('meta[name="ink-shell-build"]')).toHaveAttribute('content', 'r0.old');
    await dismissCapture(page);
    const bar = page.locator('.update-bar');
    await expect(bar).toBeVisible();
    await expect(bar.getByText('A new version is ready')).toBeVisible();
    await bar.getByRole('button', { name: 'Update', exact: true }).click();
    await expect(page.locator('meta[name="ink-shell-build"]')).toHaveAttribute(
      'content',
      shellBuild!,
      { timeout: 15_000 },
    );
    await expect(page.getByRole('heading', { name: 'No note open' })).toBeVisible();
    await dismissCapture(page);
    await expect(page.locator('.update-bar')).toHaveCount(0);
  });

  test('the sync screen offers Reload when the server is a newer build (G10)', async ({ page }) => {
    await openApp(page);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    const shellBuild = await page.locator('meta[name="ink-shell-build"]').getAttribute('content');
    expect(shellBuild).toBeTruthy();

    await cacheOlderShell(page);
    // Keep the cold-open auto-update out of the way so the Settings banner can be checked.
    await page.evaluate((b) => sessionStorage.setItem('ink-auto-update-for', b), shellBuild!);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'No note open' })).toBeVisible();
    await dismissCapture(page);
    await openSyncSettings(page);
    const settings = page.locator('section.prefs');
    await expect(settings.getByText('A new version is ready')).toBeVisible();
    await expect(settings.getByText('This app is build r0.old')).toBeVisible();
    await expect(settings.getByText(`and the server is ${shellBuild}`)).toBeVisible();
    await axe(page);

    await page.getByRole('button', { name: 'Reload', exact: true }).click();
    await expect(page.locator('meta[name="ink-shell-build"]')).toHaveAttribute(
      'content',
      shellBuild!,
      { timeout: 15_000 },
    );
    await expect(page.getByRole('heading', { name: 'No note open' })).toBeVisible();
    await dismissCapture(page);
    await openSyncSettings(page);
    await expect(page.locator('section.prefs').getByText('A new version is ready')).toHaveCount(0);
    await expect(page.locator('.update-bar')).toHaveCount(0);
  });

  test('a typed capture draft is never discarded by an update (G10, #30)', async ({ page }) => {
    test.skip((page.viewportSize()?.width ?? 1280) > 760, 'phone capture sheet only');
    await openApp(page);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    const shellBuild = await page.locator('meta[name="ink-shell-build"]').getAttribute('content');
    expect(shellBuild).toBeTruthy();

    await cacheOlderShell(page);
    // Keep the silent cold-open reload out of the way; this checks the Update button with a draft.
    await page.evaluate((b) => sessionStorage.setItem('ink-auto-update-for', b), shellBuild!);
    await page.reload();
    const sheet = page.getByRole('dialog', { name: 'Quick capture' });
    await expect(sheet).toBeVisible();
    const box = sheet.getByRole('textbox', { name: 'What do you want to capture?' });
    await box.fill('draft words that must survive');
    // Move focus off the textarea: only the session's draft flag knows the words are still there.
    await sheet.getByRole('button', { name: /^Folder:/ }).click();
    const bar = page.locator('.update-bar');
    await expect(bar).toBeVisible();
    await bar.getByRole('button', { name: 'Update', exact: true }).click();
    const toast = page.locator('.toast');
    await expect(toast).toContainText(/Save or close your draft first/);
    // It must actually sit above the capture sheet, not just exist in the DOM.
    const onTop = await toast.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return hit !== null && (hit === el || el.contains(hit));
    });
    expect(onTop).toBe(true);
    await expect(page.locator('meta[name="ink-shell-build"]')).toHaveAttribute('content', 'r0.old');
    await expect(box).toHaveValue('draft words that must survive');
  });

  test('switching notes clears an unsaved property draft so Update is not blocked (G10, #30)', async ({
    page,
  }) => {
    await openApp(page);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    const shellBuild = await page.locator('meta[name="ink-shell-build"]').getAttribute('content');
    expect(shellBuild).toBeTruthy();

    await cacheOlderShell(page);
    await page.evaluate((b) => sessionStorage.setItem('ink-auto-update-for', b), shellBuild!);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'No note open' })).toBeVisible();
    await dismissCapture(page);
    await openNote(page, 'Slow software');

    // Change a property value without saving, then switch to another note.
    const moodRow = page.locator('.prop[data-prop-key="mood"]');
    await moodRow.getByRole('button', { name: 'Edit mood' }).click();
    await moodRow.getByRole('textbox', { name: 'Value for mood' }).fill('changed but not saved');
    await openNote(page, 'Garden of small tools');
    await expect(page.getByRole('textbox', { name: 'Value for mood' })).toHaveCount(0);

    // The draft is gone, so Update now reloads to the current shell instead of refusing.
    const bar = page.locator('.update-bar');
    await expect(bar).toBeVisible();
    await bar.getByRole('button', { name: 'Update', exact: true }).click();
    await expect(page.locator('meta[name="ink-shell-build"]')).toHaveAttribute(
      'content',
      shellBuild!,
      { timeout: 15_000 },
    );
  });

  /** Rewrites the worker's cached shell to look older, like a Home Screen app a deploy behind. */
  async function cacheOlderShell(page: Page): Promise<void> {
    await page.evaluate(async () => {
      for (const name of await caches.keys()) {
        if (!name.startsWith('ink-shell-')) continue;
        const cache = await caches.open(name);
        const cached = await cache.match('/');
        if (!cached) continue;
        const html = (await cached.text()).replace(
          /name="ink-shell-build" content="[^"]*"/,
          'name="ink-shell-build" content="r0.old"',
        );
        await cache.put(
          '/',
          new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
        );
      }
    });
  }
});
