// D44 cache-cap measurements for S8b (docs/BUILD.md S8b gates). Builds a throwaway synthetic vault at the
// real vault's scale (2,110 notes), serves it with the real binary and prints numbers only: total markdown
// bytes, the largest note, bytes for 200 typical opens, and first-sync time one body at a time versus
// `POST /api/contents/batch`. No note content ever leaves the temp directory.
//
// Usage: node scripts/measure-s8b.mjs   (run `make build` first)
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..');
const bin = join(repo, 'bin', 'ink');
const port = 8977;
const host = `127.0.0.1:${port}`;
const origin = `http://${host}`;
const owner = 'measure@example.test';
const NOTES = 2110;

// Deterministic PRNG so a rerun measures the same corpus.
let seed = 0x51b8;
function rand() {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 0x100000000;
}

const work = mkdtempSync(join(tmpdir(), 'ink-measure-'));
const data = join(work, 'data');
const vault = join(data, 'vault');
const updates = join(work, 'updates');
mkdirSync(vault, { recursive: true });
mkdirSync(updates, { recursive: true });

const paragraph =
  'A synthetic paragraph written for a measurement only, with ordinary words and no other content here. ';
function body(bytes) {
  let out = `# Synthetic note\n\n`;
  while (out.length < bytes) out += `${paragraph}\n\n`;
  // No wikilinks here: links are not what this measure is about, and reindex resolves each link with a
  // scan over the live files (noted for S5, where the link index gets its own slice).
  return out.slice(0, bytes);
}

// A spread like a real vault: mostly small notes, a slice of long journal entries, a few very long ones.
const sizes = [];
for (let i = 0; i < NOTES; i++) {
  const r = rand();
  if (r < 0.02) sizes.push(90_000 + Math.floor(rand() * 60_000));
  else if (r < 0.15) sizes.push(8_000 + Math.floor(rand() * 6_000));
  else sizes.push(1_500 + Math.floor(rand() * 3_000));
}

let bytesOnDisk = 0;
sizes.forEach((size, i) => {
  const year = 2020 + (i % 7);
  const folder = i % 13 === 0 ? 'Inbox' : i % 5 === 0 ? 'Projects' : `Journal/${year}`;
  const path = join(vault, folder, `Synthetic note ${String(i).padStart(4, '0')}.md`);
  mkdirSync(dirname(path), { recursive: true });
  const content = body(size);
  writeFileSync(path, content);
  bytesOnDisk += statSync(path).size;
});
const largest = Math.max(...sizes);

const sorted = [...sizes].sort((a, b) => a - b);
const median = sorted[Math.floor(NOTES / 2)];
// 200 typical opens: a mix of the middle 90% of notes, averaged.
const middle = sorted.slice(Math.floor(NOTES * 0.05), Math.floor(NOTES * 0.95));
const meanTypical = Math.round(middle.reduce((a, b) => a + b, 0) / middle.length);

const env = {
  ...process.env,
  INK_ADDR: host,
  INK_DATA_DIR: data,
  INK_UPDATE_DIR: updates,
  INK_OWNER_LOGIN: owner,
  INK_ALLOWED_HOSTS: host,
  INK_ALLOWED_ORIGINS: origin,
};
const reindex = spawnSync(bin, ['reindex'], { cwd: repo, env, stdio: 'inherit' });
if (reindex.status !== 0) throw new Error('ink reindex failed');
const child = spawn(bin, ['serve'], { cwd: repo, env, stdio: ['ignore', 'ignore', 'inherit'] });

const headers = {
  'Tailscale-User-Login': owner,
  'Accept-Encoding': 'gzip',
  Origin: origin,
};
async function get(path) {
  const res = await fetch(`${origin}${path}`, { headers });
  if (!res.ok) throw new Error(`GET ${path}: ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}
async function batch(hashes) {
  const res = await fetch(`${origin}/api/contents/batch`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ hashes }),
  });
  if (!res.ok) throw new Error(`batch: ${res.status} ${await res.text()}`);
  return res.json();
}

try {
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`${origin}/healthz`);
      if (res.ok) break;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  const snap = await (await fetch(`${origin}/api/sync/snapshot`, { headers })).json();
  const notes = snap.files.filter((f) => f.kind === 'note');
  if (notes.length !== NOTES) throw new Error(`snapshot has ${notes.length} notes, expected ${NOTES}`);

  // One body at a time (what S8a's pull does today).
  let t0 = performance.now();
  let bytesRead = 0;
  for (const n of notes) bytesRead += (await get(`/api/contents/${n.head_hash}`)).byteLength;
  const perBodyMs = Math.round(performance.now() - t0);
  const perBodyBytes = bytesRead;

  // Batch bodies, 100 hashes a request.
  t0 = performance.now();
  let batchBytes = 0;
  for (let i = 0; i < notes.length; i += 100) {
    const chunk = notes.slice(i, i + 100).map((n) => n.head_hash);
    const out = await batch(chunk);
    for (const c of out.contents) batchBytes += Buffer.byteLength(c.content);
    if (out.missing.length) throw new Error(`batch missing ${out.missing.length}`);
  }
  const batchMs = Math.round(performance.now() - t0);

  console.log(
    JSON.stringify(
      {
        notes: NOTES,
        markdownBytesOnDisk: bytesOnDisk,
        largestNoteBytes: largest,
        medianNoteBytes: median,
        meanTypicalNoteBytes: meanTypical,
        bytesFor200TypicalOpens: meanTypical * 200,
        firstSync: {
          bodies: notes.length,
          bytes: perBodyBytes,
          perBodyMs,
          batchMs,
          batchRequests: Math.ceil(notes.length / 100),
          batchBytes,
        },
      },
      null,
      2,
    ),
  );
} finally {
  child.kill('SIGTERM');
  rmSync(work, { recursive: true, force: true });
}
