import AxeBuilder from '@axe-core/playwright';
import { createHash } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

import { deleteNotes, openApp, openNote } from './helpers';

// A 1x1 transparent PNG — synthetic bytes that decode, so naturalWidth proves the image really loaded.
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fec0a1c6eb0000000049454e44ae426082',
  'hex',
);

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
        id: `e2e-attach-${Date.now()}-${Math.random().toString(16).slice(2)}`,
        name: 'e2e attachments',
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
        id: `e2e-att-b-${Date.now()}-${Math.random().toString(16).slice(2)}`,
        name: 'e2e attachment blob',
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
  expect(push.ok()).toBe(true);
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

test.describe('attachment embeds (S3c)', () => {
  test('images and audio render inline from the replica in the editor and Reading mode', async ({
    page,
    request,
  }) => {
    await openApp(page);
    const id = Math.random().toString(36).slice(2, 8);
    const image = `trail-${id}.png`;
    const voice = `voice-${id}.m4a`;
    await seedAttachment(
      request,
      page,
      `Journal/2024/attachments/${image}`,
      'image/png',
      TINY_PNG,
    );
    await seedAttachment(
      request,
      page,
      `Journal/2024/attachments/${voice}`,
      'audio/mp4',
      Buffer.from('synthetic m4a bytes'),
    );
    const title = `Attachment ${id}`;
    const scratchPath = `Notes/${title}.md`;
    await createNote(
      request,
      page,
      scratchPath,
      `# ${title}\n\n![[${image}|240]]\n\n![[${voice}]]\n`,
    );
    await openApp(page);
    await openNote(page, title);

    // Live preview: the image decodes at its width, and the audio embed is a real player.
    const editor = page.locator('.cm-content');
    const editorImg = editor.locator('figure.cm-embed img');
    await expect(editorImg).toHaveAttribute('src', /^blob:/);
    await expect
      .poll(async () => await editorImg.evaluate((el: HTMLImageElement) => el.naturalWidth))
      .toBe(1);
    expect(await editorImg.evaluate((el: HTMLElement) => el.style.width)).toBe('240px');
    const editorAudio = editor.locator('figure.cm-embed audio');
    await expect(editorAudio).toHaveJSProperty('controls', true);
    await expect(editorAudio).toHaveAttribute('aria-label', `Audio: ${voice}`);

    // Reading mode: the same two embeds fill in place, with no border once ready.
    await page.getByRole('button', { name: 'Reading' }).click();
    const reading = page.getByRole('article', { name: 'Reading mode' });
    const readImg = reading.locator('figure.embed img');
    await expect(readImg).toHaveAttribute('src', /^blob:/);
    await expect
      .poll(async () => await readImg.evaluate((el: HTMLImageElement) => el.naturalWidth))
      .toBe(1);
    expect(await readImg.evaluate((el: HTMLElement) => el.style.width)).toBe('240px');
    const readAudio = reading.locator('figure.embed audio');
    await expect(readAudio).toHaveJSProperty('controls', true);
    await expect(readAudio).toHaveAttribute('aria-label', `Audio: ${voice}`);
    await cleanAxe(page);
    await deleteNotes(page, request, [scratchPath]);
  });
});
