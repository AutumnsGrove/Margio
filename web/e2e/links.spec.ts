import AxeBuilder from '@axe-core/playwright';
import { createHash } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

import {
  deleteNotes,
  dismissCapture,
  noteContent,
  openApp,
  openNote,
  replicaContent,
} from './helpers';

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
        id: `e2e-links-${Date.now()}-${Math.random().toString(16).slice(2)}`,
        name: 'e2e links',
      },
      ops: [{ mutation_id: 1, kind: 'note.create', path, content }],
    },
  });
  if (!res.ok()) throw new Error(`create push failed: ${res.status()} ${await res.text()}`);
}

async function seedAttachment(
  request: APIRequestContext,
  page: Page,
  path: string,
  mediaType: string,
  bytes: Buffer,
): Promise<void> {
  const origin = new URL(page.url()).origin;
  const hash = createHash('sha256').update(bytes).digest('hex');
  const put = await request.put(`/api/blobs/${hash}`, {
    headers: { 'Content-Type': mediaType, Origin: origin },
    data: bytes,
  });
  expect(put.status()).toBe(200);
  const push = await request.post('/api/sync/push', {
    headers: { Origin: origin },
    data: {
      device: {
        id: `e2e-att-${Date.now()}-${Math.random().toString(16).slice(2)}`,
        name: 'e2e attachment',
      },
      ops: [
        {
          mutation_id: 1,
          kind: 'blob.put',
          path,
          hash,
          size: bytes.length,
          media_type: mediaType,
        },
      ],
    },
  });
  expect(push.status()).toBe(200);
}

