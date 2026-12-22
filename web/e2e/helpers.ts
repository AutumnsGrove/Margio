import { expect, type APIRequestContext, type Page } from '@playwright/test';

/**
 * Boots the app and waits for the shell to leave its opening state and finish its first background sync
 * (or fail it offline). On the phone layout the cold-start capture sheet opens first (S8b, the mockup);
 * this helper closes it so an older test can get at the shell. A test that wants the sheet goes to `/`
 * itself.
 */
export async function openApp(page: Page, opts: { synced?: boolean } = {}): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'No note open' })).toBeVisible();
  if (opts.synced !== false) await expect(page.locator('.app[data-ready="true"]')).toBeAttached();
  await dismissCapture(page);
}

/**
 * On the phone layout a cold start (a reload) opens the capture sheet first (S8b, the mockup); tests
 * that reload and want the shell beneath close it with this. A no-op on the desktop layout.
 */
export async function dismissCapture(page: Page): Promise<void> {
  if ((page.viewportSize()?.width ?? 1280) > 760) return;
  const sheet = page.getByRole('dialog', { name: 'Quick capture' });
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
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

/** Opens the capture sheet from the visible capture button and returns the dialog locator. */
export async function openCapture(page: Page) {
  await page.locator('nav[aria-label="Main"] button[aria-label="Capture"]:visible').click();
  const sheet = page.getByRole('dialog', { name: 'Quick capture' });
  await expect(sheet).toBeVisible();
  return sheet;
}

export interface CaptureOptions {
  dest?: 'New note' | 'Fleeting' | 'Today';
  title?: string;
  text: string;
  folder?: string;
  alsoLog?: boolean;
  /** Wait for the sync push after Save (default true); false is for the offline test. */
  expectPush?: boolean;
}

/** Fills and saves the capture sheet through the real UI, waiting for the push unless told not to. */
export async function captureNote(page: Page, opts: CaptureOptions): Promise<void> {
  const sheet = await openCapture(page);
  await sheet.getByRole('button', { name: opts.dest ?? 'New note', exact: true }).click();
  if (opts.title !== undefined) {
    await sheet.getByRole('textbox', { name: 'Title' }).fill(opts.title);
  }
  await sheet.getByRole('textbox', { name: 'What do you want to capture?' }).fill(opts.text);
  if (opts.folder !== undefined) {
    await sheet.getByRole('button', { name: /^Folder:/ }).click();
    await sheet.getByRole('option', { name: opts.folder, exact: true }).click();
  }
  if (opts.alsoLog) {
    await sheet.getByRole('switch', { name: "Also log it in today's journal" }).click();
  }
  const save = sheet.getByRole('button', { name: 'Save' });
  if (opts.expectPush === false) await save.click();
  else await afterPush(page, () => save.click());
  await expect(sheet).toBeHidden();
}

/** A unique synthetic title so a failed run can never collide with the next one. */
export function syntheticTitle(prefix: string): string {
  return `${prefix} ${Math.random().toString(36).slice(2, 8)}`;
}

function noteUrl(path: string): string {
  return `/api/notes/${path
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')}`;
}

/** Tombstones notes through the sync API so the shared e2e vault is left as the fixtures had it. */
export async function deleteNotes(
  page: Page,
  request: APIRequestContext,
  paths: string[],
): Promise<void> {
  const origin = new URL(page.url()).origin;
  const ops: {
    mutation_id: number;
    kind: 'note.delete';
    path: string;
    base_hash: string;
  }[] = [];
  for (const path of paths) {
    const res = await request.get(noteUrl(path));
    if (res.status() !== 200) continue;
    const head = (await res.json()) as { hash: string };
    ops.push({
      mutation_id: ops.length + 1,
      kind: 'note.delete',
      path,
      base_hash: head.hash,
    });
  }
  if (ops.length === 0) return;
  const push = await request.post('/api/sync/push', {
    headers: { Origin: origin },
    data: {
      device: {
        id: `e2e-cleanup-${Date.now()}-${Math.random().toString(16).slice(2)}`,
        name: 'e2e cleanup',
      },
      ops,
    },
  });
  if (!push.ok()) throw new Error(`cleanup push failed: ${push.status()} ${await push.text()}`);
}

/** Reads a note's head content through the API, or null when the path is missing or deleted. */
export async function noteContent(
  request: APIRequestContext,
  path: string,
): Promise<string | null> {
  const res = await request.get(noteUrl(path));
  if (res.status() !== 200) return null;
  const head = (await res.json()) as { content: string };
  return head.content;
}

/** Reaches Settings from either layout. */
export async function goToSettings(page: Page): Promise<void> {
  const railBtn = page.locator('nav.rail button[aria-label="Settings"]:visible');
  if ((await railBtn.count()) > 0) {
    await railBtn.first().click();
  } else {
    await page.locator('nav.tabbar button[aria-label="More"]:visible').click();
    await page.locator('main').getByRole('button', { name: 'Settings', exact: true }).click();
  }
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
}

/** Reaches Settings > Sync from either layout (the conflict and staleness banners live there). */
export async function openSyncSettings(page: Page): Promise<void> {
  await goToSettings(page);
  await page.locator('main').getByRole('button', { name: /^Sync/ }).click();
  await expect(page.getByRole('heading', { name: 'Sync', exact: true })).toBeVisible();
}

/** Reads a note's content straight from the browser's IndexedDB replica (null when it has no row). */
export async function replicaContent(page: Page, path: string): Promise<string | null> {
  return page.evaluate(async (p) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('ink');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      const note = await new Promise<{ content: string } | undefined>((resolve, reject) => {
        const req = db.transaction('notes', 'readonly').objectStore('notes').get(p);
        req.onsuccess = () => resolve(req.result as { content: string } | undefined);
        req.onerror = () => reject(req.error);
      });
      return note ? note.content : null;
    } finally {
      db.close();
    }
  }, path);
}

/** Waits until the debounced local save has landed the edit in the replica and the outbox. */
export async function waitInReplica(page: Page, path: string, expected: string): Promise<void> {
  await expect.poll(() => replicaContent(page, path), { timeout: 15_000 }).toContain(expected);
}
