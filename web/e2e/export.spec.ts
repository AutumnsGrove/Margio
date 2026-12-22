import { readFileSync } from 'node:fs';
import { crc32 } from 'node:zlib';

import { expect, test, type APIRequestContext } from '@playwright/test';

import { goToSettings, openApp, syntheticTitle } from './helpers';

async function pushNote(
  request: APIRequestContext,
  origin: string,
  device: string,
  path: string,
  content: string,
): Promise<void> {
  const res = await request.post('/api/sync/push', {
    headers: { Origin: origin },
    data: {
      device: { id: device, name: 'e2e export' },
      ops: [{ mutation_id: 1, kind: 'note.create', path, content }],
    },
  });
  if (!res.ok()) throw new Error(`push failed: ${res.status()} ${await res.text()}`);
}

interface ZipEntry {
  path: string;
  data: Buffer;
  crc: number;
}

/** Independent store-only zip reader for the assertion: central directory walk, CRC-32 via node:zlib. */
function readZip(buf: Buffer): ZipEntry[] {
  const end = buf.length - 22;
  expect(buf.readUInt32LE(end)).toBe(0x06054b50);
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const out: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(at)).toBe(0x02014b50);
    const crc = buf.readUInt32LE(at + 16);
    const size = buf.readUInt32LE(at + 24);
    const nameLen = buf.readUInt16LE(at + 28);
    const extraLen = buf.readUInt16LE(at + 30);
    const commentLen = buf.readUInt16LE(at + 32);
    const localAt = buf.readUInt32LE(at + 42);
    const path = buf.subarray(at + 46, at + 46 + nameLen).toString('utf8');
    const dataAt = localAt + 30 + buf.readUInt16LE(localAt + 26) + buf.readUInt16LE(localAt + 28);
    const data = Buffer.from(buf.subarray(dataAt, dataAt + size));
    out.push({ path, data, crc });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

test.describe('export all notes (S8b, G8)', () => {
  test('downloads a readable zip of the replica, even with the server offline', async ({
    page,
    request,
  }) => {
    const title = syntheticTitle('Exported note');
    const path = `Notes/${title}.md`;
    const words = `# ${title}\n\nwords for the zip\n`;
    await page.goto('/healthz');
    const origin = new URL(page.url()).origin;
    await pushNote(request, origin, 'e2e-export', path, words);
    try {
      await openApp(page);
      await goToSettings(page);
      await page
        .locator('main')
        .getByRole('button', { name: /^Your data/ })
        .click();
      await expect(page.getByRole('heading', { level: 1, name: 'Your data' })).toBeVisible();

      // No server at all: the zip comes from the replica.
      await page.context().setOffline(true);
      const downloadPromise = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Export all notes' }).click();
      const download = await downloadPromise;
      expect(download.suggestedFilename()).toMatch(/^inky-letters-\d{4}-\d{2}-\d{2}\.zip$/);
      await expect(page.getByText(/Exported \d+ notes?/)).toBeVisible();
      const file = await download.path();
      const entries = readZip(readFileSync(file!));
      const entry = entries.find((e) => e.path === path);
      expect(entry).toBeTruthy();
      expect(entry!.data.toString('utf8')).toBe(words);
      expect(entry!.crc).toBe(crc32(entry!.data));
      expect(entries.some((e) => e.path.startsWith('_ink/'))).toBe(false);
    } finally {
      await page.context().setOffline(false);
      // Best-effort tombstone cleanup through the API.
      const head = await request.get(
        `/api/notes/${path
          .split('/')
          .map((s) => encodeURIComponent(s))
          .join('/')}`,
      );
      if (head.status() === 200) {
        const { hash } = (await head.json()) as { hash: string };
        await request.post('/api/sync/push', {
          headers: { Origin: origin },
          data: {
            device: { id: `e2e-export-clean-${Date.now()}`, name: 'cleanup' },
            ops: [{ mutation_id: 1, kind: 'note.delete', path, base_hash: hash }],
          },
        });
      }
    }
  });
});