async function cleanAxe(page: Page): Promise<void> {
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

test.describe('links, the picker, transclusion and tags (S5)', () => {
  test('the [[ picker searches titles and FTS text, creates a note, escapes and completes tags', async ({
    page,
    request,
  }) => {
    await openApp(page);
    const id = Math.random().toString(36).slice(2, 8);
    const sourceTitle = `Picker ${id}`;
    const scratchPath = `Notes/${sourceTitle}.md`;
    const createdTitle = `Pick target ${id}`;
    const createdPath = `Notes/${createdTitle}.md`;
    await createNote(request, page, scratchPath, `# ${sourceTitle}\n\nStart here.\n`);
    await openApp(page);
    await openNote(page, sourceTitle);

    const editor = page.locator('.cm-content');
    await editor.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(' see [[');
    const picker = page.locator('.link-picker');
    await expect(picker).toBeVisible();

    // Anchored and clamped inside the viewport; 44 px rows on the phone.
    const box = await picker.boundingBox();
    const viewport = page.viewportSize()!;
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 1);
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height + 1);
    if (viewport.width <= 760) {
      const row = await picker.locator('.picker-row').first().boundingBox();
      expect(row!.height).toBeGreaterThanOrEqual(44);
    }
    await cleanAxe(page);

    // FTS5 body match: "footnote" is in Slow software's body, not its title.
    await page.keyboard.type('footnote');
    await expect(picker.getByRole('option', { name: /Slow software/ })).toBeVisible({
      timeout: 5000,
    });
    await page.keyboard.press('Enter');
    await expect(picker).toBeHidden();
    await expect(editor).toContainText('[[Slow software]]');

    // Create-new row: creates in the source note's folder and inserts the link.
    await page.keyboard.type(' and [[');
    await page.keyboard.type(createdTitle);
    await expect(
      picker.getByRole('option', { name: `Create note "${createdTitle}"` }),
    ).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(editor).toContainText(`[[${createdTitle}]]`);
    await expect(picker).toBeHidden();
    await expect.poll(async () => (await noteContent(request, createdPath)) !== null).toBe(true);

    // Escape closes and leaves the typed text literal.
    await page.keyboard.type(' and [[garden');
    // The title match is first; since S6b the device index also lists body matches (D99), whose snippets
    // mention the title, so the anchored name picks the note itself.
    await expect(picker.getByRole('option', { name: /^Garden of small tools/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
    await expect(editor).toContainText('[[garden');
    await page.keyboard.type(']]');

    // # tag autocomplete completes from the replica's tag rows.
    await page.keyboard.type(' #wri');
    await expect(picker.getByRole('option', { name: '#writing' })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(editor).toContainText('#writing');

    await expect
      .poll(async () => await noteContent(request, scratchPath))
      .toContain('[[Slow software]]');
    await deleteNotes(page, request, [scratchPath, createdPath]);
  });

  test('![[ matches attachments and notes, and Reading mode transcludes the note (D89)', async ({
    page,
    request,
  }) => {
    await openApp(page);
    const id = Math.random().toString(36).slice(2, 8);
    const attachment = `trail-${id}.png`;
    await seedAttachment(
      request,
      page,
      `attachments/${attachment}`,
      'image/png',
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    );
    const title = `Embed ${id}`;
    const scratchPath = `Notes/${title}.md`;
    await createNote(request, page, scratchPath, `# ${title}\n\n`);
    await openApp(page);
    await openNote(page, title);

    const editor = page.locator('.cm-content');
    await editor.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(` ![[${attachment.slice(0, -4)}`);
    const picker = page.locator('.link-picker');
    await expect(picker.getByRole('option', { name: new RegExp(attachment) })).toBeVisible();
    // Attachment picks are clickable / tappable.
    await picker.getByRole('option', { name: new RegExp(attachment) }).click();
    await expect(editor).toContainText(`![[${attachment}]]`);

    await page.keyboard.type(' ![[Garden of');
    await expect(picker.getByRole('option', { name: /^Garden of small tools/ })).toBeVisible();
    await expect(picker.getByRole('option', { name: /Create note/ })).toHaveCount(0);
    await picker.getByRole('option', { name: /^Garden of small tools/ }).click();
    await expect(editor).toContainText('![[Garden of small tools]]');

    await page.getByRole('button', { name: 'Reading' }).click();
    const reading = page.getByRole('article', { name: 'Reading mode' });
    const transcluded = reading.locator('section.transclude');
    await expect(transcluded).toContainText('A running list of small programs.');
    await expect(transcluded.locator('.transclude-head a.wikilink')).toHaveAttribute(
      'data-note',
      'Garden of small tools',
    );
    await cleanAxe(page);
    await deleteNotes(page, request, [scratchPath]);
  });

  test('tapping a dangling wikilink creates it in live preview and Reading mode', async ({
    page,
    request,
  }) => {
    await openApp(page);
    const id = Math.random().toString(36).slice(2, 8);
    const sourceTitle = `Dangling source ${id}`;
    const sourcePath = `Notes/${sourceTitle}.md`;
    const liveTitle = `Live target ${id}`;
    const readTitle = `Read target ${id}`;
    const pathTarget = `Ideas/Path target ${id}`;
    const content = [
      `# ${sourceTitle}`,
      '',
      `Live [[${liveTitle}]] and reading [[${readTitle}]].`,
      '',
      `Path [[${pathTarget}|path target]].`,
      '',
      'Heading [[Garden of small tools#Garden of small tools|the garden heading]].',
      '',
    ].join('\n');
    await createNote(request, page, sourcePath, content);
    await openApp(page);
    await openNote(page, sourceTitle);

    const editor = page.locator('.cm-editor');
    await expect(editor.locator('.cm-wikilink.dangling', { hasText: liveTitle })).toBeVisible();
    await editor.locator('.cm-wikilink.dangling', { hasText: liveTitle }).click();
    await expect(page.locator('.top .title')).toHaveText(liveTitle);
    await expect
      .poll(async () => (await noteContent(request, `Notes/${liveTitle}.md`)) !== null)
      .toBe(true);

    await openNote(page, sourceTitle);
    await page.getByRole('button', { name: 'Reading' }).click();
    const reading = page.getByRole('article', { name: 'Reading mode' });
    await expect(reading.locator('a.wikilink.dangling', { hasText: readTitle })).toBeVisible();
    await reading.locator('a.wikilink.dangling', { hasText: readTitle }).click();
    await expect(page.locator('.top .title')).toHaveText(readTitle);
    await expect
      .poll(async () => (await noteContent(request, `Notes/${readTitle}.md`)) !== null)
      .toBe(true);

    await page.getByRole('button', { name: 'Live preview' }).click();
    await openNote(page, sourceTitle);
    await page.getByRole('button', { name: 'Reading' }).click();
    const readingPath = page.getByRole('article', { name: 'Reading mode' });
    await readingPath.locator('a.wikilink.dangling', { hasText: 'path target' }).click();
    await expect(page.locator('.top .title')).toHaveText(`Path target ${id}`);
    await expect
      .poll(async () => (await noteContent(request, `${pathTarget}.md`)) !== null)
      .toBe(true);

    await page.getByRole('button', { name: 'Live preview' }).click();
    await openNote(page, sourceTitle);
    await page.getByRole('button', { name: 'Reading' }).click();
    await page
      .getByRole('article', { name: 'Reading mode' })
      .getByRole('link', { name: 'the garden heading' })
      .click();
    await expect(page.locator('.top .title')).toHaveText('Garden of small tools');

    await deleteNotes(page, request, [
      sourcePath,
      `Notes/${liveTitle}.md`,
      `Notes/${readTitle}.md`,
      `${pathTarget}.md`,
    ]);
  });

  test('clicking a tag filters the Notes list and Clear brings every note back', async ({
    page,
  }) => {
    await openApp(page);
    await openNote(page, 'Slow software');
    await page.locator('button[aria-label="Notes"]:visible').first().click();
    const panel = page.getByRole('complementary', { name: 'Note list' });
    await panel.getByRole('tab', { name: 'Tags' }).click();
    await panel.getByRole('button', { name: /#writing/ }).click();
    await expect(panel.getByRole('tab', { name: 'Notes' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(panel.getByText('Showing #writing')).toBeVisible();
    await expect(panel.getByRole('button', { name: /Slow software/ })).toBeVisible();
    await expect(panel.getByRole('button', { name: /Garden of small tools/ })).toHaveCount(0);
    await panel.getByRole('button', { name: 'Clear' }).click();
    await expect(panel.getByText('Showing #writing')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: /Garden of small tools/ })).toBeVisible();
  });

  test('offline: the picker still finds local notes and creates one into the outbox', async ({
    page,
    request,
  }) => {
    await openApp(page);
    const id = Math.random().toString(36).slice(2, 8);
    const sourceTitle = `Offline source ${id}`;
    const targetTitle = `Offline target ${id}`;
    const sourcePath = `Notes/${sourceTitle}.md`;
    const targetPath = `Notes/${targetTitle}.md`;
    await createNote(request, page, sourcePath, `# ${sourceTitle}\n\n`);
    await openApp(page);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    await openNote(page, sourceTitle);

    try {
      await page.context().setOffline(true);
      await page.reload();
      await expect(page.getByRole('heading', { name: 'No note open' })).toBeVisible();
      await dismissCapture(page);
      await openNote(page, sourceTitle);

      const editor = page.locator('.cm-content');
      await editor.click();
      await page.keyboard.press('ControlOrMeta+End');
      await page.keyboard.type(' [[');
      const picker = page.locator('.link-picker');
      await page.keyboard.type('Garden of small');
      await expect(picker.getByRole('option', { name: /^Garden of small tools/ })).toBeVisible();
      await page.keyboard.press('Escape');
      await page.keyboard.type(']] ');

      await page.keyboard.type('[[');
      await page.keyboard.type(targetTitle);
      await expect(
        picker.getByRole('option', { name: `Create note "${targetTitle}"` }),
      ).toBeVisible();
      await page.keyboard.press('Enter');
      await expect(editor).toContainText(`[[${targetTitle}]]`);
      await expect.poll(async () => await replicaContent(page, targetPath)).not.toBeNull();

      // Offline backlinks come from the synced device link index + the locally parsed pending write.
      await openNote(page, targetTitle);
      await expect(page.locator('footer.foot')).toContainText(sourceTitle);

      const pushed = page.waitForResponse(
        (r) =>
          r.url().includes('/api/sync/push') &&
          r.request().method() === 'POST' &&
          r.status() === 200,
      );
      await page.context().setOffline(false);
      await pushed;
      await expect.poll(async () => await noteContent(request, targetPath)).not.toBeNull();
      await expect
        .poll(async () => await noteContent(request, sourcePath))
        .toContain(`[[${targetTitle}]]`);
    } finally {
      await page.context().setOffline(false);
      await deleteNotes(page, request, [sourcePath, targetPath]);
    }
  });
});
